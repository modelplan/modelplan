// SPDX-License-Identifier: MIT
package quota

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

const reminderTestRef = "00000000000000a1"

// saveReminderReads stores one acknowledgement per scope of a reading ("" is one without a scope).
func saveReminderReads(t *testing.T, cache string, scopes ...string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(cache, "observed"), 0o700); err != nil {
		t.Fatal(err)
	}
	err := UpdateReminderReads(cache, consent.Fence{}, func([]ReminderRead) []ReminderRead {
		var reads []ReminderRead
		for _, scope := range scopes {
			tool, _, _ := strings.Cut(scope, ".")
			reads = append(reads, ReminderRead{Tool: tool, Ref: reminderTestRef, Window: "weekly", Severity: "critical", Scope: scope})
		}
		return reads
	})
	if err != nil {
		t.Fatal(err)
	}
}

func savedReminderScopes(t *testing.T, cache string) []string {
	t.Helper()
	scopes := []string{}
	err := UpdateReminderReads(cache, consent.Fence{}, func(reads []ReminderRead) []ReminderRead {
		for _, read := range reads {
			scopes = append(scopes, read.Scope)
		}
		return reads
	})
	if err != nil {
		t.Fatal(err)
	}
	slices.Sort(scopes)
	return scopes
}

// Every cleanup of a scope erases the reminder acknowledgements of the readings it erases and keeps
// those of the tool's other readings (#4206).
func TestEveryScopeCleanupErasesItsReminderReads(t *testing.T) {
	// Readings a cleanup erases besides those of its own scope.
	also := map[string][]string{
		consent.ScopeCodexRuntimeUsage:            {consent.ScopeCodexAccountUsageSavedLogin},
		consent.ScopeGeminiAccountUsageSavedLogin: {consent.ScopeGeminiAccountUsageTokenRefresh},
		consent.ScopeOpenCodeGoAccountUsageAPIKey: {consent.ScopeOpenCodeGoAccountUsageOpenCodeStore},
	}
	for _, definition := range consent.Definitions() {
		var saved []string
		for _, other := range consent.Definitions() {
			if other.Tool == definition.Tool {
				saved = append(saved, other.ID)
			}
		}
		bridge := definition.Tool + ".account_usage.codexbar"
		saved = append(saved, bridge, "no-such-tool-kept.local_history")
		for _, forget := range []bool{false, true} {
			t.Run(definition.ID+map[bool]string{false: "/deny", true: "/forget"}[forget], func(t *testing.T) {
				isolateHome(t)
				cache := t.TempDir()
				saveReminderReads(t, cache, saved...)
				if err := EraseScope(Paths{Cache: cache}, definition.ID, forget); err != nil {
					t.Fatal(err)
				}
				want := slices.DeleteFunc(slices.Clone(saved), func(scope string) bool {
					return scope == definition.ID || slices.Contains(also[definition.ID], scope) ||
						scope == bridge && (definition.Class == consent.Runtime || definition.Class == consent.ExplicitKey)
				})
				slices.Sort(want)
				if got := savedReminderScopes(t, cache); !slices.Equal(got, want) {
					t.Fatalf("kept %v, want %v", got, want)
				}
			})
		}
	}
}

func TestWholeToolCleanupsEraseEveryReminderRead(t *testing.T) {
	const local, login = consent.ScopeClaudeLocalHistory, consent.ScopeClaudeAccountUsageSavedLogin
	erase := func(scope string) func(string) error {
		return func(cache string) error { return EraseScope(Paths{Cache: cache}, scope, false) }
	}
	for _, tc := range []struct {
		name        string
		erase       func(cache string) error
		saved, want []string
	}{
		{"a stop of the history that erases quota", erase(local + consent.QuotaOnlySuffix), []string{local, login}, []string{}},
		{"disconnect", func(cache string) error { return ForgetTool(Paths{Cache: cache}, "claude") }, []string{local, login}, []string{}},
		{"a retired account scope", erase("claude.account_usage.retired"), []string{local, login}, []string{local}},
		{"a helper scope", erase("claude.account_usage.codexbar"), []string{local, login, "claude.account_usage.codexbar"}, []string{login, local}},
		{"a reset of the consent store", EraseAllReadSchedules, []string{local, login, consent.ScopeCodexRuntimeUsage}, []string{}},
		{"a manual key change", func(cache string) error { return SetManualKey(cache, "zai", fakeZaiKey, "global") },
			[]string{consent.ScopeZaiAccountUsageAPIKey, consent.ScopeZaiAccountUsageSavedLogin, login}, []string{login}},
		{"another grant of the saved login", func(cache string) error { return forgetReadBeforeAccounts(cache, "claude", "") },
			[]string{local, login}, []string{local}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			isolateHome(t)
			cache := t.TempDir()
			saveReminderReads(t, cache, tc.saved...)
			if err := tc.erase(cache); err != nil {
				t.Fatal(err)
			}
			if got := savedReminderScopes(t, cache); !slices.Equal(got, tc.want) {
				t.Fatalf("kept %v, want %v", got, tc.want)
			}
		})
	}
}

