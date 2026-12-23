//go:build darwin || linux

// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// macrevb-1218-5: a live retry snapshotted an owed Forget, waited for the reader lock outside
// the consent lock, and then erased even though a confirmed reset, a new-epoch grant and a fresh
// capture had happened meanwhile. Invariant: erasure authority never outlives the store epoch
// (or the obligation) that granted it; a stale retry deletes nothing admitted afterwards, while
// an authorized retry still erases without holding up a foreground Deny.
func TestReviewRetryCannotEraseARecoveredProfilesNewCapture(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("MODELPLAN_READERS", "automatic")
	consent.SetReadOnlyProcess(false)
	cache := filepath.Join(home, "cache")
	observed := filepath.Join(cache, "observed")
	if err := os.MkdirAll(observed, 0700); err != nil {
		t.Fatal(err)
	}
	capture := filepath.Join(observed, "history-v1-zai-"+strings.Repeat("ab", 32)+".json")
	write := func(body string) {
		t.Helper()
		if err := os.WriteFile(capture, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	scope := consent.ScopeZaiLocalHistory
	failFast := consent.GrantHooks{Cleanup: func(string, bool) error { return errors.New("reader lock busy") }}
	admit := consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) { return consent.Record{}, nil }, Cleanup: failFast.Cleanup}
	entered := make(chan struct{}, 4)
	// The production erasure hook (cmd/modelplan/app_server.go), with an entry signal.
	erase := func(scope string, forget bool, guard consent.EraseGuard) error {
		entered <- struct{}{}
		return quota.EraseScopeGuarded(quota.Paths{Cache: cache}, scope, forget, guard)
	}
	forgetOwed := func(id string) {
		t.Helper()
		s, err := consent.Load(consent.Path())
		if err != nil {
			t.Fatal(err)
		}
		r, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: id, ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation, ConsentTextVersion: consent.TextVersion, Forget: []string{scope}}, failFast)
		if err != nil || r.Code != "cleanup_pending" {
			t.Fatal("forget did not leave erasure owed", r, err)
		}
	}
	startRetry := func() (chan error, func()) {
		t.Helper()
		reader, err := consent.ReaderLock() // a running reader pauses the retry before erasure
		if err != nil {
			t.Fatal(err)
		}
		done := make(chan error, 1)
		go func() { done <- consent.RetryCleanup(consent.Path(), erase) }()
		select {
		case <-entered: // the retry holds its snapshot and waits for the reader lock
		case <-time.After(5 * time.Second):
			reader()
			t.Fatal("retry never reached erasure")
		}
		return done, reader
	}
	wait := func(done chan error) {
		t.Helper()
		select {
		case err := <-done:
			if err != nil {
				t.Fatal(err)
			}
		case <-time.After(10 * time.Second):
			t.Fatal("retry did not finish")
		}
	}

	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	write("old-epoch")
	forgetOwed("forget-old")

	// 1. Stale retry: reset, grant in the new epoch and capture while it waits.
	done, reader := startRetry()
	reset, err := consent.Reset(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	grant, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "grant-new", ExpectStoreEpoch: reset.StoreEpoch, ExpectGeneration: reset.Generation, ConsentTextVersion: consent.TextVersion, Allow: []string{scope}}, admit)
	if err != nil || !grant.Committed {
		reader()
		t.Fatal("new-epoch grant failed", grant, err)
	}
	write("new-epoch") // the running reader commits a fresh capture under its lock
	reader()
	wait(done)
	if body, err := os.ReadFile(capture); err != nil || string(body) != "new-epoch" {
		t.Fatalf("stale retry erased the recovered profile's new capture: %q %v", body, err)
	}

	// 2. Authorized retry in the current epoch: it erases, and a foreground Deny commits meanwhile.
	forgetOwed("forget-new")
	done, reader = startRetry()
	current, err := consent.Load(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	began := time.Now()
	deny, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "deny-gemini", ExpectStoreEpoch: current.StoreEpoch, ExpectGeneration: current.Generation, Deny: []string{consent.ScopeGeminiAccountUsageSavedLogin}}, failFast)
	if err != nil || !deny.Committed || time.Since(began) > time.Second {
		reader()
		t.Fatal("foreground deny waited on background erasure", deny, err, time.Since(began))
	}
	reader()
	wait(done)
	if _, err := os.Stat(capture); !os.IsNotExist(err) {
		t.Fatal("authorized retry did not erase the owed capture", err)
	}
	// The Deny moved the fence, so the first pass leaves its bookkeeping; the next one clears it.
	if err := consent.RetryCleanup(consent.Path(), func(scope string, forget bool, guard consent.EraseGuard) error {
		return quota.EraseScopeGuarded(quota.Paths{Cache: cache}, scope, forget, guard)
	}); err != nil {
		t.Fatal(err)
	}
	if owed := owedScopes(t); len(owed) != 0 {
		t.Fatal("authorized erasure still owed", owed)
	}
}

