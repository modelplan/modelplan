// SPDX-License-Identifier: MIT
package appserver

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
)

// Handler is the extension seam for refresh/plugin and cockpit/history units.
// The core reserves query result space before calling a handler. Private output
// must carry the admission stamp/scopes; a stale result becomes consent_changed.
type Handler struct {
	Timeout           time.Duration
	Capability        string
	ExtraCapabilities []string
	Query             bool
	Private           bool
	// Unscoped lets a private reply carry no scope: the query also answers before anything was admitted.
	Unscoped bool
	// Control requests are admitted beside the ordinary ones, so a busy engine never refuses
	// them. The reply is small and carries no data.
	Control bool
	// ClientCapability: only a client that declared it in initialize may call the method.
	ClientCapability string
	Handle           func(context.Context, json.RawMessage, Stamp) (Reply, error)
}

type Reply struct {
	// Receipt preserves a completed mutation result even after cancellation.
	Receipt   bool
	subscribe bool
	unread    *wire.UnreadState // captured with the view the reply was built from (BoundView)
	Stamp     Stamp
	Scopes    []string
	Data      any
}

type Config struct {
	Version          string
	Backend          Backend
	Handlers         map[string]Handler
	SessionStarted   func()
	RefreshDecisions func() []wire.RefreshDecision
	// SystemSignal receives what the app saw before this session, ahead of SessionStarted.
	SystemSignal func(wire.SystemSignal)
	// Exclude receives the do-not-read list of the handshake, ahead of SessionStarted.
	Exclude func(wire.ReadExclusions)
	// HoldUpdates: ordinary row updates wait, after a wake. The backend signals a change when the
	// wait ends, and the subscriber then gets one update. Nil never holds.
	HoldUpdates    func() bool
	LastErrorClass func() string // a fixed class from store, for diagnostics/get
	// DesktopNoticeMarksPath enables desktop notices for a writable app engine.
	DesktopNoticeMarksPath string
	DesktopPaceRule        DesktopPaceRule
	Now                    func() time.Time // desktop notice clock
	// Shorter durations are for synthetic transport tests; zero uses wire limits.
	WriteTimeout   time.Duration
	RequestTimeout time.Duration
}

type activeRequest struct{ cancel context.CancelFunc }

type Server struct {
	clientCapabilities                              map[string]bool
	refreshWake                                     chan struct{}
	config                                          Config
	backend                                         Backend
	mu                                              sync.Mutex
	refreshMu                                       sync.Mutex
	retryMu                                         sync.Mutex
	retryTimer                                      *time.Timer
	retryBackoff                                    time.Duration
	retryPending                                    bool
	work                                            sync.WaitGroup // view builds and requests in flight; an ending session waits for them
	initialized, initializing, subscribed, stopping bool
	rowsPending                                     bool
	session                                         string
	view                                            View
	unread                                          unreadLedger
	unreadTimer                                     *time.Timer
	unreadAcknowledged                              bool  // the user's own change: sent even while updates are held
	viewBeforeQuery                                 *View // last refreshed view, for control notifications and quiet time
	replied                                         Stamp // newest consent state a reply announced; no older view is adopted after it
	viewToken                                       any   // what view was built from, for a ViewReuse backend (WP-17)
	noticeSettings                                  *wire.DesktopNoticeSettings
	notices                                         noticeState
	noticeTimer                                     *time.Timer
	sequence                                        uint64
	active                                          map[string]activeRequest
	normal, queries, controls                       int
	systemSignalDone                                chan struct{} // completion of the last admitted system signal
	exclusionsDone                                  chan struct{} // completion of the last admitted do-not-read list
	out                                             *outbound
	ctx                                             context.Context
	stop                                            context.CancelFunc
	started                                         time.Time
	credentials                                     map[string]*credentialOperation
	credentialReads                                 map[string]int
	credentialReadEnded                             map[string]time.Time
	credentialSettling                              map[string]int // results whose answer to the app is not queued yet
	credentialGrants                                map[string]int
	deferredCredentialGrants                        map[string]deferredCredentialGrant
}

func New(config Config) *Server {
	if config.Backend == nil {
		config.Backend = UnavailableBackend{}
	}
	if config.Version == "" {
		config.Version = "0.1.0-dev"
	}
	if config.WriteTimeout <= 0 {
		config.WriteTimeout = wire.WriteTimeout
	}
	if config.RequestTimeout <= 0 {
		config.RequestTimeout = wire.RequestTimeout
	}
	return &Server{refreshWake: make(chan struct{}, 1), config: config, backend: config.Backend, active: map[string]activeRequest{}, credentials: map[string]*credentialOperation{}}
}

