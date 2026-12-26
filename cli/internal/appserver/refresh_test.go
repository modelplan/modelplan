// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

func refreshFixture(t *testing.T, scope string) (*memoryBackend, func(consent.Admission) quota.Paths, string) {
	t.Helper()
	testenv.IsolateHome(t)
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	definition, _ := consent.Definition(scope)
	if err := consent.Change(consent.Path(), func(state *consent.State) error {
		return consent.Set(state, definition.Tool, true, "native:"+definition.Tool, quota.BackendNative, time.Now())
	}); err != nil {
		t.Fatal(err)
	}
	cache := t.TempDir()
	paths := func(admission consent.Admission) quota.Paths {
		return quota.ProductionPathsWithAdmission(cache, "1.0.0", admission)
	}
	backend := newMemoryBackend()
	backend.view.Stamp = stampOfFence(consent.Capture().Fence())
	backend.view.Projection.ConsentGeneration = backend.view.Stamp.Generation
	backend.view.Scopes = []string{scope}
	return backend, paths, cache
}
func TestRefreshDeferralIsNormalAndDoesNotRun(t *testing.T) {
	for _, test := range []struct {
		name              string
		offline, readOnly bool
		scope             string
		reason            wire.RefreshDisabledReason
	}{
		{"offline", true, false, consent.ScopeCodexRuntimeUsage, wire.RefreshOffline}, {"read only", false, true, consent.ScopeCodexRuntimeUsage, wire.RefreshReadOnly}, {"pending POST", false, false, consent.ScopeGeminiAccountUsageSavedLogin, wire.RefreshReadOnly},
	} {
		t.Run(test.name, func(t *testing.T) {
			backend, paths, cache := refreshFixture(t, test.scope)
			scheduler := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths, Offline: test.offline, ReadOnly: test.readOnly, Run: func(context.Context, quota.Paths, string, time.Time) error { t.Error("deferred scope ran"); return nil }})
			defer scheduler.Close()
			result, _, err := scheduler.Request(context.Background(), wire.RefreshRequestParams{Scopes: []string{test.scope}})
			if err != nil || len(result) != 1 || result[0].DisabledReason == nil || *result[0].DisabledReason != test.reason {
				t.Fatalf("deferral was not a normal scheduled result: %+v %v", result, err)
			}
			if _, err := os.Stat(filepath.Join(cache, "observed")); !os.IsNotExist(err) {
				t.Fatal("deferred refresh wrote a reservation or capture")
			}
		})
	}
}
func TestRefreshQueueCoalescesProviderBeforeBudgetReservation(t *testing.T) {
	backend, paths, _ := refreshFixture(t, consent.ScopeCodexRuntimeUsage)
	started := make(chan struct{})
	release := make(chan struct{})
	scheduler := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths, Run: func(ctx context.Context, _ quota.Paths, _ string, _ time.Time) error {
		close(started)
		select {
		case <-release:
		case <-ctx.Done():
		}
		return nil
	}})
	defer scheduler.Close()
	first, _, err := scheduler.Request(context.Background(), wire.RefreshRequestParams{Scopes: []string{consent.ScopeCodexRuntimeUsage}})
	if err != nil || len(first) != 1 || first[0].DisabledReason != nil {
		t.Fatal(first, err)
	}
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("first job did not run")
	}
	second, _, err := scheduler.Request(context.Background(), wire.RefreshRequestParams{Scopes: []string{consent.ScopeCodexRuntimeUsage}})
	if err != nil || len(second) != 1 || second[0].DisabledReason != nil {
		t.Fatal("a press during the read was not answered with that read", second, err)
	}
	close(release) // a second run would close started twice
}
func TestRefreshPlanPreservesSharedCooldownWithoutCapture(t *testing.T) {
	backend, paths, cache := refreshFixture(t, consent.ScopeCodexRuntimeUsage)
	next := time.Now().Add(20 * time.Minute).UTC()
	path := filepath.Join(cache, "observed", "reader-attempts", "codex.json")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	body, _ := json.Marshal(map[string]any{"schemaVersion": 1, "nextAttemptAt": next})
	if err := os.WriteFile(path, body, 0600); err != nil {
		t.Fatal(err)
	}
	scheduler := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths, Run: func(context.Context, quota.Paths, string, time.Time) error { t.Error("closed budget ran"); return nil }})
	defer scheduler.Close()
	result, _, err := scheduler.Request(context.Background(), wire.RefreshRequestParams{Scopes: []string{consent.ScopeCodexRuntimeUsage}})
	if err != nil || len(result) != 1 || result[0].DisabledReason == nil || *result[0].DisabledReason != wire.RefreshCooldown || !result[0].At.Equal(next) {
		t.Fatal("persisted cooldown not returned", result, err)
	}
}
func TestRefreshReadersOffIsReadOnly(t *testing.T) {
	backend, paths, _ := refreshFixture(t, consent.ScopeCodexRuntimeUsage)
	t.Setenv("MODELPLAN_READERS", "off")
	scheduler := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths, Run: func(context.Context, quota.Paths, string, time.Time) error { t.Error("readers off ran"); return nil }})
	defer scheduler.Close()
	result, _, err := scheduler.Request(context.Background(), wire.RefreshRequestParams{Scopes: []string{consent.ScopeCodexRuntimeUsage}})
	if err != nil || len(result) != 1 || result[0].DisabledReason == nil || *result[0].DisabledReason != wire.RefreshReadOnly {
		t.Fatal("readers off was not deferred", result, err)
	}
}

