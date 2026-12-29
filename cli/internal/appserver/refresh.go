// SPDX-License-Identifier: MIT
package appserver

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/blackbox"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/logindex"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

// RefreshConfig binds scheduling to the shared production reader dispatcher.
// Run must enforce its own provider lock, admission and persisted budget again;
// a projected deadline is never permission to bypass those gates.
type RefreshConfig struct {
	Backend Backend
	Paths   func(consent.Admission) quota.Paths
	// Ticket takes the history inventory's withdrawal ticket; every caller takes it before it
	// captures the admission its paths are built for (macrev2-1261-2). Nil: none (tests).
	Ticket            func() logindex.Ticket
	Run               func(context.Context, quota.Paths, string, time.Time) error
	Offline, ReadOnly bool
	Changed           func()
	CredentialRequest func(CredentialNeed) (string, error)
	// CredentialHold reports an explicit operation for the provider that is open or reading, and
	// when the quiet time after it ends. A saved-login read must not take that read's lock or
	// make a second credential read: an automatic read waits out the quiet time, and a requested
	// one waits only for the operation.
	CredentialHold func(string) (active bool, until time.Time)
	// Observe records what the local logs show: sessions and speed. It runs every 30 seconds on its
	// own loop, whatever refresh jobs are pending, so it reads only local logs and ModelPlan's own
	// cache: no provider request, no credential. It reports what each observer did.
	Observe func(time.Time) []ObserveResult
	// ObserveEvery overrides the 30-second observation cadence (tests); zero keeps it.
	ObserveEvery time.Duration
	// ObserveAfter holds the first observation back this long after the automatic start, so its
	// walk of the log directories does not run with the first views and reads (WP-17). The app
	// sets ObserveFirstDelay; zero observes at once.
	ObserveAfter time.Duration
	// NetworkChanged runs on every system signal, outside the scheduler's lock. The app sets it to
	// drop the cached system proxy, so a read held back by the quiet time uses the proxy of the
	// moment it starts.
	NetworkChanged func()
	Now            func() time.Time
	Plan           func(quota.Paths, string, time.Time) (quota.ScopeRefreshPlan, error)
	// Outcome overrides how a finished read is classified (tests); nil reads the provider's cache.
	Outcome func(quota.Paths, string, time.Time) string
	parked  func(idle bool)
}
type refreshJob struct {
	at         time.Time
	scope, key string
	stamp      Stamp
	member     *wire.RefreshMember
	automatic  bool
	// exclusions is the do-not-read list this job was checked against (read_exclusions.go).
	exclusions uint64
}
type RefreshScheduler struct {
	// shown: per scope, the account just shown again that its next read takes (read_exclusions.go).
	shown          map[string]shownAccount
	credentialWait map[string]bool
	waitStamp      Stamp              // consent of the open Claude credential request
	cancelWait     context.CancelFunc // the broker waits inside the running reader
	config         RefreshConfig
	ctx            context.Context
	cancel         context.CancelFunc
	done           chan struct{}
	scheduled      map[string]refreshJob
	wake           chan struct{}
	mu             sync.Mutex
	pending        map[string]time.Time
	observeDone    chan struct{}
	autoWake       chan struct{}
	historyWake    chan struct{}
	autoNext       map[string]time.Time
	autoReason     map[string]wire.MemberRefreshReason
	autoLast       map[string]time.Time
	paceStamp      Stamp
	autoStarted    bool
	requested      map[string]bool
	decisions      refreshDecisionRing
	observeWake    chan struct{}
	observations   observeRing
	observeLogged  string // the outcome codes observe-decisions.json holds
	// The read schedule (read_schedule.go), guarded by mu.
	quietUntil    time.Time        // end of the quiet time after a wake
	quietEnded    bool             // the user acted in it: updates flow again
	woke          bool             // the next automatic read follows a wake
	networkLostAt time.Time        // zero while there is a route
	asked         map[string]Stamp // consent stamp of a user request made during a read
	parked        func(idle bool)  // tests: the worker is about to wait
	// The do-not-read list (read_exclusions.go), guarded by mu; replaced as a whole, never changed.
	excluded         map[string]bool
	excludedRevision uint64
	// unlockEnds: sources whose pace came from a temporary Keychain failure, so an unlock ends it.
	unlockEnds map[string]bool
	unlockedAt atomic.Pointer[time.Time] // the latest reported unlock; read without mu
	// lookedAt and wokeAt: the latest view or request of the user's and the latest reported wake,
	// two signals of the read rhythm (#3166, read_rhythm.go); read without mu.
	lookedAt, wokeAt atomic.Pointer[time.Time]
	// System returns and completed answers have independent clocks, read without mu.
	networkReturnedAt, networkAnsweredAt atomic.Pointer[time.Time]
	replanAsked                          atomic.Bool // a view looked: the worker replans the queued reads
}

func (s *RefreshScheduler) now() time.Time {
	if s.config.Now != nil {
		return s.config.Now()
	}
	return time.Now()
}
func (s *RefreshScheduler) plan(paths quota.Paths, scope string, now time.Time) (quota.ScopeRefreshPlan, error) {
	if s.config.Plan != nil {
		return s.config.Plan(paths, scope, now)
	}
	return quota.PlanScopeRefresh(paths, scope, now)
}
func (s *RefreshScheduler) outcome(paths quota.Paths, scope string, started time.Time) string {
	if s.config.Outcome != nil {
		return s.config.Outcome(paths, scope, started)
	}
	return quota.ScopeRefreshOutcome(paths, scope, started)
}