// Serve owns and closes its two anonymous pipes. Only the outbound goroutine
// writes stdout. EOF/cancel closes both pipes and interrupts blocked writes.
func (s *Server) Serve(ctx context.Context, in io.ReadCloser, out io.WriteCloser) error {
	defer in.Close()
	defer out.Close()
	if file, ok := in.(*os.File); ok {
		pipe, err := cancellablePipe(file)
		if err != nil {
			return err
		}
		in = pipe
	}
	if file, ok := out.(*os.File); ok {
		pipe, err := cancellablePipe(file)
		if err != nil {
			_ = in.Close()
			return err
		}
		out = pipe
	}

	s.ctx, s.stop = context.WithCancel(ctx)
	s.started = time.Now()
	defer s.stop()
	defer func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.unreadTimer != nil {
			s.unreadTimer.Stop()
		}
		if s.noticeTimer != nil {
			s.noticeTimer.Stop()
		}
	}()
	s.out = newOutbound(s.ctx, s.stop, out, s.config.WriteTimeout, s.mayEmit)
	s.out.commit = s.commitPrivate
	writerDone := make(chan struct{})
	go s.out.run(writerDone)
	closerDone := make(chan struct{})
	go func() { defer close(closerDone); <-s.ctx.Done(); _ = in.Close(); _ = out.Close() }()
	frames := make(chan []byte)
	readDone := make(chan struct{})
	go func() {
		defer close(readDone)
		defer close(frames)
		reader := bufio.NewReaderSize(in, 32<<10)
		for {
			frame, err := readFrame(reader)
			if err != nil {
				return
			}
			select {
			case frames <- frame:
			case <-s.ctx.Done():
				return
			}
		}
	}()
	s.work.Add(1)
	go func() {
		defer s.work.Done()
		// A failed rebuild is retried with a bounded backoff: a change notification or an
		// Account Today expiry wake is consumed when it is delivered, so dropping the error
		// would leave the previous view on screen until some unrelated change (review 11-24 #7).
		// Every failing path, including a failed publication inside refresh, goes through
		// retryRefresh, so no failure re-queues an immediate wake.
		defer s.refreshSucceeded()
		for {
			select {
			case <-s.ctx.Done():
				return
			case <-s.refreshWake:
				ctx, cancel := context.WithTimeout(s.ctx, s.config.RequestTimeout)
				err := s.refresh(ctx)
				cancel()
				if s.ctx.Err() != nil {
					return
				}
				if err == nil {
					s.refreshSucceeded()
					continue
				}
				s.retryRefresh()
			}
		}
	}()
	changes := s.backend.Changes(s.ctx)
	for {
		select {
		case <-s.ctx.Done():
			s.cancelAll()
			<-closerDone
			<-writerDone
			<-readDone
			s.awaitWork()
			if backend, ok := s.backend.(interface{ StopWriters() }); ok {
				backend.StopWriters()
			}
			return nil
		case frame, ok := <-frames:
			if !ok {
				s.stop()
				continue
			}
			request, err := decodeRequest(frame)
			if err != nil {
				s.stop()
				continue
			}
			s.dispatch(request)
		case _, ok := <-changes:
			if !ok {
				changes = nil
				continue
			}
			// One refresh at a time; bursts coalesce without blocking command admission.
			s.mu.Lock()
			ready := s.initialized
			s.mu.Unlock()
			if ready {
				s.scheduleRefresh()
			}
		}
	}
}

func (s *Server) cancelAll() {
	s.mu.Lock()
	defer s.mu.Unlock()
	clear(s.deferredCredentialGrants)
	for _, a := range s.active {
		a.cancel()
	}
	for key, op := range s.credentials {
		op.timer.Stop()
		op.reject()
		delete(s.credentials, key)
	}
}

// workDrain bounds how long an ending session waits for its view builds and requests. They call
// the backend, so returning first would let them write after the caller is done with the store
// (#2867). A consent writer waits up to a second for the publication lock, so a Deny that was
// waiting behind a frame write still becomes durable before the process exits (#1262 macrevb-1262-1).
const workDrain = 3 * time.Second

// awaitWork returns once no view build or request is in flight, or after workDrain.
func (s *Server) awaitWork() {
	idle := make(chan struct{})
	go func() { s.work.Wait(); close(idle) }()
	select {
	case <-idle:
	case <-time.After(workDrain):
	}
}

func (s *Server) isCurrent(stamp Stamp) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.initialized && stamp == s.view.Stamp
}

// Check the shared store immediately before writing as well as at enqueue, so
// an external revoke need not wait for its filesystem watcher to drain data.
func (s *Server) mayEmit(stamp Stamp) error {
	ctx, cancel := context.WithTimeout(s.ctx, s.config.WriteTimeout)
	defer cancel()
	if err := s.backend.Publish(ctx, stamp, func() error { return nil }); err != nil {
		s.scheduleRefresh()
		return err
	}
	if !s.isCurrent(stamp) {
		return ProtocolError{wire.CodeConsentChanged}
	}
	return nil
}

// commitPrivate writes a whole private frame while holding the shared publication lock,
// after a final check of the authoritative consent fence (review 11-24 #1, sampling 11-25).
// An error before write runs means no byte of the frame was written.
func (s *Server) commitPrivate(stamp Stamp, write func() error) error {
	if !s.isCurrent(stamp) {
		return ProtocolError{wire.CodeConsentChanged}
	}
	ctx, cancel := context.WithTimeout(s.ctx, s.config.WriteTimeout)
	defer cancel()
	if err := s.backend.Publish(ctx, stamp, write); err != nil {
		s.scheduleRefresh()
		return err
	}
	return nil
}
func (s *Server) currentStamp() Stamp { s.mu.Lock(); defer s.mu.Unlock(); return s.view.Stamp }
func (s *Server) errorMessage(id wire.ID, code int) wire.Failure {
	s.mu.Lock()
	defer s.mu.Unlock()
	info := wire.ErrorContext{SessionID: s.session}
	if s.initialized {
		epoch, gen := s.view.Stamp.Epoch, s.view.Stamp.Generation
		info.StoreEpoch = &epoch
		info.ConsentGeneration = &gen
	}
	if len(id) == 0 {
		id = wire.ID(`null`)
	}
	return wire.Failure{JSONRPC: wire.JSONRPC, ID: id, Error: wire.RPCError{Code: code, Message: wire.ErrorName(code), Data: info}}
}

// olderThan compares generations of one store. Epochs have no order.
func (a Stamp) olderThan(b Stamp) bool { return a.Epoch == b.Epoch && a.Generation < b.Generation }

