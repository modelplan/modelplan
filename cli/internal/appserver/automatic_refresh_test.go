// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/readers/readertest"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/testenv"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

func TestOpenCodeStoreOnlyRefresh(t *testing.T) {
	const scope = consent.ScopeOpenCodeGoAccountUsageOpenCodeStore
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_NATIVE", "")
	if _, err := consent.Reset(consent.Path()); err != nil {
		t.Fatal(err)
	}
	decideKeyScope(t, scope, true)
	t.Setenv("OPENCODE_API_KEY", "")
	t.Setenv("OPENCODE_DB", "")
	dir := filepath.Join(os.Getenv("XDG_DATA_HOME"), "opencode")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "auth.json"), []byte(`{"opencode-go":{"type":"api","key":"synthetic"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	admission := consent.Capture()
	if admission.State().AllowsScope(consent.ScopeOpenCodeGoAccountUsageAPIKey, admission.Mode()) {
		t.Fatal("store grant also allowed the API key")
	}
	backend := newMemoryBackend()
	backend.view.Stamp = stampOfFence(admission.Fence())
	backend.view.Scopes = []string{scope}
	ref := "0123456789abcdef"
	route := quota.RouteForSource("native:opencodego")
	backend.view.Projection.Rows = []rows.Row{{ID: toolid.OpenCodeGo, Accounts: []rows.Account{{Route: route, SubscriptionRef: &ref}}}}
	for _, trigger := range []string{"startup", "all", "member"} {
		t.Run(trigger, func(t *testing.T) {
			cache := t.TempDir()
			paths := func(a consent.Admission) quota.Paths { return quota.ProductionPathsWithAdmission(cache, "1.0.0", a) }
			s := NewRefreshScheduler(t.Context(), RefreshConfig{Backend: backend, Paths: paths,
				Run: func(_ context.Context, _ quota.Paths, got string, _ time.Time) error {
					if got != scope {
						t.Errorf("read under %s, want %s", got, scope)
					}
					return errors.New("unreachable")
				}})
			defer s.Close()
			switch trigger {
			case "startup":
				s.StartAutomatic()
			case "all":
				if _, _, err := s.Request(t.Context(), wire.RefreshRequestParams{}); err != nil {
					t.Fatal(err)
				}
			case "member":
				shared := &SharedBackend{}
				shared.populateRefreshDeadlines(&backend.view.Projection, paths(admission), admission, backend.view.Scopes, time.Now())
				if deadline := backend.view.Projection.Rows[0].Accounts[0].RefreshNotBefore; deadline == nil || *deadline == nil {
					t.Error("stored-key account has no refresh deadline")
				}
				member := wire.RefreshMember{RowID: toolid.OpenCodeGo, Route: route, SubscriptionRef: ref}
				if result, _, err := s.RequestMember(t.Context(), member); err != nil || result.Outcome != wire.MemberRefreshStarted {
					t.Fatalf("member refresh: %+v %v", result, err)
				}
			}
			waitAutomaticFloor(t, s, toolid.OpenCodeGo, time.Now())
			if record := readFailureRecord(cache, toolid.OpenCodeGo); record.Streak == 0 || record.Withheld != (trigger == "startup") {
				t.Fatalf("unexpected failure record: %+v", record)
			}
		})
	}
}

func automaticOpenCodeStore(t *testing.T) (*RefreshScheduler, *readertest.Transport, string) {
	t.Helper()
	const key = consent.ScopeOpenCodeGoAccountUsageAPIKey
	const store = consent.ScopeOpenCodeGoAccountUsageOpenCodeStore
	allowKeyScope(t, key)
	decideKeyScope(t, store, true)
	t.Setenv("MODELPLAN_NATIVE", "")
	t.Setenv("OPENCODE_API_KEY", "")
	t.Setenv("OPENCODE_DB", "")
	dir := filepath.Join(os.Getenv("XDG_DATA_HOME"), "opencode")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "auth.json"), []byte(`{"opencode-go":{"type":"api","key":"synthetic"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	backend := newMemoryBackend()
	backend.view.Stamp = stampOfFence(consent.Capture().Fence())
	backend.view.Scopes = []string{key, store}
	ref := hiddenRef
	backend.view.Projection.Rows = []rows.Row{{ID: toolid.OpenCodeGo, Accounts: []rows.Account{
		{Route: rows.RouteAPIKeyAPI, SubscriptionRef: &ref},
	}}}
	cache := t.TempDir()
	paths := func(a consent.Admission) quota.Paths { return quota.ProductionPathsWithAdmission(cache, "1.0.0", a) }
	transport := readertest.NewTransport(readertest.Response{
		StatusCode: http.StatusOK,
		Body:       `{"usage":{"rolling":{"usagePercent":12,"resetInSec":600}}}`,
	})
	previous := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = previous })
	http.DefaultTransport = transport
	s := NewRefreshScheduler(t.Context(), RefreshConfig{Backend: backend, Paths: paths, Run: quota.ExecuteScopeRefresh})
	t.Cleanup(s.Close)
	s.Exclude(excludeList(ref))
	return s, transport, filepath.Join(dir, "auth.json")
}