// readerBusyRetry: another process, such as a plugin hook, held the reader lock past the
// two-second wait. The failure back-off is for reads that ran.
const readerBusyRetry = 15 * time.Second

// credentialHoldPoll spaces a requested read's checks; an operation ends within its own timeout.
const credentialHoldPoll = 100 * time.Millisecond

// observeEvery matches the live session window closely enough for a current rate.
const observeEvery = 30 * time.Second

func NewRefreshScheduler(ctx context.Context, config RefreshConfig) *RefreshScheduler {
	ctx, cancel := context.WithCancel(ctx)
	s := &RefreshScheduler{config: config, ctx: ctx, cancel: cancel, done: make(chan struct{}), scheduled: map[string]refreshJob{}, wake: make(chan struct{}, 1), pending: map[string]time.Time{}, credentialWait: map[string]bool{}, observeDone: make(chan struct{}), autoWake: make(chan struct{}, 1), historyWake: make(chan struct{}, 1), observeWake: make(chan struct{}, 1), autoNext: map[string]time.Time{}, autoReason: map[string]wire.MemberRefreshReason{}, autoLast: map[string]time.Time{}, requested: map[string]bool{}, asked: map[string]Stamp{}, unlockEnds: map[string]bool{}, parked: config.parked}
	if backend, ok := config.Backend.(*SharedBackend); ok {
		backend.scheduler.Store(s)
	}
	go s.work()
	return s
}
func (s *RefreshScheduler) Close() {
	s.cancel()
	<-s.done
	s.mu.Lock()
	started := s.autoStarted
	s.mu.Unlock()
	if started {
		<-s.observeDone
	}
	s.decisions.clear()
	s.observations.clear()
}

// deferredAutomatic reports a queued refresh that a member refresh can replace.
// The caller holds s.mu.
func (s *RefreshScheduler) deferredAutomatic(scope, key string, now time.Time) bool {
	job, queued := s.scheduled[key]
	return queued && job.scope == scope && job.automatic && job.at.After(now) && !s.credentialWait[key]
}

// PendingDeadline reports the scheduler's in-memory lower bound. A pending
// operation without a future bound is unknown and must not be presented as due.
func (s *RefreshScheduler) PendingDeadline(scope string) (time.Time, bool, bool) {
	if !consent.ValidScope(scope) {
		return time.Time{}, false, false
	}
	key := refreshSource(scope)
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	if until, pending := s.pending[key]; pending && !s.deferredAutomatic(scope, key, now) && !s.heldAutomatic(scope, key, now) {
		if !until.After(now) {
			return time.Time{}, true, false
		}
		return until.UTC(), true, true
	}
	if until, _ := s.pacingDeadline(key, true); until.After(now) {
		return until.UTC(), true, true
	}
	return time.Time{}, false, false
}

