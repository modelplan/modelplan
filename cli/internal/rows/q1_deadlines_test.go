// SPDX-License-Identifier: MIT
package rows

import (
	"testing"
	"time"
)

// Q1 ("last read"): each window and the wallet carry their own display deadline, computed once in Go.

func q1Input(now time.Time, profile ProfileState, account AccountInput) Input {
	return Input{Now: now, ConsentGeneration: 7,
		Catalogue: []CatalogueEntry{{ToolID: "kimi", Detected: true, ReaderExists: true}},
		Consents:  []ConsentRecord{{ToolID: "kimi", State: ConsentAllowed, Generation: 7}},
		Profiles:  []ProfileState{profile},
		Accounts:  []AccountInput{account},
	}
}

func q1Build(t *testing.T, in Input) Account {
	t.Helper()
	p := Build(in)
	if err := Validate(in, p); err != nil {
		t.Fatalf("at %s: %v", in.Now.Format(time.RFC3339), err)
	}
	for _, row := range p.Rows {
		if row.ID == "kimi" && len(row.Accounts) == 1 {
			return row.Accounts[0]
		}
	}
	t.Fatalf("no kimi account at %s", in.Now.Format(time.RFC3339))
	return Account{}
}

func q1Window(a Account, role Role) *Window {
	for i := range a.Windows {
		if a.Windows[i].Role == role {
			return &a.Windows[i]
		}
	}
	return nil
}

func q1At(t time.Time) *time.Time { return &t }

func sameTime(a, b *time.Time) bool {
	return a == nil && b == nil || a != nil && b != nil && a.Equal(*b)
}

func TestQ1ShortWindowEndsAtResetWeeklyAndWalletAtTheirOwnCeiling(t *testing.T) {
	start := time.Date(2026, 12, 14, 8, 0, 0, 0, time.UTC)
	fiveHours, week := int64(5*3600), int64(7*86400)
	shortObserved, weeklyObserved, walletObserved := start.Add(-time.Hour), start.Add(-20*time.Hour), start.Add(-23*time.Hour)
	shortReset, weeklyReset := start.Add(2*time.Hour), start.Add(5*24*time.Hour)
	profile := ProfileState{ToolID: "kimi", ProfileKey: "kimi", LatestAttempt: AttemptResultFailed, ObservedAt: q1At(shortObserved), FreshUntil: q1At(shortObserved.Add(time.Hour)),
		LastFailure: &FailureInput{Code: "network", At: q1At(start.Add(-time.Minute))}}
	account := AccountInput{ToolID: "kimi", ProfileKey: "kimi", Source: "native:kimi", Route: RouteSavedLoginAPI, PlanID: "pro",
		Credits: &CreditsInput{Balance: ptr(float64(12)), Unit: "credits", ObservedAt: q1At(walletObserved), KeepUntil: q1At(walletObserved.Add(24 * time.Hour))},
		Windows: []WindowInput{
			{Kind: "five_hour", DurationSeconds: &fiveHours, RemainingPercent: ptr(float64(40)), ResetsAt: q1At(shortReset), ObservedAt: q1At(shortObserved), KeepUntil: q1At(shortObserved.Add(24 * time.Hour))},
			{Kind: "weekly", DurationSeconds: &week, RemainingPercent: ptr(float64(70)), ResetsAt: q1At(weeklyReset), ObservedAt: q1At(weeklyObserved), KeepUntil: q1At(weeklyObserved.Add(24 * time.Hour))},
		}}

	a := q1Build(t, q1Input(start, profile, account))
	short, weekly := q1Window(a, RoleSession), q1Window(a, RoleWeekly)
	if short == nil || weekly == nil || a.Credits == nil {
		t.Fatalf("missing values: %+v", a)
	}
	if !sameTime(short.DisplayUntil, q1At(shortReset)) || short.DisplayEnds != DisplayEndReset {
		t.Errorf("short window display = %v %q, want its reset", short.DisplayUntil, short.DisplayEnds)
	}
	if !sameTime(weekly.DisplayUntil, q1At(weeklyObserved.Add(24*time.Hour))) || weekly.DisplayEnds != DisplayEndRetention {
		t.Errorf("weekly display = %v %q, want 24 h after its own observation", weekly.DisplayUntil, weekly.DisplayEnds)
	}
	if !sameTime(a.Credits.ObservedAt, q1At(walletObserved)) || !sameTime(a.Credits.DisplayUntil, q1At(walletObserved.Add(24*time.Hour))) {
		t.Errorf("wallet = %+v, want its own observation and ceiling", a.Credits)
	}
	// The wallet's ceiling (start+1h) comes first; the account asks for a new snapshot then.
	if !sameTime(a.NextChangeAt, q1At(start.Add(time.Hour))) {
		t.Errorf("account next change = %v, want the wallet ceiling", a.NextChangeAt)
	}

	// Replay the same snapshot input on later clocks: each value leaves at its own deadline only.
	for _, step := range []struct {
		after                     time.Duration
		wallet, short, weeklyShow bool
	}{
		{time.Hour - time.Millisecond, true, true, true},
		{time.Hour, false, true, true},
		{2*time.Hour - time.Millisecond, false, true, true},
		{2 * time.Hour, false, false, true},
		{4*time.Hour - time.Millisecond, false, false, true},
		{4 * time.Hour, false, false, false},
	} {
		a := q1Build(t, q1Input(start.Add(step.after), profile, account))
		gotShort := q1Window(a, RoleSession) != nil && q1Window(a, RoleSession).RemainingPercent != nil
		gotWeekly := q1Window(a, RoleWeekly) != nil && q1Window(a, RoleWeekly).RemainingPercent != nil
		if (a.Credits != nil) != step.wallet || gotShort != step.short || gotWeekly != step.weeklyShow {
			t.Errorf("+%s: wallet=%v short=%v weekly=%v, want %v %v %v", step.after, a.Credits != nil, gotShort, gotWeekly, step.wallet, step.short, step.weeklyShow)
		}
		if a.NextChangeAt != nil && !a.NextChangeAt.After(start.Add(step.after)) {
			t.Errorf("+%s: next change %v is not in the future", step.after, a.NextChangeAt)
		}
	}
}