func TestAutomaticOpenCodeStoreRespectsHiddenAccountBeforeSelection(t *testing.T) {
	const store = consent.ScopeOpenCodeGoAccountUsageOpenCodeStore
	probe := detect.OpenCodeStoreProbeHook
	t.Cleanup(func() { detect.OpenCodeStoreProbeHook = probe })
	s, transport, _ := automaticOpenCodeStore(t)
	var opens atomic.Int32
	detect.OpenCodeStoreProbeHook = func() { opens.Add(1) }
	s.StartAutomatic()
	deadline := time.Now().Add(3 * time.Second)
	for {
		if slices.ContainsFunc(s.Decisions(), func(d wire.RefreshDecision) bool {
			return d.Scope == wire.RefreshDecisionScope(store) && d.Reason == wire.DecisionWithheld
		}) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("automatic pass did not record the exclusion")
		}
		time.Sleep(time.Millisecond)
	}
	if opens.Load() != 0 || len(transport.Requests()) != 0 {
		t.Errorf("hidden account: %d store probes, %d requests", opens.Load(), len(transport.Requests()))
	}
	s.Exclude(excludeList("fedcba9876543210"))
	start := time.Now()
	signalAutomatic(s)
	waitAutomaticFloor(t, s, toolid.OpenCodeGo, start)
	if opens.Load() == 0 || len(transport.Requests()) != 1 {
		t.Fatalf("visible account: %d store probes, %d requests", opens.Load(), len(transport.Requests()))
	}
	if !slices.ContainsFunc(s.Decisions(), func(d wire.RefreshDecision) bool {
		return d.Scope == wire.RefreshDecisionScope(store) && d.Outcome == wire.DecisionSucceeded
	}) {
		t.Fatal("visible read did not use the granted store scope")
	}
}

