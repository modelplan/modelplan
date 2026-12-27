// SPDX-License-Identifier: MIT
package main

import (
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/history"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

func TestRemainingCurves(t *testing.T) {
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_HISTORY", "")
	t.Setenv("MODELPLAN_IDENTITY", "")
	const scope = consent.ScopeCodexLocalHistory
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		s.RequireConsent = true
		s.Scopes[scope] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Truncate(time.Second)
	reset, used, remaining := now.Add(time.Hour), 27.0, 73.0
	ref := "0123456789abcdef"
	w := quota.Window{Kind: "five_hour", Origin: "local_history", WindowMinutes: 300,
		UsedPercent: &used, RemainingPercent: &remaining, ObservedAt: now, ResetsAt: &reset}
	report := quota.Report{Accounts: []quota.Account{{Source: "codex", Plan: "plus", ObservedAt: now,
		Subscription: &quota.Binding{Status: "verified", Ref: ref}, Windows: []quota.Window{w}}}}
	a := consent.Capture()
	key, ok := history.PercentReading(report.Accounts[0], w, a)
	if !ok {
		t.Fatal("verified observation was rejected")
	}
	in := rows.Input{Now: now, ConsentGeneration: 1,
		Catalogue: []rows.CatalogueEntry{{ToolID: "codex", Detected: true, ReaderExists: true}},
		Consents: []rows.ConsentRecord{{ToolID: "codex", Generation: 1, State: rows.ConsentAllowed}}}
	quota.AppendReportRows(&in, report, false)
	account := wire.Project(rows.Build(in)).Rows[0].Accounts[0]
	groups := map[string][]wire.CockpitAccount{ref: {{Tool: "codex", Account: account}}}
	t.Run("closed cycles newest first under the current grant", func(t *testing.T) {
		var ledger history.PercentLedger
		for i := 12; i >= 1; i-- {
			cycle := key
			cycle.ResetsAt = reset.Add(-time.Duration(i) * 5 * time.Hour)
			cycle.Points = []history.PercentPoint{{At: cycle.ResetsAt.Unix() - 60, Used: float64(i)}}
			ledger.Cycles = append(ledger.Cycles, cycle)
		}
		ledger.Cycles[11].Revoked++
		ledger.Cycles[10].Pool = "another"
		ledger.Cycles = append(ledger.Cycles, key)
		got := remainingCurves(ledger, report, groups, a, []string{scope}, now)
		if len(got) != 11 || !got[0].ResetsAt.Equal(reset) || got[1].Points[0].Remaining != 97 || got[10].Points[0].Remaining != 88 {
			t.Fatalf("cycles = %+v", got)
		}
	})
	cache := t.TempDir()
	if err := history.Observe(cache, report, now); err != nil {
		t.Fatal(err)
	}
	for _, hidden := range []bool{false, true} {
		ledger := history.LoadPercent(cache, now, func(id string) bool { return hidden && id == ref })
		got := remainingCurves(ledger, report, groups, a, []string{scope}, now)
		if (len(got) == 1) == hidden {
			t.Fatalf("hidden=%v, projected %+v from %+v", hidden, got, account)
		}
	}
	key.Points = []history.PercentPoint{
		{At: now.Add(-6 * time.Hour).Unix(), Used: 3},
		{At: now.Add(-time.Hour).Unix(), Used: 12.2},
		{At: now.Add(-time.Minute).Unix(), Used: 15, Disputed: true},
		{At: now.Unix(), Used: used},
		{At: now.Add(time.Minute).Unix(), Used: 30},
	}
	for _, tc := range []struct {
		name   string
		change func(*history.PercentCycle)
		want   int
	}{
		{"current", func(*history.PercentCycle) {}, 1},
		{"reset drift", func(c *history.PercentCycle) { c.ResetsAt = reset.Add(-2 * time.Minute) }, 1},
		{"early reset", func(c *history.PercentCycle) { c.ResetsAt = reset.Add(3 * time.Minute) }, 0},
		{"previous", func(c *history.PercentCycle) { c.ResetsAt = reset.Add(-5 * time.Hour) }, 0},
		{"other pool", func(c *history.PercentCycle) { c.Pool = "other" }, 0},
		{"same plan", func(c *history.PercentCycle) { c.SubscriptionRef = "1111111111111111" }, 0},
		{"other feed", func(c *history.PercentCycle) { c.Feeds = []string{consent.ScopeCodexRuntimeUsage} }, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cycle := key
			tc.change(&cycle)
			ledger := history.PercentLedger{Cycles: []history.PercentCycle{cycle}}
			got := remainingCurves(ledger, report, groups, a, []string{scope}, now)
			if len(got) != tc.want {
				t.Fatalf("curves = %+v", got)
			}
			if len(got) == 1 {
				p := got[0].Points
				if got[0].WindowID != account.Windows[0].ID || len(p) != 2 || p[0].Remaining != 88 || !p[1].BreakBefore || p[1].Remaining != 73 {
					t.Fatalf("points = %+v", p)
				}
			}
			if len(remainingCurves(ledger, report, groups, a, nil, now)) != 0 ||
				len(remainingCurves(ledger, report, groups, a, []string{scope}, reset)) != 0 {
				t.Fatal("unadmitted or expired series")
			}
		})
	}
}