func TestRefreshKnownDeferralRunsWhenDueWithoutBlockingAnotherProvider(t *testing.T) {
	backend, paths, cache := refreshFixture(t, consent.ScopeCodexRuntimeUsage)
	if err := consent.Change(consent.Path(), func(state *consent.State) error {
		return consent.Set(state, "kiro", true, "native:kiro", quota.BackendNative, time.Now())
	}); err != nil {
		t.Fatal(err)
	}
	backend.view.Stamp = stampOfFence(consent.Capture().Fence())
	backend.view.Projection.ConsentGeneration = backend.view.Stamp.Generation
	backend.view.Scopes = append(backend.view.Scopes, consent.ScopeKiroRuntimeUsage)
	due := time.Now().Add(time.Second).UTC()
	path := filepath.Join(cache, "observed", "reader-attempts", "codex.json")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(map[string]any{"schemaVersion": 1, "nextAttemptAt": due})
	if err := os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	type event struct {
		scope string
		at    time.Time
	}
	events := make(chan event, 2)
	scheduler := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths, Run: func(_ context.Context, _ quota.Paths, scope string, _ time.Time) error {
		events <- event{scope: scope, at: time.Now()}
		return nil
	}})
	defer scheduler.Close()
	deferred, _, err := scheduler.Request(context.Background(), wire.RefreshRequestParams{Scopes: []string{consent.ScopeCodexRuntimeUsage}})
	if err != nil || deferred[0].DisabledReason == nil || *deferred[0].DisabledReason != wire.RefreshCooldown {
		t.Fatal("known cooldown not deferred", deferred, err)
	}
	immediate, _, err := scheduler.Request(context.Background(), wire.RefreshRequestParams{Scopes: []string{consent.ScopeKiroRuntimeUsage}})
	if err != nil || immediate[0].DisabledReason != nil {
		t.Fatal("independent due provider not scheduled", immediate, err)
	}
	select {
	case got := <-events:
		if got.scope != consent.ScopeKiroRuntimeUsage {
			t.Fatalf("cooldown blocked independent provider: %+v", got)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("independent provider stalled")
	}
	select {
	case got := <-events:
		if got.scope != consent.ScopeCodexRuntimeUsage || got.at.Before(due) {
			t.Fatalf("deferred job did not honor due time: %+v", got)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("accepted deferred job never ran")
	}
}

func TestDeferredRefreshRejectsRevokeAndEqualGenerationReset(t *testing.T) {
	for _, kind := range []string{"revoke", "equal-generation reset"} {
		t.Run(kind, func(t *testing.T) {
			backend, paths, cache := refreshFixture(t, consent.ScopeCodexRuntimeUsage)
			before := consent.Capture().Fence()
			due := time.Now().Add(time.Second).UTC()
			path := filepath.Join(cache, "observed", "reader-attempts", "codex.json")
			if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
				t.Fatal(err)
			}
			body, _ := json.Marshal(map[string]any{"schemaVersion": 1, "nextAttemptAt": due})
			if err := os.WriteFile(path, body, 0600); err != nil {
				t.Fatal(err)
			}
			called := make(chan struct{}, 1)
			scheduler := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths, Run: func(context.Context, quota.Paths, string, time.Time) error { called <- struct{}{}; return nil }})
			defer scheduler.Close()
			if _, _, err := scheduler.Request(context.Background(), wire.RefreshRequestParams{Scopes: []string{consent.ScopeCodexRuntimeUsage}}); err != nil {
				t.Fatal(err)
			}
			if kind == "revoke" {
				if err := consent.Change(consent.Path(), func(state *consent.State) error { return consent.Set(state, "codex", false, "", "", time.Now()) }); err != nil {
					t.Fatal(err)
				}
			} else {
				after, err := consent.Reset(consent.Path())
				if err != nil {
					t.Fatal(err)
				}
				if after.Generation != before.Generation || after.StoreEpoch == before.StoreEpoch {
					t.Fatal("reset did not establish the equal-generation/different-epoch seam")
				}
			}
			select {
			case <-called:
				t.Fatal("queued read ran after permission context changed")
			case <-time.After(time.Until(due) + 50*time.Millisecond):
			}
		})
	}
}