// macrevd-1905-2: initialization must stay inside the native client's 30-second budget even
// when each owed erase would independently spend two seconds waiting for a shared lock.
func TestReview1905StartupBudgetWithOwedScopes(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("MODELPLAN_READERS", "automatic")
	consent.SetReadOnlyProcess(false)
	cache := filepath.Join(home, "cache")
	observed := filepath.Join(cache, "observed")
	if err := os.MkdirAll(observed, 0700); err != nil {
		t.Fatal(err)
	}
	marker := filepath.Join(observed, "pace.lock")
	unlock, ok := consent.TryCacheLock(marker)
	if !ok {
		t.Fatal("could not hold the cache lock")
	}
	release := sync.OnceFunc(unlock)
	defer release()
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	var scopes []string
	for _, d := range consent.Definitions() {
		if d.Class != consent.Local && d.Requires == "" {
			scopes = append(scopes, d.ID)
		}
	}
	if len(scopes) < 16 {
		t.Fatalf("need at least 16 scopes that take the observed locks, got %v", scopes)
	}
	scopes = scopes[:16]
	receipt, err := consent.ApplyGrant(consent.Path(), consent.Grant{
		RequestID: "startup-owed", ExpectStoreEpoch: state.StoreEpoch,
		ExpectGeneration: state.Generation, ConsentTextVersion: consent.TextVersion, Deny: scopes,
	}, consent.GrantHooks{Cleanup: func(string, bool) error { return consent.ErrBusy }})
	if err != nil || len(receipt.CleanupPending) != len(scopes) {
		t.Fatalf("expected %d owed scopes, got %+v, %v", len(scopes), receipt, err)
	}

	blocked := make(chan struct{}, 1)
	config := reviewConfig(home, false, nil)
	config.Cleanup = func(scope string, forget bool, guard consent.EraseGuard) error {
		err := quota.EraseScopeGuarded(quota.Paths{Cache: cache}, scope, forget, guard)
		if err != nil {
			select {
			case blocked <- struct{}{}:
			default:
			}
		}
		return err
	}
	start := time.Now()
	backend, err := NewSharedBackend(config)
	if err != nil {
		t.Fatal(err)
	}
	client := startClient(t, Config{Backend: backend})
	client.initialize(t)
	if elapsed := time.Since(start); elapsed >= 30*time.Second {
		t.Fatalf("initialize exceeded client budget with %d owed scopes: %s", len(scopes), elapsed)
	}
	select {
	case <-blocked:
	case <-time.After(10 * time.Second):
		t.Fatal("cleanup never attempted the held lock")
	}
	if got := owedScopes(t); len(got) != len(scopes) {
		t.Fatalf("blocked erasures must stay owed, got %v", got)
	}
	release()
	deadline := time.Now().Add(10 * time.Second)
	for ; time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		if len(owedScopes(t)) == 0 && !backend.cleanupBusy.Load() {
			return
		}
	}
	t.Fatalf("erasure still owed after releasing the marker: %v", owedScopes(t))
}

