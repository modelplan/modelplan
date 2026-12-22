// SPDX-License-Identifier: MIT
package consent_test

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/history"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

func TestForgetCompletesWithOldCleanupMarkers(t *testing.T) {
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" {
		t.Skip("legacy process-image proof unavailable on this platform")
	}
	consent.SetLegacyCacheQuiescenceForTest(t, func() bool { return true })
	for _, name := range []string{"native.lock", "codexbar.lock", "codex-account.lock", "cycles.lock", "pace.lock"} {
		t.Run(name, func(t *testing.T) {
			t.Setenv("HOME", t.TempDir())
			t.Setenv("USERPROFILE", os.Getenv("HOME"))
			cache := t.TempDir()
			observed := filepath.Join(cache, "observed")
			if err := os.MkdirAll(observed, 0700); err != nil {
				t.Fatal(err)
			}
			marker := filepath.Join(observed, name)
			if err := os.WriteFile(marker, nil, 0600); err != nil {
				t.Fatal(err)
			}
			old := time.Now().Add(-24 * time.Hour)
			if err := os.Chtimes(marker, old, old); err != nil {
				t.Fatal(err)
			}
			capture := filepath.Join(observed, "codex-account.json")
			if err := os.WriteFile(capture, []byte(`{"schemaVersion":1}`), 0600); err != nil {
				t.Fatal(err)
			}
			p := quota.Paths{Cache: cache}
			var err error
			if name == "codex-account.lock" {
				err = quota.EraseScope(p, consent.ScopeCodexRuntimeUsage, true)
			} else {
				err = quota.ForgetTool(p, "codex")
			}
			if err != nil {
				t.Fatal("orphan marker blocked Forget", err)
			}
			if _, err := os.Stat(capture); !os.IsNotExist(err) {
				t.Fatal("Forgotten capture was left on disk", err)
			}
		})
	}
}

func TestLegacyMarkersRecoverHistoryRecording(t *testing.T) {
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" {
		t.Skip("legacy process-image proof unavailable on this platform")
	}
	consent.SetLegacyCacheQuiescenceForTest(t, func() bool { return true })
	t.Setenv("MODELPLAN_HISTORY", "")
	cache := t.TempDir()
	observed := filepath.Join(cache, "observed")
	if err := os.MkdirAll(observed, 0700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"cycles.lock", "pace.lock"} {
		marker := filepath.Join(observed, name)
		if err := os.WriteFile(marker, nil, 0600); err != nil {
			t.Fatal(err)
		}
		old := time.Now().Add(-time.Hour)
		if err := os.Chtimes(marker, old, old); err != nil {
			t.Fatal(err)
		}
	}
	at := time.Now().UTC()
	reset, used := at.Add(time.Hour), 20.0
	report := quota.Report{Accounts: []quota.Account{{Source: "claude-code", Windows: []quota.Window{{Kind: "five_hour", UsedPercent: &used, ObservedAt: at, ResetsAt: &reset}}}}}
	if err := history.Observe(cache, report, at); err != nil {
		t.Fatal(err)
	}
	if ledger := history.Load(cache); len(ledger.Cycles) != 1 {
		t.Fatalf("cycles not recorded: %+v", ledger)
	}
	if ledger, ok := history.LoadPace(cache); !ok || len(ledger.Cycles) != 1 {
		t.Fatalf("pace not recorded: %+v", ledger)
	}
}

func TestLegacyMarkerLeavesForgetOwedUntilQuiescent(t *testing.T) {
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" {
		t.Skip("legacy process-image proof unavailable on this platform")
	}
	t.Setenv("HOME", t.TempDir())
	t.Setenv("USERPROFILE", os.Getenv("HOME"))
	cache := t.TempDir()
	observed := filepath.Join(cache, "observed")
	if err := os.MkdirAll(observed, 0700); err != nil {
		t.Fatal(err)
	}
	marker := filepath.Join(observed, "pace.lock")
	if err := os.WriteFile(marker, nil, 0600); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-time.Hour)
	if err := os.Chtimes(marker, old, old); err != nil {
		t.Fatal(err)
	}
	capture := filepath.Join(observed, "claude-code.json")
	original := []byte(`{"schemaVersion":1}`)
	if err := os.WriteFile(capture, original, 0600); err != nil {
		t.Fatal(err)
	}
	quiescent := false
	consent.SetLegacyCacheQuiescenceForTest(t, func() bool { return quiescent })
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	p := quota.Paths{Cache: cache}
	receipt, err := consent.ApplyGrant(consent.Path(), consent.Grant{
		RequestID: "legacy-lock-forget", ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation,
		ConsentTextVersion: consent.TextVersion, Forget: []string{consent.ScopeClaudeLocalHistory},
	}, consent.GrantHooks{Cleanup: func(scope string, forget bool) error { return quota.EraseScope(p, scope, forget) }})
	if err != nil || len(receipt.CleanupPending) != 1 {
		t.Fatalf("expected one owed erase: %+v %v", receipt, err)
	}
	if data, err := os.ReadFile(capture); err != nil || string(data) != string(original) {
		t.Fatalf("blocked erase touched capture: %s %v", data, err)
	}
	if _, err := os.Stat(marker); err != nil {
		t.Fatal("unproved marker removed", err)
	}
	quiescent = true
	if err := consent.RetryCleanup(consent.Path(), func(scope string, forget bool, guard consent.EraseGuard) error {
		return quota.EraseScopeGuarded(p, scope, forget, guard)
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(capture); !os.IsNotExist(err) {
		t.Fatal("retry left capture", err)
	}
	state, err = consent.Load(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range state.Requests {
		if len(r.PendingForget) != 0 {
			t.Fatal("cleanup still owed after successful retry")
		}
	}
}