// Decisions exposes only the bounded code-only history for this process.
func (s *RefreshScheduler) Decisions() []wire.RefreshDecision {
	items := s.decisions.snapshot(s.now())
	out := make([]wire.RefreshDecision, 0, len(items))
	for _, item := range items {
		out = append(out, wire.RefreshDecision{AgoSeconds: item.AgoSeconds, Scope: wire.RefreshDecisionScope(item.Scope), Outcome: wire.RefreshDecisionOutcome(item.Outcome), Reason: wire.RefreshDecisionReason(item.Reason)})
	}
	return out
}
func (s *RefreshScheduler) Handler() Handler {
	return Handler{Capability: "refresh", ExtraCapabilities: []string{CapabilityMemberRefresh}, Handle: func(ctx context.Context, raw json.RawMessage, _ Stamp) (Reply, error) {
		p, err := params[wire.RefreshRequestParams](raw)
		if err != nil {
			return Reply{}, ProtocolError{wire.CodeInvalidParams}
		}
		var fields map[string]json.RawMessage
		if len(raw) > 0 {
			if err := json.Unmarshal(raw, &fields); err != nil {
				return Reply{}, ProtocolError{wire.CodeInvalidParams}
			}
		}
		if member, present := fields["member"]; present && bytes.Equal(bytes.TrimSpace(member), []byte("null")) {
			return Reply{}, ProtocolError{wire.CodeInvalidParams}
		}
		if p.Member != nil {
			_, hasScopes := fields["scopes"]
			if !MemberRefreshEnabled(ctx) || hasScopes {
				return Reply{}, ProtocolError{wire.CodeInvalidParams}
			}
			result, stamp, err := s.RequestMember(ctx, *p.Member)
			return Reply{Stamp: stamp, Data: result, Receipt: true}, err
		}
		result, stamp, err := s.Request(ctx, p)
		return Reply{Stamp: stamp, Data: result, Receipt: true}, err
	}}
}
func (s *RefreshScheduler) Request(ctx context.Context, p wire.RefreshRequestParams) ([]wire.RefreshScheduled, Stamp, error) {
	return s.request(ctx, p, false)
}
func (s *RefreshScheduler) request(ctx context.Context, p wire.RefreshRequestParams, automatic bool) ([]wire.RefreshScheduled, Stamp, error) {
	if ctx.Err() != nil {
		return nil, Stamp{}, ctx.Err()
	}
	if s.ctx.Err() != nil {
		return nil, Stamp{}, s.ctx.Err()
	}
	if s.config.Backend == nil || s.config.Paths == nil {
		return nil, Stamp{}, ProtocolError{wire.CodeInternal}
	}
	view, err := s.config.Backend.Get(ctx)
	if err != nil {
		return nil, Stamp{}, err
	}
	admission, ticket := s.capture()
	stamp := stampOfFence(admission.Fence())
	if stamp != view.Stamp {
		return nil, Stamp{}, ProtocolError{wire.CodeConsentChanged}
	}
	scopes := append([]string(nil), p.Scopes...)
	if len(scopes) == 0 {
		scopes = append(scopes, view.Scopes...)
		sort.Strings(scopes)
	}
	if len(scopes) > wire.MaxRefreshScopes {
		return nil, stamp, ProtocolError{wire.CodeInvalidParams}
	}
	if !automatic {
		s.noteLook()
	}
	seen := map[string]bool{}
	for _, scope := range scopes {
		if !consent.ValidScope(scope) || seen[scope] {
			return nil, stamp, ProtocolError{wire.CodeInvalidParams}
		}
		seen[scope] = true
	}
	allowed := map[string]bool{}
	for _, scope := range view.Scopes {
		allowed[scope] = true
	}
	paths := s.paths(admission, ticket)
	excluded, _ := s.exclusions()
	now := s.now()
	result := []wire.RefreshScheduled{}
	changed := false
	for _, scope := range scopes {
		scheduled := wire.RefreshScheduled{Scope: scope, At: now.UTC()}
		disable := func(reason wire.RefreshDisabledReason) { r := reason; scheduled.DisabledReason = &r }
		switch {
		case s.config.Offline:
			disable(wire.RefreshOffline)
		case s.config.ReadOnly || s.config.Run == nil:
			disable(wire.RefreshReadOnly)
		case !readable(paths, view, scope, excluded):
			disable(wire.RefreshWithheld)
		default:
			plan, err := s.plan(paths, scope, now)
			switch {
			case err != nil || !plan.BudgetKnown:
				// Nothing is queued, so the reply names no time and does not say that the read waits (#3344).
				disable(wire.RefreshBudgetUnknown)
			case plan.PolicyPending || !plan.Admitted || !allowed[scope]:
				disable(wire.RefreshReadOnly)
			case automatic && plan.Paused:
				// Never read, five failures (#3001): only the user's own request starts it again.
				scheduled.At = now.Add(quota.NativeEvery).UTC()
				disable(wire.RefreshCooldown)
			default:
				key := refreshSource(scope)
				s.mu.Lock()
				if !s.resetPacing(stamp) {
					s.mu.Unlock()
					return nil, stamp, ProtocolError{wire.CodeConsentChanged}
				}
				if !automatic {
					s.userActed(key, stamp)
					if revealFailure(paths.Cache, key, stamp) {
						changed = true
					}
				}
				at := plan.Deadline(!automatic)
				if unifiedReader(key) {
					until, _ := s.pacingDeadlineForPlan(key, !automatic, plan)
					if until.After(at) {
						at = until
					}
				}
				if at.After(now) {
					scheduled.At = at.UTC()
					disable(wire.RefreshCooldown)
				}
				until, busy := s.pending[key]
				// The broker reserves the reader before asking the app. Replan after
				// the old reader settles that reservation, as for a held automatic job.
				staleWait := scope == consent.ScopeClaudeAccountUsageSavedLogin && s.cancelWait != nil && s.waitStamp != stamp
				// A manual retry cannot use a sign-in requested under earlier consent.
				if busy && s.credentialWait[key] && (!until.After(now) || !automatic && s.waitStamp != stamp) {
					delete(s.pending, key)
					delete(s.credentialWait, key)
					busy = false
				}
				if busy && !automatic && (staleWait || !at.After(now) && s.heldAutomatic(scope, key, now)) {
					if staleWait {
						s.cancelWait()
						s.cancelWait = nil
						scheduled.At, scheduled.DisabledReason = now.UTC(), nil
					}
					s.pending[key] = now.Add(5 * time.Minute)
					s.scheduled[key] = refreshJob{scope: scope, key: key, stamp: stamp, at: now}
					changed = true
					s.signal()
				} else if job, queued := s.scheduled[key]; busy && !automatic && (!queued || job.dueFor(scope, stamp, at, now)) {
					// A read of this tool is running, waits for the sign-in the app was asked for, or is due and
					// waits only for the reads ahead of it (#3344): that is the read this press asks for. Neither
					// the attempt it reserved nor the end of its slot is a time at which anything is read.
					scheduled.At, scheduled.DisabledReason = now.UTC(), nil
					// The job may be an automatic one that will be held. This request must not go with it.
					if !queued {
						s.requested[key] = true
					} else {
						if job.stamp != stamp {
							// Consent changed since: that job would be dropped, not read.
							job = refreshJob{scope: scope, key: key, stamp: stamp, at: now}
						}
						job.automatic = false
						s.scheduled[key] = job
						s.signal()
					}
				} else if busy {
					// A queued job moves up when its plan is now earlier, as after a new sign-in
					// or grant (G3-103); the reply then follows the plan, not the old slot.
					if !automatic && queued && job.scope == scope && job.stamp == stamp && !job.at.After(now) {
						// Due, but its plan moved to a later time: it is read then, which the reply already says.
					} else if !queued || job.scope != scope || job.stamp != stamp || !s.advanceQueued(key, job, at, now) {
						if !until.After(now) {
							until = now.Add(5 * time.Minute)
						}
						scheduled.At = until.UTC()
						disable(wire.RefreshCooldown)
					}
					// The job in the slot may be an automatic one that will be held. This request
					// must not go with it.
					if job, queued := s.scheduled[key]; !automatic && queued {
						job.automatic = false
						s.scheduled[key] = job
					}
				} else if len(s.pending) >= len(consent.Definitions()) || len(s.scheduled) >= len(consent.Definitions()) {
					scheduled.At = now.Add(5 * time.Minute).UTC()
					disable(wire.RefreshCooldown)
				} else {
					s.pending[key] = at
					if !at.After(now) {
						s.pending[key] = now.Add(5 * time.Minute)
					}
					s.scheduled[key] = refreshJob{scope: scope, key: key, stamp: stamp, at: at, automatic: automatic}
					changed = true
					s.signal()
				}
				s.mu.Unlock()
			}
		}
		result = append(result, scheduled)
	}
	if changed && s.config.Changed != nil {
		s.config.Changed()
	}
	return result, stamp, nil
}

