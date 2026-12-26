// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/netproxy"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/readers"
	"github.com/modelplan/modelplan/cli/internal/readers/readertest"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

const scheduleScope = consent.ScopeKimiAccountUsageSavedLogin

// scheduleRig runs the real scheduler worker on a set clock. The provider's budget and the cache
// outlive an engine, as on disk, so a sleep is stop() and then start().
type scheduleRig struct {
	t       *testing.T
	backend *memoryBackend
	paths   func(consent.Admission) quota.Paths
	cache   string
	clock   *syntheticRefreshClock
	start   time.Time
	s       *RefreshScheduler

	mu      sync.Mutex
	ready   bool
	waiting chan struct{}
	next    time.Time
	last    string
	reads   []time.Duration
	manual  []bool
	changes int
	during  func()
	// planned is called once, in the plan of a job that has already left the queue.
	planned func()
	// due, when set, is the plan's automatic deadline, from the paths the scheduler handed it.
	due func(quota.Paths, time.Time) time.Time
	// result decides the read at this time since start; nil succeeds.
	result func(time.Duration) error
	// networkChanged is the scheduler's hook for a wake or a network report.
	networkChanged func()
	// hidden is the do-not-read list of the next engine's handshake.
	hidden []string
	// inspect sees the context of each read.
	inspect func(context.Context)
}