// reply queues a control reply. A grant's reply can announce a generation the view has not reached;
// recording it in the same step keeps an older view, still being read, from being announced after it.
func (s *Server) reply(value any, stamp Stamp) {
	s.mu.Lock()
	defer s.mu.Unlock()
	// A replayed receipt can carry an earlier generation or store: it never lowers the mark.
	if stamp.Epoch == s.view.Stamp.Epoch && (s.replied.Epoch != stamp.Epoch || s.replied.olderThan(stamp)) {
		s.replied = stamp
	}
	s.out.controlMessage(value)
}
func (s *Server) sendError(id wire.ID, code int) { s.out.controlMessage(s.errorMessage(id, code)) }
func envelope[T any](session string, stamp Stamp, scopes []string, data T) wire.Envelope[T] {
	return wire.Envelope[T]{SessionID: session, StoreEpoch: stamp.Epoch, ConsentGeneration: stamp.Generation, Scopes: scopes, Data: data}
}
func success(session string, id wire.ID, stamp Stamp, scopes []string, data any) wire.Success[any] {
	return wire.Success[any]{JSONRPC: wire.JSONRPC, ID: id, Result: envelope(session, stamp, scopes, data)}
}
func notification(session, method string, stamp Stamp, scopes []string, data any) wire.Notification[any] {
	return wire.Notification[any]{JSONRPC: wire.JSONRPC, Method: method, Params: envelope(session, stamp, scopes, data)}
}

func (s *Server) dispatch(r wire.Request) {
	if r.Method == "$/cancel" {
		p, err := params[wire.CancelParams](r.Params)
		if err != nil || !validID(p.ID) {
			if len(r.ID) > 0 {
				s.sendError(r.ID, wire.CodeInvalidParams)
			}
			return
		}
		s.mu.Lock()
		a, ok := s.active[requestKey(p.ID)]
		s.mu.Unlock()
		if ok {
			a.cancel()
		}
		return
	}
	if len(r.ID) == 0 {
		return
	} // mutations require a request/receipt, never a notification
	if r.Method == "initialize" {
		s.initialize(r)
		return
	}
	s.mu.Lock()
	ready, stopping := s.initialized, s.stopping
	s.mu.Unlock()
	if !ready {
		s.sendError(r.ID, wire.CodeNotInitialized)
		return
	}
	if stopping {
		s.sendError(r.ID, wire.CodeCanceled)
		return
	}
	if r.Method == "shutdown" {
		if _, err := params[wire.Empty](r.Params); err != nil {
			s.sendError(r.ID, wire.CodeInvalidParams)
			return
		}
		s.mu.Lock()
		s.stopping = true
		session, stamp := s.session, s.view.Stamp
		s.mu.Unlock()
		s.cancelAll()
		s.out.controlThen(success(session, r.ID, stamp, nil, wire.Empty{}), s.stop)
		return
	}
	if r.Method == "consent/grant" {
		p, err := params[wire.ConsentGrantParams](r.Params)
		if err != nil || !validGrant(p) {
			s.sendError(r.ID, wire.CodeInvalidParams)
			return
		}
		control := len(p.Deny) > 0 || len(p.Forget) > 0 || len(p.StopHistory) > 0
		s.start(r, false, control, false, func(ctx context.Context) (Reply, error) {
			defer s.holdCredentialForGrant(p)()
			result, err := s.backend.Grant(ctx, p)
			if err != nil && !result.Receipt.Committed {
				stamp := result.Stamp
				if stamp.Epoch == "" {
					if view, getErr := s.backend.Get(ctx); getErr == nil {
						stamp = view.Stamp
					}
				}
				return Reply{}, responseContextError{err: err, stamp: stamp}
			}
			// Even a canceled request returns a committed receipt, including cleanup.
			reply := Reply{Stamp: result.Stamp, Data: result.Receipt}
			deadline, _ := ctx.Deadline()
			for _, need := range result.Credentials {
				if need.Interactive && p.Keychain[need.Scope] != wire.KeychainAllow {
					continue
				}
				s.requestGrantedCredential(need, result.Stamp, deadline)
			}
			s.scheduleRefresh()
			return reply, nil
		})
		return
	}
	if r.Method == "credentials/result" {
		p, err := credentialParams(r.Params)
		if err != nil {
			s.sendError(r.ID, wire.CodeCredentialRejected)
			return
		}
		s.start(r, false, true, false, func(ctx context.Context) (Reply, error) {
			err := s.acceptCredential(ctx, p)
			p.AccessToken = nil
			return Reply{Stamp: s.currentStamp(), Data: wire.Empty{}}, err
		})
		return
	}
	switch r.Method {
	case "desktopNotices/configure":
		s.dispatchDesktopNoticeSettings(r)
		return
	case "unread/acknowledge":
		s.dispatchUnreadAcknowledgement(r)
		return
	case "rows/subscribe":
		if _, err := params[wire.Empty](r.Params); err != nil {
			s.sendError(r.ID, wire.CodeInvalidParams)
			return
		}
		s.start(r, false, false, true, func(ctx context.Context) (Reply, error) {
			if err := s.refreshForRequest(ctx); err != nil {
				return Reply{}, err
			}
			return Reply{Stamp: s.currentStamp(), subscribe: true}, nil
		})
		return

	case "consent/get":
		if _, err := params[wire.Empty](r.Params); err != nil {
			s.sendError(r.ID, wire.CodeInvalidParams)
			return
		}
		s.start(r, false, false, false, func(ctx context.Context) (Reply, error) {
			if err := s.refreshForRequest(ctx); err != nil {
				return Reply{}, err
			}
			s.mu.Lock()
			v := s.view
			s.mu.Unlock()
			return Reply{Stamp: v.Stamp, Data: v.Consent}, nil
		})
		return
	case "diagnostics/get":
		if _, err := params[wire.Empty](r.Params); err != nil {
			s.sendError(r.ID, wire.CodeInvalidParams)
			return
		}
		s.start(r, false, false, false, func(context.Context) (Reply, error) {
			s.mu.Lock()
			v := s.view
			s.mu.Unlock()
			diag := wire.Diagnostics{ProtocolVersion: wire.ProtocolVersion, ServerVersion: s.config.Version, UptimeSeconds: int64(time.Since(s.started).Seconds()), Scopes: v.Diagnostics}
			if s.config.LastErrorClass != nil {
				diag.LastErrorClass = s.config.LastErrorClass()
			}
			if s.clientCapabilities["refreshDecisionsV1"] && s.config.RefreshDecisions != nil {
				items := s.config.RefreshDecisions()
				diag.RefreshDecisions = &items
			}
			return Reply{Stamp: v.Stamp, Data: diag}, nil
		})
		return
	}
	handler, ok := s.config.Handlers[r.Method]
	if ok && handler.ClientCapability != "" {
		s.mu.Lock()
		ok = s.clientCapabilities[handler.ClientCapability]
		s.mu.Unlock()
	}
	if !ok || handler.Handle == nil {
		s.sendError(r.ID, wire.CodeMethodNotFound)
		return
	}
	s.startPolicy(r, handler.Query, handler.Control, !handler.Control, handler.Private, handler.Timeout, func(ctx context.Context) (Reply, error) {
		stamp := s.currentStamp()
		var unread *wire.UnreadState
		reply, err := handler.Handle(context.WithValue(ctx, boundViewKey{}, func(ctx context.Context) (View, error) {
			v, captured, err := s.viewWithUnread(ctx)
			unread = captured
			v.Unread = captured
			return v, err
		}), r.Params, stamp)
		if err != nil {
			return Reply{}, err
		}
		reply.unread = unread
		if handler.Private && (!s.isCurrent(stamp) || reply.Stamp != stamp || len(reply.Scopes) == 0 && !handler.Unscoped) {
			return Reply{}, ProtocolError{wire.CodeConsentChanged}
		}

		if !handler.Private {
			reply.Stamp = s.currentStamp()
			reply.Scopes = nil
		}
		return reply, nil
	})
}

