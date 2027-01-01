// SPDX-License-Identifier: MIT
package rows

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"slices"
	"testing"
	"time"
)

var q2Now = time.Date(2026, 12, 15, 8, 0, 0, 0, time.UTC)

func q2In(d time.Duration) *time.Time { return q1At(q2Now.Add(d)) }

func q2Window(id string, role Role, seconds int64, left float64, reset time.Duration) Window {
	return Window{ID: id, Role: role, DurationSeconds: &seconds, PoolKey: "main", LimitKey: "main", RemainingPercent: &left, Current: true,
		ObservedAt: q2In(-time.Minute), ValidUntil: q2In(time.Hour), ResetsAt: q2In(reset), DisplayUntil: q2In(reset)}
}

// q2Base is a normal subscription: a 5-hour window at 60 % and a weekly one at 70 %, read a minute ago.
func q2Base() (Row, Account) {
	return Row{ID: "codex", State: StateFresh, Consent: ConsentAllowed, Reason: Reason{Code: CodeOK}},
		Account{ValueState: ValueStateCurrent, ObservedAt: q2In(-time.Minute), FreshUntil: q2In(time.Hour), Windows: []Window{
			q2Window("s", RoleSession, 18_000, 60, 2*time.Hour), q2Window("w", RoleWeekly, 604_800, 70, 72*time.Hour)}}
}

func TestMonthlyUsageHasNoAvailabilityVerdict(t *testing.T) {
	row, account := q2Base()
	window := q2Window("credits", RoleMonthly, 0, 0, time.Hour)
	window.LimitKey, window.RemainingPercent, window.UsedCredits = "credits", nil, ptr(0.0)
	account.Windows = []Window{window}
	got := decideQuota(row, account, q2Now)
	if got.Available || got.ReadingUsable || got.AvailabilityNotice != nil || got.Conclusion != nil ||
		got.Headline != nil || len(got.Windows) != 1 || got.Windows[0].State != QuotaStateNormal {
		t.Fatalf("unexpected allowance for usage alone: %+v", got)
	}
	if next := decideQuota(row, account, *window.DisplayUntil); len(next.Windows) != 0 {
		t.Fatalf("usage survived reset: %+v", next)
	}
}

func TestMonthlyUsageSurvivesExpiredAllowances(t *testing.T) {
	row, account := q2Base()
	monthly := q2Window("credits", RoleMonthly, 0, 0, 30*24*time.Hour)
	monthly.LimitKey, monthly.RemainingPercent, monthly.UsedCredits = "credits", nil, ptr(12.5)
	account.Windows[0] = q2Window("s", RoleSession, 18_000, 60, 10*time.Minute)
	account.Windows = append(account.Windows, monthly)
	if partial := decideQuota(row, account, *account.Windows[0].DisplayUntil); len(partial.Windows) != 2 ||
		!partial.Available || partial.AvailabilityNotice != nil {
		t.Fatalf("weekly allowance still visible: %+v", partial)
	}
	at := *account.Windows[1].DisplayUntil
	for _, rebuilt := range []bool{false, true} {
		if rebuilt {
			account.Windows = []Window{monthly}
			account.expiredQuotaReading = true
		}
		got := decideQuota(row, account, at)
		if got.Available || got.ReadingUsable || got.Conclusion != nil || len(got.Windows) != 1 ||
			got.Windows[0].ID != monthly.ID || got.AvailabilityNotice == nil || !got.AvailabilityNotice.ShowWithAvailable {
			t.Fatalf("rebuilt=%t: expected expired allowances and monthly usage: %+v", rebuilt, got)
		}
	}
}

func q2Forecast(at time.Duration) *WindowForecast {
	return &WindowForecast{Pace: "over", Basis: "recent-rate", RunsOutAt: q2In(at)}
}

// keptReading is a subscription whose last reading is kept after a failed refresh.
func keptReading(id string, route Route, code Code) func(*Row, *Account) {
	return func(r *Row, a *Account) {
		r.ID, r.State, r.Reason.Code = id, StateStale, CodeStaleReading
		a.Route, a.SubscriptionRef, a.ValueState = route, ptr(id+"-subscription"), ValueStateRetained
		a.LastFailure = &Failure{Code: code}
		for i := range a.Windows {
			a.Windows[i].Current = false
		}
	}
}

func zaiKept(code Code) func(*Row, *Account) { return keptReading("zai", RouteAPIKeyAPI, code) }

