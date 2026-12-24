// SPDX-License-Identifier: MIT
package rows

import (
	"testing"
	"time"
)

// #2866: a one-time grant carries an expiry and no reset, is never the plan's limit, and is withdrawn when it lapses.
func TestOneTimeGrantExpiresAndNeverResets(t *testing.T) {
	now := time.Date(2026, 12, 14, 8, 0, 0, 0, time.UTC)
	observed, fresh, keep := now.Add(-time.Minute), now.Add(time.Hour), now.Add(24*time.Hour)
	expires, reset, month := now.Add(30*time.Minute), now.Add(10*24*time.Hour), int64(30*86400)
	plan, left := 60.0, 5.0
	input := func(at time.Time) Input {
		return Input{Now: at, Catalogue: []CatalogueEntry{{ToolID: "kiro", Detected: true, ReaderExists: true}},
			Consents: []ConsentRecord{{ToolID: "kiro", State: ConsentAllowed}},
			Profiles: []ProfileState{{ToolID: "kiro", ProfileKey: "k", LatestAttempt: AttemptResultSucceeded, ObservedAt: &observed, FreshUntil: &fresh, WithinFreshness: true}},
			Accounts: []AccountInput{{ToolID: "kiro", ProfileKey: "k", Source: "native:kiro", Route: RouteRuntimeRPC, Windows: []WindowInput{
				{Kind: "monthly", Limit: "Credits", DurationSeconds: &month, ResetMode: "fixed", RemainingPercent: &plan, ResetsAt: &reset, ObservedAt: &observed, KeepUntil: &keep},
				// ResetsAt on a grant is a producer error: it must not come through as a reset.
				{Kind: "monthly", Limit: "Welcome", Pool: "other", OneTime: true, ExpiresAt: &expires, ResetsAt: &expires, RemainingPercent: &left, ObservedAt: &observed, KeepUntil: &keep},
			}}}}
	}
	at := func(when time.Time) (Account, Window) {
		in := input(when)
		projection := Build(in)
		if err := Validate(in, projection); err != nil {
			t.Fatal(err)
		}
		a := projection.Rows[0].Accounts[0]
		for _, w := range a.Windows {
			if w.OneTime {
				return a, w
			}
		}
		t.Fatal("no grant window")
		return a, Window{}
	}
	a, w := at(now)
	if w.ResetsAt != nil || w.ExpiresAt == nil || !w.ExpiresAt.Equal(expires) || w.ResetMode != ResetModeUnknown || w.Role != RoleOther || PlanWide(w) {
		t.Fatalf("grant reads as a cycle: %+v", w)
	}
	if w.DisplayEnds != DisplayEndRetention || !w.DisplayUntil.Equal(expires) || !w.ValidUntil.Equal(expires) {
		t.Fatalf("grant outlives its expiry: %+v", w)
	}
	verdict := a.QuotaDisplay[0]
	if verdict.LimitingWindowID == w.ID || verdict.TightestWindowID == w.ID || verdict.Cells[1].WindowID == w.ID {
		t.Fatalf("a nearly spent grant stands for the plan: %+v", verdict)
	}
	if _, w := at(expires); w.RemainingPercent != nil {
		t.Fatalf("lapsed grant still shown: %+v", w)
	}
}