func validGrant(p wire.ConsentGrantParams) bool {
	if p.RequestID == "" || p.ExpectStoreEpoch == "" || p.TextVersion <= 0 || p.Allow == nil || p.Deny == nil {
		return false
	}
	for _, choice := range p.Keychain {
		if choice != wire.KeychainAllow && choice != wire.KeychainDeny {
			return false
		}
	}
	return true
}

func (s *Server) start(r wire.Request, query, control, data bool, run func(context.Context) (Reply, error)) {
	s.startPolicy(r, query, control, data, data, 0, run)
}
func (s *Server) startPolicy(r wire.Request, query, control, data, private bool, timeout time.Duration, run func(context.Context) (Reply, error)) {
	if timeout <= 0 {
		timeout = s.config.RequestTimeout
	}
	if timeout > wire.PluginInstallTimeout {
		timeout = wire.PluginInstallTimeout
	}

	key := requestKey(r.ID)
	s.mu.Lock()
	if _, exists := s.active[key]; exists {
		s.mu.Unlock()
		s.sendError(r.ID, wire.CodeInvalidRequest)
		return
	}
	if control {
		if s.controls >= wire.MaxControlMessages {
			s.mu.Unlock()
			s.stop()
			return
		}
	} else if s.normal >= wire.MaxRequests || query && s.queries >= wire.MaxQueries {
		s.mu.Unlock()
		s.sendError(r.ID, wire.CodeBusy)
		return
	}
	if data && !s.out.reserve() {
		s.mu.Unlock()
		s.sendError(r.ID, wire.CodeBusy)
		return
	}
	base := context.WithValue(s.ctx, sessionContextKey{}, s.session)
	base = context.WithValue(base, memberRefreshContextKey{}, s.clientCapabilities[CapabilityMemberRefresh])
	base = context.WithValue(base, windowSourcesContextKey{}, s.clientCapabilities[CapabilityWindowSources])
	base = context.WithValue(base, resetEventsContextKey{}, s.clientCapabilities[CapabilityResetEvents])
	base = context.WithValue(base, resetArrivalsContextKey{}, s.clientCapabilities[CapabilityResetArrivalsV1])
	base = context.WithValue(base, resetEventLinksContextKey{}, s.clientCapabilities[CapabilityResetEventLinksV1])
	base = context.WithValue(base, cockpitDetailsContextKey{}, s.clientCapabilities[CapabilityCockpitDetailsV1])
	base = context.WithValue(base, cockpitForecastContextKey{}, s.clientCapabilities[CapabilityCockpitForecastV1])
	base = context.WithValue(base, cockpitModelsContextKey{}, s.clientCapabilities[CapabilityCockpitModelsV1])
	base = context.WithValue(base, cockpitSessionsContextKey{}, s.clientCapabilities[CapabilityCockpitSessionsV1])
	base = context.WithValue(base, cockpitPeaksContextKey{}, s.clientCapabilities[CapabilityCockpitPeaksV1])
	base = context.WithValue(base, cockpitPeakCalendarContextKey{}, s.clientCapabilities[CapabilityCockpitPeakCalendarV1])
	base = context.WithValue(base, cockpitPublicationStateContextKey{}, s.clientCapabilities[CapabilityCockpitPublicationStateV1])
	base = context.WithValue(base, cockpitVisibleScopeContextKey{}, s.clientCapabilities[CapabilityCockpitVisibleScopeV1])
	base = context.WithValue(base, cockpitHistoryContextKey{}, s.clientCapabilities[CapabilityCockpitHistoryV1])
	base = context.WithValue(base, cockpitDisplayCoverageContextKey{}, s.clientCapabilities[CapabilityCockpitDisplayCoverageV1])
	base = context.WithValue(base, cockpitLocalCountsContextKey{}, s.clientCapabilities[CapabilityCockpitLocalCountsV1])
	base = context.WithValue(base, cockpitQuotaDaysContextKey{}, s.clientCapabilities[CapabilityCockpitQuotaDaysV1])
	base = context.WithValue(base, accountTodayContextKey{}, s.clientCapabilities[CapabilityAccountTodayV1])
	base = context.WithValue(base, liveSpeedContextKey{}, s.clientCapabilities[CapabilityLiveSpeedV1])
	base = context.WithValue(base, apiAccountsContextKey{}, s.clientCapabilities[CapabilityAPIAccountsV1])
	base = context.WithValue(base, windowDeadlinesContextKey{}, s.clientCapabilities[CapabilityWindowDeadlinesV1])
	base = context.WithValue(base, quotaDisplayContextKey{}, s.clientCapabilities[CapabilityQuotaDisplayV1])
	base = context.WithValue(base, quotaConclusionContextKey{}, s.clientCapabilities[CapabilityQuotaConclusionV1])
	base = context.WithValue(base, displayMessagesContextKey{}, s.clientCapabilities[CapabilityDisplayMessagesV1])
	base = context.WithValue(base, displayEventsContextKey{}, s.clientCapabilities[CapabilityDisplayEventsV1])
	base = context.WithValue(base, windowExpiryContextKey{}, s.clientCapabilities[CapabilityWindowExpiryV1])
	base = context.WithValue(base, localUsageContextKey{}, s.clientCapabilities[CapabilityLocalUsageV1])
	base = context.WithValue(base, lastCauseContextKey{}, s.clientCapabilities[CapabilityLastCauseV1])
	base = context.WithValue(base, causeFactsContextKey{}, s.clientCapabilities[CapabilityCauseFactsV1])
	ctx, cancel := context.WithTimeout(base, timeout)
	s.active[key] = activeRequest{cancel: cancel}
	if control {
		s.controls++
	} else {
		s.normal++
	}
	if query {
		s.queries++
	}
	// Reports are admitted in wire order. A return must wait for an earlier loss,
	// including its proxy refresh, without blocking dispatch of unrelated requests.
	var previousSignal, signalDone chan struct{}
	if r.Method == "system/signal" {
		previousSignal = s.systemSignalDone
		signalDone = make(chan struct{})
		s.systemSignalDone = signalDone
	}
	// A list replaces the one before it, and nothing sent after it runs ahead of it. More than a refresh starts a read, a
	// credential result after a Keychain grant among them, and a read that began without the list cannot take it later.
	previousExclusions := s.exclusionsDone
	var exclusionsDone chan struct{}
	if r.Method == "reads/exclude" {
		exclusionsDone = make(chan struct{})
		s.exclusionsDone = exclusionsDone
	}
	session := s.session
	s.mu.Unlock()
	s.work.Add(1)
	go func() {
		defer s.work.Done()
		defer cancel()
		if signalDone != nil {
			defer close(signalDone)
		}
		if exclusionsDone != nil {
			defer close(exclusionsDone)
		}
		if previousSignal != nil {
			<-previousSignal
		}
		if previousExclusions != nil {
			<-previousExclusions
		}
		reply, err := run(ctx)
		s.mu.Lock()
		delete(s.active, key)
		if control {
			s.controls--
		} else {
			s.normal--
		}
		if query {
			s.queries--
		}
		s.mu.Unlock()
		if s.ctx.Err() != nil {
			if data {
				s.out.release()
			}
			return
		}
		// A committed receipt wins over cancellation after the transaction.
		_, receipt := reply.Data.(wire.ConsentReceipt)
		if err == nil && ctx.Err() != nil && !receipt && !reply.Receipt {
			err = ctx.Err()
		}
		if err != nil {
			if data {
				s.out.release()
			}
			message := s.errorMessage(r.ID, errorCode(err))
			var authoritative responseContextError
			if errors.As(err, &authoritative) {
				message.Error.Data.StoreEpoch, message.Error.Data.ConsentGeneration = nil, nil
				if authoritative.stamp.Epoch != "" {
					message.Error.Data.StoreEpoch = &authoritative.stamp.Epoch
					message.Error.Data.ConsentGeneration = &authoritative.stamp.Generation
				}
			}
			s.reply(message, authoritative.stamp)
			return
		}

		if data && !private {
			s.out.dataMessage(success(session, r.ID, reply.Stamp, nil, reply.Data), reply.Stamp, false, nil)
			return
		}
		if data {
			err := s.backend.Publish(ctx, reply.Stamp, func() error {
				s.mu.Lock()
				defer s.mu.Unlock()
				if s.view.Stamp != reply.Stamp {
					return ProtocolError{wire.CodeConsentChanged}
				}
				var unread *wire.UnreadState
				if reply.subscribe {
					s.subscribed = true
					if s.notices.at.IsZero() {
						s.updateDesktopNoticesLocked(s.view)
					}
					s.armAccountTodayDeadline(s.view)
					s.armUnreadDeadlineLocked(time.Now())
					reply.Scopes = s.view.Scopes
					projection := wire.ProjectWithEvents(s.view.Projection, s.view.ResetEvents, s.clientCapabilities[CapabilityResetEvents], s.clientCapabilities[CapabilityWindowSources], s.clientCapabilities[CapabilityMemberRefresh], s.clientCapabilities[CapabilityResetEventLinksV1], s.clientCapabilities[CapabilityAccountTodayV1], s.clientCapabilities[CapabilityCockpitForecastV1], s.clientCapabilities[CapabilityResetEventFallbackV1], s.clientCapabilities[CapabilityAPIAccountsV1], s.clientCapabilities[CapabilityWindowDeadlinesV1], s.clientCapabilities[CapabilityQuotaDisplayV1], s.clientCapabilities[CapabilityWidgetRefillV1], s.clientCapabilities[CapabilityWindowExpiryV1], s.clientCapabilities[CapabilityLocalUsageV1], s.clientCapabilities[CapabilityLastCauseV1], s.clientCapabilities[CapabilityResetArrivalsV1], s.clientCapabilities[CapabilityCauseFactsV1], s.clientCapabilities[CapabilityLiveSpeedV1], s.clientCapabilities[CapabilityQuotaConclusionV1])
					unread = s.unreadSnapshotLocked(time.Now())
					projection.Unread = unread
					if s.clientCapabilities[CapabilityCockpitPublicationStateV1] {
						projection.PublicationState = s.view.PublicationState
					}
					reply.Data = wire.RowsSnapshot{Sequence: s.sequence, Projection: projection}
				}
				if cockpit, ok := reply.Data.(wire.CockpitData); ok {
					unread = s.unread.pending(reply.unread, time.Now())
					cockpit.Projection.Unread = unread
					reply.Data = cockpit
				}
				s.out.dataMessage(unreadFrame{success(session, r.ID, reply.Stamp, reply.Scopes, reply.Data), unread}, reply.Stamp, true, func(err error) { s.sendError(r.ID, errorCode(err)) })
				return nil
			})
			if err != nil {
				s.out.release()
				_ = s.refresh(ctx)
				s.sendError(r.ID, errorCode(err))
			}
		} else {
			s.reply(success(session, r.ID, reply.Stamp, reply.Scopes, reply.Data), reply.Stamp)
		}

	}()
}