// claudeKeptTimeout is a non-ZCode subscription in the same state, on a saved sign-in.
func claudeKeptTimeout(change func(*Row, *Account)) func(*Row, *Account) {
	return func(r *Row, a *Account) {
		keptReading("claude", RouteSavedLoginAPI, CodeTimeout)(r, a)
		change(r, a)
	}
}

type q2Case struct {
	name   string
	change func(*Row, *Account)
	want   func(QuotaDisplay) bool
}

// The states in §7.4 order, each with the fact that causes it.
var q2States = []struct {
	state QuotaState
	cause func(*Row, *Account)
}{
	{QuotaStateConsent, func(r *Row, _ *Account) { r.State, r.Reason.Code = StateNeedsConsent, CodeConsentRequired }},
	{QuotaStateFailed, func(_ *Row, a *Account) { a.LastFailure = &Failure{Code: CodeNetwork} }},
	{QuotaStateStale, func(_ *Row, a *Account) { a.ObservedAt = q2In(-StaleHintAfter) }},
	{QuotaStateUsedUp, func(_ *Row, a *Account) { a.Windows[0].RemainingPercent = ptr(0.0) }},
	{QuotaStateRunsOut, func(_ *Row, a *Account) { a.Windows[1].Forecast = q2Forecast(time.Hour) }},
	{QuotaStateNormal, func(*Row, *Account) {}},
}