func newScheduleRig(t *testing.T) *scheduleRig {
	backend, paths, cache := refreshFixture(t, scheduleScope)
	if err := consent.Change(consent.Path(), func(state *consent.State) error {
		state.Scopes[scheduleScope] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	backend.view.Stamp = stampOfFence(consent.Capture().Fence())
	at := time.Date(2026, 12, 15, 8, 0, 0, 0, time.UTC)
	r := &scheduleRig{t: t, backend: backend, paths: paths, cache: cache, clock: &syntheticRefreshClock{now: at}, start: at, waiting: make(chan struct{}, 1)}
	t.Cleanup(r.stop)
	return r
}

// engine starts one with what the app saw before it, and waits for its first pass.
func (r *scheduleRig) engine(signals ...wire.SystemSignal) {
	r.t.Helper()
	r.boot(signals...)
	r.settle()
}
func (r *scheduleRig) boot(signals ...wire.SystemSignal) {
	r.t.Helper()
	r.s = NewRefreshScheduler(context.Background(), RefreshConfig{Backend: r.backend, Paths: r.paths, Now: r.clock.read, NetworkChanged: r.networkChanged,
		Plan: func(p quota.Paths, _ string, now time.Time) (quota.ScopeRefreshPlan, error) {
			r.s.mu.Lock()
			_, pending := r.s.pending["kimi"]
			_, queued := r.s.scheduled["kimi"]
			r.s.mu.Unlock()
			r.mu.Lock()
			planned := r.planned
			if pending && !queued {
				r.planned = nil
			}
			r.mu.Unlock()
			if planned != nil && pending && !queued {
				planned()
			}
			r.mu.Lock()
			defer r.mu.Unlock()
			next := r.next
			if r.due != nil {
				next = r.due(p, now)
			}
			return quota.ScopeRefreshPlan{At: laterOf(now, next), ManualAt: &now, Admitted: true, BudgetKnown: true}, nil
		},
		Run: func(ctx context.Context, _ quota.Paths, scope string, at time.Time) error {
			r.mu.Lock()
			defer r.mu.Unlock()
			if scope != scheduleScope {
				return nil
			}
			since := at.Sub(r.start)
			r.reads = append(r.reads, since)
			if r.inspect != nil {
				r.inspect(ctx)
			}
			r.next, r.last = at.Add(5*time.Minute), "succeeded"
			if r.during != nil {
				r.during()
			}
			if r.result != nil {
				if err := r.result(since); err != nil {
					r.next, r.last = at.Add(10*time.Minute), "failed"
					return err
				}
			}
			return nil
		},
		Outcome: func(quota.Paths, string, time.Time) string { r.mu.Lock(); defer r.mu.Unlock(); return r.last },
		Changed: func() { r.mu.Lock(); r.changes++; r.mu.Unlock() },
		parked: func(idle bool) {
			r.mu.Lock()
			defer r.mu.Unlock()
			if idle && r.ready {
				r.ready = false
				r.waiting <- struct{}{}
			}
		},
	})
	for _, signal := range signals {
		r.s.Signal(signal)
	}
	if r.hidden != nil {
		r.s.Exclude(wire.ReadExclusions{Members: r.hidden})
	}
	r.s.StartAutomatic()
	signalAutomatic(r.s)
}
func (r *scheduleRig) stop() {
	if r.s != nil {
		r.s.Close()
		r.s = nil
	}
}

// settle returns once the worker has taken every signal, finished every read and parked again.
func (r *scheduleRig) settle() {
	r.t.Helper()
	r.mu.Lock()
	r.ready = true
	r.mu.Unlock()
	r.s.signal() // a worker that parked before ready was set parks once more
	select {
	case <-r.waiting:
	case <-time.After(20 * time.Second):
		r.t.Fatal("the scheduler did not settle")
	}
}
func (r *scheduleRig) at(since time.Duration) {
	r.t.Helper()
	r.clock.set(r.start.Add(since))
	signalAutomatic(r.s)
	r.settle()
}
func (r *scheduleRig) signal(kind wire.SystemSignalKind) {
	r.t.Helper()
	r.s.Signal(wire.SystemSignal{Kind: kind})
	r.settle()
}
func (r *scheduleRig) retry() {
	r.t.Helper()
	if _, _, err := r.s.Request(context.Background(), wire.RefreshRequestParams{Scopes: []string{scheduleScope}}); err != nil {
		r.t.Fatal(err)
	}
	r.settle()
}
func (r *scheduleRig) want(reads ...time.Duration) {
	r.t.Helper()
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.reads) != len(reads) {
		r.t.Fatalf("reads at %v, want %v", r.reads, reads)
	}
	for i := range reads {
		if r.reads[i] != reads[i] {
			r.t.Fatalf("reads at %v, want %v", r.reads, reads)
		}
	}
}

// shown is the row the app gets while the provider's cache holds a kept reading and code.
func (r *scheduleRig) shown(code string, age time.Duration) rows.Row {
	r.t.Helper()
	now := r.clock.read()
	observed, remaining, reset := now.Add(-age), 40.0, now.Add(5*time.Hour)
	fresh := observed.Add(time.Hour)
	in := rows.Input{Now: now, ConsentGeneration: 1,
		Catalogue: []rows.CatalogueEntry{{ToolID: "kimi", Detected: true, ReaderExists: true}},
		Consents:  []rows.ConsentRecord{{ToolID: "kimi", State: rows.ConsentAllowed, Generation: 1}},
		Accounts: []rows.AccountInput{{ToolID: "kimi", ProfileKey: "p", Route: rows.RouteSavedLoginAPI,
			Windows: []rows.WindowInput{{Kind: "weekly", RemainingPercent: &remaining, ResetsAt: &reset, ObservedAt: &observed}}}},
		Profiles: []rows.ProfileState{{ToolID: "kimi", ProfileKey: "p", LatestAttempt: rows.AttemptResultFailed, AttemptedAt: &now,
			ObservedAt: &observed, FreshUntil: &fresh, WithinFreshness: now.Before(fresh), LastFailure: &rows.FailureInput{Code: code, At: &now}}},
	}
	r.s.WithholdFirstFailures(&in, r.cache)
	for _, row := range rows.Build(in).Rows {
		if row.ID == "kimi" {
			return row
		}
	}
	r.t.Fatal("no row")
	return rows.Row{}
}
func failureShown(row rows.Row) bool {
	return row.State == rows.StateFailed || len(row.Accounts) == 1 && row.Accounts[0].LastFailure != nil
}
func wakeAgo(ago time.Duration) wire.SystemSignal {
	return wire.SystemSignal{Kind: wire.SignalWake, AgoMs: ago.Milliseconds()}
}
func laterOf(a, b time.Time) time.Time {
	if b.After(a) {
		return b
	}
	return a
}

var errSynthetic = errors.New("synthetic failure")

func TestWakeAndNetworkReturnTogetherReadOnceAfterTheQuietTime(t *testing.T) {
	r := newScheduleRig(t)
	r.engine(wakeAgo(2*time.Second), wire.SystemSignal{Kind: wire.SignalNetworkLost, AgoMs: 2000})
	r.want()
	r.at(7 * time.Second)
	r.signal(wire.SignalNetworkReturned)
	r.want()
	r.at(8 * time.Second) // the wake was 2 s before this engine
	r.want(8 * time.Second)
	woke := false
	for _, d := range r.s.Decisions() {
		woke = woke || string(d.Scope) == scheduleScope && d.Reason == wire.DecisionWake
	}
	if !woke {
		t.Fatalf("decisions: %+v", r.s.Decisions())
	}
	r.signal(wire.SignalNetworkReturned)
	r.at(20 * time.Second)
	r.want(8 * time.Second)
}

// A system proxy that changes while an automatic read is held back (the VPN that comes up with the
// network) must be the proxy of the read when it starts: neither the cached one nor a second read.
func TestAProxyChangeInAHoldIsUsedByTheHeldReadOnce(t *testing.T) {
	const off = "<dictionary> {\n  HTTPSEnable : 0\n}\n"
	const on = "<dictionary> {\n  HTTPSEnable : 1\n  HTTPSPort : 7891\n  HTTPSProxy : proxy.example.com\n}\n"
	text, systemReads := off, 0
	resolver := &netproxy.Resolver{Getenv: func(string) string { return "" }, Now: func() time.Time { return time.Unix(1000, 0) },
		ReadSystem: func() string { systemReads++; return text }}
	proxyNow := func() string {
		req, _ := http.NewRequest(http.MethodGet, "https://api.example.com/", nil)
		u, err := resolver.Proxy(req)
		if err != nil || u == nil {
			return ""
		}
		return u.Host
	}
	if proxyNow() != "" {
		t.Fatal("fixture should start without a proxy")
	}
	r := newScheduleRig(t)
	r.networkChanged = resolver.Refresh
	var used []string
	r.during = func() { used = append(used, proxyNow()) }
	r.engine(wakeAgo(2 * time.Second))
	r.want()
	text = on // the system proxy changes inside the hold; the resolver still holds the old settings
	r.at(5 * time.Second)
	r.want()
	r.signal(wire.SignalNetworkReturned)
	r.want() // still held: the signal neither cancels nor releases the read
	r.at(8 * time.Second)
	r.want(8 * time.Second) // one read, at the end of the quiet time
	if len(used) != 1 || used[0] != "proxy.example.com:7891" {
		t.Fatalf("proxy used by the held read: %v", used)
	}
	r.at(20 * time.Second)
	r.want(8 * time.Second)
}

// The cache is dropped before the signal releases the hold: a read the signal frees must not be
// able to start while the old proxy is still cached.
func TestTheProxyIsDroppedBeforeTheNetworkReturnReleasesTheHeldRead(t *testing.T) {
	const off = "<dictionary> {\n  HTTPSEnable : 0\n}\n"
	const on = "<dictionary> {\n  HTTPSEnable : 1\n  HTTPSPort : 7891\n  HTTPSProxy : proxy.example.com\n}\n"
	var textMu sync.Mutex
	text := off
	resolver := &netproxy.Resolver{Getenv: func(string) string { return "" }, Now: func() time.Time { return time.Unix(1000, 0) },
		ReadSystem: func() string { textMu.Lock(); defer textMu.Unlock(); return text }}
	proxyNow := func() string {
		req, _ := http.NewRequest(http.MethodGet, "https://api.example.com/", nil)
		u, err := resolver.Proxy(req)
		if err != nil || u == nil {
			return ""
		}
		return u.Host
	}
	proxyNow() // the old settings are cached
	entered, release := make(chan struct{}), make(chan struct{})
	var pause atomic.Bool
	r := newScheduleRig(t)
	r.networkChanged = func() {
		if pause.Load() {
			close(entered)
			<-release // the invalidation is paused at the network return
		}
		resolver.Refresh()
	}
	var used []string
	r.during = func() { used = append(used, proxyNow()) }
	r.engine(wire.SystemSignal{Kind: wire.SignalNetworkLost, AgoMs: 2000})
	r.at(5 * time.Second)
	r.want() // held for the lost network
	textMu.Lock()
	text = on
	textMu.Unlock()
	pause.Store(true)
	done := make(chan struct{})
	go func() { r.s.Signal(wire.SystemSignal{Kind: wire.SignalNetworkReturned}); close(done) }()
	<-entered
	r.settle()
	r.want() // the hold is not released before the cache is dropped
	close(release)
	<-done
	r.settle()
	r.want(5 * time.Second)
	if len(used) != 1 || used[0] != "proxy.example.com:7891" {
		t.Fatalf("proxy used by the held read: %v", used)
	}
}

// A signal that installs a hold installs it before the proxy lookup: a read that falls due while
// the lookup waits (scutil can take 2 s) stays held. CR-1871-proxy-2.
func TestAHoldIsInstalledBeforeTheProxyLookupOfAWakeOrALoss(t *testing.T) {
	for _, c := range []struct {
		name string
		kind wire.SystemSignalKind
	}{{"wake", wire.SignalWake}, {"loss", wire.SignalNetworkLost}} {
		t.Run(c.name, func(t *testing.T) {
			entered, release := make(chan struct{}), make(chan struct{})
			var pause atomic.Bool
			r := newScheduleRig(t)
			r.networkChanged = func() {
				if pause.Load() {
					close(entered)
					<-release // the system lookup waits
				}
			}
			r.engine()
			r.want(0)
			r.clock.set(r.start.Add(5 * time.Minute)) // the next read is due
			pause.Store(true)
			done := make(chan struct{})
			go func() { r.s.Signal(wire.SystemSignal{Kind: c.kind}); close(done) }()
			<-entered
			r.settle() // the worker runs while the lookup waits
			r.want(0)
			close(release)
			<-done
			pause.Store(false)
			r.settle()
			r.want(0)
			if c.kind == wire.SignalNetworkLost {
				r.signal(wire.SignalNetworkReturned)
			} else {
				r.at(5*time.Minute + 10*time.Second)
			}
			r.want(0, laterOfDuration(r))
		})
	}
}

func laterOfDuration(r *scheduleRig) time.Duration {
	return r.clock.read().Sub(r.start)
}

func TestALateUnlockHasNoQuietTimeLeft(t *testing.T) {
	r := newScheduleRig(t)
	r.engine(wakeAgo(time.Minute))
	r.want(0)
}

func TestUserRetryInTheQuietTimeReadsAtOnceAndOnlyOnce(t *testing.T) {
	r := newScheduleRig(t)
	r.result = func(time.Duration) error { return errSynthetic }
	r.engine(wakeAgo(0))
	r.at(3 * time.Second)
	if !r.s.HoldUpdates() {
		t.Fatal("updates must wait in the quiet time")
	}
	r.retry()
	r.want(3 * time.Second)
	if r.s.HoldUpdates() {
		t.Fatal("what the user asked for must be shown at once")
	}
	if !failureShown(r.shown("network", time.Minute)) {
		t.Fatal("the user's own retry failed and nothing was said")
	}
	r.at(10 * time.Second)
	r.at(time.Minute)
	r.want(3 * time.Second)
}

// An automatic job that was waiting for its deadline when the quiet time began comes due in it. The
// user's read takes its place, for both kinds of request.
func TestUserRetryReplacesAnAutomaticJobHeldInTheQuietTime(t *testing.T) {
	r := newScheduleRig(t)
	r.engine()
	r.want(0)
	r.mu.Lock()
	r.next = r.start.Add(6 * time.Minute)
	r.mu.Unlock()
	r.s.mu.Lock()
	r.s.scheduled["kimi"] = refreshJob{scope: scheduleScope, key: "kimi", stamp: r.backend.view.Stamp, at: r.start.Add(6 * time.Minute), automatic: true}
	r.s.pending["kimi"] = r.start.Add(6 * time.Minute)
	r.s.mu.Unlock()
	r.clock.set(r.start.Add(355 * time.Second))
	r.signal(wire.SignalWake)
	r.at(361 * time.Second)
	r.want(0)
	r.s.mu.Lock()
	held := r.s.heldAutomatic(scheduleScope, "kimi", r.clock.read())
	r.s.mu.Unlock()
	if !held {
		t.Fatal("the due automatic job is not held")
	}
	result, _, err := r.s.Request(context.Background(), wire.RefreshRequestParams{Scopes: []string{scheduleScope}})
	if err != nil || len(result) != 1 || result[0].DisabledReason != nil {
		t.Fatalf("the user's read was refused: %+v %v", result, err)
	}
	r.settle()
	r.want(0, 361*time.Second)
	r.at(370 * time.Second)
	r.want(0, 361*time.Second)
}

// A signal that arrives while a job is between the queue and the provider still holds it (an
// automatic one), and no read is lost or added.
func TestASignalAfterTheJobLeftTheQueueStillHoldsIt(t *testing.T) {
	overtake := func(r *scheduleRig, kind wire.SystemSignalKind) {
		r.planned = func() { r.s.Signal(wire.SystemSignal{Kind: kind}) }
	}
	met := func(r *scheduleRig) {
		r.t.Helper()
		r.mu.Lock()
		defer r.mu.Unlock()
		if r.planned != nil {
			r.t.Fatal("no job was planned after it left the queue")
		}
	}
	t.Run("wake", func(t *testing.T) {
		r := newScheduleRig(t)
		overtake(r, wire.SignalWake)
		r.engine()
		met(r)
		r.want()
		if _, err := os.Stat(failureRecordPath(r.cache, "kimi")); !os.IsNotExist(err) {
			t.Fatalf("a read that did not start left a record: %v", err)
		}
		r.at(9 * time.Second)
		r.want()
		r.at(10 * time.Second)
		r.want(10 * time.Second)
		r.at(20 * time.Second)
		r.want(10 * time.Second)
	})
	t.Run("network", func(t *testing.T) {
		r := newScheduleRig(t)
		overtake(r, wire.SignalNetworkLost)
		r.engine()
		met(r)
		r.at(5 * time.Second)
		r.want()
		r.signal(wire.SignalNetworkReturned)
		r.want(5 * time.Second)
	})
	t.Run("network that never returns", func(t *testing.T) {
		r := newScheduleRig(t)
		overtake(r, wire.SignalNetworkLost)
		r.engine()
		met(r)
		r.at(599 * time.Second)
		r.want()
		r.at(600 * time.Second)
		r.want(600 * time.Second)
	})
	t.Run("the user asks for the held read", func(t *testing.T) {
		r := newScheduleRig(t)
		overtake(r, wire.SignalWake)
		r.engine()
		r.at(3 * time.Second)
		r.want()
		r.retry()
		r.want(3 * time.Second)
		r.at(10 * time.Second)
		r.want(3 * time.Second)
	})
	t.Run("the user's own read passes", func(t *testing.T) {
		r := newScheduleRig(t)
		r.engine()
		r.want(0)
		r.at(time.Minute)
		r.mu.Lock()
		overtake(r, wire.SignalWake)
		r.mu.Unlock()
		r.retry()
		met(r)
		r.want(0, time.Minute)
	})
}

// The app's answer to an automatic credential request can come after a wake. The token is dropped
// unused; one the user asked for is read with.
func TestACredentialThatArrivesInAHoldIsNotReadWith(t *testing.T) {
	const scope = consent.ScopeClaudeAccountUsageSavedLogin
	for _, manual := range []bool{false, true} {
		backend, paths, _ := claudeGrantFixture(t)
		reads := 0
		s := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths,
			Plan: func(_ quota.Paths, _ string, at time.Time) (quota.ScopeRefreshPlan, error) {
				return quota.ScopeRefreshPlan{Admitted: true, BudgetKnown: true, At: at}, nil
			},
			Run:     func(context.Context, quota.Paths, string, time.Time) error { reads++; return nil },
			Outcome: func(quota.Paths, string, time.Time) string { return "succeeded" }})
		defer s.Close()
		s.Signal(wakeAgo(0))
		token := "synthetic-grant"
		err := s.AcceptCredential(context.Background(), backend.view.Stamp, CredentialNeed{Provider: "claude", Scope: scope, manualRefresh: manual},
			wire.CredentialResult{OperationID: "op", Outcome: wire.OutcomeOK, AccessToken: &token})
		if err != nil || (reads == 1) != manual || s.HoldUpdates() == manual {
			t.Fatalf("manual=%v: %d reads, updates held %v, %v", manual, reads, s.HoldUpdates(), err)
		}
	}
}

