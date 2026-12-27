// SPDX-License-Identifier: MIT
package quota_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/history"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

func TestMP01CodexFallbackDoesNotCarrySavedLoginQuota(t *testing.T) {
	for _, tc := range []struct {
		name   string
		forget bool
	}{
		{"revoke", false},
		{"forget", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("MODELPLAN_HISTORY", "")
			at := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
			cache, read, reject := quota.CodexScopeReplayForTest(t, at)
			read(at)
			if err := history.Observe(cache, quota.Report{}, at); err != nil {
				t.Fatal(err)
			}
			report := quota.Report{}
			quota.ApplyCodexAccountForTest(&report, cache, at)
			if len(report.Accounts) != 1 || len(report.Accounts[0].Windows) != 1 || report.Accounts[0].Windows[0].Kind != "weekly" {
				t.Fatalf("fixture did not read the weekly saved-login window: %+v", report.Accounts)
			}
			// Record only after the handoff. This reproduces a derived row
			// with the fallback's runtime provenance if the scopes mix.
			reject()
			now := at.Add(10 * time.Minute)
			read(now)
			report = quota.Report{}
			quota.ApplyCodexAccountForTest(&report, cache, now)
			if err := history.Observe(cache, report, now); err != nil {
				t.Fatal(err)
			}

			withdrawSavedLogin(t, cache, tc.forget)
			assertMP01RuntimeOnly(t, cache, now)
			for _, c := range history.Load(cache).Cycles {
				if c.Source == "codex" && c.Kind == "weekly" {
					t.Error("weekly saved-login cycle remains readable")
				}
			}
			pace := mustPace(t, cache)
			for _, c := range pace.Cycles {
				if c.Source == "codex" && c.Kind == "weekly" {
					t.Error("weekly saved-login pace remains readable")
				}
			}
			if tc.forget {
				for _, path := range []string{history.Path(cache), history.PacePath(cache)} {
					got := ledgerRows(t, path)
					if len(got) != 1 || got[0].Kind != "five_hour" {
						t.Errorf("%s: Forget should leave only the runtime cycle, got %v", filepath.Base(path), got)
					}
				}
			}
		})
	}
}

func TestUnchangedSavedLoginSwitchKeepsHistoryProvenance(t *testing.T) {
	t.Setenv("MODELPLAN_HISTORY", "")
	start := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	cache, read, reject := quota.CodexScopeReplayForTest(t, start)
	reject()
	read(start)
	var report quota.Report
	quota.ApplyCodexAccountForTest(&report, cache, start)
	if len(report.Accounts) != 1 || len(report.Accounts[0].Windows) != 1 {
		t.Fatalf("expected one runtime window: %+v", report.Accounts)
	}
	runtime := report.Accounts[0].Windows[0]
	if runtime.Kind != "five_hour" || runtime.Provenance() != quota.ProvenanceCodexRuntime {
		t.Fatalf("expected scoped runtime reading: %+v", runtime)
	}
	observe := func(ref string, w quota.Window) {
		t.Helper()
		account := quota.Account{Source: "codex", Plan: "pro", Subscription: &quota.Binding{Ref: ref, Status: "verified"}, Windows: []quota.Window{w}}
		if err := history.Observe(cache, quota.Report{Accounts: []quota.Account{account}}, w.ObservedAt); err != nil {
			t.Fatal(err)
		}
	}
	observe("account-a", runtime)
	other := runtime
	used := 40.0
	other.UsedPercent, other.ObservedAt = &used, start.Add(time.Minute)
	observe("account-b", other)
	back := quota.SavedLoginWindowForTest(runtime)
	back.ObservedAt = start.Add(2 * time.Minute)
	observe("account-a", back)

	feeds, status := quota.LoadLedgerFeeds(quota.LedgerFeedsPath(history.Path(cache)))
	if status != "" || len(feeds) != 2 || !slices.Equal(feeds[0].Feeds, []string{quota.ProvenanceCodexRuntime, quota.ProvenanceSavedLogin}) ||
		!feeds[0].Last.Equal(runtime.ObservedAt) || feeds[0].Used != *runtime.UsedPercent {
		t.Errorf("history sidecar changed the baseline or lost provenance: %s %+v", status, feeds)
	}
	withdrawSavedLogin(t, cache, false)
	if cycles := history.Load(cache).Cycles; len(cycles) != 1 || cycles[0].LastUsed != used {
		t.Errorf("after withdrawal: %+v", cycles)
	}
	forgetSavedLogin(t, cache)
	if rows := ledgerRowsAt(t, history.Path(cache)); len(rows) != 1 || rows[0].LastUsed != used {
		t.Errorf("after Forget: %+v", rows)
	}
}