func TestOpenCodeStoreRefreshWithBothGrants(t *testing.T) {
	const key = consent.ScopeOpenCodeGoAccountUsageAPIKey
	const store = consent.ScopeOpenCodeGoAccountUsageOpenCodeStore
	allowKeyScope(t, key)
	t.Setenv("MODELPLAN_NATIVE", "")
	t.Setenv("OPENCODE_API_KEY", "")
	t.Setenv("OPENCODE_DB", "")
	decideKeyScope(t, store, true)
	admission := consent.Capture()
	for _, scope := range []string{key, store} {
		if !admission.State().AllowsScope(scope, admission.Mode()) {
			t.Fatalf("missing grant for %s", scope)
		}
	}
	dir := filepath.Join(os.Getenv("XDG_DATA_HOME"), "opencode")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "auth.json"), []byte(`{"opencode-go":{"type":"api","key":"synthetic"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	transport := readertest.NewTransport(readertest.Response{
		StatusCode: http.StatusOK,
		Body:       `{"usage":{"rolling":{"usagePercent":12,"resetInSec":600}}}`,
	})
	previous := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = previous })
	http.DefaultTransport = transport
	cache := t.TempDir()
	paths := func(a consent.Admission) quota.Paths { return quota.ProductionPathsWithAdmission(cache, "1.0.0", a) }
	backend, err := NewSharedBackend(SharedConfig{
		Paths: paths,
		Detect: func() detect.Report {
			return detect.Report{Tools: []detect.Tool{{
				Entry:    detect.Entry{ProviderID: toolid.OpenCodeGo, Preferred: quota.BackendNative, ReaderID: "native:" + toolid.OpenCodeGo},
				Detected: true,
			}}}
		},
		Cleanup: func(string, bool, consent.EraseGuard) error { return nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	s := NewRefreshScheduler(t.Context(), RefreshConfig{Backend: backend, Paths: paths,
		Run: func(ctx context.Context, p quota.Paths, scope string, now time.Time) error {
			if scope != store {
				t.Errorf("scheduled %s, want %s", scope, store)
			}
			return quota.ExecuteScopeRefresh(ctx, p, scope, now)
		}})
	defer s.Close()
	start := time.Now()
	s.StartAutomatic()
	waitAutomaticFloor(t, s, toolid.OpenCodeGo, start)
	if got := transport.Requests(); len(got) != 1 || got[0].Host != "opencode.ai" || got[0].Path != "/zen/go/v1/usage" {
		t.Fatalf("unexpected OpenCode Go requests: %+v", got)
	}
	if plan, err := quota.PlanScopeRefresh(paths(admission), key, time.Now()); err != nil || plan.Admitted {
		t.Fatalf("the unselected API scope could claim the slot: %+v %v", plan, err)
	}
	view, err := backend.Get(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range view.Projection.Rows {
		if row.ID != toolid.OpenCodeGo {
			continue
		}
		if row.State != rows.StateFresh || len(row.Accounts) != 1 || len(row.Accounts[0].Windows) != 1 {
			t.Fatalf("unexpected OpenCode Go card: %+v", row)
		}
		account := row.Accounts[0]
		window := account.Windows[0]
		if window.RemainingPercent == nil || *window.RemainingPercent != 88 {
			t.Fatalf("expected 88%% left after 12%% used: %+v", window)
		}
		if account.RefreshNotBefore == nil || *account.RefreshNotBefore == nil {
			t.Fatal("stored-key account has no refresh deadline")
		}
		if scope := liveMemberScope(paths(admission), row.ID, account.Route, admission.State(), admission.Mode(), view.Scopes); scope != store {
			t.Fatalf("member refresh selected %q, want %q", scope, store)
		}
		return
	}
	t.Fatal("missing OpenCode Go card")
}

func TestAutomaticRefreshStartsGrantedCodexOnce(t *testing.T) {
	backend, paths, _ := refreshFixture(t, consent.ScopeCodexRuntimeUsage)
	calls := make(chan string, 2)
	scheduler := NewRefreshScheduler(context.Background(), RefreshConfig{
		Backend: backend, Paths: paths,
		Run: func(_ context.Context, _ quota.Paths, scope string, _ time.Time) error {
			calls <- scope
			return nil
		},
	})
	defer scheduler.Close()
	scheduler.StartAutomatic()
	scheduler.StartAutomatic()
	select {
	case scope := <-calls:
		if scope != consent.ScopeCodexRuntimeUsage {
			t.Fatalf("unexpected scope %s", scope)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("granted runtime was not scheduled")
	}
	select {
	case scope := <-calls:
		t.Fatalf("duplicate request before floor: %s", scope)
	case <-time.After(100 * time.Millisecond):
	}
}

type syntheticRefreshClock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *syntheticRefreshClock) read() time.Time  { c.mu.Lock(); defer c.mu.Unlock(); return c.now }
func (c *syntheticRefreshClock) set(at time.Time) { c.mu.Lock(); c.now = at; c.mu.Unlock() }
func signalAutomatic(s *RefreshScheduler) {
	s.signal()
	select {
	case s.autoWake <- struct{}{}:
	default:
	}
}
func waitAutomaticFloor(t *testing.T, s *RefreshScheduler, key string, after time.Time) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		s.mu.Lock()
		until := s.autoNext[key]
		_, pending := s.pending[key]
		s.mu.Unlock()
		if !pending && until.After(after) {
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("automatic completion was not recorded")
}

func TestAutomaticRefreshSyntheticClockProviders(t *testing.T) {
	for _, scope := range []string{
		consent.ScopeCodexRuntimeUsage, consent.ScopeClaudeAccountUsageSavedLogin,
		consent.ScopeGeminiAccountUsageSavedLogin, consent.ScopeCursorAccountUsageSavedLogin,
		consent.ScopeCopilotRuntimeUsage, consent.ScopeKimiAccountUsageSavedLogin,
		consent.ScopeKimiAccountUsageAPIKey,
		consent.ScopeGrokAccountUsageSavedLogin, consent.ScopeKiroRuntimeUsage,
		consent.ScopeAntigravityRuntimeUsage, consent.ScopeZaiAccountUsageAPIKey,
		consent.ScopeMiniMaxAccountUsageAPIKey, consent.ScopeOpenCodeGoAccountUsageAPIKey,
	} {
		t.Run(scope, func(t *testing.T) {
			backend, paths, _ := refreshFixture(t, scope)
			if scope == consent.ScopeKimiAccountUsageAPIKey {
				t.Setenv("KIMI_CODE_API_KEY", "synthetic-key")
			}
			if err := consent.Change(consent.Path(), func(state *consent.State) error {
				state.Scopes[scope] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
				if scope == consent.ScopeKimiAccountUsageAPIKey {
					tool := state.Tools[toolid.Kimi]
					tool.KeyEnv = quota.KimiKeyEnv()
					state.Tools[toolid.Kimi] = tool
				}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			backend.view.Stamp = stampOfFence(consent.Capture().Fence())
			backend.view.Scopes = []string{scope}
			clock := &syntheticRefreshClock{now: time.Now().UTC()}
			start := clock.read()
			var mu sync.Mutex
			next := start
			attempts := 0
			calls := make(chan int, 4)
			release := make(chan struct{})
			plan := func(_ quota.Paths, _ string, now time.Time) (quota.ScopeRefreshPlan, error) {
				mu.Lock()
				at := next
				mu.Unlock()
				if at.Before(now) {
					at = now
				}
				return quota.ScopeRefreshPlan{At: at, Admitted: true, BudgetKnown: true}, nil
			}
			config := RefreshConfig{Backend: backend, Paths: paths, Now: clock.read, Plan: plan,
				Run: func(ctx context.Context, _ quota.Paths, _ string, at time.Time) error {
					mu.Lock()
					attempts++
					n := attempts
					if n == 1 {
						next = at.Add(10 * time.Minute)
					} else {
						next = at.Add(30 * time.Minute)
					}
					mu.Unlock()
					calls <- n
					if n == 2 {
						select {
						case <-release:
						case <-ctx.Done():
						}
						return errors.New("synthetic failure")
					}
					return nil
				},
			}
			s := NewRefreshScheduler(context.Background(), config)
			defer s.Close()
			s.StartAutomatic()
			select {
			case <-calls:
			case <-time.After(3 * time.Second):
				t.Fatal("startup did not read")
			}
			definition, _ := consent.Definition(scope)
			waitAutomaticFloor(t, s, definition.Tool, start)
			clock.set(start.Add(4 * time.Minute))
			signalAutomatic(s)
			select {
			case n := <-calls:
				t.Fatalf("read %d bypassed floor", n)
			case <-time.After(10 * time.Millisecond):
			}
			// A new app-server session represents wake; the provider budget survives it.
			s.Close()
			s = NewRefreshScheduler(context.Background(), config)
			defer s.Close()
			s.StartAutomatic()
			select {
			case n := <-calls:
				t.Fatalf("wake read %d bypassed budget", n)
			case <-time.After(10 * time.Millisecond):
			}
			clock.set(start.Add(10 * time.Minute))
			signalAutomatic(s)
			select {
			case n := <-calls:
				if n != 2 {
					t.Fatalf("unexpected attempt %d", n)
				}
			case <-time.After(3 * time.Second):
				t.Fatal("provider due time missed")
			}
			signalAutomatic(s)
			select {
			case n := <-calls:
				t.Fatalf("concurrent read %d", n)
			case <-time.After(10 * time.Millisecond):
			}
			close(release)
			waitAutomaticFloor(t, s, definition.Tool, start.Add(10*time.Minute))
			clock.set(start.Add(39 * time.Minute))
			signalAutomatic(s)
			select {
			case n := <-calls:
				t.Fatalf("read %d bypassed failure budget", n)
			case <-time.After(10 * time.Millisecond):
			}
			clock.set(start.Add(40*time.Minute + 30*time.Second))
			signalAutomatic(s)
			select {
			case n := <-calls:
				if n != 3 {
					t.Fatalf("unexpected attempt %d", n)
				}
			case <-time.After(3 * time.Second):
				t.Fatal("failure budget did not expire")
			}
		})
	}
}

// Owner decision 2026-11-06: Codex's runtime is read by default, but a profile that requires
// consent (a reset store) schedules nothing until the user decides.
func TestAutomaticNeverSchedulesWhenConsentRequired(t *testing.T) {
	backend, paths, _ := refreshFixture(t, consent.ScopeCodexRuntimeUsage)
	if err := consent.Change(consent.Path(), func(state *consent.State) error {
		state.Scopes = map[string]consent.Record{}
		state.Tools = map[string]consent.Record{}
		state.RequireConsent = true
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	backend.view.Stamp = stampOfFence(consent.Capture().Fence())
	backend.view.Scopes = []string{consent.ScopeCodexRuntimeUsage}
	calls := make(chan struct{}, 1)
	s := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths,
		Run: func(context.Context, quota.Paths, string, time.Time) error { calls <- struct{}{}; return nil },
	})
	defer s.Close()
	s.StartAutomatic()
	select {
	case <-calls:
		t.Fatal("a profile requiring consent scheduled a live read")
	case <-time.After(100 * time.Millisecond):
	}
}

func TestAutomaticFallsBackToGrantedCodexHistory(t *testing.T) {
	backend, paths, _ := refreshFixture(t, consent.ScopeCodexLocalHistory)
	if err := consent.Change(consent.Path(), func(state *consent.State) error {
		delete(state.Scopes, consent.ScopeCodexRuntimeUsage)
		state.Scopes[consent.ScopeCodexLocalHistory] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	backend.view.Stamp = stampOfFence(consent.Capture().Fence())
	backend.view.Scopes = []string{consent.ScopeCodexLocalHistory}
	calls := make(chan string, 1)
	s := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths,
		Plan: func(_ quota.Paths, _ string, now time.Time) (quota.ScopeRefreshPlan, error) {
			return quota.ScopeRefreshPlan{At: now, Admitted: true, BudgetKnown: true}, nil
		},
		Run: func(_ context.Context, _ quota.Paths, scope string, _ time.Time) error { calls <- scope; return nil },
	})
	defer s.Close()
	s.StartAutomatic()
	select {
	case scope := <-calls:
		if scope != consent.ScopeCodexLocalHistory {
			t.Fatalf("wrong fallback: %s", scope)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("local fallback was not scheduled")
	}
}

func TestAutomaticSchedulesDefaultCodexRuntimeWithoutDecision(t *testing.T) {
	backend, paths, _ := refreshFixture(t, consent.ScopeCodexRuntimeUsage)
	if err := consent.Change(consent.Path(), func(state *consent.State) error {
		state.Scopes = map[string]consent.Record{}
		state.Tools = map[string]consent.Record{}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	backend.view.Stamp = stampOfFence(consent.Capture().Fence())
	backend.view.Scopes = []string{consent.ScopeCodexRuntimeUsage}
	calls := make(chan string, 8)
	s := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths,
		Run: func(_ context.Context, _ quota.Paths, scope string, _ time.Time) error { calls <- scope; return nil },
	})
	defer s.Close()
	s.StartAutomatic()
	deadline := time.After(5 * time.Second)
	for {
		select {
		case scope := <-calls:
			if scope == consent.ScopeCodexRuntimeUsage {
				return
			}
		case <-deadline:
			t.Fatal("default Codex runtime was not scheduled on an undecided profile")
		}
	}
}

// Each scheduler pass repeats the scopes that cannot run; a real outcome must survive them.
func TestRepeatedNotAttemptedDecisionsKeepRealOutcomesInTheRing(t *testing.T) {
	var ring refreshDecisionRing
	at := time.Unix(1_800_000_000, 0)
	ring.add(at, consent.ScopeMiniMaxAccountUsageAPIKey, refreshSucceeded, refreshCompleted)
	for i := 0; i < 50; i++ {
		ring.add(at.Add(time.Duration(i)*time.Second), consent.ScopeZaiAccountUsageAPIKey, refreshNotAttempted, refreshUnavailable)
		ring.add(at.Add(time.Duration(i)*time.Second), consent.ScopeCopilotRuntimeUsage, refreshNotAttempted, refreshUnavailable)
	}
	if ring.count != 3 {
		t.Fatalf("decisions = %d: %+v", ring.count, ring.items[:ring.count])
	}
	if ring.items[0].scope != consent.ScopeMiniMaxAccountUsageAPIKey || ring.items[1].at != at.Add(49*time.Second) {
		t.Fatalf("items = %+v", ring.items[:3])
	}
}
