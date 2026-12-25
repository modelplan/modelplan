// SPDX-License-Identifier: MIT
package rows

import (
	"reflect"
	"slices"
	"testing"
	"time"
)

var expiryTestNow = time.Date(2026, 12, 15, 8, 0, 0, 0, time.UTC)

func expiryTestAt(d time.Duration) *time.Time { return q1At(expiryTestNow.Add(d)) }

func expiryTestWindow(id string, role Role, seconds int64, left float64, reset time.Duration) Window {
	return Window{ID: id, Role: role, DurationSeconds: &seconds, PoolKey: "main", LimitKey: "main", RemainingPercent: &left, Current: true,
		ObservedAt: expiryTestAt(-time.Minute), ValidUntil: expiryTestAt(time.Hour), ResetsAt: expiryTestAt(reset), DisplayUntil: expiryTestAt(reset)}
}

// expiryTestAccount is a normal subscription: a 5-hour window at 60 % and a weekly one at 70 %, read a minute ago.
func expiryTestAccount() (Row, Account) {
	return Row{ID: "codex", State: StateFresh, Consent: ConsentAllowed, Reason: Reason{Code: CodeOK}},
		Account{ValueState: ValueStateCurrent, ObservedAt: expiryTestAt(-time.Minute), FreshUntil: expiryTestAt(time.Hour), Windows: []Window{
			expiryTestWindow("s", RoleSession, 18_000, 60, 2*time.Hour), expiryTestWindow("w", RoleWeekly, 604_800, 70, 72*time.Hour)}}
}

func expiryTestForecast(at time.Duration) *WindowForecast {
	return &WindowForecast{Pace: "over", Basis: "recent-rate", RunsOutAt: expiryTestAt(at)}
}

func TestD791_QuotaAvailabilityNotice(t *testing.T) {
	for _, c := range []struct {
		name   string
		change func(*Account)
		want   string
	}{
		{"fresh available", func(a *Account) {}, ""},
		{"fresh exhausted", func(a *Account) { a.Windows[0].RemainingPercent = ptr(0.0) }, "Nothing available right now"},
		{"one expired window alongside a current one", func(a *Account) {
			a.Windows[0].DisplayUntil = expiryTestAt(0)
		}, ""},
		{"expired API balance", func(a *Account) {
			a.Kind, a.Windows = AccountKindAPI, nil
			a.Credits = &Credits{Balance: ptr(5.0), DisplayUntil: expiryTestAt(0)}
		}, "Readings are out of date"},
		{"failed read after quota expires", func(a *Account) {
			a.expiredQuotaReading = true
			a.LastFailure = &Failure{Code: CodeNetwork}
		}, "Quota availability is unknown"},
		{"expired at display deadline", func(a *Account) {
			for i := range a.Windows {
				a.Windows[i].DisplayUntil = expiryTestAt(0)
			}
		}, "Readings are out of date"},
		{"expired quota with a separate credit balance", func(a *Account) {
			a.Credits = &Credits{Balance: ptr(50.0)}
			for i := range a.Windows {
				a.Windows[i].DisplayUntil = expiryTestAt(0)
			}
		}, "Readings are out of date"},
		{"expired after rebuilding the snapshot", func(a *Account) {
			a.ValueState, a.Windows, a.FreshUntil = ValueStateNone, nil, nil
			a.expiredQuotaReading = true
		}, "Readings are out of date"},
		{"expired retained reading", func(a *Account) {
			a.ObservedAt, a.ValueState = expiryTestAt(-RetainedAvailability-time.Millisecond), ValueStateRetained
		}, "Readings are out of date"},
		{"expired retained API balance", func(a *Account) {
			a.ObservedAt, a.ValueState = expiryTestAt(-RetainedAvailability-time.Millisecond), ValueStateRetained
			a.Kind, a.Windows = AccountKindAPI, nil
			a.Credits = &Credits{Balance: ptr(5.0)}
		}, "Readings are out of date"},
		{"last read reported no quota", func(a *Account) {
			a.ValueState, a.Windows, a.ObservedAt = ValueStateNone, nil, expiryTestAt(-2*time.Hour)
		}, "Quota availability is unknown"},
		{"never read", func(a *Account) {
			a.ValueState, a.Windows, a.FreshUntil, a.ObservedAt = ValueStateNone, nil, nil, nil
		}, "Quota availability is unknown"},
	} {
		t.Run(c.name, func(t *testing.T) {
			row, account := expiryTestAccount()
			c.change(&account)
			notice := decideQuota(row, account, expiryTestNow).AvailabilityNotice
			if notice == nil && c.want == "" {
				return
			}
			if notice == nil || notice.Heading.EN != c.want {
				t.Fatalf("notice = %+v, want %q", notice, c.want)
			}
			if notice.ShowWithAvailable && (notice.Detail == nil || notice.Detail.EN != "Updates after the next successful read." || notice.Detail.ZH != "下次成功读取后更新" || notice.Heading.ZH != "读数已过期") {
				t.Fatalf("expired notice has no next-read detail: %+v", notice)
			}
		})
	}
}