func TestRefreshUsesBoundCredentialAgentWithoutSecondOperation(t *testing.T) {
	backend, basePaths, _ := refreshFixture(t, consent.ScopeClaudeAccountUsageSavedLogin)
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	credential := func(context.Context) ([]byte, string) { return []byte("synthetic-agent-result"), "" }
	paths := func(admission consent.Admission) quota.Paths {
		p := basePaths(admission)
		p.ReaderAccess = &quota.ReaderAccess{Grants: map[string]quota.ReaderGrant{"claude": {
			SavedLogin: true, Keychain: true, Generation: "synthetic", Credential: credential,
			Profiles: []quota.ReaderProfile{{Root: filepath.Join(home, ".claude")}},
		}}}
		return p
	}
	completed := make(chan string, 1)
	scheduler := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths,
		CredentialRequest: func(CredentialNeed) (string, error) {
			t.Error("scheduler opened a second credential operation")
			return "", nil
		},
		Run: func(ctx context.Context, p quota.Paths, _ string, _ time.Time) error {
			grant, ok := p.ReaderAccessGrant("claude")
			if !ok || grant.Credential == nil {
				completed <- "missing callback"
				return nil
			}
			value, status := grant.Credential(ctx)
			completed <- string(value) + status
			return nil
		},
	})
	defer scheduler.Close()
	result, _, err := scheduler.Request(context.Background(), wire.RefreshRequestParams{Scopes: []string{consent.ScopeClaudeAccountUsageSavedLogin}})
	if err != nil || len(result) != 1 || result[0].DisabledReason != nil {
		t.Fatal("agent-backed refresh was not scheduled", result, err)
	}
	select {
	case value := <-completed:
		if value != "synthetic-agent-result" {
			t.Fatal("scheduler replaced the bound credential agent")
		}
	case <-time.After(time.Second):
		t.Fatal("agent-backed reader did not run")
	}
}

func TestCredentialHoldKeepsAutomaticReadsOffAndDelaysRequestedOnes(t *testing.T) {
	t.Run("claude", func(t *testing.T) {
		requireCredentialHold(t, "claude", consent.ScopeClaudeAccountUsageSavedLogin, nil)
	})
	// #3068: ZCode's saved login asks through the same one operation per provider.
	t.Run("zai", func(t *testing.T) {
		requireCredentialHold(t, "zai", consent.ScopeZaiAccountUsageSavedLogin, func(quota.Paths, string, time.Time) (quota.ScopeRefreshPlan, error) {
			return quota.ScopeRefreshPlan{Provider: "zai", BudgetKnown: true, Admitted: true}, nil
		})
	})
}

func requireCredentialHold(t *testing.T, provider, scope string, plan func(quota.Paths, string, time.Time) (quota.ScopeRefreshPlan, error)) {
	t.Helper()
	backend, basePaths, _ := refreshFixture(t, scope)
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	paths := func(admission consent.Admission) quota.Paths {
		p := basePaths(admission)
		p.ReaderAccess = &quota.ReaderAccess{Grants: map[string]quota.ReaderGrant{"claude": {
			SavedLogin: true, Keychain: true, Generation: "synthetic",
			Credential: func(context.Context) ([]byte, string) { return nil, "unavailable" },
			Profiles:   []quota.ReaderProfile{{Root: filepath.Join(home, ".claude")}},
		}}}
		return p
	}
	var active atomic.Bool
	active.Store(true)
	ran := make(chan struct{}, 2)
	scheduler := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths, Plan: plan,
		CredentialHold: func(asked string) (bool, time.Time) { return asked == provider && active.Load(), time.Time{} },
		Run: func(context.Context, quota.Paths, string, time.Time) error {
			ran <- struct{}{}
			return nil
		},
	})
	defer scheduler.Close()
	params := wire.RefreshRequestParams{Scopes: []string{scope}}
	if result, _, err := scheduler.request(context.Background(), params, true); err != nil || result[0].DisabledReason != nil {
		t.Fatal("automatic read was not scheduled", result, err)
	}
	deadline := time.Now().Add(time.Second)
	for {
		scheduler.mu.Lock()
		_, pending := scheduler.pending[provider]
		until := scheduler.autoNext[provider]
		scheduler.mu.Unlock()
		if !pending && until.After(time.Now().Add(10*time.Second)) && until.Before(time.Now().Add(time.Minute)) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("automatic read was not held: pending=%v until=%v", pending, until)
		}
		time.Sleep(5 * time.Millisecond)
	}
	// The held read leaves no job in the way of one the user asks for.
	if result, _, err := scheduler.Request(context.Background(), params); err != nil || result[0].DisabledReason != nil {
		t.Fatal("requested read was refused", result, err)
	}
	select {
	case <-ran:
		t.Fatal("requested read ran during the operation")
	case <-time.After(3 * credentialHoldPoll):
	}
	active.Store(false)
	select {
	case <-ran:
	case <-time.After(time.Second):
		t.Fatal("requested read did not run after the operation")
	}
}