func TestMP01LegacyFallbackQuotaIsWithdrawnAndErased(t *testing.T) {
	t.Setenv("MODELPLAN_HISTORY", "")
	at := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	cache, read, reject := quota.CodexScopeReplayForTest(t, at)
	read(at)
	if err := history.Observe(cache, quota.Report{}, at); err != nil {
		t.Fatal(err)
	}
	saved := quota.Report{}
	quota.ApplyCodexAccountForTest(&saved, cache, at)
	if len(saved.Accounts) != 1 || len(saved.Accounts[0].Windows) != 1 {
		t.Fatalf("fixture did not read one saved-login window: %+v", saved.Accounts)
	}

	now := at.Add(10 * time.Minute)
	reject()
	read(now)
	path := filepath.Join(cache, "observed", "codex-account.json")
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var old map[string]json.RawMessage
	if err := json.Unmarshal(b, &old); err != nil {
		t.Fatal(err)
	}
	var windows []quota.Window
	if err := json.Unmarshal(old["windows"], &windows); err != nil || len(windows) == 0 {
		t.Fatalf("fixture has no runtime window: %v", err)
	}
	// Write a cache in the old format, in which a previously read weekly
	// value has been incorrectly stamped with the whole snapshot's scope.
	delete(old, "scopedWindows")
	weekly := saved.Accounts[0].Windows[0]
	var runtime []quota.Window
	for _, w := range windows {
		if w.Kind == "five_hour" {
			runtime = append(runtime, w)
		}
	}
	if len(runtime) != 1 {
		t.Fatal("fixture did not read one runtime five-hour window")
	}
	old["windows"], err = json.Marshal(append(runtime, weekly))
	if err != nil {
		t.Fatal(err)
	}
	b, err = json.Marshal(old)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, b, 0600); err != nil {
		t.Fatal(err)
	}
	// Publish the old history provenance as it was before this fix.
	weeklyJSON, err := json.Marshal(weekly)
	if err != nil {
		t.Fatal(err)
	}
	var legacy quota.Window
	if err := json.Unmarshal(weeklyJSON, &legacy); err != nil {
		t.Fatal(err)
	}
	legacy.Origin = "runtime"
	account := quota.Account{Source: "codex", Plan: "pro", Windows: []quota.Window{legacy}}
	if err := history.Observe(cache, quota.Report{Accounts: []quota.Account{account}}, now); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{history.Path(cache), history.PacePath(cache)} {
		if got := ledgerRows(t, path); len(got) != 1 || got[0].Kind != "weekly" {
			t.Fatalf("%s: fixture did not record the legacy weekly window", filepath.Base(path))
		}
	}

	withdrawSavedLogin(t, cache, false)
	assertMP01RuntimeOnly(t, cache, now)
	if l := history.Load(cache); len(l.Cycles) != 0 {
		t.Errorf("legacy saved-login cycle remains readable: %+v", l.Cycles)
	}
	if p := mustPace(t, cache); len(p.Cycles) != 0 {
		t.Errorf("legacy saved-login pace remains readable: %+v", p.Cycles)
	}
	forgetSavedLogin(t, cache)
	assertMP01RuntimeOnly(t, cache, now)
	var snap struct{ Windows []quota.Window }
	b, err = os.ReadFile(path)
	if err != nil || json.Unmarshal(b, &snap) != nil || len(snap.Windows) != 1 || snap.Windows[0].Kind != "five_hour" {
		t.Errorf("Forget must scrub the weekly window from disk and leave the runtime window: %v %+v", err, snap.Windows)
	}
	for _, path := range []string{history.Path(cache), history.PacePath(cache)} {
		if got := ledgerRows(t, path); len(got) != 0 {
			t.Errorf("%s: Forget left ambiguous runtime provenance: %v", filepath.Base(path), got)
		}
	}
}

func assertMP01RuntimeOnly(t *testing.T, cache string, now time.Time) {
	t.Helper()
	report := quota.Report{}
	quota.ApplyCodexAccountForTest(&report, cache, now)
	if len(report.Accounts) != 1 || len(report.Accounts[0].Windows) != 1 || report.Accounts[0].Windows[0].Kind != "five_hour" {
		t.Errorf("wanted only the runtime five-hour window, got %+v", report.Accounts)
	}
}