func (s *Server) initialize(r wire.Request) {
	p, err := params[wire.InitializeParams](r.Params)
	if err != nil || !validSession(p.SessionID) || p.AppVersion == "" || p.Capabilities == nil || !validSignals(p.Signals) || p.DoNotRead != nil && !validExclusions(*p.DoNotRead) {
		s.sendError(r.ID, wire.CodeInvalidParams)
		return
	}
	major, minor, ok := strings.Cut(p.ProtocolVersion, ".")
	_, minorErr := strconv.ParseUint(minor, 10, 32)
	if !ok || minorErr != nil {
		s.sendError(r.ID, wire.CodeInvalidParams)
		return
	}
	s.mu.Lock()
	if s.initialized || s.initializing {
		same := p.SessionID == s.session
		s.mu.Unlock()
		if !same {
			s.sendError(r.ID, wire.CodeWrongSession)
		} else {
			s.sendError(r.ID, wire.CodeInvalidRequest)
		}
		return
	}
	s.session = p.SessionID
	s.clientCapabilities = map[string]bool{}
	for _, capability := range p.Capabilities {
		s.clientCapabilities[capability] = true
	}
	s.initializing = true
	s.mu.Unlock()
	if major != "1" {
		s.out.controlThen(s.errorMessage(r.ID, wire.CodeProtocolMismatch), s.stop)
		return
	}
	ctx, cancel := context.WithTimeout(s.ctx, s.config.RequestTimeout)
	s.work.Add(1)
	go func() {
		defer s.work.Done()
		defer cancel()
		s.refreshMu.Lock()
		token := s.viewTokenBefore()
		v, err := s.backend.Get(ctx)
		s.refreshMu.Unlock()
		s.mu.Lock()
		s.initializing = false
		if err == nil && validView(v) {
			s.updateUnreadLocked(v, time.Now())
			s.view = v
			s.viewToken = token
			s.sequence = 1
			s.initialized = true
		} else if err == nil {
			err = ProtocolError{wire.CodeInternal}
		}
		s.mu.Unlock()
		if err != nil {
			s.sendError(r.ID, errorCode(err))
			return
		}
		// Before the reply, so a later system/signal cannot be overtaken by these.
		if s.config.SystemSignal != nil {
			for _, signal := range p.Signals {
				s.config.SystemSignal(signal)
			}
		}
		if s.config.Exclude != nil && p.DoNotRead != nil {
			s.config.Exclude(*p.DoNotRead)
		}
		caps := s.capabilities()
		// A refresh may have announced a newer view since the read above.
		s.mu.Lock()
		v = s.view
		s.out.controlMessage(success(p.SessionID, r.ID, v.Stamp, nil, wire.InitializeResult{ProtocolVersion: wire.ProtocolVersion, ServerVersion: s.config.Version, Capabilities: caps}))
		s.out.controlMessage(notification(p.SessionID, "engine/health", v.Stamp, nil, v.Health))
		s.mu.Unlock()
		if s.config.SessionStarted != nil {
			s.config.SessionStarted()
		}
	}()
}
func validSession(id string) bool {
	if len(id) == 0 || len(id) > 128 {
		return false
	}
	for _, c := range id {
		if c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || strings.ContainsRune("._-", c) {
			continue
		}
		return false
	}
	return true
}
func validView(v View) bool {
	return v.Stamp.Epoch != "" && v.Projection.ConsentGeneration == v.Stamp.Generation && v.Projection.Rows != nil && v.Consent.Scopes != nil && v.Diagnostics != nil
}
func (s *Server) capabilities() []string {
	supported := []string{"rows", "consent", "credentials", "diagnostics"}
	if c, ok := s.backend.(Capabilities); ok {
		supported = c.Capabilities()
	}
	if s.clientCapabilities[CapabilityDesktopNoticesV1] && s.config.DesktopNoticeMarksPath != "" {
		supported = append(supported, CapabilityDesktopNoticesV1)
	}
	if s.clientCapabilities[CapabilityUnreadRecordsV1] {
		supported = append(supported, CapabilityUnreadRecordsV1)
	}
	for _, handler := range s.config.Handlers {
		if handler.Capability != "" {
			supported = append(supported, handler.Capability)
		}
		supported = append(supported, handler.ExtraCapabilities...)
	}
	allowed := map[string]bool{}
	for _, cap := range supported {
		allowed[cap] = true
	}
	result := []string{}
	seen := map[string]bool{}
	for _, cap := range supported {
		if allowed[cap] && !seen[cap] {
			result = append(result, cap)
			seen[cap] = true
		}
	}
	sort.Strings(result)
	return result
}