func claudeGrantFixture(t *testing.T) (*memoryBackend, func(consent.Admission) quota.Paths, string) {
	backend, paths, cache := refreshFixture(t, consent.ScopeClaudeAccountUsageSavedLogin)
	if err := os.Mkdir(filepath.Join(os.Getenv("HOME"), ".claude"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := consent.Change(consent.Path(), func(state *consent.State) error {
		for _, scope := range []string{consent.ScopeClaudeAccountUsageSavedLogin, consent.ScopeZaiAccountUsageSavedLogin} {
			state.Scopes[scope] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion, Keychain: "allowed"}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	backend.view.Stamp = stampOfFence(consent.Capture().Fence())
	return backend, paths, cache
}

// The read right after a Keychain grant is the user's: through the production broker and reader it
// settles the failure count and ends the withholding of updates.
func TestTheReadAfterAKeychainGrantCountsAsTheUsers(t *testing.T) {
	const scope = consent.ScopeClaudeAccountUsageSavedLogin
	for _, succeeds := range []bool{false, true} {
		t.Run(map[bool]string{false: "fails", true: "succeeds"}[succeeds], func(t *testing.T) {
			backend, paths, cache := claudeGrantFixture(t)
			now := time.Now().UTC()
			clock := &syntheticRefreshClock{now: now}
			requests := 0
			transport := http.DefaultTransport
			t.Cleanup(func() { http.DefaultTransport = transport })
			http.DefaultTransport = credentialTestTransport{func(req *http.Request) (*http.Response, error) {
				requests++
				reply := func(status int, body string) (*http.Response, error) {
					return &http.Response{StatusCode: status, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(body))}, nil
				}
				switch {
				case !succeeds:
					return reply(http.StatusServiceUnavailable, "{}")
				case req.URL.Path == "/api/oauth/profile":
					return reply(http.StatusOK, `{"account":{"uuid":"grant-account"},"organization":{"uuid":"grant-org"}}`)
				}
				return reply(http.StatusOK, fmt.Sprintf(`{"five_hour":{"utilization":25},"seven_day":{"utilization":40,"resets_at":%q}}`, now.Add(6*time.Hour).Format(time.RFC3339)))
			}}
			s := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths, Now: clock.read, Run: quota.ExecuteScopeRefresh})
			defer s.Close()
			broker := &CredentialBroker{PathsFor: paths, UserRead: s.UserRead}
			automaticFailure := func() {
				s.mu.Lock()
				settle := s.beginRead(cache, scope, backend.view.Stamp, false)
				s.mu.Unlock()
				settle(refreshFailed, false)
			}
			withheld := func() bool {
				observed := now.Add(-time.Minute)
				remaining := 40.0
				in := rows.Input{Now: now, Profiles: []rows.ProfileState{{ToolID: "claude", LatestAttempt: rows.AttemptResultFailed,
					AttemptedAt: &now, ObservedAt: &observed, LastFailure: &rows.FailureInput{Code: "http_5xx", At: &now}}},
					Accounts: []rows.AccountInput{{ToolID: "claude", Windows: []rows.WindowInput{{Kind: "weekly", RemainingPercent: &remaining, ObservedAt: &observed}}}}}
				s.WithholdFirstFailures(&in, cache)
				return in.Profiles[0].LastFailure == nil
			}
			automaticFailure()
			s.Signal(wakeAgo(0))
			if !withheld() || !s.HoldUpdates() {
				t.Fatal("the fixture has no withheld failure in a quiet time")
			}
			token, expires := "synthetic-grant", time.Now().Add(time.Hour)
			_ = broker.AcceptCredential(context.Background(), backend.view.Stamp, CredentialNeed{Provider: "claude", Scope: scope, Interactive: true},
				wire.CredentialResult{OperationID: "op", Outcome: wire.OutcomeOK, AccessToken: &token, ExpiresAt: &expires})
			if requests == 0 {
				t.Fatal("the grant's read did not reach the provider")
			}
			if s.HoldUpdates() {
				t.Fatal("what the user asked for must be shown at once")
			}
			if !succeeds {
				if withheld() {
					t.Fatal("the user's own read failed and nothing was said")
				}
				return
			}
			automaticFailure()
			if !withheld() {
				t.Fatal("the success did not start the count again")
			}
		})
	}
}

// ZCode's grant goes through the same entry.
func TestTheZCodeGrantReadUsesTheSameEntry(t *testing.T) {
	backend, paths, _ := claudeGrantFixture(t)
	entered := ""
	broker := &CredentialBroker{PathsFor: paths, UserRead: func(_ context.Context, _ quota.Paths, scope string, stamp Stamp, _ func(context.Context, time.Time) error) error {
		if stamp == backend.view.Stamp {
			entered = scope
		}
		return nil
	}}
	value := "synthetic-zcode"
	if err := broker.AcceptCredential(context.Background(), backend.view.Stamp, CredentialNeed{Provider: "zai", Scope: consent.ScopeZaiAccountUsageSavedLogin, Interactive: true},
		wire.CredentialResult{OperationID: "op", Outcome: wire.OutcomeOK, AccessToken: &value}); err != nil || entered != consent.ScopeZaiAccountUsageSavedLogin {
		t.Fatalf("entered %q: %v", entered, err)
	}
}

// A user's failure that settles while an automatic read waits for the reader lock stays shown.
func TestAnAutomaticFailureDoesNotHideTheUsers(t *testing.T) {
	r := newScheduleRig(t)
	r.result = func(time.Duration) error { return errSynthetic }
	r.during = func() {
		r.mu.Unlock()
		defer r.mu.Lock()
		_ = r.s.UserRead(context.Background(), quota.Paths{Cache: r.cache}, scheduleScope, r.backend.view.Stamp, func(context.Context, time.Time) error { return errSynthetic })
	}
	r.engine()
	r.want(0)
	if !failureShown(r.shown("network", time.Minute)) {
		t.Fatal("the user's failure was withheld")
	}
}

func TestOneAutomaticFailureThenSuccessIsNeverShown(t *testing.T) {
	r := newScheduleRig(t)
	r.result = func(at time.Duration) error {
		if at == 0 {
			return errSynthetic
		}
		return nil
	}
	// The reader publishes its failure before Run returns, so a view may be built in between.
	r.during = func() {
		r.mu.Unlock()
		defer r.mu.Lock()
		if failureShown(r.shown("network", time.Minute)) {
			t.Error("shown while the read was still finishing")
		}
	}
	r.engine()
	row := r.shown("network", time.Minute)
	if failureShown(row) || row.State != rows.StateFresh {
		t.Fatalf("first automatic failure: %s %+v", row.State, row.Accounts)
	}
	// The kept reading ages as usual: withholding the cause does not make it current.
	if row := r.shown("network", 2*time.Hour); failureShown(row) || row.State != rows.StateStale {
		t.Fatalf("old reading: %s", row.State)
	}
	r.at(10 * time.Minute)
	r.want(0, 10*time.Minute)
	r.result = func(time.Duration) error { return errSynthetic }
	r.at(15 * time.Minute)
	r.want(0, 10*time.Minute, 15*time.Minute)
	if failureShown(r.shown("network", time.Minute)) {
		t.Fatal("a success in between starts the count again")
	}
}

func TestFailureSleepFailureIsTwoInARow(t *testing.T) {
	r := newScheduleRig(t)
	r.result = func(time.Duration) error { return errSynthetic }
	r.engine()
	if failureShown(r.shown("timeout", time.Minute)) {
		t.Fatal("shown after one failure")
	}
	r.stop()
	r.clock.set(r.start.Add(8 * time.Hour))
	r.engine(wakeAgo(0))
	if failureShown(r.shown("timeout", 8*time.Hour)) {
		t.Fatal("the failure from before the sleep came up after the wake")
	}
	r.at(8*time.Hour + 10*time.Second)
	r.want(0, 8*time.Hour+10*time.Second)
	if !failureShown(r.shown("timeout", 8*time.Hour)) {
		t.Fatal("two failures in a row are hidden")
	}
}

func TestAReadCutOffBySleepIsNotAFailure(t *testing.T) {
	r := newScheduleRig(t)
	r.result = func(at time.Duration) error { return errSynthetic }
	r.during = func() { r.s.cancel() }
	r.boot()
	<-r.s.done
	r.stop()
	r.during = nil
	r.want(0)
	r.clock.set(r.start.Add(time.Hour))
	r.engine(wakeAgo(0))
	if failureShown(r.shown("closed", time.Minute)) {
		t.Fatal("an interrupted read was shown as a failure")
	}
	r.at(time.Hour + 10*time.Second)
	if failureShown(r.shown("network", time.Minute)) {
		t.Fatal("the interrupted read was counted")
	}
}

func TestAFailureTheUserIsWaitingForIsShown(t *testing.T) {
	r := newScheduleRig(t)
	r.result = func(time.Duration) error { return errSynthetic }
	r.during = func() { // the user asks while the automatic read runs
		r.mu.Unlock()
		defer r.mu.Lock()
		if _, _, err := r.s.Request(context.Background(), wire.RefreshRequestParams{Scopes: []string{scheduleScope}}); err != nil {
			t.Error(err)
		}
	}
	r.engine()
	r.want(0)
	if !failureShown(r.shown("network", time.Minute)) {
		t.Fatal("the user asked and the failure was withheld")
	}
}

func TestPermissionAndSignInFailuresShowAtOnce(t *testing.T) {
	r := newScheduleRig(t)
	r.result = func(time.Duration) error { return errSynthetic }
	r.engine()
	for _, code := range []string{"http_401", "http_403", "not_signed_in", "login_expired", "expired", "keychain_denied", "no_key"} {
		if !failureShown(r.shown(code, time.Minute)) {
			t.Errorf("%s was withheld", code)
		}
	}
	for _, code := range []string{"network", "timeout", "http_5xx", "http_429", "rpc_error", "closed"} {
		if failureShown(r.shown(code, time.Minute)) {
			t.Errorf("%s was shown after one automatic failure", code)
		}
	}
	// D202: with no reading to show, the cause is shown.
	now := r.clock.read()
	in := rows.Input{Now: now, Profiles: []rows.ProfileState{{ToolID: "kimi", LatestAttempt: rows.AttemptResultFailed, LastFailure: &rows.FailureInput{Code: "network", At: &now}}}}
	r.s.WithholdFirstFailures(&in, r.cache)
	if in.Profiles[0].LastFailure == nil {
		t.Fatal("the cause of a tool without a reading was withheld")
	}
}

func TestPermissionWithdrawnDuringAReadLeavesNoRecord(t *testing.T) {
	r := newScheduleRig(t)
	r.result = func(time.Duration) error { return errSynthetic }
	r.during = func() {
		if err := consent.Change(consent.Path(), func(state *consent.State) error {
			state.Scopes[scheduleScope] = consent.Record{Allowed: false, ConsentTextVersion: consent.TextVersion}
			return nil
		}); err != nil {
			t.Error(err)
		}
	}
	r.engine()
	if _, err := os.Stat(failureRecordPath(r.cache, "kimi")); !os.IsNotExist(err) {
		t.Fatalf("record after withdrawal: %v", err)
	}
	r.during = nil
	r.at(time.Hour)
	r.want(0)
}

func TestWithdrawalRemovesTheFailureRecord(t *testing.T) {
	r := newScheduleRig(t)
	r.result = func(time.Duration) error { return errSynthetic }
	r.engine()
	if _, err := os.Stat(failureRecordPath(r.cache, "kimi")); err != nil {
		t.Fatal(err)
	}
	if err := consent.Change(consent.Path(), func(state *consent.State) error {
		return consent.Set(state, "kimi", false, "", "", time.Now())
	}); err != nil {
		t.Fatal(err)
	}
	r.at(time.Minute)
	if _, err := os.Stat(failureRecordPath(r.cache, "kimi")); !os.IsNotExist(err) {
		t.Fatalf("record after withdrawal: %v", err)
	}
}

// macrevb-1871-5: Deny and Forget through the CLI's shared cleanup while the engine is stopped erase
// the record, and a fresh grant before the next engine starts a fresh streak.
func TestWithdrawalWithTheEngineStoppedErasesTheRecordAndTheNextGrantStartsFresh(t *testing.T) {
	for _, forget := range []bool{false, true} {
		t.Run(map[bool]string{false: "deny", true: "forget"}[forget], func(t *testing.T) {
			r := newScheduleRig(t)
			r.result = func(time.Duration) error { return errSynthetic }
			r.engine()
			if _, err := os.Stat(failureRecordPath(r.cache, "kimi")); err != nil {
				t.Fatal(err)
			}
			r.stop() // the engine ends; the user withdraws through the CLI
			if err := quota.EraseScopeGuarded(quota.Paths{Cache: r.cache}, scheduleScope, forget, nil); err != nil {
				t.Fatal(err)
			}
			if _, err := os.Stat(failureRecordPath(r.cache, "kimi")); !os.IsNotExist(err) {
				t.Fatalf("the cleanup reported success with the record on disk: %v", err)
			}
			// A fresh grant before the engine starts: its first automatic failure is a first one.
			r.engine()
			r.at(11 * time.Minute)
			if failureShown(r.shown("network", time.Minute)) {
				t.Fatal("the new grant inherited the old streak")
			}
		})
	}
}

func TestWithdrawalWithTheEngineRunningStartsAFreshStreak(t *testing.T) {
	for _, action := range []string{"deny", "forget"} {
		t.Run(action, func(t *testing.T) {
			r := newScheduleRig(t)
			r.result = func(time.Duration) error { return errSynthetic }
			r.engine()
			path := failureRecordPath(r.cache, "kimi")
			wantRecord := func(want failureRecord) {
				t.Helper()
				b, err := os.ReadFile(path)
				if err != nil {
					t.Fatal(err)
				}
				var got failureRecord
				if err := json.Unmarshal(b, &got); err != nil {
					t.Fatal(err)
				}
				if got != want {
					t.Fatalf("persisted failure record = %+v, want %+v", got, want)
				}
			}
			first := failureRecord{Streak: 1, Withheld: true}
			wantRecord(first)
			r.s.mu.Lock()
			settleOldRead := r.s.beginRead(r.cache, scheduleScope, stampOfFence(consent.Capture().Fence()), false)
			r.s.mu.Unlock()

			// Withdraw and regrant through the same consent transaction and cleanup the CLI uses,
			// without advancing the scheduler to another automatic pass.
			apply := func(grant consent.Grant) {
				t.Helper()
				fence := consent.Capture().Fence()
				grant.ExpectStoreEpoch, grant.ExpectGeneration = fence.StoreEpoch, fence.Generation
				grant.ConsentTextVersion = consent.TextVersion
				receipt, err := consent.ApplyGrant(consent.Path(), grant, consent.GrantHooks{
					Admit: func(consent.ScopeDefinition) (consent.Record, error) { return consent.Record{}, nil },
					Cleanup: func(scope string, forget bool) error {
						return quota.EraseScopeGuarded(quota.Paths{Cache: r.cache}, scope, forget, nil)
					},
				})
				if err != nil || !receipt.Committed || len(receipt.CleanupPending) != 0 {
					t.Fatalf("%s: receipt %+v, error %v", grant.RequestID, receipt, err)
				}
			}
			withdraw := consent.Grant{RequestID: action}
			if action == "forget" {
				withdraw.Forget = []string{scheduleScope}
			} else {
				withdraw.Deny = []string{scheduleScope}
			}
			apply(withdraw)
			apply(consent.Grant{RequestID: "regrant", Allow: []string{scheduleScope}})
			r.backend.mu.Lock()
			r.backend.view.Stamp = stampOfFence(consent.Capture().Fence())
			r.backend.mu.Unlock()
			if _, err := os.Stat(path); !os.IsNotExist(err) {
				t.Fatalf("record after regrant and before the next read: %v", err)
			}
			if !failureShown(r.shown("network", time.Minute)) {
				t.Error("the old failure record still withholds a row after regrant")
			}

			r.at(11 * time.Minute)
			r.want(0, 11*time.Minute)
			wantRecord(first)
			settleOldRead(refreshFailed, false)
			wantRecord(first)
			if failureShown(r.shown("network", time.Minute)) {
				t.Fatal("the first failure under the new grant is visible")
			}
		})
	}
}

// Issue 1897, through the scheduler and the row builder: with nothing to show, the first automatic
// failure is the row's cause; a kept value stays in its place with its own time.
func TestTheFirstFailureIsShownUnlessTheRowHasAValue(t *testing.T) {
	r := newScheduleRig(t)
	r.result = func(time.Duration) error { return errSynthetic }
	r.engine()
	now := r.clock.read()
	observed, ahead, past := now.Add(-time.Minute), now.Add(time.Hour), now.Add(-time.Second)
	remaining := 40.0
	window := func(percent *float64, resets time.Time) []rows.WindowInput {
		return []rows.WindowInput{{Kind: "weekly", RemainingPercent: percent, ResetsAt: &resets, ObservedAt: &observed}}
	}
	for name, test := range map[string]struct {
		account rows.AccountInput
		kept    bool
	}{
		"no window and no credits":  {rows.AccountInput{}, false},
		"window without percentage": {rows.AccountInput{Windows: window(nil, ahead)}, false},
		"window past its reset":     {rows.AccountInput{Windows: window(&remaining, past)}, false},
		"balance past its ceiling":  {rows.AccountInput{Credits: &rows.CreditsInput{Balance: &remaining, Unit: "credits", ObservedAt: &observed, KeepUntil: &past}}, false},
		"window":                    {rows.AccountInput{Windows: window(&remaining, ahead)}, true},
		"balance":                   {rows.AccountInput{Credits: &rows.CreditsInput{Balance: &remaining, Unit: "credits", ObservedAt: &observed}}, true},
	} {
		account := test.account
		account.ToolID, account.ProfileKey, account.Route = "kimi", "p", rows.RouteSavedLoginAPI
		in := rows.Input{Now: now, ConsentGeneration: 1,
			Catalogue: []rows.CatalogueEntry{{ToolID: "kimi", Detected: true, ReaderExists: true}},
			Consents:  []rows.ConsentRecord{{ToolID: "kimi", State: rows.ConsentAllowed, Generation: 1}},
			Accounts:  []rows.AccountInput{account},
			Profiles: []rows.ProfileState{{ToolID: "kimi", ProfileKey: "p", LatestAttempt: rows.AttemptResultFailed, AttemptedAt: &now,
				ObservedAt: &observed, FreshUntil: &ahead, WithinFreshness: true, LastFailure: &rows.FailureInput{Code: "network", At: &now}}},
		}
		r.s.WithholdFirstFailures(&in, r.cache)
		var row rows.Row
		for _, built := range rows.Build(in).Rows {
			if built.ID == "kimi" {
				row = built
			}
		}
		if len(row.Accounts) != 1 {
			t.Fatalf("%s: accounts %+v", name, row.Accounts)
		}
		got := row.Accounts[0]
		if !test.kept {
			if got.LastFailure == nil || row.State != rows.StateFailed {
				t.Errorf("%s: the cause is hidden: %s / %s", name, row.State, row.Reason.Code)
			}
		} else if got.LastFailure != nil || got.ValueState == rows.ValueStateNone || got.ObservedAt == nil || !got.ObservedAt.Equal(observed) {
			t.Errorf("%s: the kept reading is not shown with its time: %s %+v", name, row.State, got)
		}
	}
}

// Reset cards are shown only from a fresh success, which is what withholding restores.
func TestFreshResetCardsAloneAreAKeptReading(t *testing.T) {
	r := newScheduleRig(t)
	r.result = func(time.Duration) error { return errSynthetic }
	r.engine()
	now := r.clock.read()
	observed, count := now.Add(-time.Minute), 1
	for name, fresh := range map[string]time.Time{"fresh": now.Add(time.Hour), "stale": now.Add(-time.Second)} {
		in := rows.Input{Now: now,
			Accounts: []rows.AccountInput{{ToolID: "kimi", ProfileKey: "p", ResetCards: &rows.ResetCards{State: "partial", Count: &count,
				Sources: []rows.ResetCardSource{{Source: rows.ResetCardCodexAccount, ObservedAt: observed}}}}},
			Profiles: []rows.ProfileState{{ToolID: "kimi", ProfileKey: "p", LatestAttempt: rows.AttemptResultFailed, ObservedAt: &observed,
				FreshUntil: &fresh, LastFailure: &rows.FailureInput{Code: "network", At: &now}}},
		}
		r.s.WithholdFirstFailures(&in, r.cache)
		if withheld := in.Profiles[0].LastFailure == nil; withheld != (name == "fresh") {
			t.Errorf("%s: failure withheld = %v", name, withheld)
		}
	}
}

// A kept account with a timestamp but no value to show is no reading to put in the failure's place.
func TestATimestampWithoutValuesShowsTheFirstFailure(t *testing.T) {
	r := newScheduleRig(t)
	r.result = func(time.Duration) error { return errSynthetic }
	r.engine()
	now := r.clock.read()
	observed, remaining, reset := now.Add(-time.Minute), 40.0, now.Add(time.Hour)
	profile := rows.ProfileState{ToolID: "kimi", ProfileKey: "p", LatestAttempt: rows.AttemptResultFailed, ObservedAt: &observed,
		LastFailure: &rows.FailureInput{Code: "network", At: &now}}
	for name, test := range map[string]struct {
		account  rows.AccountInput
		withheld bool
	}{
		"no window":     {rows.AccountInput{ToolID: "kimi", ProfileKey: "p"}, false},
		"credits unset": {rows.AccountInput{ToolID: "kimi", ProfileKey: "p", Credits: &rows.CreditsInput{}}, false},
		"other profile": {rows.AccountInput{ToolID: "kimi", ProfileKey: "q", Windows: []rows.WindowInput{{Kind: "weekly", RemainingPercent: &remaining, ResetsAt: &reset, ObservedAt: &observed}}}, false},
		"a window":      {rows.AccountInput{ToolID: "kimi", ProfileKey: "p", Windows: []rows.WindowInput{{Kind: "weekly", RemainingPercent: &remaining, ResetsAt: &reset, ObservedAt: &observed}}}, true},
	} {
		in := rows.Input{Now: now, Profiles: []rows.ProfileState{profile}, Accounts: []rows.AccountInput{test.account}}
		r.s.WithholdFirstFailures(&in, r.cache)
		if got := in.Profiles[0].LastFailure == nil; got != test.withheld {
			t.Errorf("%s: failure withheld = %v, want %v", name, got, test.withheld)
		}
	}
}

func TestReaderAnswersCountOnlyAfterTheTransferCompletes(t *testing.T) {
	r := newScheduleRig(t)
	record := readertest.NewTransport(readertest.Response{StatusCode: http.StatusOK, Body: "{}"})
	client := readers.NewReadClient(consent.ScopeMiniMaxAccountUsageAPIKey, &http.Client{Transport: record})
	r.inspect = func(ctx context.Context) {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.minimax.io/v1/token_plan/remains", nil)
		if err != nil {
			t.Error(err)
			return
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Error(err)
			return
		}
		defer resp.Body.Close()
		if r.s.networkAnsweredAt.Load() != nil || r.s.networkReturnedAt.Load() != nil {
			t.Error("headers alone counted as a completed transfer")
		}
		if _, err := io.ReadAll(resp.Body); err != nil {
			t.Error(err)
		}
	}
	r.engine()
	var paths quota.Paths
	r.s.rhythmPaths(&paths)
	if !paths.NetworkAnsweredAt.Equal(r.start) || !paths.NetworkReturnedAt.IsZero() {
		t.Fatalf("reader answer at %v, system return at %v", paths.NetworkAnsweredAt, paths.NetworkReturnedAt)
	}
	r.want(0)
}

func TestNetworkLossDelaysAutomaticReadsOnly(t *testing.T) {
	r := newScheduleRig(t)
	r.engine()
	r.want(0)
	offline := func() bool {
		for _, d := range r.s.Decisions() {
			if d.Reason == wire.DecisionOffline {
				return true
			}
		}
		return false
	}
	// Shorter than 10 s: the due read starts when the route is back and nothing records the loss.
	r.clock.set(r.start.Add(299 * time.Second))
	r.signal(wire.SignalNetworkLost)
	r.at(5 * time.Minute)
	r.want(0)
	r.clock.set(r.start.Add(307 * time.Second))
	r.signal(wire.SignalNetworkReturned)
	r.want(0, 307*time.Second)
	if offline() {
		t.Fatal("a short loss left a trace")
	}
	// Longer: the read waits, the user's does not.
	r.clock.set(r.start.Add(600 * time.Second))
	r.signal(wire.SignalNetworkLost)
	r.at(620 * time.Second)
	r.want(0, 307*time.Second)
	if !offline() {
		t.Fatal("a real loss is not recorded")
	}
	r.retry()
	r.want(0, 307*time.Second, 620*time.Second)
	// A missed report of the return holds automatic reads for ten minutes, not for ever.
	r.at(1199 * time.Second)
	r.want(0, 307*time.Second, 620*time.Second)
	r.at(1200 * time.Second)
	r.want(0, 307*time.Second, 620*time.Second, 1200*time.Second)
}

// With the same results the schedule is never ahead of the one without the rules, at any moment.
func TestTheRulesNeverAddReads(t *testing.T) {
	type event struct {
		at     time.Duration
		sleep  time.Duration
		signal wire.SystemSignalKind
	}
	scenarios := map[string][]event{
		"wake":                     {{at: 7 * time.Minute, sleep: 20 * time.Minute}},
		"many short wakes":         {{at: 4 * time.Minute, sleep: 2 * time.Minute}, {at: 6*time.Minute + 5*time.Second, sleep: time.Minute}, {at: 7*time.Minute + 12*time.Second, sleep: 9 * time.Minute}, {at: 30 * time.Minute, sleep: 3 * time.Minute}},
		"flapping network":         {{at: 5 * time.Minute, signal: wire.SignalNetworkLost}, {at: 5*time.Minute + 4*time.Second, signal: wire.SignalNetworkReturned}, {at: 5*time.Minute + 6*time.Second, signal: wire.SignalNetworkLost}, {at: 8 * time.Minute, signal: wire.SignalNetworkReturned}},
		"lost and never returned":  {{at: 3 * time.Minute, signal: wire.SignalNetworkLost}},
		"lost, sleep, then return": {{at: 9 * time.Minute, signal: wire.SignalNetworkLost}, {at: 10 * time.Minute, sleep: time.Hour}, {at: 71 * time.Minute, signal: wire.SignalNetworkReturned}},
	}
	for name, events := range scenarios {
		for _, fails := range []bool{false, true} {
			run := func(rules bool) []time.Duration {
				r := newScheduleRig(t)
				defer r.stop()
				if fails {
					r.result = func(time.Duration) error { return errSynthetic }
				}
				r.engine()
				next := 0
				for at := time.Duration(0); at <= 90*time.Minute; at += time.Second {
					if next < len(events) && events[next].at <= at {
						e := events[next]
						next++
						switch {
						case e.sleep > 0:
							r.stop()
							at += e.sleep
							r.clock.set(r.start.Add(at))
							if rules {
								r.engine(wakeAgo(0))
							} else {
								r.engine()
							}
						case rules:
							r.clock.set(r.start.Add(at))
							r.signal(e.signal)
						}
						r.at(at)
					}
					// The worker's own timers would wake it at these times; a step is enough.
					if at%(5*time.Second) == 0 || next > 0 && at-events[next-1].at < 15*time.Second {
						r.at(at)
					}
				}
				return r.reads
			}
			before, after := run(false), run(true)
			if len(after) > len(before) {
				t.Errorf("%s fails=%v: %d reads, %d without the rules", name, fails, len(after), len(before))
			}
			for i := range min(len(after), len(before)) {
				if after[i] < before[i] {
					t.Errorf("%s fails=%v: read %d at %v, %v without the rules", name, fails, i, after[i], before[i])
				}
			}
			t.Logf("%s fails=%v: %d reads without the rules, %d with them", name, fails, len(before), len(after))
		}
	}
}

// The app sends each report once, so an engine with every request slot taken must still accept it.
func TestABusyEngineStillTakesASystemSignal(t *testing.T) {
	s := NewRefreshScheduler(context.Background(), RefreshConfig{})
	defer s.Close()
	s.Signal(wire.SystemSignal{Kind: wire.SignalNetworkLost})
	entered, release := make(chan struct{}, wire.MaxRequests), make(chan struct{})
	defer close(release)
	c := startClient(t, Config{Backend: newMemoryBackend(), Handlers: map[string]Handler{
		"system/signal": s.SignalHandler(),
		"test/block": {Handle: func(context.Context, json.RawMessage, Stamp) (Reply, error) {
			entered <- struct{}{}
			<-release
			return Reply{Data: wire.Empty{}}, nil
		}},
	}})
	c.initialize(t)
	for i := range wire.MaxRequests {
		c.send(t, 100+i, "test/block", map[string]any{})
		<-entered
	}
	c.send(t, 200, "test/block", map[string]any{})
	if reply := c.response(t, 200); reply["error"] == nil || errorOf(t, reply).Code != wire.CodeBusy {
		t.Fatalf("the engine is not busy: %s", reply)
	}
	c.send(t, 201, "system/signal", wire.SystemSignal{Kind: wire.SignalNetworkReturned})
	if reply := c.response(t, 201); reply["error"] != nil {
		t.Fatalf("refused: %s", reply["error"])
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.networkLostAt.IsZero() {
		t.Fatal("the return did not arrive")
	}
}

func TestReconnectClearsAutomaticNetworkHoldInWireOrder(t *testing.T) {
	s := NewRefreshScheduler(context.Background(), RefreshConfig{})
	defer s.Close()

	lossEntered := make(chan struct{})
	releaseLoss := make(chan struct{})
	returnApplied := make(chan struct{})
	handler := s.SignalHandler()
	handle := handler.Handle
	handler.Handle = func(ctx context.Context, raw json.RawMessage, stamp Stamp) (Reply, error) {
		signal, err := params[wire.SystemSignal](raw)
		if err != nil {
			return Reply{}, err
		}
		if signal.Kind == wire.SignalNetworkLost {
			close(lossEntered)
			select {
			case <-releaseLoss:
			case <-ctx.Done():
				return Reply{}, ctx.Err()
			}
		}
		reply, err := handle(ctx, raw, stamp)
		if signal.Kind == wire.SignalNetworkReturned {
			close(returnApplied)
		}
		return reply, err
	}
	c := startClient(t, Config{Backend: newMemoryBackend(), Handlers: map[string]Handler{"system/signal": handler}})
	c.initialize(t)
	c.send(t, 2, "system/signal", wire.SystemSignal{Kind: wire.SignalNetworkLost})
	select {
	case <-lossEntered:
	case <-time.After(5 * time.Second):
		t.Fatal("loss handler did not start")
	}
	c.send(t, 3, "system/signal", wire.SystemSignal{Kind: wire.SignalNetworkReturned})
	// Give an independently dispatched return a chance to apply before the loss.
	select {
	case <-returnApplied:
	case <-time.After(time.Second):
	}
	close(releaseLoss)
	for _, id := range []int{2, 3} {
		if reply := c.response(t, id); reply["error"] != nil {
			t.Fatalf("system signal %d refused: %s", id, reply["error"])
		}
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if until := s.automaticHold(testScope, s.now()); !until.IsZero() {
		t.Fatalf("automatic remote reads remain on hold after reconnect until %v", until)
	}
}

func TestUpdatesInTheQuietTimeLeaveAsOne(t *testing.T) {
	backend := &countingBackend{memoryBackend: newMemoryBackend()}
	var mu sync.Mutex
	held := false
	hold := func() bool { mu.Lock(); defer mu.Unlock(); return held }
	c := startClient(t, Config{Backend: backend, HoldUpdates: hold})
	scheduleSubscribe(t, c)
	mu.Lock()
	held = true
	mu.Unlock()
	account := func(remaining float64, code rows.Code) {
		backend.mu.Lock()
		view := backend.view
		view.Projection.Rows = append([]rows.Row(nil), view.Projection.Rows...)
		for i := range view.Projection.Rows {
			if view.Projection.Rows[i].ID != "claude" {
				continue
			}
			a := rows.Account{Route: rows.RouteSavedLoginAPI, Windows: []rows.Window{}, Credits: &rows.Credits{Balance: &remaining, Unit: "credits"}}
			if code != "" {
				a.LastFailure = &rows.Failure{Code: code, At: time.Date(2026, 12, 15, 8, 0, 0, 0, time.UTC)}
			}
			view.Projection.Rows[i].Accounts = []rows.Account{a}
		}
		backend.view = view
		backend.mu.Unlock()
		if err := c.server.RefreshAfterChange(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	update := func(want uint64) {
		t.Helper()
		m := c.next(t, func(m map[string]json.RawMessage) bool { return string(m["method"]) == `"rows/changed"` })
		var got wire.Envelope[wire.RowsSnapshot]
		if err := json.Unmarshal(m["params"], &got); err != nil || got.Data.Sequence != want {
			t.Fatalf("update %d, want %d: %v", got.Data.Sequence, want, err)
		}
	}
	quiet := backend.published.Load()
	account(3, "")
	account(2, "")
	account(1, rows.CodeNetwork)
	if n := backend.published.Load() - quiet; n != 0 {
		t.Fatalf("%d updates in the quiet time", n)
	}
	// A sign-in that expired does not wait.
	account(1, rows.CodeLoginExpired)
	update(5)
	quiet = backend.published.Load()
	account(4, rows.CodeLoginExpired)
	account(5, rows.CodeLoginExpired)
	if n := backend.published.Load() - quiet; n != 0 {
		t.Fatalf("%d updates in the quiet time", n)
	}
	mu.Lock()
	held = false
	mu.Unlock()
	if err := c.server.RefreshAfterChange(context.Background()); err != nil {
		t.Fatal(err)
	}
	update(7)
	quiet = backend.published.Load()
	if err := c.server.RefreshAfterChange(context.Background()); err != nil {
		t.Fatal(err)
	}
	if backend.published.Load() != quiet {
		t.Fatal("the held update was sent twice")
	}
}

// countingBackend counts what the server sends through the publication fence.
type countingBackend struct {
	*memoryBackend
	published atomic.Int64
}

func (b *countingBackend) Publish(ctx context.Context, stamp Stamp, write func() error) error {
	b.published.Add(1)
	return b.memoryBackend.Publish(ctx, stamp, write)
}

func TestTheEndOfTheQuietTimeSignalsAChange(t *testing.T) {
	r := newScheduleRig(t)
	r.engine(wakeAgo(0))
	r.s.mu.Lock()
	r.s.autoNext["kimi"] = r.start.Add(time.Hour) // nothing is due, so only the end of the quiet time can signal
	r.s.mu.Unlock()
	count := func() int { r.mu.Lock(); defer r.mu.Unlock(); return r.changes }
	before := count()
	r.at(10 * time.Second)
	if count() != before+1 || r.s.HoldUpdates() {
		t.Fatalf("changes %d then %d", before, count())
	}
	r.at(11 * time.Second)
	if count() != before+1 {
		t.Fatal("signalled twice")
	}
}

func TestSystemSignalsAreCheckedAndReachTheSchedulerBeforeTheSession(t *testing.T) {
	var order []string
	var mu sync.Mutex
	started := make(chan struct{})
	c := startClient(t, Config{Backend: newMemoryBackend(),
		SystemSignal:   func(s wire.SystemSignal) { mu.Lock(); order = append(order, string(s.Kind)); mu.Unlock() },
		SessionStarted: func() { close(started) }})
	c.readMessages()
	c.send(t, 1, "initialize", map[string]any{"sessionId": "s", "protocolVersion": "1.0", "appVersion": "test", "capabilities": []string{}, "signals": []map[string]any{{"kind": "nonsense", "agoMs": 1}}})
	if m := c.next(t, func(m map[string]json.RawMessage) bool { return string(m["id"]) == "1" }); m["error"] == nil {
		t.Fatal("an unknown signal was accepted")
	}
	c.send(t, 2, "initialize", map[string]any{"sessionId": "s", "protocolVersion": "1.0", "appVersion": "test", "capabilities": []string{}, "signals": []map[string]any{{"kind": "wake", "agoMs": 500}, {"kind": "network_lost", "agoMs": 400}}})
	if m := c.next(t, func(m map[string]json.RawMessage) bool { return string(m["id"]) == "2" }); m["error"] != nil {
		t.Fatalf("initialize: %s", m["error"])
	}
	select {
	case <-started:
	case <-time.After(20 * time.Second):
		t.Fatal("no session")
	}
	mu.Lock()
	defer mu.Unlock()
	if len(order) != 2 || order[0] != "wake" || order[1] != "network_lost" {
		t.Fatalf("signals before the session: %v", order)
	}
}

func scheduleSubscribe(t *testing.T, c *pipeClient) {
	t.Helper()
	c.initialize(t)
	c.send(t, 2, "rows/subscribe", wire.Empty{})
	if m := c.response(t, 2); m["error"] != nil {
		t.Fatalf("subscribe: %s", m["error"])
	}
}

func TestAnAcknowledgementInTheQuietTimeIsSentAtOnce(t *testing.T) {
	backend := newMemoryBackend()
	expires, ref, remaining := time.Now().Add(time.Hour), "0123456789abcdef", 10.0
	backend.view.Projection.Rows = []rows.Row{{ID: "claude", Kind: rows.KindTool, Surfaces: []rows.Surface{rows.SurfaceDock},
		Accounts: []rows.Account{{SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent, Windows: []rows.Window{{ID: "weekly", Current: true, ValidUntil: &expires, RemainingPercent: &remaining}}}}}}
	c := startClient(t, Config{Backend: backend, HoldUpdates: func() bool { return true }})
	c.readMessages()
	c.send(t, 1, "initialize", wire.InitializeParams{SessionID: "s-test", ProtocolVersion: wire.ProtocolVersion, AppVersion: "test", Capabilities: []string{CapabilityUnreadRecordsV1}})
	if m := c.response(t, 1); m["error"] != nil {
		t.Fatalf("initialize: %s", m["error"])
	}
	c.send(t, 2, "rows/subscribe", wire.Empty{})
	var first, changed wire.Envelope[wire.RowsSnapshot]
	if err := json.Unmarshal(c.response(t, 2)["result"], &first); err != nil || first.Data.Projection.Unread == nil || len(first.Data.Projection.Unread.Records) != 1 {
		t.Fatalf("first rows: %+v %v", first.Data.Projection.Unread, err)
	}
	c.send(t, 3, "unread/acknowledge", wire.UnreadAcknowledgeParams{IDs: []string{first.Data.Projection.Unread.Records[0].ID}})
	m := c.next(t, func(m map[string]json.RawMessage) bool { return string(m["method"]) == `"rows/changed"` })
	if err := json.Unmarshal(m["params"], &changed); err != nil || changed.Data.Projection.Unread == nil || len(changed.Data.Projection.Unread.Records) != 0 {
		t.Fatalf("after the acknowledgement: %+v %v", changed.Data.Projection.Unread, err)
	}
}
