// SPDX-License-Identifier: MIT
package quota

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// A try-lock cleanup lost every retry to a short-lived holder (the engine's own activity observer or a
// history writer). The erase must wait a bounded time for the holder instead of failing at once.
func TestCleanupLocksWaitForShortHolder(t *testing.T) {
	names := []string{"native.lock", "codexbar.lock", "cycles.lock", "pace.lock"}
	t.Run("lock file", func(t *testing.T) {
		cache := t.TempDir()
		observed := filepath.Join(cache, "observed")
		if err := os.MkdirAll(observed, 0o700); err != nil {
			t.Fatal(err)
		}
		held := filepath.Join(observed, "cycles.lock")
		if err := os.WriteFile(held, nil, 0o600); err != nil {
			t.Fatal(err)
		}
		time.AfterFunc(200*time.Millisecond, func() { os.Remove(held) })
		release, ok := acquireCleanupLocks(cache, observed, names, 5*time.Second)
		if !ok {
			t.Fatal("erase gave up on a lock file released after 200 ms")
		}
		release()
		for _, n := range names {
			if _, err := os.Stat(filepath.Join(observed, n)); !os.IsNotExist(err) {
				t.Fatal("lock file left behind", n)
			}
		}
	})
	t.Run("ledger lock", func(t *testing.T) {
		cache := t.TempDir()
		observed := filepath.Join(cache, "observed")
		if err := os.MkdirAll(observed, 0o700); err != nil {
			t.Fatal(err)
		}
		unlock, ok := speed.LockLedgersForCleanup(cache)
		if !ok {
			t.Fatal("setup lock")
		}
		time.AfterFunc(200*time.Millisecond, unlock)
		release, ok := acquireCleanupLocks(cache, observed, names, 5*time.Second)
		if !ok {
			t.Fatal("erase gave up on a ledger lock released after 200 ms")
		}
		release()
	})
	t.Run("bounded", func(t *testing.T) {
		cache := t.TempDir()
		observed := filepath.Join(cache, "observed")
		if err := os.MkdirAll(observed, 0o700); err != nil {
			t.Fatal(err)
		}
		marker := filepath.Join(observed, "pace.lock")
		if err := os.WriteFile(marker, []byte("unknown owner"), 0o600); err != nil {
			t.Fatal(err)
		}
		old := time.Now().Add(-time.Hour)
		if err := os.Chtimes(marker, old, old); err != nil {
			t.Fatal(err)
		}
		if _, ok := acquireCleanupLocks(cache, observed, names, 100*time.Millisecond); ok {
			t.Fatal("age alone cannot prove a legacy marker was abandoned")
		}
		if _, err := os.Stat(marker); err != nil {
			t.Fatalf("cleanup removed the legacy marker: %v", err)
		}
		for _, n := range names[:3] {
			if _, err := os.Stat(filepath.Join(observed, n)); !os.IsNotExist(err) {
				t.Fatal("partial locks kept while waiting", n)
			}
		}
	})
}

// macrevd-1905-1: a reset can replace the store after the first guard check while the erase
// waits for an observed lock. The old retry must leave the capture byte-for-byte intact.
func TestReview1905ResetDuringCleanupLockWait(t *testing.T) {
	for _, reset := range []bool{true, false} {
		name := "same epoch"
		if reset {
			name = "reset epoch"
		}
		t.Run(name, func(t *testing.T) {
			home := t.TempDir()
			t.Setenv("HOME", home)
			t.Setenv("MODELPLAN_READERS", "automatic")
			cache := filepath.Join(home, "cache")
			observed := filepath.Join(cache, "observed")
			if err := os.MkdirAll(observed, 0700); err != nil {
				t.Fatal(err)
			}
			capture := filepath.Join(observed, "copilot-v1.json")
			original := []byte("{\"pools\":[],\"goodGeneration\":1}\n")
			if err := os.WriteFile(capture, original, 0600); err != nil {
				t.Fatal(err)
			}
			marker := filepath.Join(observed, "pace.lock")
			if err := os.WriteFile(marker, nil, 0600); err != nil {
				t.Fatal(err)
			}
			file := consent.Path()
			state, err := consent.EnsureStore(file)
			if err != nil {
				t.Fatal(err)
			}
			scope := consent.ScopeCopilotRuntimeUsage
			receipt, err := consent.ApplyGrant(file, consent.Grant{
				RequestID: "deny-copilot", ExpectStoreEpoch: state.StoreEpoch,
				ExpectGeneration: state.Generation, ConsentTextVersion: consent.TextVersion, Deny: []string{scope},
			}, consent.GrantHooks{Cleanup: func(string, bool) error { return consent.ErrBusy }})
			if err != nil || len(receipt.CleanupPending) != 1 {
				t.Fatalf("expected one owed erase, got %+v, %v", receipt, err)
			}
			checked := make(chan struct{})
			result := make(chan error, 1)
			done := make(chan error, 1)
			go func() {
				done <- consent.RetryCleanup(file, func(scope string, forget bool, guard consent.EraseGuard) error {
					first := true
					err := EraseScopeGuarded(Paths{Cache: cache}, scope, forget, func() error {
						err := guard.Check()
						if first && err == nil {
							first = false
							close(checked)
						}
						return err
					})
					result <- err
					return err
				})
			}()
			defer func() {
				_ = os.Remove(marker)
				if err := <-done; err != nil {
					t.Error(err)
				}
			}()
			select {
			case <-checked:
			case <-time.After(5 * time.Second):
				t.Fatal("retry never passed its initial guard")
			}
			if reset {
				if _, err := consent.Reset(file); err != nil {
					t.Fatal(err)
				}
			}
			if err := os.Remove(marker); err != nil {
				t.Fatal(err)
			}
			err = <-result
			got, readErr := os.ReadFile(capture)
			if readErr != nil {
				t.Fatal(readErr)
			}
			if reset {
				if !errors.Is(err, consent.ErrChanged) || !bytes.Equal(got, original) {
					t.Fatalf("stale erase returned %v and left %q, want consent changed and %q", err, got, original)
				}
			} else if err != nil || string(got) != `{"availability":"consent_required"}` {
				t.Fatalf("authorized erase returned %v and left %q", err, got)
			}
		})
	}
}

// A saved-login Forget erases the source capture and two derived ledgers. A busy
// second ledger must leave both the capture and the first ledger intact.
func TestReview1905SavedLoginCleanupLocksBeforeErase(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	cache := t.TempDir()
	observed := filepath.Join(cache, "observed")
	if err := os.MkdirAll(observed, 0700); err != nil {
		t.Fatal(err)
	}
	files := map[string]string{
		"codex-account.json": `{"schemaVersion":1,"route":"oauth"}`,
		"cycles.json":        `{"schemaVersion":1,"cycles":[{"source":"codex"}]}`,
		"pace.lock":          "",
	}
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(observed, name), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	err := EraseScope(Paths{Cache: cache}, consent.ScopeCodexAccountUsageSavedLogin, true)
	if err == nil {
		t.Fatal("persistent lock must leave the erase owed")
	}
	for name, want := range files {
		got, err := os.ReadFile(filepath.Join(observed, name))
		if err != nil || string(got) != want {
			t.Errorf("busy cleanup changed %s: got %q, %v", name, got, err)
		}
	}
}