// An acknowledgement whose reading cannot be attributed goes with any scope of its tool.
func TestAnUnattributedReminderReadGoesWithAnyScope(t *testing.T) {
	for _, scope := range []string{consent.ScopeClaudeLocalHistory, consent.ScopeClaudeAccountUsageSavedLogin} {
		isolateHome(t)
		cache := t.TempDir()
		saveReminderReads(t, cache)
		if err := UpdateReminderReads(cache, consent.Fence{}, func([]ReminderRead) []ReminderRead {
			return []ReminderRead{{Tool: "claude", Ref: reminderTestRef, Window: "weekly", Severity: "critical"}}
		}); err != nil {
			t.Fatal(err)
		}
		if err := EraseScope(Paths{Cache: cache}, scope, true); err != nil {
			t.Fatal(err)
		}
		if got := savedReminderScopes(t, cache); len(got) != 0 {
			t.Fatalf("%s kept %d", scope, len(got))
		}
	}
}

// A window names the scope it was read under also where one account mixes routes.
func TestWindowsNameTheirReadScope(t *testing.T) {
	check := func(t *testing.T, windows []rows.Window, want string) {
		t.Helper()
		if len(windows) == 0 {
			t.Fatal("no windows")
		}
		for _, w := range windows {
			if w.ReadScope != want {
				t.Errorf("window %s: %q, want %q", w.ID, w.ReadScope, want)
			}
		}
	}
	t.Run("claude", func(t *testing.T) {
		s := newStandIn(t)
		s.login(0, 200)
		_, row := s.shown(time.Minute, 20, 0)
		check(t, row.Windows, consent.ScopeClaudeAccountUsageSavedLogin)
		s.statusLine(10*time.Minute, "")
		s.login(40*time.Minute, 500)
		_, row = s.shown(41*time.Minute, 55, 10*time.Minute) // the status line stands in
		check(t, row.Windows, consent.ScopeClaudeLocalHistory)
	})
	t.Run("codex", func(t *testing.T) {
		used, reset := 80.0, acctNow.Add(time.Hour)
		for want, mark := range map[string]Window{
			consent.ScopeCodexLocalHistory:           {Origin: "local_history"},
			consent.ScopeCodexRuntimeUsage:           {Origin: "runtime", scopedCodexRuntime: true},
			consent.ScopeCodexAccountUsageSavedLogin: {Origin: "runtime", savedLogin: true},
		} {
			mark.Kind, mark.UsedPercent, mark.ResetsAt, mark.ObservedAt = "weekly", &used, &reset, acctNow
			in := rows.Input{Now: acctNow, ConsentGeneration: 1,
				Catalogue: []rows.CatalogueEntry{{ToolID: "codex", Detected: true, ReaderExists: true}},
				Consents:  []rows.ConsentRecord{{ToolID: "codex", Generation: 1, State: rows.ConsentAllowed}}}
			account := Account{Source: "codex", ObservedAt: acctNow, Windows: []Window{mark}}
			Evaluate(&account, acctNow)
			AppendReportRows(&in, Report{EvaluatedAt: acctNow, Accounts: []Account{account}}, false)
			for _, row := range rows.Build(in).Rows {
				if row.ID == "codex" {
					check(t, row.Accounts[0].Windows, want)
				}
			}
		}
	})
}