func TestHeldAutomaticReadIsReportedDeferred(t *testing.T) {
	backend, basePaths, _ := refreshFixture(t, consent.ScopeClaudeAccountUsageSavedLogin)
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	paths := func(admission consent.Admission) quota.Paths {
		p := basePaths(admission)
		p.ReaderAccess = &quota.ReaderAccess{Grants: map[string]quota.ReaderGrant{"claude": {
			SavedLogin: true, Keychain: true, Generation: "synthetic",
			Credential: func(context.Context) ([]byte, string) { return nil, "unavailable" },
			Profiles:   []quota.ReaderProfile{{Root: filepath.Join(home, ".claude")}},
		}}}
		return p
	}
	scheduler := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths,
		CredentialHold: func(string) (bool, time.Time) { return true, time.Time{} },
		Run:            func(context.Context, quota.Paths, string, time.Time) error { return nil },
	})
	defer scheduler.Close()
	params := wire.RefreshRequestParams{Scopes: []string{consent.ScopeClaudeAccountUsageSavedLogin}}
	if result, _, err := scheduler.request(context.Background(), params, true); err != nil || result[0].DisabledReason != nil {
		t.Fatal("automatic read was not scheduled", result, err)
	}
	deadline := time.Now().Add(time.Second)
	for {
		decisions := scheduler.Decisions()
		if len(decisions) > 0 {
			last := decisions[len(decisions)-1]
			if last.Outcome != wire.RefreshDecisionOutcome(refreshDeferred) || last.Reason != wire.RefreshDecisionReason(refreshInFlight) {
				t.Fatalf("held read reported as %+v", last)
			}
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("no decision for the held read")
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func heldReadScheduler(t *testing.T, hold func(string) (bool, time.Time), plan func(quota.Paths, string, time.Time) (quota.ScopeRefreshPlan, error)) (*RefreshScheduler, chan struct{}) {
	t.Helper()
	backend, basePaths, _ := refreshFixture(t, consent.ScopeClaudeAccountUsageSavedLogin)
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	paths := func(admission consent.Admission) quota.Paths {
		p := basePaths(admission)
		p.ReaderAccess = &quota.ReaderAccess{Grants: map[string]quota.ReaderGrant{"claude": {
			SavedLogin: true, Keychain: true, Generation: "synthetic",
			Credential: func(context.Context) ([]byte, string) { return nil, "unavailable" },
			Profiles:   []quota.ReaderProfile{{Root: filepath.Join(home, ".claude")}},
		}}}
		return p
	}
	ran := make(chan struct{}, 2)
	scheduler := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths, Plan: plan, CredentialHold: hold,
		Run: func(context.Context, quota.Paths, string, time.Time) error {
			ran <- struct{}{}
			return nil
		},
	})
	t.Cleanup(scheduler.Close)
	return scheduler, ran
}

func expectRead(t *testing.T, ran chan struct{}) {
	t.Helper()
	select {
	case <-ran:
	case <-time.After(2 * time.Second):
		t.Fatal("the requested read was lost to a held automatic one")
	}
}