// The 10-minute old-value hint, the activity lamp and the reading's display deadline are three
// separate clock changes; each one alone moves the next change.
func TestQ1StaleHintActivityLampAndDisplayDeadlineAreSeparateChanges(t *testing.T) {
	now := time.Date(2026, 12, 14, 8, 0, 0, 0, time.UTC)
	observed := now.Add(-time.Minute)
	window := Window{RemainingPercent: ptr(float64(50)), ObservedAt: q1At(observed), DisplayUntil: q1At(now.Add(3 * time.Hour)), DisplayEnds: DisplayEndRetention}
	if got := windowNextChange(window, now); !sameTime(got, q1At(observed.Add(StaleHintAfter))) {
		t.Errorf("stale hint: next change %v, want %v", got, observed.Add(StaleHintAfter))
	}
	window.Current, window.ValidUntil = true, q1At(now.Add(20*time.Minute))
	if got := windowNextChange(window, now.Add(StaleHintAfter)); !sameTime(got, q1At(now.Add(20*time.Minute))) {
		t.Errorf("validity: next change %v, want the window's validity", got)
	}
	window.Current = false
	if got := windowNextChange(window, now.Add(StaleHintAfter)); !sameTime(got, window.DisplayUntil) {
		t.Errorf("display deadline: next change %v, want %v", got, window.DisplayUntil)
	}
	if got := windowNextChange(window, *window.DisplayUntil); got != nil {
		t.Errorf("past every deadline the window still schedules %v", got)
	}
	window.RemainingPercent = nil
	if got := windowNextChange(window, now); got != nil {
		t.Errorf("a window without a value schedules %v", got)
	}
	lamp := now.Add(30 * time.Second)
	account := Account{Windows: []Window{{NextChangeAt: q1At(now.Add(9 * time.Minute))}}, Activity: []AccountActivity{{ExpiresAt: lamp}}}
	if got := accountNextChange(account, now); !sameTime(got, &lamp) {
		t.Errorf("activity lamp: next change %v, want %v", got, lamp)
	}
	if got := accountNextChange(account, lamp); !sameTime(got, q1At(now.Add(9*time.Minute))) {
		t.Errorf("after the lamp: next change %v, want the window's", got)
	}
}

func TestQ1DisplayEndTieIsResetAndCeilingBeforeObservationIsIgnored(t *testing.T) {
	now := time.Date(2026, 12, 14, 8, 0, 0, 0, time.UTC)
	if until, end := windowDisplayEnd(q1At(now), q1At(now)); !sameTime(until, q1At(now)) || end != DisplayEndReset {
		t.Errorf("tie = %v %q, want reset", until, end)
	}
	if until, end := windowDisplayEnd(nil, nil); until != nil || end != "" {
		t.Errorf("no clocks = %v %q", until, end)
	}
	if got := creditsDisplayUntil(q1At(now), q1At(now.Add(-time.Second))); got != nil {
		t.Errorf("a ceiling before the observation was kept: %v", got)
	}
}

// A changed login discards old numbers; no deadline survives to show them.
func TestQ1AccountSwitchLeavesNoOldValue(t *testing.T) {
	now := time.Date(2026, 12, 14, 8, 0, 0, 0, time.UTC)
	observed := now.Add(-time.Minute)
	profile := ProfileState{ToolID: "kimi", ProfileKey: "kimi", LatestAttempt: AttemptResultSucceeded, ObservedAt: q1At(observed), WithinFreshness: true, FreshUntil: q1At(now.Add(time.Hour)), LoginChanged: true}
	account := AccountInput{ToolID: "kimi", ProfileKey: "kimi", Source: "native:kimi", Route: RouteSavedLoginAPI, PlanID: "pro",
		Credits: &CreditsInput{Balance: ptr(float64(3)), Unit: "credits", ObservedAt: q1At(observed), KeepUntil: q1At(observed.Add(24 * time.Hour))},
		Windows: []WindowInput{{Kind: "weekly", RemainingPercent: ptr(float64(10)), ObservedAt: q1At(observed), KeepUntil: q1At(observed.Add(24 * time.Hour))}}}
	in := q1Input(now, profile, account)
	p := Build(in)
	if err := Validate(in, p); err != nil {
		t.Fatal(err)
	}
	for _, row := range p.Rows {
		for _, a := range row.Accounts {
			if a.Credits != nil || len(a.Windows) != 0 || a.NextChangeAt != nil {
				t.Fatalf("switched account kept old values: %+v", a)
			}
		}
	}
}