func q2Cases() []q2Case {
	out := []q2Case{}
	// Every pair, in both orders of cause: the higher state wins.
	for i, high := range q2States {
		for _, low := range q2States[i:] {
			out = append(out, q2Case{string(high.state) + " over " + string(low.state),
				func(r *Row, a *Account) { low.cause(r, a); high.cause(r, a) },
				func(d QuotaDisplay) bool { return d.State == high.state }})
		}
	}
	state := func(want QuotaState) func(QuotaDisplay) bool {
		return func(d QuotaDisplay) bool { return d.State == want }
	}
	forecast := func(change func(*Window)) func(*Row, *Account) {
		return func(_ *Row, a *Account) { a.Windows[1].Forecast = q2Forecast(time.Hour); change(&a.Windows[1]) }
	}
	scoped := func(left float64) func(*Row, *Account) {
		return func(_ *Row, a *Account) {
			w := q2Window("m", RoleWeekly, 604_800, left, 72*time.Hour)
			w.PoolKey = "fable"
			a.Windows = append(a.Windows, w)
		}
	}
	return append(out, []q2Case{
		{"run-out without a reset is not trusted", forecast(func(w *Window) { w.ResetsAt, w.DisplayUntil = nil, nil }), state(QuotaStateNormal)},
		{"run-out with a zero reset is not trusted", forecast(func(w *Window) { w.ResetsAt, w.DisplayUntil = &time.Time{}, nil }), state(QuotaStateNormal)},
		{"run-out with a passed reset is not trusted", forecast(func(w *Window) { w.ResetsAt, w.DisplayUntil = q2In(-time.Minute), nil }), state(QuotaStateNormal)},
		{"run-out at the reset is not early", forecast(func(w *Window) { w.Forecast.RunsOutAt = w.ResetsAt }), state(QuotaStateNormal)},
		{"run-out with too few samples is not trusted", forecast(func(w *Window) { w.Forecast.Basis = "none" }), state(QuotaStateNormal)},
		{"run-out from an old window reading is not trusted", forecast(func(w *Window) { w.ObservedAt = q2In(-StaleHintAfter) }),
			func(d QuotaDisplay) bool { return d.State == QuotaStateNormal && d.Windows[1].State == QuotaStateStale }},
		{"an estimate that cannot be trusted reads as old", func(r *Row, _ *Account) { r.Reason.Code = CodeEstimated }, state(QuotaStateStale)},
		{"an overage window at 0 % is billed per use", func(_ *Row, a *Account) { a.Windows[0].RemainingPercent, a.Windows[0].Full = ptr(0.0), true },
			func(d QuotaDisplay) bool {
				return d.State == QuotaStateNormal && d.PayAsYouGo && d.Available && d.LimitingWindowID == "w"
			}},
		{"a used-up hard limit wins over an overage", func(_ *Row, a *Account) {
			a.Windows[0].RemainingPercent, a.Windows[0].Full, a.Windows[1].RemainingPercent = ptr(0.0), true, ptr(0.0)
		}, func(d QuotaDisplay) bool {
			return d.State == QuotaStateUsedUp && !d.Available && d.LimitingWindowID == "w"
		}},
		{"of two used-up windows the one that comes back last limits", func(_ *Row, a *Account) {
			a.Windows[0].RemainingPercent, a.Windows[1].RemainingPercent = ptr(0.0), ptr(0.0)
		}, func(d QuotaDisplay) bool { return d.State == QuotaStateUsedUp && d.LimitingWindowID == "w" }},
		{"an old reading counts as available for an hour", func(_ *Row, a *Account) { a.ObservedAt = q2In(-RetainedAvailability) },
			func(d QuotaDisplay) bool { return d.State == QuotaStateStale && d.Available }},
		{"then it does not", func(_ *Row, a *Account) { a.ObservedAt = q2In(-RetainedAvailability - time.Millisecond) },
			func(d QuotaDisplay) bool { return d.State == QuotaStateStale && !d.Available }},
		{"a current account beside an old one stays fresh", func(r *Row, _ *Account) { r.State, r.Reason.Code = StateStale, CodeStaleReading }, state(QuotaStateNormal)},
		{"no reading", func(_ *Row, a *Account) { a.ValueState, a.Windows = ValueStateNone, []Window{} }, state(QuotaStateNone)},
		{"a wallet is available and billed per use", func(_ *Row, a *Account) {
			a.Kind, a.Windows, a.Credits = AccountKindAPI, []Window{}, &Credits{Balance: ptr(5.0), Unit: "money", DisplayUntil: q2In(20 * time.Hour)}
		}, func(d QuotaDisplay) bool { return d.State == QuotaStateNormal && d.Available && d.PayAsYouGo }},
		{"an empty wallet is used up", func(_ *Row, a *Account) {
			a.Kind, a.Windows, a.Credits = AccountKindAPI, []Window{}, &Credits{Balance: ptr(0.0), Unit: "money"}
		}, func(d QuotaDisplay) bool { return d.State == QuotaStateUsedUp && !d.Available && !d.PayAsYouGo }},
		{"the cells hold the short and the long window", func(*Row, *Account) {},
			func(d QuotaDisplay) bool {
				return reflect.DeepEqual(d.Cells, []QuotaCell{{WindowID: "s"}, {WindowID: "w"}}) && d.TightestWindowID == "s"
			}},
		{"a tighter scoped window stands in and is marked", scoped(20),
			func(d QuotaDisplay) bool {
				return d.Cells[1] == QuotaCell{WindowID: "m", Scoped: true, PlanWindowID: "w"} && d.TightestWindowID == "m" && d.LimitingWindowID == "s"
			}},
		{"a scoped window names no plan column that has no value", func(r *Row, a *Account) { scoped(20)(r, a); a.Windows[1].RemainingPercent = nil },
			func(d QuotaDisplay) bool { return d.Cells[1] == QuotaCell{WindowID: "m", Scoped: true} }},
		{"a scoped window names the week before a tighter month", func(r *Row, a *Account) {
			scoped(20)(r, a)
			a.Windows = append(a.Windows, q2Window("month", RoleMonthly, 2_592_000, 40, 20*24*time.Hour))
		}, func(d QuotaDisplay) bool {
			return d.Cells[1] == QuotaCell{WindowID: "m", Scoped: true, PlanWindowID: "w"}
		}},
		{"a scoped window names the month where the week has no value", func(r *Row, a *Account) {
			scoped(20)(r, a)
			a.Windows[1].RemainingPercent = nil
			a.Windows = append(a.Windows, q2Window("month", RoleMonthly, 2_592_000, 40, 20*24*time.Hour))
		}, func(d QuotaDisplay) bool {
			return d.Cells[1] == QuotaCell{WindowID: "m", Scoped: true, PlanWindowID: "month"}
		}},
		{"a scoped window that only ties does not", scoped(70), func(d QuotaDisplay) bool { return d.Cells[1] == QuotaCell{WindowID: "w"} }},
		{"a group without a plan-wide window stays empty", func(r *Row, a *Account) { scoped(20)(r, a); a.Windows = slices.Delete(a.Windows, 1, 2) },
			func(d QuotaDisplay) bool { return d.Cells[1] == QuotaCell{} }},
		{"an unnamed window of a day is short", func(_ *Row, a *Account) { a.Windows[0] = q2Window("d", RoleOther, 86_400, 50, 2*time.Hour) },
			func(d QuotaDisplay) bool { return d.Cells[0].WindowID == "d" }},
		{"a ZCode key's reading kept through a timeout reads as old", zaiKept(CodeTimeout),
			func(d QuotaDisplay) bool { return d.State == QuotaStateStale && d.Available && len(d.Windows) == 2 }},
		{"after another failure with nothing to do the same reading reads as old, and is not usable", zaiKept(CodeNetwork),
			func(d QuotaDisplay) bool { return d.State == QuotaStateStale && !d.Available && len(d.Windows) == 2 }},
		{"after a refused key the same reading reads as failed", zaiKept(CodeHTTP401), state(QuotaStateFailed)},
		{"a Claude sign-in's reading kept through a timeout reads as old", claudeKeptTimeout(func(*Row, *Account) {}),
			func(d QuotaDisplay) bool { return d.State == QuotaStateStale && d.Available && len(d.Windows) == 2 }},
		{"a kept reading with no subscription reference reads as old, and is not usable",
			claudeKeptTimeout(func(_ *Row, a *Account) { a.SubscriptionRef = nil }),
			func(d QuotaDisplay) bool { return d.State == QuotaStateStale && !d.Available && len(d.Windows) == 2 }},
		{"a kept reading on a row that needs the Keychain reads as failed",
			claudeKeptTimeout(func(r *Row, _ *Account) { r.State, r.Reason.Code = StateNeedsKeychain, CodeKeychainUnset }),
			state(QuotaStateFailed)},
	}...)
}