// A refresh the user asks for while an automatic job holds the provider's slot must not vanish
// with that job when it is held.
func TestRequestedRefreshSurvivesAutomaticJobInTheQueue(t *testing.T) {
	at := time.Now().Add(150 * time.Millisecond)
	scheduler, ran := heldReadScheduler(t, func(string) (bool, time.Time) { return false, time.Now().Add(time.Minute) },
		func(quota.Paths, string, time.Time) (quota.ScopeRefreshPlan, error) {
			return quota.ScopeRefreshPlan{Provider: "claude", At: at, BudgetKnown: true, Admitted: true}, nil
		})
	params := wire.RefreshRequestParams{Scopes: []string{consent.ScopeClaudeAccountUsageSavedLogin}}
	if _, _, err := scheduler.request(context.Background(), params, true); err != nil {
		t.Fatal(err)
	}
	if _, _, err := scheduler.Request(context.Background(), params); err != nil {
		t.Fatal(err)
	}
	expectRead(t, ran)
}

func TestRequestedRefreshSurvivesAutomaticJobBeingHeld(t *testing.T) {
	entered, release := make(chan struct{}), make(chan struct{})
	var once sync.Once
	scheduler, ran := heldReadScheduler(t, func(string) (bool, time.Time) {
		once.Do(func() { close(entered); <-release })
		return false, time.Now().Add(time.Minute)
	}, nil)
	params := wire.RefreshRequestParams{Scopes: []string{consent.ScopeClaudeAccountUsageSavedLogin}}
	if _, _, err := scheduler.request(context.Background(), params, true); err != nil {
		t.Fatal(err)
	}
	<-entered
	if _, _, err := scheduler.Request(context.Background(), params); err != nil {
		t.Fatal(err)
	}
	close(release)
	expectRead(t, ran)
}

// The request lands between the worker's last look at the flag and its release of the slot. The
// clock is the seam: the third reading after the hold is the one in that gap on the old code.
func TestRequestedRefreshInHeldJobCleanupIsNotLost(t *testing.T) {
	backend, basePaths, _ := refreshFixture(t, consent.ScopeClaudeAccountUsageSavedLogin)
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	paths := func(admission consent.Admission) quota.Paths {
		p := basePaths(admission)
		p.ReaderAccess = &quota.ReaderAccess{Grants: map[string]quota.ReaderGrant{"claude": {
			SavedLogin: true, Keychain: true, Generation: "synthetic",
			Credential: func(context.Context) ([]byte, string) { return nil, "unavailable" },
			Profiles:   []quota.ReaderProfile{{Root: filepath.Join(home, ".claude")}},
		}}}
		return p
	}
	params := wire.RefreshRequestParams{Scopes: []string{consent.ScopeClaudeAccountUsageSavedLogin}}
	var readings atomic.Int32
	var scheduler *RefreshScheduler
	ran := make(chan struct{}, 2)
	ready, fired := make(chan struct{}), make(chan struct{})
	reader, slotTaken := "", false
	scheduler = NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths,
		CredentialHold: func(string) (bool, time.Time) {
			readings.CompareAndSwap(0, 1)
			return false, time.Now().Add(time.Minute)
		},
		Now: func() time.Time {
			if readings.Load() > 0 && readings.Add(1) == 4 {
				<-ready
				// The caller's frame: Now's closure, RefreshScheduler.now, then the reader.
				pc, _, _, _ := runtime.Caller(2)
				reader = runtime.FuncForPC(pc).Name()
				result, _, err := scheduler.Request(context.Background(), params)
				if err != nil {
					t.Error(err)
				}
				// The held job still has the slot, and the request is remembered beside it.
				scheduler.mu.Lock()
				_, pending := scheduler.pending["claude"]
				_, queued := scheduler.scheduled["claude"]
				slotTaken = len(result) == 1 && pending && !queued && scheduler.requested["claude"]
				scheduler.mu.Unlock()
				close(fired)
			}
			return time.Now()
		},
		Run: func(context.Context, quota.Paths, string, time.Time) error {
			ran <- struct{}{}
			return nil
		},
	})
	t.Cleanup(scheduler.Close)
	close(ready)
	if _, _, err := scheduler.request(context.Background(), params, true); err != nil {
		t.Fatal(err)
	}
	select {
	case <-fired:
	case <-time.After(2 * time.Second):
		t.Fatal("seam moved: the clock was not read a third time after the hold")
	}
	if !strings.HasSuffix(reader, ".(*RefreshScheduler).run.func1") || !slotTaken {
		t.Fatalf("seam moved: the request fired from %q with slot taken=%v, not in the held job's cleanup", reader, slotTaken)
	}
	expectRead(t, ran)
	scheduler.mu.Lock()
	defer scheduler.mu.Unlock()
	if scheduler.requested["claude"] {
		t.Fatal("stale requested flag")
	}
}