// dueFor reports that a press on scope is answered by this queued job as soon as the reads ahead of it
// have ended. at is the press's own planned time: a job of the same scope is planned again before it
// reads, so a later plan holds it back; another scope of the tool has its own plan.
func (j refreshJob) dueFor(scope string, stamp Stamp, at, now time.Time) bool {
	return !j.at.After(now) && (!at.After(now) || j.scope != scope && j.stamp == stamp)
}

// advanceQueued moves a queued, not yet running job up to an earlier planned time (G3-103: a new
// sign-in or grant ends a reader's failure back-off). The caller holds s.mu. A member job, a
// credential wait or a replaced job is left alone; the read itself still passes every gate.
func (s *RefreshScheduler) advanceQueued(key string, seen refreshJob, at, now time.Time) bool {
	job, queued := s.scheduled[key]
	if !queued || job.member != nil || s.credentialWait[key] || job.stamp != seen.stamp || job.scope != seen.scope || !at.Before(job.at) {
		return false
	}
	job.at = at
	s.scheduled[key] = job
	s.pending[key] = at
	if !at.After(now) {
		s.pending[key] = now.Add(5 * time.Minute)
	}
	s.signal()
	return true
}

// replanQueued: the automatic pass asks again for a job that is waiting for its deadline, so a
// new sign-in, which changes no consent, still moves the read up within a pass (G3-103).
func (s *RefreshScheduler) replanQueued(admission consent.Admission, ticket logindex.Ticket, scope, key string, now time.Time) {
	s.mu.Lock()
	job, queued := s.scheduled[key]
	s.mu.Unlock()
	if !queued || job.member != nil || job.scope != scope || !job.at.After(now) || job.stamp != stampOfFence(admission.Fence()) {
		return
	}
	plan, err := s.plan(s.paths(admission, ticket), scope, now)
	if err != nil || !plan.Admitted || !plan.BudgetKnown || plan.PolicyPending {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if current, queued := s.scheduled[key]; !queued || current.automatic != job.automatic {
		return
	}
	at := plan.Deadline(!job.automatic)
	if unifiedReader(key) {
		until, _ := s.pacingDeadlineForPlan(key, !job.automatic, plan)
		if until.After(at) {
			at = until
		}
	}
	s.advanceQueued(key, job, at, now)
}

func stampOfFence(f consent.Fence) Stamp { return Stamp{Epoch: f.StoreEpoch, Generation: f.Generation} }
func (s *RefreshScheduler) paths(admission consent.Admission, ticket logindex.Ticket) quota.Paths {
	p := s.safePaths(withTicket(s.config.Paths(admission), ticket))
	if excluded, _ := s.exclusions(); len(excluded) != 0 && p.ProjectionHidden == nil {
		p.ProjectionHidden = s.HiddenMember
	}
	return p
}

// capture takes the withdrawal ticket, then the admission: both fall on the same side of any
// withdrawal (macrev2-1261-2).
func (s *RefreshScheduler) capture() (consent.Admission, logindex.Ticket) {
	ticket := takeTicket(s.config.Ticket)
	return consent.Capture(), ticket
}

func takeTicket(take func() logindex.Ticket) logindex.Ticket {
	if take == nil {
		return logindex.Ticket{}
	}
	return take()
}

// withTicket hands the caller's ticket to the Codex selection; it never takes a fresh one.
func withTicket(p quota.Paths, ticket logindex.Ticket) quota.Paths {
	p.CodexTicket = ticket
	return p
}
func (s *RefreshScheduler) safePaths(p quota.Paths) quota.Paths {
	if p.ReaderAccess != nil {
		grants := map[string]quota.ReaderGrant{}
		for provider, g := range p.ReaderAccess.Grants {
			if provider == "claude" && g.Credential == nil {
				g.Credential = func(context.Context) ([]byte, string) { return nil, "confirmation-needed" }
			}
			grants[provider] = g
		}
		p.ReaderAccess = &quota.ReaderAccess{Grants: grants}
	}
	if at := s.unlockedAt.Load(); at != nil {
		p.UnlockedAt = *at
	}
	s.rhythmPaths(&p)
	return p
}
func (s *RefreshScheduler) signal() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// Work owns the only reader scheduling timer. It wakes for the earliest
// queued dispatch or automatic pass. Within the jobs already due, manual work
// takes priority over automatic work.
func (s *RefreshScheduler) work() {
	defer close(s.done)
	var autoAt time.Time
	var previous Stamp
	first := true
	var timer *time.Timer
	var running <-chan struct{}
	defer func() {
		if timer != nil {
			timer.Stop()
		}
		if running != nil {
			<-running
		}
	}()
	for s.ctx.Err() == nil {
		select {
		case <-running:
			running = nil
		default:
		}
		select {
		case <-s.autoWake:
			autoAt = time.Time{}
		default:
		}
		if s.replanAsked.Swap(false) {
			s.replanLooked()
		}
		now := s.now()
		s.mu.Lock()
		var next refreshJob
		found := false
		if running == nil {
			for _, job := range s.scheduled {
				if job.automatic {
					if until := s.automaticHold(job.scope, now); until.After(job.at) {
						job.at = until
					}
				}
				if !found || earlierRefresh(job, next, now) {
					next, found = job, true
				}
			}
			if found && !next.at.After(now) {
				delete(s.scheduled, next.key)
				s.mu.Unlock()
				done := make(chan struct{})
				running = done
				go func(job refreshJob) {
					defer close(done)
					s.run(job)
				}(next)
				continue
			}
		}
		automatic := s.autoStarted
		s.mu.Unlock()

		select {
		case <-s.historyWake:
			if automatic {
				s.historyPass()
				continue
			}
		default:
		}
		if automatic && !autoAt.After(now) {
			autoAt = s.automaticPass(first, &previous)
			first = false
			continue
		}
		at := next.at
		if automatic && (!found || autoAt.Before(at)) {
			at = autoAt
			found = true
		}
		var elapsed <-chan time.Time
		if found {
			wait := at.Sub(s.now())
			if timer == nil {
				timer = time.NewTimer(wait)
			} else {
				timer.Reset(wait)
			}
			elapsed = timer.C
		}
		if s.parked != nil {
			s.parked(s.idle(running))
		}
		select {
		case <-s.ctx.Done():
		case <-s.wake:
		case <-s.autoWake:
			autoAt = time.Time{}
		case <-s.historyWake:
			// Put back for the check above, which runs it.
			s.ReadGrantedHistory()
		case <-running:
			running = nil
		case <-elapsed:
		}
		if elapsed != nil {
			timer.Stop()
		}
	}
}

// idle: nothing runs and no signal waits (tests).
func (s *RefreshScheduler) idle(running <-chan struct{}) bool {
	return running == nil && len(s.wake) == 0 && len(s.autoWake) == 0 && len(s.historyWake) == 0
}

func earlierRefresh(a, b refreshJob, now time.Time) bool {
	if a.automatic != b.automatic && !a.at.After(now) && !b.at.After(now) {
		return !a.automatic
	}
	return a.at.Before(b.at) || a.at.Equal(b.at) && a.key < b.key
}

// resetPacing and pacingDeadline are called under s.mu. Persistent budget
// checks at plan and dispatch always apply in addition to this process's pace.
func (s *RefreshScheduler) resetPacing(stamp Stamp) bool {
	if s.paceStamp == stamp {
		return true
	}
	if !consent.CurrentFence(fenceOf(stamp)) {
		return false
	}
	s.paceStamp = stamp
	clear(s.autoNext)
	clear(s.autoReason)
	clear(s.autoLast)
	clear(s.unlockEnds)
	return true
}

// keychainScope: the saved logins whose grant asks the app for a Keychain value (credential_broker.go).
func keychainScope(scope string) bool {
	return scope == consent.ScopeClaudeAccountUsageSavedLogin || scope == consent.ScopeZaiAccountUsageSavedLogin
}

func keychainSignIn(source string) bool {
	return source == refreshSource(consent.ScopeClaudeAccountUsageSavedLogin) || source == refreshSource(consent.ScopeZaiAccountUsageSavedLogin)
}

func (s *RefreshScheduler) pacingDeadline(source string, manual bool) (time.Time, wire.MemberRefreshReason) {
	at, reason := s.autoNext[source], s.autoReason[source]
	if manual {
		if keychainSignIn(source) && reason == "" {
			// A requested read honors the active credential operation, while
			// its quiet period is for automatic reads only.
			return time.Time{}, ""
		}
		if unifiedReader(source) && reason == wire.MemberRefreshBackoff {
			floor := s.autoLast[source].Add(30 * time.Second)
			if floor.Before(at) {
				return floor, wire.MemberRefreshFloor
			}
		}
	}
	return at, reason
}

func (s *RefreshScheduler) pacingDeadlineForPlan(source string, manual bool, plan quota.ScopeRefreshPlan) (time.Time, wire.MemberRefreshReason) {
	at, reason := s.pacingDeadline(source, manual)
	if plan.Early && reason == wire.MemberRefreshBackoff {
		// b15-audit1212-f05: the reader state ended this failure back-off (new sign-in or grant);
		// the plan already carries the five-minute floor, Retry-After and the attempt gate.
		return time.Time{}, ""
	}
	if manual && s.autoReason[source] == wire.MemberRefreshFloor &&
		plan.ManualAt != nil && plan.ManualAt.Before(plan.At) {
		floor := s.autoLast[source].Add(30 * time.Second)
		if floor.Before(at) {
			at = floor
		}
	}
	return at, reason
}

func (s *RefreshScheduler) run(job refreshJob) {
	keepPending := false
	attempted := false
	held := false
	hidden := false
	defer func() {
		if !keepPending {
			currentFence := stampOfFence(consent.Capture().Fence()) == job.stamp
			now := s.now()
			// One section owns the flag and the slot: between them a request would see the slot
			// taken, leave its flag and be lost when the slot is released.
			s.mu.Lock()
			s.cancelWait = nil
			if (held || hidden) && s.requested[job.key] {
				// A request arrived while this job was being held, or the subscription was shown
				// again while it was being dropped: it runs now instead.
				delete(s.requested, job.key)
				job.automatic, job.at = false, now
				s.scheduled[job.key] = job
				s.signal()
				s.mu.Unlock()
				return
			}
			delete(s.requested, job.key)
			// The worker is serial: a queued job for this key is a newer
			// replacement, admitted after a credential wait expired or was canceled. Its
			// pending guard belongs to it, not to the completing job.
			if _, replaced := s.scheduled[job.key]; !replaced {
				if !attempted && !held && !hidden && currentFence && s.paceStamp == job.stamp {
					s.autoNext[job.key] = now.Add(10 * time.Minute)
					s.autoReason[job.key] = wire.MemberRefreshBudget
				}
				delete(s.pending, job.key)
				delete(s.credentialWait, job.key)
			}
			s.mu.Unlock()
			if held {
				s.decisions.add(now, job.scope, refreshDeferred, refreshInFlight)
			} else if hidden {
				s.decisions.add(now, job.scope, refreshNotAttempted, refreshWithheld)
			} else if !attempted {
				s.decisions.add(now, job.scope, refreshNotAttempted, refreshUnavailable)
			}
		}
		if s.ctx.Err() == nil && s.config.Changed != nil {
			s.config.Changed()
		}
		s.wakeAutomatic()
		// An observation that found the reader lock taken tries again once this read lets it go.
		select {
		case s.observeWake <- struct{}{}:
		default:
		}
	}()
	if s.ctx.Err() != nil {
		return
	}
	admission, ticket := s.capture()
	if stampOfFence(admission.Fence()) != job.stamp {
		return
	}
	rawPaths := withTicket(s.config.Paths(admission), ticket)
	original, _ := rawPaths.ReaderAccessGrant("claude")
	credentialBound := original.Credential != nil
	paths := s.safePaths(rawPaths)
	if job.member != nil {
		view, err := s.config.Backend.Get(s.ctx)
		if err != nil || view.Stamp != job.stamp {
			return
		}
		var scope string
		paths, scope = resolveMemberRefresh(paths, view, *job.member, admission)
		if scope != job.scope {
			return
		}
	} else if excluded, revision := s.exclusions(); len(excluded) > 0 {
		// The list may have changed while the job waited. Without the rows it cannot be applied, so
		// nothing is read.
		view, err := s.config.Backend.Get(s.ctx)
		if err != nil || view.Stamp != job.stamp {
			return
		}
		narrowed, ok := withoutExcluded(paths, view, job.scope, excluded)
		if !ok {
			hidden = true
			return
		}
		paths, job.exclusions = narrowed, revision
	} else {
		job.exclusions = revision
	}
	var shown *shownAccount
	if job.member == nil {
		paths, shown = s.preferred(paths, job.scope)
	}
	plan, err := s.plan(paths, job.scope, s.now())
	if err != nil || !plan.Admitted || !plan.BudgetKnown || plan.PolicyPending {
		return
	}
	s.mu.Lock()
	if s.requested[job.key] {
		delete(s.requested, job.key)
		job.automatic = false
	}
	manual := !job.automatic
	at := plan.Deadline(manual)
	if unifiedReader(job.key) {
		until, _ := s.pacingDeadlineForPlan(job.key, manual, plan)
		if until.After(at) {
			at = until
		}
	}
	if at.After(s.now()) {
		job.at = at
		s.pending[job.key] = at
		s.scheduled[job.key] = job
		s.signal()
		s.mu.Unlock()
		keepPending = true
		return
	}
	s.mu.Unlock()
	// A read that began while the grant's question is open would find the provider's one operation
	// taken, fail, and count as the attempt that holds back the grant's own read (#3068).
	if keychainScope(job.scope) && s.config.CredentialHold != nil {
		active, until := s.config.CredentialHold(refreshSource(job.scope))
		s.mu.Lock()
		if s.requested[job.key] {
			delete(s.requested, job.key)
			job.automatic = false
		}
		s.mu.Unlock()
		if job.automatic && (active || until.After(s.now())) {
			if !until.After(s.now()) {
				until = s.now().Add(readerBusyRetry)
			}
			s.mu.Lock()
			if s.paceStamp == job.stamp {
				s.autoNext[job.key] = until
				delete(s.autoReason, job.key)
			}
			s.mu.Unlock()
			held = true
			return
		}
		manual = !job.automatic
		if active {
			job.at = s.now().Add(credentialHoldPoll)
			s.mu.Lock()
			s.pending[job.key] = job.at
			s.scheduled[job.key] = job
			s.signal()
			s.mu.Unlock()
			keepPending = true
			return
		}
	}
	if !credentialBound && s.needsCredential(paths, job.scope) {
		if s.config.CredentialRequest != nil {
			s.mu.Lock()
			if !s.admit(&job) {
				s.mu.Unlock()
				keepPending = true
				return
			}
			manual = !job.automatic
			s.credentialWait[job.key] = true
			s.waitStamp = job.stamp
			s.pending[job.key] = s.now().Add(wire.RequestTimeout)
			s.mu.Unlock()
			_, err := s.config.CredentialRequest(CredentialNeed{Provider: "claude", Scope: job.scope, manualRefresh: manual})
			keepPending = err == nil
		}
		return
	}
	// The last step before the provider: a signal after it finds the read already running.
	s.mu.Lock()
	if !s.admit(&job) {
		s.mu.Unlock()
		keepPending = true
		return
	}
	manual = !job.automatic
	settle := s.beginRead(paths.Cache, job.scope, job.stamp, manual)
	s.mu.Unlock()
	ctx, cancel := context.WithTimeout(s.ctx, 30*time.Second)
	defer cancel()
	if credentialBound && job.scope == consent.ScopeClaudeAccountUsageSavedLogin {
		s.trackCredentialWait(paths, job, cancel)
	}
	if manual {
		ctx = quota.WithManualRefresh(ctx)
	}
	// D692: who started this round, for the reader black box.
	switch {
	case job.member != nil:
		ctx = blackbox.WithTrigger(ctx, blackbox.TriggerDesktop)
	case !job.automatic:
		ctx = blackbox.WithTrigger(ctx, blackbox.TriggerManual)
	default:
		ctx = blackbox.WithTrigger(ctx, blackbox.TriggerAuto)
	}
	started := s.now()
	attempted = true
	if job.member == nil {
		ctx = s.withHiddenAccounts(ctx, paths)
	}
	err = s.config.Run(s.ObserveNetwork(ctx), paths, job.scope, started)
	outcome, reason := refreshNotAttempted, refreshUnavailable
	// Lost to another reader before reading anything: nothing failed, so try again soon.
	busy := errors.Is(err, consent.ErrReaderBusy) || errors.Is(err, consent.ErrBusy)
	if shown != nil && !busy {
		s.served(job.scope, *shown)
	}
	if busy {
		outcome, reason = refreshDeferred, refreshBudget
	} else if err != nil {
		outcome = refreshFailed
	} else if job.scope == consent.ScopeCodexLocalHistory {
		outcome, reason = refreshSucceeded, refreshCompleted
	} else {
		switch s.outcome(paths, job.scope, started) {
		case "succeeded":
			outcome, reason = refreshSucceeded, refreshCompleted
		case "failed":
			outcome = refreshFailed
		case "recovering":
			outcome = refreshRecovering
		}
	}
	if outcome == refreshRecovering {
		s.decisions.add(started, job.scope, refreshFailed, reason)
	} else {
		s.decisions.add(started, job.scope, outcome, reason)
	}
	settle(outcome, s.ctx.Err() != nil)
	wait, pacing := 5*time.Minute, wire.MemberRefreshFloor
	unlockEnds := false
	switch {
	case busy:
		wait, pacing = readerBusyRetry, wire.MemberRefreshBudget
	case err != nil || outcome == refreshFailed || outcome == refreshRecovering:
		wait, pacing = 10*time.Minute, wire.MemberRefreshBackoff
		if job.scope == consent.ScopeCodexRuntimeUsage {
			wait = quota.CodexFailureWait(paths.Cache)
		}
		// Keep the initial executable-discovery retry. For sustained failures,
		// spread requests over the next 5% without shortening any budget.
		if unifiedReader(job.key) {
			if planned, err := s.plan(s.safePaths(paths), job.scope, started); err == nil && planned.BudgetKnown && planned.Admitted {
				wait = max(wait, planned.At.Sub(started))
				if planned.KeychainTemporary {
					// The Keychain failed for the moment and no provider was asked: the reader state says
					// when the bounded retry is due, or that an unlock during this read made it due now.
					wait, unlockEnds = planned.At.Sub(started), true
				}
			}
			if wait >= time.Minute {
				wait += rand.N(min(wait/20, 30*time.Second) + time.Nanosecond)
			}
		}
	}
	if stampOfFence(consent.Capture().Fence()) == job.stamp {
		s.mu.Lock()
		if s.paceStamp == job.stamp {
			s.autoNext[job.key] = started.Add(wait)
			s.autoReason[job.key] = pacing
			s.autoLast[job.key] = started
			if unlockEnds {
				s.unlockEnds[job.key] = true
			} else {
				delete(s.unlockEnds, job.key)
			}
		}
		s.mu.Unlock()
	}
}

// readOutcome classifies a finished provider read for the failure count.
func (s *RefreshScheduler) readOutcome(paths quota.Paths, scope string, started time.Time, err error) refreshOutcome {
	switch {
	case errors.Is(err, consent.ErrReaderBusy) || errors.Is(err, consent.ErrBusy):
		return refreshDeferred
	case err != nil:
		return refreshFailed
	}
	switch s.outcome(paths, scope, started) {
	case "succeeded":
		return refreshSucceeded
	case "failed":
		return refreshFailed
	case "recovering":
		return refreshRecovering
	}
	return refreshNotAttempted
}

// The production broker asks the app from inside the reader, after it has taken
// the provider lock. Only the sign-in wait can be superseded by a new consent.
func (s *RefreshScheduler) trackCredentialWait(paths quota.Paths, job refreshJob, cancel context.CancelFunc) {
	grant, ok := paths.ReaderAccessGrant(job.key)
	if !ok || grant.Credential == nil {
		return
	}
	credential := grant.Credential
	grant.Credential = func(ctx context.Context) ([]byte, string) {
		s.mu.Lock()
		s.waitStamp, s.cancelWait = job.stamp, cancel
		s.mu.Unlock()
		value, status := credential(ctx)
		// A consent notification can close the operation before Retry arrives.
		// Keep the stale wait replaceable through cleanup and release the unsent
		// reservation as a cancellation, not a provider failure.
		if !consent.CurrentFence(fenceOf(job.stamp)) {
			cancel()
		} else {
			s.mu.Lock()
			s.cancelWait = nil
			s.mu.Unlock()
		}
		return value, status
	}
	paths.ReaderAccess.Grants[job.key] = grant
}

func (s *RefreshScheduler) needsCredential(paths quota.Paths, scope string) bool {
	if scope != consent.ScopeClaudeAccountUsageSavedLogin || os.Getenv("CLAUDE_CONFIG_DIR") != "" {
		return false
	}
	grant, ok := paths.ReaderAccessGrant("claude")
	if !ok || !grant.Keychain || len(grant.Profiles) != 1 {
		return false
	}
	home, _ := os.UserHomeDir()
	if grant.Profiles[0].Root != filepath.Join(home, ".claude") {
		return false
	}
	// #2891: the grant was captured with the plan. A permission withdrawn since then stops here,
	// before the file is touched at all (its presence is a fact about the login too).
	live := func() bool { return grant.StillValid == nil || grant.StillValid() }
	if !live() {
		return false
	}
	_, err := os.Stat(filepath.Join(grant.Profiles[0].Root, ".credentials.json"))
	if err == nil {
		// #2706: an expired file login needs the app's Keychain operation too. Without an app to
		// ask, the ordinary read runs and gives the refresh hint.
		return s.config.CredentialRequest != nil && quota.ClaudeFileLoginExpired(grant.Profiles[0].Root, s.now(), live)
	}
	return os.IsNotExist(err)
}

// AcceptCredential is the backend receiver's U3b callback. It holds no token
// after this call and never writes a credential. The real reader owns all
// request destinations and the shared provider budget/fence.
func (s *RefreshScheduler) AcceptCredential(ctx context.Context, stamp Stamp, need CredentialNeed, result wire.CredentialResult) error {
	defer func() {
		s.mu.Lock()
		if s.credentialWait[need.Provider] && s.waitStamp == stamp {
			delete(s.pending, need.Provider)
			delete(s.credentialWait, need.Provider)
		}
		s.mu.Unlock()
		if s.ctx.Err() == nil && s.config.Changed != nil {
			s.config.Changed()
		}
	}()
	if !validCredential(result) || need.Provider != "claude" || need.Scope != consent.ScopeClaudeAccountUsageSavedLogin || s.config.Run == nil {
		return ProtocolError{wire.CodeCredentialRejected}
	}
	admission, ticket := s.capture()
	if stampOfFence(admission.Fence()) != stamp || !admission.State().AllowsScope(need.Scope, admission.Mode()) || admission.KeychainStatus("claude") != "allowed" {
		return ProtocolError{wire.CodeCredentialRejected}
	}
	if s.config.Offline || s.config.ReadOnly {
		return nil
	}
	paths := s.paths(admission, ticket)
	now := s.now()
	plan, err := s.plan(paths, need.Scope, now)
	if err != nil || !plan.Admitted || !plan.BudgetKnown || plan.PolicyPending || plan.Deadline(need.manualRefresh).After(now) {
		return nil
	}
	grant, ok := paths.ReaderAccessGrant("claude")
	if !ok {
		return ProtocolError{wire.CodeCredentialRejected}
	}
	var payload []byte
	status := ""
	if result.Outcome == wire.OutcomeOK {
		expires := s.now().Add(30 * time.Second)
		if result.ExpiresAt != nil {
			expires = *result.ExpiresAt
		}
		payload, err = json.Marshal(map[string]any{"claudeAiOauth": map[string]any{"accessToken": *result.AccessToken, "expiresAt": expires.UnixMilli(), "scopes": []string{"user:profile"}}})
		if err != nil {
			return errors.New("credential_unavailable")
		}
	} else {
		switch result.Outcome {
		case wire.OutcomeCanceled:
			status = "canceled"
		case wire.OutcomeDenied:
			status = "denied"
		case wire.OutcomeNotFound:
			status = "not-found"
		case wire.OutcomeLoginExpired:
			status = "login_expired"
		case wire.OutcomeTemporarilyUnavailable:
			status = "temporarily-unavailable"
		case wire.OutcomeInteractionRequired:
			status = "confirmation-needed"
		default:
			status = "unavailable"
		}
	}
	grant.Credential = func(context.Context) ([]byte, string) { return payload, status }
	paths.ReaderAccess.Grants["claude"] = grant
	defer func() { payload, result.AccessToken = nil, nil }()
	run := func(ctx context.Context, started time.Time) error {
		return s.config.Run(ctx, paths, need.Scope, started)
	}
	if need.manualRefresh {
		return s.UserRead(quota.WithManualRefresh(ctx), paths, need.Scope, stamp, run)
	}
	s.mu.Lock()
	if s.automaticHold(need.Scope, s.now()).After(s.now()) {
		// A signal came while the app read the credential. The slot is released and the next pass
		// after the hold plans the read again.
		s.mu.Unlock()
		return nil
	}
	settle := s.beginRead(paths.Cache, need.Scope, stamp, false)
	s.mu.Unlock()
	return s.settled(ctx, paths, need.Scope, run, settle)
}