// TestQuotaDisplayTable also writes the table the web test helper is checked against (quota-display-fixture.mjs), so a
// hand-made web fixture cannot drift from this rule.
func TestQuotaDisplayTable(t *testing.T) {
	type forecast struct {
		WindowID  string     `json:"windowId"`
		Basis     string     `json:"basis"`
		RunsOutAt *time.Time `json:"runsOutAt"`
	}
	type record struct {
		Name      string         `json:"name"`
		Row       Row            `json:"row"`
		Account   Account        `json:"account"`
		Forecasts []forecast     `json:"forecasts"`
		Display   []QuotaDisplay `json:"display"`
	}
	records := []record{}
	for _, c := range q2Cases() {
		row, account := q2Base()
		c.change(&row, &account)
		timeline := quotaTimeline(row, account, q2Now)
		if !c.want(timeline[0]) {
			t.Errorf("%s: got %+v", c.name, timeline[0])
		}
		if len(timeline[0].Cells) != 2 {
			t.Errorf("%s: %d cells", c.name, len(timeline[0].Cells))
		}
		// The table is what a client without quotaConclusionV1 is sent, so no surface fixture has to conclude anything.
		for i := range timeline {
			timeline[i].Conclusion = nil
		}
		r := record{Name: c.name, Row: row, Account: account, Forecasts: []forecast{}, Display: timeline}
		for _, w := range account.Windows {
			if w.Forecast != nil {
				r.Forecasts = append(r.Forecasts, forecast{w.ID, w.Forecast.Basis, w.Forecast.RunsOutAt})
			}
		}
		records = append(records, r)
	}
	encoded, err := json.MarshalIndent(map[string]any{"now": q2Now, "cases": records}, "", " ")
	if err != nil {
		t.Fatal(err)
	}
	encoded = append(encoded, '\n')
	path := "testdata/quota-display.json"
	if *updateRowsFixtures {
		if err := os.WriteFile(path, encoded, 0644); err != nil {
			t.Fatal(err)
		}
	}
	if old, err := os.ReadFile(path); err != nil || !bytes.Equal(old, encoded) {
		t.Fatal("quota display table drift; regenerate with go test ./internal/rows -run TestQuotaDisplayTable -args -update-rows-fixtures")
	}
}

// The order is the conclusion line's: the one that lasts longest first, then the most left; pay-as-you-go last.
func TestQuotaDisplayOrder(t *testing.T) {
	order := func(change func(*Row, *Account)) string {
		row, account := q2Base()
		change(&row, &account)
		return decideQuota(row, account, q2Now).Order
	}
	got := []string{
		order(func(_ *Row, a *Account) { a.Windows[0].RemainingPercent = ptr(90.0) }), // never runs out, 70 % left
		order(func(*Row, *Account) {}), // never runs out, 60 % left
		order(func(_ *Row, a *Account) { a.Windows[1].Forecast = q2Forecast(2 * time.Hour) }),
		order(func(_ *Row, a *Account) { a.Windows[1].Forecast = q2Forecast(time.Hour) }),
		order(func(_ *Row, a *Account) { a.Windows[0].RemainingPercent, a.Windows[0].Full = ptr(0.0), true }),
		order(func(_ *Row, a *Account) {
			a.Kind, a.Windows, a.Credits = AccountKindAPI, []Window{}, &Credits{Balance: ptr(5.0), Unit: "money"}
		}),
	}
	for i, key := range got {
		if len(key) != len(got[0]) || i > 0 && got[i-1] >= key {
			t.Fatalf("order %d is not after the one before: %q", i, got)
		}
	}
}

