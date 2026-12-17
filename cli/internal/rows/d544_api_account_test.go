// SPDX-License-Identifier: MIT
package rows

import (
	"testing"
	"time"
)

func apiAccountInput() Input {
	balance, peak, remaining := 36.0, 60.0, 60.0
	since := testNow.Add(-48 * time.Hour)
	return Input{Now: testNow, ConsentGeneration: 7,
		Catalogue: []CatalogueEntry{{ToolID: "deepseek", Detected: true, ReaderExists: true}, {ToolID: "codex", Detected: true, ReaderExists: true}},
		Consents:  []ConsentRecord{{ToolID: "deepseek", Generation: 7, State: ConsentAllowed}, {ToolID: "codex", Generation: 7, State: ConsentAllowed}},
		Profiles: []ProfileState{
			{ToolID: "deepseek", ProfileKey: "d", LatestAttempt: AttemptResultSucceeded, ObservedAt: ptr(testNow.Add(-time.Minute)), WithinFreshness: true, FreshUntil: ptr(testNow.Add(time.Hour))},
			{ToolID: "codex", ProfileKey: "a", LatestAttempt: AttemptResultSucceeded, AttemptedAt: ptr(testNow.Add(-time.Minute)), ObservedAt: ptr(testNow.Add(-time.Minute)), WithinFreshness: true, FreshUntil: ptr(testNow.Add(time.Hour))},
		},
		Accounts: []AccountInput{
			{ToolID: "deepseek", ProfileKey: "d", Route: RouteAPIKeyAPI,
				Credits: &CreditsInput{Balance: &balance, Unit: "money", Currency: "CNY", Peak: &peak, PeakSince: &since},
				// A stray window from a reader must never reach an API account.
				Windows: []WindowInput{{Kind: "monthly", RemainingPercent: &remaining, ResetMode: "fixed", ResetsAt: ptr(testNow.Add(time.Hour)), ObservedAt: ptr(testNow.Add(-time.Minute))}}},
			{ToolID: "codex", ProfileKey: "a", SubscriptionRef: ptr("0123456789abcdef"), PlanID: "pro", Credits: &CreditsInput{Balance: &balance, Unit: "money", Currency: "USD", Peak: &peak},
				Windows: []WindowInput{{Kind: "five_hour", DurationSeconds: ptr(int64(18000)), RemainingPercent: ptr(75.0), ResetMode: "fixed", ResetsAt: ptr(testNow.Add(5 * time.Minute)), ObservedAt: ptr(testNow.Add(-time.Minute))}}},
		},
	}
}

// D544 invariant: an API account never shows a quota window or a reset; it carries kind "api" and the
// watched since-top-up baseline (Pulse BalanceBasis.sinceTopUp). A subscription is unchanged.
func TestD544APIAccountHasKindBaselineAndNoWindows(t *testing.T) {
	in := apiAccountInput()
	out := Build(in)
	if err := Validate(in, out); err != nil {
		t.Fatal(err)
	}
	api := rowByID(t, out, "deepseek").Accounts[0]
	if api.Kind != AccountKindAPI {
		t.Fatalf("kind %q", api.Kind)
	}
	if len(api.Windows) != 0 || api.ResetCards != nil {
		t.Fatalf("API account kept a window or reset cards: %+v %+v", api.Windows, api.ResetCards)
	}
	c := api.Credits
	if c == nil || *c.Balance != 36 || c.Currency != "CNY" || c.Baseline == nil || *c.Baseline != 60 || c.BaselineSince == nil || !c.BaselineSince.Equal(testNow.Add(-48*time.Hour)) {
		t.Fatalf("credits %+v", c)
	}
	if api.ValueState != ValueStateCurrent {
		t.Fatalf("value state %s", api.ValueState)
	}
	sub := rowByID(t, out, "codex").Accounts[0]
	if sub.Kind != "" || len(sub.Windows) != 1 || sub.Credits.Baseline != nil {
		t.Fatalf("subscription changed: kind %q windows %d baseline %v", sub.Kind, len(sub.Windows), sub.Credits.Baseline)
	}
}

// Pulse DeepSeekBaseline.usedFraction: a peak of zero (never any credit) is no denominator, so no baseline;
// an unread account is still an API account (its card wording does not depend on a reading).
func TestD544BaselineNeedsAPositivePeakAndKindNeedsNoReading(t *testing.T) {
	in := apiAccountInput()
	zero := 0.0
	in.Accounts[0].Credits.Peak = &zero
	if c := rowByID(t, Build(in), "deepseek").Accounts[0].Credits; c.Baseline != nil || c.BaselineSince != nil {
		t.Fatalf("zero peak exported: %+v", c)
	}
	in = apiAccountInput()
	in.Accounts = in.Accounts[1:]
	in.Profiles[0].LatestAttempt = AttemptResultNever
	api := rowByID(t, Build(in), "deepseek").Accounts[0]
	if api.Kind != AccountKindAPI || len(api.Windows) != 0 || api.Credits != nil {
		t.Fatalf("unread API account %+v", api)
	}
}