// refreshRunning coalesces backend change bursts. refreshMu serializes snapshots
// so an earlier backend read cannot overwrite a later generation.
func (s *Server) scheduleRefresh() {
	select {
	case s.refreshWake <- struct{}{}:
	default:
	}
}

// Retry delays for a failed change-driven rebuild: 250 ms doubling to 30 s.
const (
	refreshRetryFirst = 250 * time.Millisecond
	refreshRetryMax   = 30 * time.Second
)

// retryRefresh queues one wake after the next backoff step. While a retry is already pending a
// further failure only waits for it, so a failure reported twice (by refresh and by its worker)
// does not escalate and never wakes the worker immediately.
func (s *Server) retryRefresh() {
	s.retryMu.Lock()
	defer s.retryMu.Unlock()
	if s.retryPending {
		return
	}
	s.retryBackoff = nextRefreshBackoff(s.retryBackoff)
	s.retryPending = true
	s.retryTimer = time.AfterFunc(s.retryBackoff, func() {
		s.retryMu.Lock()
		s.retryPending = false
		s.retryMu.Unlock()
		s.scheduleRefresh()
	})
}

// refreshSucceeded resets the backoff and drops a pending retry: the view is current.
func (s *Server) refreshSucceeded() {
	s.retryMu.Lock()
	defer s.retryMu.Unlock()
	s.retryBackoff = 0
	s.retryPending = false
	if s.retryTimer != nil {
		s.retryTimer.Stop()
		s.retryTimer = nil
	}
}