func TestD791_QuotaScopedReadingDoesNotExpirePlanAvailability(t *testing.T) {
	for _, c := range []struct {
		name  string
		scope *ModelScope
		pool  string
	}{
		{name: "named model", scope: &ModelScope{Models: []string{"sonnet"}}, pool: "main"},
		{name: "named pool", pool: "models"},
	} {
		t.Run(c.name, func(t *testing.T) {
			row, account := expiryTestAccount()
			account.ValueState = ValueStateRetained
			account.ObservedAt = expiryTestAt(-RetainedAvailability)
			account.Windows = account.Windows[:1]
			w := &account.Windows[0]
			w.ObservedAt, w.Current = account.ObservedAt, false
			w.ModelScope, w.PoolKey = c.scope, c.pool

			for _, age := range []time.Duration{RetainedAvailability, RetainedAvailability + time.Millisecond} {
				display := decideQuota(row, account, account.ObservedAt.Add(age))
				if display.Available || display.State != QuotaStateStale || len(display.Windows) != 1 || display.Windows[0].ID != w.ID {
					t.Fatalf("at age %s: want an unavailable account with its stale scoped reading still displayed, got %+v", age, display)
				}
				if notice := display.AvailabilityNotice; notice == nil || notice.Heading.EN != "Quota availability is unknown" || notice.ShowWithAvailable {
					t.Fatalf("at age %s: want the unknown availability notice that yields to available subscriptions, got %+v", age, notice)
				}
			}
		})
	}
}