// The timeline is the rule itself on later clocks: whatever a client draws from it at T is what a snapshot built at T says.
func TestQuotaTimelineMatchesLaterSnapshots(t *testing.T) {
	start := q2Now
	fiveHours, week := int64(18_000), int64(604_800)
	observed := start.Add(-time.Minute)
	profile := ProfileState{ToolID: "kimi", ProfileKey: "kimi", LatestAttempt: AttemptResultSucceeded, ObservedAt: &observed, WithinFreshness: true, FreshUntil: q2In(40 * time.Minute)}
	account := AccountInput{ToolID: "kimi", ProfileKey: "kimi", Source: "native:kimi", Route: RouteSavedLoginAPI, PlanID: "pro", Windows: []WindowInput{
		{Kind: "five_hour", DurationSeconds: &fiveHours, RemainingPercent: ptr(0.0), ObservedAt: &observed, ResetsAt: q2In(3 * time.Minute), KeepUntil: q2In(24 * time.Hour)},
		{Kind: "weekly", DurationSeconds: &week, RemainingPercent: ptr(30.0), ObservedAt: &observed, ResetsAt: q2In(48 * time.Hour), KeepUntil: q2In(24 * time.Hour), Forecast: q2Forecast(6 * time.Minute)}}}
	timeline := q1Build(t, q1Input(start, profile, account)).QuotaDisplay
	states := []QuotaState{}
	for i, d := range timeline {
		states = append(states, d.State)
		at := start
		if i > 0 {
			at = *d.From
		}
		d.From = nil
		later := q1Build(t, q1Input(at, profile, account)).QuotaDisplay[0]
		if !reflect.DeepEqual(d, later) {
			t.Errorf("at +%s: timeline %+v, a snapshot says %+v", at.Sub(start), d, later)
		}
	}
	want := []QuotaState{QuotaStateUsedUp, QuotaStateRunsOut, QuotaStateNormal, QuotaStateStale, QuotaStateStale, QuotaStateNone}
	if !slices.Equal(states, want) {
		t.Errorf("states %v, want %v", states, want)
	}
}

func TestQuotaTimelineIsBoundedAndEndsConservatively(t *testing.T) {
	row, account := q2Base()
	for i := range 40 {
		w := q2Window("x", RoleWeekly, 604_800, float64(i%7+1), time.Duration(i+1)*time.Minute)
		account.Windows = append(account.Windows, w)
	}
	timeline := quotaTimeline(row, account, q2Now)
	last := timeline[len(timeline)-1]
	if len(timeline) != maxQuotaDisplays || last.State != QuotaStateStale || last.Available || len(last.Windows) != 0 {
		t.Fatalf("%d entries, last %+v", len(timeline), last)
	}
}

func TestConsentVerdictWithUnlistedAccounts(t *testing.T) {
	for _, row := range []Row{
		{State: StateNeedsConsent},
		{Consent: ConsentDenied},
		{Consent: ConsentUnset},
		{Reason: Reason{Code: CodeConsentChanged}},
	} {
		_, account := q2Base()
		row.Accounts = []Account{account}
		all := []Row{row}
		attachQuotaDisplays(all, q2Now)
		if d := all[0].QuotaDisplay; len(d) != 1 || d[0].State != QuotaStateConsent || d[0].From != nil {
			t.Errorf("missing tool consent verdict for %s/%s/%s: %+v", row.State, row.Consent, row.Reason.Code, d)
		}
	}
}

func TestQuotaDisplayOfARowWithoutAnAccount(t *testing.T) {
	in := q1Input(q2Now, ProfileState{ToolID: "kimi", ProfileKey: "kimi"}, AccountInput{ToolID: "kimi", ProfileKey: "kimi"})
	in.Consents[0].State = ConsentUnset
	p := Build(in)
	if err := Validate(in, p); err != nil {
		t.Fatal(err)
	}
	if d := p.Rows[0].QuotaDisplay; len(p.Rows[0].Accounts) != 0 || len(d) != 1 || d[0].State != QuotaStateConsent {
		t.Fatalf("consent row: %+v", p.Rows[0])
	}
}