func nextRefreshBackoff(previous time.Duration) time.Duration {
	if previous <= 0 {
		return refreshRetryFirst
	}
	if next := previous * 2; next < refreshRetryMax {
		return next
	}
	return refreshRetryMax
}

func (s *Server) refresh(ctx context.Context) error {
	s.refreshMu.Lock()
	defer s.refreshMu.Unlock()
	return s.readView(ctx, false)
}

// RefreshAfterChange runs the refresh the serve loop starts after a backend change signal: the
// view token capture, then the backend Get, with no reuse. The idle-work gates (D397) call it
// in place of the loop so every cost of a change-driven refresh is measured.
func (s *Server) RefreshAfterChange(ctx context.Context) error { return s.refresh(ctx) }

// ViewReuse is a backend that can tell whether a view it built is still what Get would build
// now (WP-17). ViewToken is taken just before a Get; ViewCurrent(token) is true only while
// nothing that view depends on has changed since.
type ViewReuse interface {
	ViewToken() any
	ViewCurrent(token any) bool
}

func (s *Server) viewTokenBefore() any {
	if r, ok := s.backend.(ViewReuse); ok {
		return r.ViewToken()
	}
	return nil
}

// refreshForRequest serves a client's subscribe or consent request. WP-17: at start the client
// and the app send four of these right after the handshake; while the backend says the held view
// is still current, they answer from it (a full snapshot, as always) instead of building it again.
// The change-driven refresh loop never reuses.
func (s *Server) refreshForRequest(ctx context.Context) error {
	s.refreshMu.Lock()
	defer s.refreshMu.Unlock()
	return s.readView(ctx, true)
}

// armAccountTodayDeadline follows the subscriber projection accepted for
// delivery: today's values and the live speeds, as far as the client negotiated them.
// Called with s.mu held so an earlier publish cannot arm a later view.
func (s *Server) armAccountTodayDeadline(view View) {
	today, live := s.clientCapabilities[CapabilityAccountTodayV1], s.clientCapabilities[CapabilityLiveSpeedV1]
	if !today && !live {
		return
	}
	var deadline time.Time
	if today {
		deadline = view.accountTodayDeadline
	}
	if live {
		deadline = earliest(deadline, view.liveSpeedDeadline)
	}
	if backend, ok := s.backend.(interface{ armAccountTodayDeadline(time.Time) }); ok {
		backend.armAccountTodayDeadline(deadline)
	}
}