func TestLegacyCleanupRemainsVisibleWithDisabledConnection(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("MODELPLAN_READERS", "automatic")
	consent.SetReadOnlyProcess(false)
	file := consent.Path()
	if _, err := consent.EnsureStore(file); err != nil {
		t.Fatal(err)
	}
	if err := consent.Change(file, func(s *consent.State) error {
		if err := consent.Set(s, "copilot", false, "", "", time.Now()); err != nil {
			return err
		}
		s.Requests[consent.ReceiptKey(s.StoreEpoch, "legacy-revoke")] = consent.Receipt{
			RequestHash:   strings.Repeat("a", 64),
			Result:        json.RawMessage(`{"ok":false,"error":"cleanup_pending"}`),
			PendingForget: []string{"copilot"},
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	paths := quota.Paths{Cache: filepath.Join(home, "cache"), ConnectionsFile: filepath.Join(home, "connections.json")}
	if err := quota.SetConnection(paths.ConnectionsFile, quota.QuotaSource{Provider: "copilot", Backend: quota.BackendNative}); err != nil {
		t.Fatal(err)
	}
	config := reviewConfig(home, false, nil)
	config.Paths = func(a consent.Admission) quota.Paths {
		p := paths
		p.Admission = &a
		return p
	}
	backend, err := NewSharedBackend(config)
	if err != nil {
		t.Fatal(err)
	}
	assertRow := func(want rows.Code) {
		t.Helper()
		view, err := backend.Get(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		for _, row := range view.Projection.Rows {
			if row.ID == "copilot" {
				if row.Reason.Code != want || len(row.Accounts) != 0 {
					t.Fatalf("Copilot reason %q, accounts %d; want %q and no accounts", row.Reason.Code, len(row.Accounts), want)
				}
				return
			}
		}
		t.Fatal("missing Copilot row")
	}
	assertRow(rows.CodeCleanupPending)
	if err := consent.RetryCleanup(file, func(string, bool, consent.EraseGuard) error { return nil }); err != nil {
		t.Fatal(err)
	}
	assertRow(rows.CodeNotAdmitted)
}

func TestDisconnectCleanupRestartsRegrantedHistoryWork(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("MODELPLAN_READERS", "automatic")
	consent.SetReadOnlyProcess(false)
	file := consent.Path()
	if err := consent.Change(file, func(s *consent.State) error {
		if err := consent.Set(s, "claude", false, "", "", time.Now()); err != nil {
			return err
		}
		s.QueueDisconnectCleanup("claude")
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	state, err := consent.Load(file)
	if err != nil {
		t.Fatal(err)
	}
	grant := consent.Grant{RequestID: "regrant", ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation, ConsentTextVersion: consent.TextVersion, Allow: []string{consent.ScopeClaudeLocalHistory}}
	if receipt, err := consent.ApplyGrant(file, grant, consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) {
		return consent.Record{ReaderID: "native:claude", Backend: "native"}, nil
	}}); err != nil || !receipt.Committed {
		t.Fatalf("grant did not commit: %+v, %v", receipt, err)
	}
	calls := 0
	config := reviewConfig(home, false, func(string, bool) error { return errors.New("cleanup busy") })
	config.Granted = func() { calls++ }
	backend, err := NewSharedBackend(config)
	if err != nil {
		t.Fatal(err)
	}
	backend.cleanupBusy.Store(true) // Another process handles cleanup.
	steps := backend.IdleSteps()
	steps.Watch(time.Now())
	if calls != 0 {
		t.Fatal("history work started while cleanup was pending")
	}
	if err := consent.RetryCleanup(file, func(_ string, _ bool, guard consent.EraseGuard) error { return guard.Check() }); err != nil {
		t.Fatal(err)
	}
	steps.Watch(time.Now())
	steps.Watch(time.Now())
	if calls != 1 {
		t.Fatalf("history work was not resumed exactly once: %d", calls)
	}
}

func TestScopedAndDisconnectCleanupRestartRegrantedHistoryWork(t *testing.T) {
	const scope = consent.ScopeClaudeLocalHistory
	const finishInChild = "MODELPLAN_TEST_HISTORY_CLEANUP_FINISH"
	complete := func(t *testing.T, id string) {
		t.Helper()
		if err := consent.RetryCleanup(consent.Path(), func(owed string, _ bool, guard consent.EraseGuard) error {
			if owed != id {
				return consent.ErrBusy
			}
			return guard.Check()
		}); err != nil || consent.Capture().CleanupPending(id) {
			t.Fatalf("cleanup of %s did not complete: %v", id, err)
		}
	}
	if id := os.Getenv(finishInChild); id != "" {
		complete(t, id)
		return
	}
	for _, tc := range []struct {
		name, first, last string
		external, revoked bool
	}{
		{name: "disconnect first", first: "claude", last: scope},
		{name: "scope first", first: scope, last: "claude"},
		{name: "external scope completion", first: "claude", last: scope, external: true},
		{name: "revoked while waiting", first: "claude", last: scope, revoked: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			home := t.TempDir()
			t.Setenv("HOME", home)
			t.Setenv("MODELPLAN_READERS", "automatic")
			consent.SetReadOnlyProcess(false)
			file := consent.Path()
			if _, err := consent.EnsureStore(file); err != nil {
				t.Fatal(err)
			}
			apply := func(grant consent.Grant, cleanup func(string, bool) error) consent.GrantReceipt {
				t.Helper()
				state, _ := consent.Current()
				grant.ExpectStoreEpoch, grant.ExpectGeneration = state.StoreEpoch, state.Generation
				grant.ConsentTextVersion = consent.TextVersion
				receipt, err := consent.ApplyGrant(file, grant, consent.GrantHooks{
					Admit: func(consent.ScopeDefinition) (consent.Record, error) {
						return consent.Record{ReaderID: "native:claude", Backend: "native"}, nil
					}, Cleanup: cleanup,
				})
				if err != nil || !receipt.Committed {
					t.Fatalf("grant did not commit: %+v, %v", receipt, err)
				}
				return receipt
			}
			if receipt := apply(consent.Grant{RequestID: "forget", Forget: []string{scope}}, nil); receipt.Code != "cleanup_pending" {
				t.Fatalf("Forget did not leave cleanup pending: %+v", receipt)
			}
			if err := consent.Change(file, func(s *consent.State) error {
				if err := consent.Set(s, "claude", false, "", "", time.Now()); err != nil {
					return err
				}
				s.QueueDisconnectCleanup("claude")
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			apply(consent.Grant{RequestID: "regrant", Allow: []string{scope, consent.ScopeClaudeAccountUsageSavedLogin}}, nil)
			wakes, reads := 0, 0
			config := reviewConfig(home, false, func(string, bool) error { return consent.ErrBusy })
			readAllowed := func() bool {
				_, access := localusage.ProductionHistoryAccess(home, "claude", false)
				return access.Allowed
			}
			config.Granted = func() {
				wakes++
				if readAllowed() {
					reads++
				}
			}
			backend, err := NewSharedBackend(config)
			if err != nil {
				t.Fatal(err)
			}
			backend.cleanupStop.Store(true) // The test controls when each obligation completes.
			steps := backend.IdleSteps()
			now := time.Now()
			steps.Watch(now)
			if tc.revoked {
				apply(consent.Grant{RequestID: "revoke-again", Deny: []string{scope}}, func(string, bool) error { return nil })
			}
			complete(t, tc.first)
			steps.Watch(now.Add(time.Second))
			if wakes != 0 || reads != 0 || readAllowed() {
				t.Errorf("history admitted or woken with an obligation still pending: wakes=%d reads=%d", wakes, reads)
			}
			if tc.external {
				exe, err := os.Executable()
				if err != nil {
					t.Fatal(err)
				}
				ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
				defer cancel()
				cmd := exec.CommandContext(ctx, exe, "-test.run=^TestScopedAndDisconnectCleanupRestartRegrantedHistoryWork$")
				cmd.Env = append(os.Environ(), finishInChild+"="+tc.last)
				if out, err := cmd.CombinedOutput(); err != nil {
					t.Fatalf("external cleanup: %v\n%s", err, out)
				}
			} else {
				complete(t, tc.last)
			}
			before := wakes
			steps.Watch(now.Add(4 * time.Second))
			steps.Watch(now.Add(5 * time.Second))
			want := 1
			if tc.revoked {
				want = 0
			}
			if wakes-before != want || reads != want || readAllowed() != !tc.revoked {
				t.Errorf("last cleanup: new wakes=%d reads=%d allowed=%v, want %d", wakes-before, reads, readAllowed(), want)
			}
		})
	}
}