// The timeline is the rule itself on later clocks: whatever a client draws from it at T is what a snapshot built at T says.
func TestD791_QuotaTimelineMatchesLaterSnapshots(t *testing.T) {
	start := expiryTestNow
	fiveHours, week := int64(18_000), int64(604_800)
	observed := start.Add(-time.Minute)
	profile := ProfileState{ToolID: "kimi", ProfileKey: "kimi", LatestAttempt: AttemptResultSucceeded, ObservedAt: &observed, WithinFreshness: true, FreshUntil: expiryTestAt(40 * time.Minute)}
	account := AccountInput{ToolID: "kimi", ProfileKey: "kimi", Source: "native:kimi", Route: RouteSavedLoginAPI, PlanID: "pro", Windows: []WindowInput{
		{Kind: "five_hour", DurationSeconds: &fiveHours, RemainingPercent: ptr(0.0), ObservedAt: &observed, ResetsAt: expiryTestAt(3 * time.Minute), KeepUntil: expiryTestAt(24 * time.Hour)},
		{Kind: "weekly", DurationSeconds: &week, RemainingPercent: ptr(30.0), ObservedAt: &observed, ResetsAt: expiryTestAt(48 * time.Hour), KeepUntil: expiryTestAt(24 * time.Hour), Forecast: expiryTestForecast(6 * time.Minute)}}}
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

func TestD791_QuotaTimelineIsBoundedAndEndsConservatively(t *testing.T) {
	row, account := expiryTestAccount()
	for i := range 40 {
		w := expiryTestWindow("x", RoleWeekly, 604_800, float64(i%7+1), time.Duration(i+1)*time.Minute)
		account.Windows = append(account.Windows, w)
	}
	timeline := quotaTimeline(row, account, expiryTestNow)
	last := timeline[len(timeline)-1]
	if len(timeline) != maxQuotaDisplays || last.State != QuotaStateStale || last.Available || len(last.Windows) != 0 {
		t.Fatalf("%d entries, last %+v", len(timeline), last)
	}
}

func TestD791_RebuiltExpiryKeepsDockSurface(t *testing.T) {
	observed, deadline := expiryTestAt(-2*time.Minute), expiryTestAt(-time.Minute)
	window := WindowInput{Kind: "five_hour", DurationSeconds: ptr(int64(18_000)),
		RemainingPercent: ptr(40.0), ObservedAt: observed, ResetsAt: deadline}
	balance := CreditsInput{Balance: ptr(12.0), Unit: "money", Currency: "CNY", ObservedAt: observed, KeepUntil: deadline}
	for _, c := range []struct {
		name        string
		tool        string
		route       Route
		windows     []WindowInput
		credits     *CreditsInput
		wantExpired bool
	}{
		{"subscription", "kimi", RouteSavedLoginAPI, []WindowInput{window}, nil, true},
		{"established ZCode", "zai", RouteSavedLoginAPI, []WindowInput{window}, nil, true},
		{"API balance", "deepseek", RouteAPIKeyAPI, nil, &balance, true},
		{"no usage reported", "kimi", RouteSavedLoginAPI, nil, nil, false},
	} {
		t.Run(c.name, func(t *testing.T) {
			in := q1Input(expiryTestNow,
				ProfileState{ToolID: c.tool, ProfileKey: c.tool, LatestAttempt: AttemptResultSucceeded, ObservedAt: observed},
				AccountInput{ToolID: c.tool, ProfileKey: c.tool, Route: c.route, Windows: c.windows, Credits: c.credits})
			in.Catalogue[0].ToolID, in.Consents[0].ToolID = c.tool, c.tool
			if c.tool == "zai" {
				in.Established = map[string]Established{"zai": {}}
			}
			projection := Build(in)
			if err := Validate(in, projection); err != nil {
				t.Fatal(err)
			}
			row := projection.Rows[0]
			a := row.Accounts[0]
			if a.ValueState != ValueStateNone || len(a.Windows) != 0 || a.Credits != nil {
				t.Fatalf("rebuilt account exposes expired values: %+v", a)
			}
			if dock := slices.Contains(row.Surfaces, SurfaceDock); dock != c.wantExpired {
				t.Errorf("surfaces = %v, want dock = %t", row.Surfaces, c.wantExpired)
			}
			d := a.QuotaDisplay[0]
			if expired := d.AvailabilityNotice != nil && d.AvailabilityNotice.ShowWithAvailable; expired != c.wantExpired || d.Available {
				t.Errorf("display = %+v, notice = %+v, want expired = %t and available = false", d, d.AvailabilityNotice, c.wantExpired)
			}
		})
	}
}

// A row waiting for consent has no account, so it carries the verdict itself; every other row leaves it to its accounts.
func TestD791_QuotaDisplayOfARowWithoutAnAccount(t *testing.T) {
	in := q1Input(expiryTestNow, ProfileState{ToolID: "kimi", ProfileKey: "kimi"}, AccountInput{ToolID: "kimi", ProfileKey: "kimi"})
	in.Consents[0].State = ConsentUnset
	p := Build(in)
	if err := Validate(in, p); err != nil {
		t.Fatal(err)
	}
	if d := p.Rows[0].QuotaDisplay; len(p.Rows[0].Accounts) != 0 || len(d) != 1 || d[0].State != QuotaStateConsent {
		t.Fatalf("consent row: %+v", p.Rows[0])
	}
}

func TestQuotaPlanCellSurvivesExhaustedSpecialty(t *testing.T) {
	for _, mode := range []string{"normal", "forecast", "unknown reset"} {
		t.Run(mode, func(t *testing.T) {
			row, account := expiryTestAccount()
			plan := &account.Windows[0]
			specialty := expiryTestWindow("specialty", RoleSession, 18_000, 0, 3*time.Hour)
			specialty.PoolKey = "models"
			switch mode {
			case "forecast":
				plan.Forecast = expiryTestForecast(30 * time.Minute)
			case "unknown reset":
				plan.Forecast = expiryTestForecast(30 * time.Minute)
				plan.ResetsAt = nil
			}
			account.Windows = append(account.Windows, specialty)
			display := decideQuota(row, account, expiryTestNow)
			if display.Cells[0].WindowID != "s" || display.Cells[1].WindowID != "w" {
				t.Fatalf("plan columns = %+v", display.Cells)
			}
			want := QuotaStateNormal
			if mode == "forecast" {
				want = QuotaStateRunsOut
			}
			if display.Windows[0].State != want || display.Windows[2].State != QuotaStateUsedUp {
				t.Fatalf("window states = %+v, want plan %s and specialty used up", display.Windows, want)
			}
		})
	}
}

func TestQuotaRetainedStaleHintStartsAtTenMinutes(t *testing.T) {
	row, account := expiryTestAccount()
	row.State = StateStale
	account.ValueState = ValueStateRetained
	account.ObservedAt = expiryTestAt(-599 * time.Second)
	account.Windows[0].Forecast = expiryTestForecast(15 * time.Minute)
	timeline := quotaTimeline(row, account, expiryTestNow)
	if timeline[0].State != QuotaStateNormal || timeline[0].Windows[0].RunsOutAt != nil {
		t.Fatalf("retained reading at 9:59 = %+v", timeline[0])
	}
	if len(timeline) < 2 || !timeline[1].From.Equal(expiryTestNow.Add(time.Second)) || timeline[1].State != QuotaStateStale {
		t.Fatalf("retained reading at 10:00 = %+v", timeline)
	}
}