func (s *Server) readView(ctx context.Context, reuse bool) error {
	var v View
	var token any
	reused := false
	if r, ok := s.backend.(ViewReuse); ok && reuse {
		s.mu.Lock()
		held, heldToken, initialized := s.view, s.viewToken, s.initialized
		s.mu.Unlock()
		if initialized && heldToken != nil && r.ViewCurrent(heldToken) {
			v, reused = held, true
		}
	}
	if !reused {
		token = s.viewTokenBefore()
		var err error
		if v, err = s.backend.Get(ctx); err != nil {
			return err
		}
	}
	if !validView(v) {
		return ProtocolError{wire.CodeInternal}
	}
	held := s.config.HoldUpdates != nil && s.config.HoldUpdates()
	s.mu.Lock()
	if !s.initialized {
		s.mu.Unlock()
		return nil
	}
	current := s.view
	if v.Stamp.olderThan(current.Stamp) || v.Stamp.olderThan(s.replied) {
		s.mu.Unlock()
		return ProtocolError{wire.CodeConsentChanged}
	}
	if !reused {
		s.viewToken = token
	}
	old := current
	if s.viewBeforeQuery != nil {
		old = *s.viewBeforeQuery
		s.viewBeforeQuery = nil
	}
	consentChanged := old.Stamp != v.Stamp || !reflect.DeepEqual(old.Consent, v.Consent)
	healthChanged := old.Health != v.Health
	// Scheduling metadata does not constitute a new wire projection.
	current.accountTodayDeadline, current.liveSpeedDeadline = v.accountTodayDeadline, v.liveSpeedDeadline
	held = held && !s.unreadAcknowledged
	now := time.Now()
	unreadChanged := s.updateUnreadLocked(v, now)
	noticesChanged := s.updateDesktopNoticesLocked(v)
	changed := unreadChanged || noticesChanged || !reflect.DeepEqual(current, v)
	if !changed && !s.rowsPending && !consentChanged && !healthChanged {
		s.view.accountTodayDeadline, s.view.liveSpeedDeadline = v.accountTodayDeadline, v.liveSpeedDeadline
		if s.subscribed {
			s.armAccountTodayDeadline(v)
			s.armUnreadDeadlineLocked(now)
		}
		s.mu.Unlock()
		return nil
	}
	s.view = v
	if changed {
		s.sequence++
		s.rowsPending = s.subscribed
	}
	session, seq, publishRows := s.session, s.sequence, s.rowsPending
	eventsEnabled := s.clientCapabilities[CapabilityResetEvents]
	sourcesEnabled := s.clientCapabilities[CapabilityWindowSources]
	membersEnabled := s.clientCapabilities[CapabilityMemberRefresh]
	linksEnabled := s.clientCapabilities[CapabilityResetEventLinksV1]
	todayEnabled := s.clientCapabilities[CapabilityAccountTodayV1]
	forecastEnabled := s.clientCapabilities[CapabilityCockpitForecastV1]
	fallbackEnabled := s.clientCapabilities[CapabilityResetEventFallbackV1]
	apiEnabled := s.clientCapabilities[CapabilityAPIAccountsV1]
	deadlinesEnabled := s.clientCapabilities[CapabilityWindowDeadlinesV1]
	displayEnabled := s.clientCapabilities[CapabilityQuotaDisplayV1]
	refillEnabled := s.clientCapabilities[CapabilityWidgetRefillV1]
	expiryEnabled := s.clientCapabilities[CapabilityWindowExpiryV1]
	localUsageEnabled := s.clientCapabilities[CapabilityLocalUsageV1]
	lastCauseEnabled := s.clientCapabilities[CapabilityLastCauseV1]
	causeFactsEnabled := s.clientCapabilities[CapabilityCauseFactsV1]
	conclusionEnabled := s.clientCapabilities[CapabilityQuotaConclusionV1]
	publicationStateEnabled := s.clientCapabilities[CapabilityCockpitPublicationStateV1]
	for key, op := range s.credentials {
		if op.stamp != v.Stamp {
			op.timer.Stop()
			op.reject()
			delete(s.credentials, key)
		}
	}
	// Queued before mu is released, so no reply with a newer generation gets between.
	if consentChanged {
		s.out.controlMessage(notification(session, "consent/changed", v.Stamp, nil, v.Consent))
	}
	if healthChanged {
		s.out.controlMessage(notification(session, "engine/health", v.Stamp, nil, v.Health))
	}
	s.mu.Unlock()
	if consentChanged {
		s.resumeDeferredCredentials()
	}
	if held && !showAtOnce(old, v) {
		return nil // rowsPending sends it when the wait ends
	}
	if publishRows {
		if err := s.backend.Publish(ctx, v.Stamp, func() error {
			s.mu.Lock()
			if s.sequence != seq {
				s.mu.Unlock()
				return nil
			}
			// Waiting for the consent fence can cross a record's expiry. Project the
			// same sequence at publication time and use that clock for the next wake.
			publishAt := time.Now()
			unread := s.unreadSnapshotLocked(publishAt)
			notices := s.desktopNoticesLocked()
			s.rowsPending, s.unreadAcknowledged = false, false
			s.armAccountTodayDeadline(v)
			s.armUnreadDeadlineLocked(publishAt)
			s.mu.Unlock()
			projection := wire.ProjectWithEvents(v.Projection, v.ResetEvents, eventsEnabled, sourcesEnabled, membersEnabled, linksEnabled, todayEnabled, forecastEnabled, fallbackEnabled, apiEnabled, deadlinesEnabled, displayEnabled, refillEnabled, expiryEnabled, localUsageEnabled, lastCauseEnabled, s.clientCapabilities[CapabilityResetArrivalsV1], causeFactsEnabled, s.clientCapabilities[CapabilityLiveSpeedV1], conclusionEnabled)
			projection.Unread = unread
			if publicationStateEnabled {
				projection.PublicationState = v.PublicationState
			}
			projection.DesktopNotices = notices
			s.out.rowsMessage(unreadFrame{notification(session, "rows/changed", v.Stamp, v.Scopes, wire.RowsSnapshot{Sequence: seq, Projection: projection}), unread}, v.Stamp, func(error) {
				s.mu.Lock()
				if s.sequence == seq {
					s.rowsPending = true
				}
				s.mu.Unlock()
				s.scheduleRefresh()
			}, s.desktopNoticeFrameCheck(seq, notices))
			return nil
		}); err != nil {
			s.retryRefresh()
			return err
		}
	}
	return nil
}
