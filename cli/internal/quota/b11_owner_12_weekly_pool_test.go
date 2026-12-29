// SPDX-License-Identifier: MIT
package quota

import (
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

func TestQuotaRemainingPrecision(t *testing.T) {
	now := time.Date(2026, 12, 9, 22, 34, 0, 0, time.UTC)
	reset := now.Add(time.Hour)
	for _, left := range []float64{99.49068, 0.00004, 0} {
		used := 100 - left
		account := Account{Source: "codex", ObservedAt: now, Windows: []Window{{
			Kind: "weekly", UsedPercent: &used, ResetsAt: &reset, ObservedAt: now,
		}}}
		Evaluate(&account, now)
		in := rows.Input{Now: now, ConsentGeneration: 1,
			Catalogue: []rows.CatalogueEntry{{ToolID: "codex", Detected: true, ReaderExists: true}},
			Consents: []rows.ConsentRecord{{ToolID: "codex", Generation: 1, State: rows.ConsentAllowed}}}
		AppendReportRows(&in, Report{Accounts: []Account{account}}, false)
		a := rows.Build(in).Rows[0].Accounts[0]
		got := *a.Windows[0].RemainingPercent
		state := a.QuotaDisplay[0].Windows[0].State
		if got != 100-used || (state == rows.QuotaStateUsedUp) != (left == 0) {
			t.Errorf("%g%% left: row has %g%%, state %s", left, got, state)
		}
	}
}

// b11-owner-12 (owner, 2026-12-09): Codex's weekly limit was used up and the card said "Weekly 0%, resets in 1d1h",
// but the cockpit showed that 0% in the Other row and left Weekly empty.
//
// Invariant: a window's pool is the window's own. The account's Pool (the allowance the latest turn drew from, for
// example the credit reserve once the week is spent) names the windows of that pool only; the plan-wide weekly
// window keeps pool "main", so every surface that files plan-wide windows by pool still files it as Weekly.
func TestB11Owner12ExhaustedWeeklyKeepsMainPoolWhenAnotherPoolIsDrawn(t *testing.T) {
	now := time.Date(2026, 12, 9, 22, 34, 0, 0, time.UTC)
	reset := now.Add(25 * time.Hour)
	zero, full := 0.0, 100.0
	weekly := Window{Kind: "weekly", Limit: "", WindowMinutes: 10080, RemainingPercent: &zero, ResetsAt: &reset, ResetMode: "fixed", ObservedAt: now.Add(-4 * time.Minute)}
	// 5h absent, as on the owner's screenshot. "reserve-only" is the doctor shape (b11-owner-13): exactly one
	// window, the used-up weekly one, while the account's Pool names an allowance with no window of its own.
	for _, pool := range []string{"reserve", "codex_bengalfox", "reserve-only"} {
		windows := []Window{weekly}
		if pool == "reserve-only" {
			pool = "reserve"
		} else {
			windows = append(windows, Window{Kind: "weekly", Limit: pool, WindowMinutes: 10080, RemainingPercent: &full, ResetsAt: &reset, ResetMode: "fixed", ObservedAt: now.Add(-4 * time.Minute)})
		}
		account := Account{Source: "codex", Plan: "pro", ObservedAt: now.Add(-4 * time.Minute), Pool: pool, Windows: windows}
		in := rows.Input{Now: now, ConsentGeneration: 1,
			Catalogue: []rows.CatalogueEntry{{ToolID: "codex", Detected: true, ReaderExists: true}},
			Consents:  []rows.ConsentRecord{{ToolID: "codex", Generation: 1, State: rows.ConsentAllowed}}}
		AppendReportRows(&in, Report{Accounts: []Account{account}}, false)
		out := rows.Build(in)
		if err := rows.Validate(in, out); err != nil {
			t.Fatalf("pool %q: rows contract: %v", pool, err)
		}
		found := false
		for _, row := range out.Rows {
			if row.ID != "codex" {
				continue
			}
			for _, a := range row.Accounts {
				for _, w := range a.Windows {
					if w.Role == rows.RoleWeekly && w.LimitKey == "main" {
						found = true
						// The cockpit table (general) and the widget ring (isGeneral) both file a window as plan-wide
						// only with no model scope, pool main and a main or weekly limit; this is that predicate.
						if w.ModelScope != nil || w.PoolKey != "main" {
							t.Errorf("pool %q: the plan-wide weekly window was filed under pool %q: %+v", pool, w.PoolKey, w)
						}
					}
				}
			}
		}
		if !found {
			t.Fatalf("pool %q: no plan-wide weekly window in the rows", pool)
		}
	}
}
