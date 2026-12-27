// SPDX-License-Identifier: MIT
package history

import (
	"bytes"
	"os"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

func grantPercent(t *testing.T) consent.Admission {
	t.Helper()
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_HISTORY", "")
	t.Setenv("MODELPLAN_IDENTITY", "")
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		s.RequireConsent = true
		for _, scope := range []string{consent.ScopeCodexLocalHistory, consent.ScopeCodexRuntimeUsage,
			consent.ScopeCodexAccountUsageSavedLogin, consent.ScopeClaudeLocalHistory, consent.ScopeClaudeAccountUsageSavedLogin,
			consent.ScopeKimiAccountUsageAPIKey} {
			s.Scopes[scope] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return consent.Capture()
}

func TestPercentageForget(t *testing.T) {
	for _, tc := range []struct {
		scope, source string
	}{
		{consent.ScopeCodexLocalHistory, "codex"},
		{consent.ScopeCodexRuntimeUsage, "codex"},
		{consent.ScopeCodexAccountUsageSavedLogin, "codex"},
		{consent.ScopeClaudeLocalHistory, "claude-code"},
		{consent.ScopeClaudeAccountUsageSavedLogin, "claude-code"},
		{consent.ScopeKimiAccountUsageAPIKey, "native:kimi"},
		{"", "codex"}, // whole tool
	} {
		t.Run(tc.source+"/"+tc.scope, func(t *testing.T) {
			a := grantPercent(t)
			cache := t.TempDir()
			at := time.Now().UTC().Truncate(time.Second)
			first := percentReading(a, "forgotten", at, 23)
			first.Source = tc.source
			if tc.scope != "" {
				first.Feeds = []string{tc.scope}
			}
			second := percentReading(a, "retained", at, 9)
			if tc.scope == consent.ScopeCodexLocalHistory || tc.scope == "" {
				second.Source = "claude-code"
				second.Feeds = []string{consent.ScopeClaudeLocalHistory}
			}
			if err := observePercent(cache, []PercentCycle{first, second}, at, nil); err != nil {
				t.Fatal(err)
			}
			if len(LoadPercent(cache, at, nil).Cycles) != 2 {
				t.Fatal("fixture did not persist both scopes")
			}
			p := quota.Paths{Cache: cache}
			var err error
			if tc.scope == "" {
				err = quota.ForgetTool(p, tc.source)
			} else {
				err = quota.EraseScope(p, tc.scope, true)
			}
			if err != nil {
				t.Fatal(err)
			}
			data, err := os.ReadFile(PercentPath(cache))
			if err != nil || bytes.Contains(data, []byte("forgotten")) || !bytes.Contains(data, []byte("retained")) {
				t.Fatalf("scoped Forget left %s: %v", data, err)
			}
		})
	}
}

func TestPercentageForgetKeepsNewerLedgerPending(t *testing.T) {
	a := grantPercent(t)
	cache := t.TempDir()
	at := time.Now().UTC().Truncate(time.Second)
	if err := observePercent(cache, []PercentCycle{percentReading(a, "old", at, 12)}, at, nil); err != nil {
		t.Fatal(err)
	}
	const future = `{"schemaVersion":2,"cycles":[],"future":true}`
	if err := os.WriteFile(PercentPath(cache), []byte(future), 0600); err != nil {
		t.Fatal(err)
	}
	if err := quota.EraseScope(quota.Paths{Cache: cache}, consent.ScopeCodexLocalHistory, true); err == nil {
		t.Fatal("Forget claimed success with unreadable future history")
	}
	data, err := os.ReadFile(PercentPath(cache))
	if err != nil || string(data) != future {
		t.Fatalf("changed future ledger: %s, %v", data, err)
	}
}

func TestPercentageAdmission(t *testing.T) {
	const ref = "0123456789abcdef"
	for _, tc := range []struct {
		name  string
		block func(*testing.T, *quota.Account)
	}{
		{"unverified", func(t *testing.T, a *quota.Account) { a.Subscription.Status = "unverified" }},
		{"no account", func(t *testing.T, a *quota.Account) { a.Subscription = nil }},
		{"unknown provenance", func(t *testing.T, a *quota.Account) { a.Windows[0].Origin = "" }},
		{"identity off", func(t *testing.T, _ *quota.Account) { t.Setenv("MODELPLAN_IDENTITY", "off") }},
		{"history off", func(t *testing.T, _ *quota.Account) { t.Setenv("MODELPLAN_HISTORY", "off") }},
		{"hidden", func(t *testing.T, _ *quota.Account) {}},
		{"revoked", func(t *testing.T, _ *quota.Account) {
			if err := consent.Change(consent.Path(), func(s *consent.State) error {
				delete(s.Scopes, consent.ScopeCodexLocalHistory)
				s.RevokeScope(consent.ScopeCodexLocalHistory)
				return nil
			}); err != nil {
				t.Fatal(err)
			}
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			grantPercent(t)
			cache := t.TempDir()
			at := time.Now().UTC().Truncate(time.Second)
			report := reading("codex", "same plan", "", "", 12, at, at.Add(time.Hour))
			a := &report.Accounts[0]
			a.Subscription = &quota.Binding{Status: "verified", Ref: ref}
			w := &a.Windows[0]
			w.Origin, w.WindowMinutes = "local_history", 300
			if err := Observe(cache, report, at); err != nil {
				t.Fatal(err)
			}
			if len(LoadPercent(cache, at, nil).Cycles) != 1 {
				t.Fatal("verified meter not recorded")
			}
			before, err := os.ReadFile(PercentPath(cache))
			if err != nil {
				t.Fatal(err)
			}
			tc.block(t, a)
			hidden := func(id string) bool { return tc.name == "hidden" && id == ref }
			w.ObservedAt = at.Add(time.Minute)
			*w.UsedPercent = 28
			if err := ObserveVisible(cache, report, w.ObservedAt, hidden); err != nil {
				t.Fatal(err)
			}
			after, err := os.ReadFile(PercentPath(cache))
			if err != nil || !bytes.Equal(before, after) {
				t.Fatalf("blocked capture changed ledger: %s, %v", after, err)
			}
			switch tc.name {
			case "hidden", "revoked", "history off", "identity off":
				if len(LoadPercent(cache, w.ObservedAt, hidden).Cycles) != 0 {
					t.Fatal("previous readings still visible")
				}
			}
			if tc.name == "revoked" {
				if err := consent.Change(consent.Path(), func(s *consent.State) error {
					s.Scopes[consent.ScopeCodexLocalHistory] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion, At: at.Add(2 * time.Minute)}
					return nil
				}); err != nil {
					t.Fatal(err)
				}
				if err := Observe(cache, report, at.Add(3*time.Minute)); err != nil {
					t.Fatal(err)
				}
				if len(LoadPercent(cache, at.Add(3*time.Minute), nil).Cycles) != 0 {
					t.Fatal("old reading revived by re-grant")
				}
			}
		})
	}
}

func TestPercentagePointsComeFromWindows(t *testing.T) {
	grantPercent(t)
	cache := t.TempDir()
	at := time.Now().UTC().Truncate(time.Second)
	report := reading("codex", "", "", "", 10, at, at.Add(time.Hour))
	a := &report.Accounts[0]
	a.Subscription = &quota.Binding{Status: "verified", Ref: "0123456789abcdef"}
	a.Plan, a.Pool = "plus", "reserve"
	a.Windows[0].Origin = "local_history"
	reserve := a.Windows[0]
	reserve.Limit = "reserve"
	grant := reserve
	grant.ResetMode = "none"
	a.Windows = append(a.Windows, reserve, grant)
	for _, balance := range []float64{1, 30} {
		a.Credits = &quota.Credits{Balance: &balance}
		if err := Observe(cache, report, at); err != nil {
			t.Fatal(err)
		}
		at = at.Add(time.Minute)
	}
	cycles := LoadPercent(cache, at, nil).Cycles
	if len(cycles) != 2 || cycles[0].Pool != "" || cycles[1].Pool != "reserve" {
		t.Fatalf("mixed pools or counted grant: %+v", cycles)
	}
	for _, c := range cycles {
		if len(c.Points) != 1 || c.Points[0].Used != 10 {
			t.Fatalf("credit purchase changed meter: %+v", c)
		}
	}
}
