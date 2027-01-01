// SPDX-License-Identifier: MIT
package rows

import (
	"reflect"
	"slices"
	"testing"
	"time"
)

// judgedForecast is a window the quota engine expects to last.
func judgedForecast() *WindowForecast { return &WindowForecast{Pace: "on_track", Basis: "none"} }

// lastingBase is q2Base with both windows judged to last: 5 hours reset in 2 h, the week in 72 h.
func lastingBase() (Row, Account) {
	row, account := q2Base()
	for i := range account.Windows {
		account.Windows[i].Forecast = judgedForecast()
	}
	return row, account
}

func scopedWindow(id string, left float64, reset time.Duration) Window {
	w := q2Window(id, RoleWeekly, 604_800, left, reset)
	w.ModelScope, w.Forecast = &ModelScope{Models: []string{"opus"}}, judgedForecast()
	return w
}

func concluded(row Row, account Account) *QuotaConclusion {
	return statementDisplay(row, account).Conclusion
}

func statementDisplay(row Row, account Account) QuotaDisplay {
	row.Accounts = []Account{account}
	attachQuotaDisplays([]Row{row}, q2Now)
	return row.Accounts[0].QuotaDisplay[0]
}

func lasts() *QuotaConclusion {
	return &QuotaConclusion{State: QuotaConclusionLasts, WindowID: "w", ReturnsAt: q2In(72 * time.Hour)}
}

func spent(a *Account, i int) { a.Windows[i].RemainingPercent = ptr(0.0) }

func runsOut(a *Account, i int, at time.Duration) {
	a.Windows[i].Forecast = &WindowForecast{Pace: "tight", Basis: "recent-rate", RunsOutAt: q2In(at)}
}

func TestQuotaConclusionStates(t *testing.T) {
	cannot := &QuotaConclusion{State: QuotaConclusionCannotTell, Reason: QuotaTooFewReadings}
	for _, c := range []struct {
		name   string
		change func(*Row, *Account)
		want   *QuotaConclusion
	}{
		{"every plan quota is judged to last", func(*Row, *Account) {}, lasts()},
		{"used up, back when the last used-up window is", func(_ *Row, a *Account) { spent(a, 0); spent(a, 1) },
			&QuotaConclusion{State: QuotaConclusionUsedUp, WindowID: "w", ReturnsAt: q2In(72 * time.Hour)}},
		{"used up with an unknown return", func(_ *Row, a *Account) {
			spent(a, 0)
			spent(a, 1)
			a.Windows[0].ResetsAt, a.Windows[0].DisplayUntil = nil, nil
		}, &QuotaConclusion{State: QuotaConclusionUsedUp, WindowID: "s"}},
		{"pay as you go after the limit is used up", func(_ *Row, a *Account) { spent(a, 0); a.Windows[0].Full = true },
			&QuotaConclusion{State: QuotaConclusionUsedUp, PayAsYouGo: true, WindowID: "s", ReturnsAt: q2In(2 * time.Hour)}},
		{"a hard limit wins over an overage", func(_ *Row, a *Account) { spent(a, 0); spent(a, 1); a.Windows[0].Full = true },
			&QuotaConclusion{State: QuotaConclusionUsedUp, WindowID: "w", ReturnsAt: q2In(72 * time.Hour)}},
		{"one model's quota used up", func(_ *Row, a *Account) { a.Windows = append(a.Windows, scopedWindow("m", 0, 48*time.Hour)) },
			&QuotaConclusion{State: QuotaConclusionModelUsedUp, ModelCount: 1, WindowID: "m", ReturnsAt: q2In(48 * time.Hour)}},
		{"one model's overage is that model's alone", func(_ *Row, a *Account) {
			a.Windows = append(a.Windows, scopedWindow("m", 0, 48*time.Hour))
			a.Windows[2].Full = true
		}, &QuotaConclusion{State: QuotaConclusionModelUsedUp, ModelCount: 1, PayAsYouGo: true, WindowID: "m", ReturnsAt: q2In(48 * time.Hour)}},
		{"two distinct models across overlapping windows", func(_ *Row, a *Account) {
			a.Windows = append(a.Windows, scopedWindow("m", 0, 48*time.Hour), scopedWindow("n", 0, 24*time.Hour))
			a.Windows[3].ModelScope.Models = []string{"opus", "sonnet"}
		}, &QuotaConclusion{State: QuotaConclusionModelUsedUp, ModelCount: 2, WindowID: "m", ReturnsAt: q2In(48 * time.Hour)}},
		{"two unnamed models", func(_ *Row, a *Account) {
			a.Windows = append(a.Windows, scopedWindow("m", 0, 48*time.Hour), scopedWindow("n", 0, 24*time.Hour))
			a.Windows[2].ModelScope.Models = []string{"unknown"}
			a.Windows[3].ModelScope.Models = []string{"unknown"}
		}, &QuotaConclusion{State: QuotaConclusionModelUsedUp, WindowID: "m", ReturnsAt: q2In(48 * time.Hour)}},
		{"named and unnamed models", func(_ *Row, a *Account) {
			a.Windows = append(a.Windows, scopedWindow("m", 0, 48*time.Hour), scopedWindow("n", 0, 24*time.Hour))
			a.Windows[3].ModelScope.Models = []string{"unknown"}
		}, &QuotaConclusion{State: QuotaConclusionModelUsedUp, WindowID: "m", ReturnsAt: q2In(48 * time.Hour)}},
		{"a separate pool is no model", func(_ *Row, a *Account) {
			pool := scopedWindow("review", 0, 48*time.Hour)
			pool.ModelScope, pool.PoolKey = nil, "review"
			a.Windows = append(a.Windows, pool)
		}, lasts()},
		{"only pools: an overage", func(_ *Row, a *Account) {
			a.Windows = []Window{scopedWindow("a", 0, 24*time.Hour)}
			a.Windows[0].Full = true
		}, &QuotaConclusion{State: QuotaConclusionUsedUp, PayAsYouGo: true, WindowID: "a", ReturnsAt: q2In(24 * time.Hour)}},
		{"runs out early", func(_ *Row, a *Account) { runsOut(a, 1, 22*time.Hour) },
			&QuotaConclusion{State: QuotaConclusionRunsOut, WindowID: "w", ReturnsAt: q2In(72 * time.Hour), RunsOutAt: q2In(22 * time.Hour),
				Span: &QuotaSpan{Count: 2, Unit: QuotaSpanDays}}},
		{"the first window to run out is named", func(_ *Row, a *Account) { runsOut(a, 1, 22*time.Hour); runsOut(a, 0, time.Hour) },
			&QuotaConclusion{State: QuotaConclusionRunsOut, WindowID: "s", ReturnsAt: q2In(2 * time.Hour), RunsOutAt: q2In(time.Hour),
				Span: &QuotaSpan{Count: 1, Unit: QuotaSpanHours}}},
		{"a model's quota running out is a run-out", func(_ *Row, a *Account) {
			a.Windows = append(a.Windows, scopedWindow("m", 30, 48*time.Hour))
			runsOut(a, 2, 30*time.Hour)
		}, &QuotaConclusion{State: QuotaConclusionRunsOut, WindowID: "m", ReturnsAt: q2In(48 * time.Hour), RunsOutAt: q2In(30 * time.Hour),
			Span: &QuotaSpan{Count: 18, Unit: QuotaSpanHours}}},
		{"a plan window nobody judged", func(_ *Row, a *Account) { a.Windows[0].Forecast = nil }, cannot},
		{"a tight window with no trusted run-out", func(_ *Row, a *Account) { a.Windows[1].Forecast.Pace = "tight" }, cannot},
		{"an old reading says nothing about lasting", func(_ *Row, a *Account) { a.ObservedAt = q2In(-StaleHintAfter) }, cannot},
		{"an old reading of a used-up window still is used up", func(_ *Row, a *Account) { a.ObservedAt = q2In(-StaleHintAfter); spent(a, 0) },
			&QuotaConclusion{State: QuotaConclusionUsedUp, WindowID: "s", ReturnsAt: q2In(2 * time.Hour)}},
		{"a plan value withdrawn before its reset is not judged", func(_ *Row, a *Account) { a.Windows[1].DisplayUntil = q2In(-time.Minute) }, cannot},
		{"a renewed week is unknown while the session still lasts", func(_ *Row, a *Account) {
			a.Windows[1].ResetsAt, a.Windows[1].DisplayUntil = q2In(0), q2In(0)
		}, cannot},
		{"a renewed month is unknown while the session still lasts", func(_ *Row, a *Account) {
			a.Windows[1].Role, a.Windows[1].expiredValue = RoleMonthly, true
			a.Windows[1].ResetsAt, a.Windows[1].DisplayUntil, a.Windows[1].RemainingPercent = q2In(0), q2In(0), nil
		}, cannot},
		{"a model's quota nobody judged does not stop the plan", func(_ *Row, a *Account) {
			a.Windows = append(a.Windows, scopedWindow("m", 30, 48*time.Hour))
			a.Windows[2].Forecast = nil
		}, lasts()},
		{"monthly only", func(_ *Row, a *Account) {
			a.Windows = []Window{q2Window("mo", RoleMonthly, 30*86_400, 40, 240*time.Hour)}
			a.Windows[0].Forecast = judgedForecast()
		}, &QuotaConclusion{State: QuotaConclusionLasts, WindowID: "mo", ReturnsAt: q2In(240 * time.Hour)}},
		{"MCP calls and a one-time grant are no quota of the subscription", func(_ *Row, a *Account) {
			mcp, grant := q2Window("mcp", RoleMonthly, 30*86_400, 0, 240*time.Hour), q2Window("g", RoleOther, 0, 0, 240*time.Hour)
			mcp.LimitKey, grant.OneTime = "mcp", true
			a.Windows = append(a.Windows, mcp, grant)
		}, lasts()},
		{"separate pools: one spent, the other lasts", func(_ *Row, a *Account) {
			a.Windows = []Window{scopedWindow("review", 0, 24*time.Hour), scopedWindow("build", 50, 48*time.Hour)}
			for i := range a.Windows {
				a.Windows[i].ModelScope, a.Windows[i].PoolKey = nil, a.Windows[i].ID
			}
		}, &QuotaConclusion{State: QuotaConclusionLasts, WindowID: "build", ReturnsAt: q2In(48 * time.Hour)}},
		{"separate pools: one billed, the other unknown", func(_ *Row, a *Account) {
			a.Windows = []Window{scopedWindow("review", 0, 24*time.Hour), scopedWindow("build", 50, 48*time.Hour)}
			for i := range a.Windows {
				a.Windows[i].ModelScope, a.Windows[i].PoolKey = nil, a.Windows[i].ID
			}
			a.Windows[0].Full, a.Windows[1].Forecast = true, nil
		}, cannot},
		{"only pools: one used up", func(_ *Row, a *Account) {
			a.Windows = []Window{scopedWindow("a", 0, 24*time.Hour), scopedWindow("b", 50, 48*time.Hour)}
		}, &QuotaConclusion{State: QuotaConclusionModelUsedUp, ModelCount: 1, WindowID: "a", ReturnsAt: q2In(24 * time.Hour)}},
		{"only pools: all used up", func(_ *Row, a *Account) {
			a.Windows = []Window{scopedWindow("a", 0, 24*time.Hour), scopedWindow("b", 0, 48*time.Hour)}
		}, &QuotaConclusion{State: QuotaConclusionUsedUp, WindowID: "b", ReturnsAt: q2In(48 * time.Hour)}},
		{"only pools: all judged", func(_ *Row, a *Account) {
			a.Windows = []Window{scopedWindow("a", 50, 24*time.Hour), scopedWindow("b", 40, 48*time.Hour)}
		}, &QuotaConclusion{State: QuotaConclusionLasts, WindowID: "b", ReturnsAt: q2In(48 * time.Hour)}},

		// Unreadable: no conclusion, the reason stays as today.
		{"consent", func(r *Row, _ *Account) { r.State, r.Reason.Code = StateNeedsConsent, CodeConsentRequired }, nil},
		{"a failed read", func(_ *Row, a *Account) { a.LastFailure = &Failure{Code: CodeHTTP401} }, nil},
		{"a reading kept after a failed read", zaiKept(CodeNetwork), nil},
		{"no reading", func(_ *Row, a *Account) { a.ValueState, a.Windows = ValueStateNone, []Window{} }, nil},
		{"a wallet has no quota to run out", func(_ *Row, a *Account) {
			a.Kind, a.Windows, a.Credits = AccountKindAPI, []Window{}, &Credits{Balance: ptr(0.0), Unit: "money"}
		}, nil},
	} {
		row, account := lastingBase()
		c.change(&row, &account)
		display := statementDisplay(row, account)
		if got := display.Conclusion; !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: %+v, want %+v", c.name, got, c.want)
		}
		if c.want == nil {
			for _, w := range display.Windows {
				if w.Conclusion != nil {
					t.Errorf("%s: unreadable window %s has a statement", c.name, w.ID)
				}
			}
		}
	}
}

func TestQuotaConclusionResetWeekWithSpentPools(t *testing.T) {
	for _, full := range []bool{false, true} {
		for _, scoped := range []bool{false, true} {
			row, account := lastingBase()
			week := account.Windows[1]
			week.ResetsAt, week.DisplayUntil = q2In(0), q2In(0)
			pools := []Window{scopedWindow("review", 0, 24*time.Hour), scopedWindow("build", 0, 48*time.Hour)}
			for i := range pools {
				pools[i].Full = full
				if !scoped {
					pools[i].ModelScope, pools[i].PoolKey = nil, pools[i].ID
				}
			}
			for i := 0; i <= len(pools); i++ {
				for range 2 {
					account.Windows = slices.Insert(slices.Clone(pools), i, week)
					if got := concluded(row, account); !reflect.DeepEqual(got, cannotTell()) {
						t.Errorf("full=%t scoped=%t order=%s,%s,%s: %+v", full, scoped,
							account.Windows[0].ID, account.Windows[1].ID, account.Windows[2].ID, got)
					}
					slices.Reverse(pools)
				}
			}
		}
	}
}

func said(c *QuotaConclusion) string {
	if c == nil {
		return "nothing"
	}
	out := string(c.State) + " " + c.WindowID
	if c.Reason != "" {
		out += " " + string(c.Reason)
	}
	if c.PayAsYouGo {
		out += " pay-as-you-go"
	}
	if c.ReturnsAt != nil {
		out += " back " + c.ReturnsAt.Sub(q2Now).String()
	}
	if c.RunsOutAt != nil {
		out += " out " + c.RunsOutAt.Sub(q2Now).String()
	}
	if c.Span != nil {
		out += " early " + time.Duration(c.Span.Count).String() + " " + string(c.Span.Unit)
	}
	return out
}

// quota.json all-* and one-* and widget.json card-just-reset use the same engine facts.
func TestQuotaPageStatements(t *testing.T) {
	unknown := cannotTell()
	for _, tc := range []struct {
		name   string
		change func(*Account)
		want   *QuotaConclusion
	}{
		{"all-lasts", func(*Account) {}, lasts()},
		{"all-early / one-early", func(a *Account) { runsOut(a, 1, 24*time.Hour) },
			&QuotaConclusion{State: QuotaConclusionRunsOut, WindowID: "w", ReturnsAt: q2In(72 * time.Hour),
				RunsOutAt: q2In(24 * time.Hour), Span: &QuotaSpan{2, QuotaSpanDays}}},
		{"all-early-hours / one-early-hours", func(a *Account) { runsOut(a, 1, 54*time.Hour) },
			&QuotaConclusion{State: QuotaConclusionRunsOut, WindowID: "w", ReturnsAt: q2In(72 * time.Hour),
				RunsOutAt: q2In(54 * time.Hour), Span: &QuotaSpan{18, QuotaSpanHours}}},
		{"all-used-up", func(a *Account) { spent(a, 0) },
			&QuotaConclusion{State: QuotaConclusionUsedUp, WindowID: "s", ReturnsAt: q2In(2 * time.Hour)}},
		{"all-paid-use", func(a *Account) { spent(a, 0); a.Windows[0].Full = true },
			&QuotaConclusion{State: QuotaConclusionUsedUp, WindowID: "s", ReturnsAt: q2In(2 * time.Hour), PayAsYouGo: true}},
		{"all-just-reset / one-just-reset / card-just-reset, week", func(a *Account) {
			a.Windows[1].Forecast = nil
			a.Windows[1].ResetsAt, a.Windows[1].DisplayUntil = q2In(160*time.Hour), q2In(160*time.Hour)
		}, &QuotaConclusion{State: QuotaConclusionCannotTell, Reason: QuotaJustReset, WindowID: "w"}},
		{"all-just-reset / one-just-reset / card-just-reset, session", func(a *Account) {
			a.Windows[0].Forecast = nil
			a.Windows[0].ResetsAt, a.Windows[0].DisplayUntil = q2In(290*time.Minute), q2In(290*time.Minute)
		}, &QuotaConclusion{State: QuotaConclusionCannotTell, Reason: QuotaJustReset, WindowID: "s"}},
		{"all-cannot-tell / one-cannot-tell", func(a *Account) { a.Windows[1].Forecast = nil }, unknown},
	} {
		t.Run(tc.name, func(t *testing.T) {
			row, account := lastingBase()
			tc.change(&account)
			display := statementDisplay(row, account)
			if !reflect.DeepEqual(display.Conclusion, tc.want) {
				t.Fatalf("subscription: %+v, want %+v", display.Conclusion, tc.want)
			}
			for i, w := range display.Windows {
				want := tc.want
				if w.ID != tc.want.WindowID && !(tc.want == unknown && w.ID == "w") {
					want = &QuotaConclusion{State: QuotaConclusionLasts, WindowID: w.ID, ReturnsAt: account.Windows[i].ResetsAt}
				}
				if !reflect.DeepEqual(w.Conclusion, want) {
					t.Errorf("window %s: %+v, want %+v", w.ID, w.Conclusion, want)
				}
			}
		})
	}
}

func TestQuotaResetEvidence(t *testing.T) {
	for _, tc := range []struct {
		name         string
		elapsed      time.Duration
		left         float64
		otherUnknown bool
		reason       QuotaConclusionReason
	}{
		{"just started", 0, 51, false, QuotaJustReset},
		{"below both bounds", 29 * time.Minute, 51, false, QuotaJustReset},
		{"exactly ten percent elapsed", 30 * time.Minute, 51, false, QuotaTooFewReadings},
		{"exactly half used", 10 * time.Minute, 50, false, QuotaTooFewReadings},
		{"before the cycle", -time.Minute, 80, false, QuotaTooFewReadings},
		{"another unknown wins", 10 * time.Minute, 80, true, QuotaTooFewReadings},
	} {
		t.Run(tc.name, func(t *testing.T) {
			row, account := lastingBase()
			w := &account.Windows[0]
			w.Forecast, w.RemainingPercent = nil, &tc.left
			w.ResetsAt = q2In(5*time.Hour - tc.elapsed - time.Minute)
			w.DisplayUntil = w.ResetsAt
			if tc.otherUnknown {
				account.Windows[1].Forecast = nil
			}
			display := statementDisplay(row, account)
			want := &QuotaConclusion{State: QuotaConclusionCannotTell, Reason: tc.reason}
			if tc.reason == QuotaJustReset {
				want.WindowID = "s"
			}
			if !reflect.DeepEqual(display.Conclusion, want) {
				t.Errorf("subscription: %+v, want %+v", display.Conclusion, want)
			}
			if tc.otherUnknown && display.Windows[0].Conclusion.Reason != QuotaJustReset {
				t.Error("the session lost its own reason")
			}
		})
	}
}

// Each state wins over every state after it, whichever window causes it.
func TestQuotaConclusionOrder(t *testing.T) {
	causes := []struct {
		state QuotaConclusionState
		cause func(*Account)
	}{
		{QuotaConclusionUsedUp, func(a *Account) { spent(a, 0) }},
		{QuotaConclusionModelUsedUp, func(a *Account) { spent(a, 2) }},
		{QuotaConclusionRunsOut, func(a *Account) { runsOut(a, 1, 22*time.Hour) }},
		{QuotaConclusionCannotTell, func(a *Account) { a.Windows[3].Forecast = nil }},
		{QuotaConclusionLasts, func(*Account) {}},
	}
	for i, high := range causes {
		for _, low := range causes[i:] {
			row, account := lastingBase()
			day := q2Window("d", RoleDaily, 86_400, 50, 20*time.Hour)
			day.Forecast = judgedForecast()
			account.Windows = append(account.Windows, scopedWindow("m", 30, 48*time.Hour), day)
			low.cause(&account)
			high.cause(&account)
			if got := concluded(row, account); got == nil || got.State != high.state {
				t.Errorf("%s over %s: %s", high.state, low.state, said(got))
			}
		}
	}
}

// Spans from 36 hours on in days, below that in hours.
func TestQuotaConclusionSpan(t *testing.T) {
	for _, c := range []struct {
		early time.Duration
		want  QuotaSpan
	}{
		{time.Minute, QuotaSpan{1, QuotaSpanHours}},
		{18*time.Hour + 20*time.Minute, QuotaSpan{18, QuotaSpanHours}},
		{35*time.Hour + 50*time.Minute, QuotaSpan{35, QuotaSpanHours}},
		{36 * time.Hour, QuotaSpan{2, QuotaSpanDays}},
		{49 * time.Hour, QuotaSpan{2, QuotaSpanDays}},
		{96 * time.Hour, QuotaSpan{4, QuotaSpanDays}},
	} {
		row, account := lastingBase()
		runsOut(&account, 1, 120*time.Hour-c.early)
		account.Windows[1].ResetsAt, account.Windows[1].DisplayUntil = q2In(120*time.Hour), q2In(120*time.Hour)
		if got := concluded(row, account); got == nil || got.Span == nil || *got.Span != c.want {
			t.Errorf("%v early: %s, want %+v", c.early, said(got), c.want)
		}
	}
}

// The statement follows the real clock on the timeline: it ages with the reading.
func TestQuotaConclusionAges(t *testing.T) {
	row, account := lastingBase()
	timeline := quotaTimeline(row, account, q2Now)
	var states []QuotaConclusionState
	for _, entry := range timeline {
		if entry.Conclusion != nil {
			states = append(states, entry.Conclusion.State)
		}
	}
	if len(states) < 2 || states[0] != QuotaConclusionLasts || states[1] != QuotaConclusionCannotTell {
		t.Errorf("states over time: %v", states)
	}
}

// A preview moment is projected from this reading, as the window forecasts are: it does not age.
func TestQuotaConclusionPreview(t *testing.T) {
	preview := func(change func(*Account)) []string {
		row, account := lastingBase()
		change(&account)
		rows := []Row{row}
		rows[0].Accounts = []Account{account}
		attachQuotaDisplays(rows, q2Now)
		var out []string
		for _, p := range rows[0].Accounts[0].QuotaConclusionPreview {
			out = append(out, p.From.Sub(q2Now).String()+": "+said(&p.Conclusion))
		}
		return out
	}
	for _, c := range []struct {
		name   string
		change func(*Account)
		want   []string
	}{
		// The five hours renew and the week goes on; past the week's reset nothing is forecast.
		{"lasting", func(*Account) {}, []string{"72h0m0s: cannot_tell  too_few_readings"}},
		{"a run-out arrives, then the next cycle is unknown", func(a *Account) { runsOut(a, 1, 22*time.Hour) },
			[]string{"22h0m0s: used_up w back 72h0m0s", "72h0m0s: cannot_tell  too_few_readings"}},
		{"a used-up window comes back", func(a *Account) { spent(a, 0) },
			[]string{"2h0m0s: lasts w back 72h0m0s", "72h0m0s: cannot_tell  too_few_readings"}},
		{"a renewed week with a spent pool", func(a *Account) {
			a.Windows = []Window{a.Windows[1], scopedWindow("m", 0, 96*time.Hour)}
		}, []string{"72h0m0s: cannot_tell  too_few_readings"}},
		{"only pools: a renewed pool is not known to last", func(a *Account) {
			a.Windows = []Window{scopedWindow("a", 50, 24*time.Hour), scopedWindow("b", 40, 48*time.Hour)}
		}, []string{"24h0m0s: cannot_tell  too_few_readings"}},
		{"nothing to preview without a conclusion", func(a *Account) { a.LastFailure = &Failure{Code: CodeHTTP401} }, nil},
	} {
		if got := preview(c.change); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}

// The used figures count on the weekly quota, else the monthly one; a failed read shows no value to count.
func TestLongQuota(t *testing.T) {
	month := q2Window("mo", RoleMonthly, 30*86_400, 10, 240*time.Hour)
	for _, c := range []struct {
		name   string
		change func(*Row, *Account)
		want   string
	}{
		{"weekly over monthly", func(_ *Row, a *Account) { a.Windows = append(a.Windows, month) }, "w"},
		{"monthly only", func(_ *Row, a *Account) { a.Windows = []Window{month} }, "mo"},
		{"no long quota", func(_ *Row, a *Account) { a.Windows = a.Windows[:1] }, ""},
		{"a failed read", func(_ *Row, a *Account) { a.LastFailure = &Failure{Code: CodeHTTP401} }, ""},
		{"a retained reading after a network failure", zaiKept(CodeNetwork), ""},
		{"a stale reading", func(_ *Row, a *Account) { a.ObservedAt = q2In(-StaleHintAfter) }, ""},
	} {
		row, account := q2Base()
		c.change(&row, &account)
		account.QuotaDisplay = quotaTimeline(row, account, q2Now)
		if got, _ := account.LongQuota(q2Now); got.ID != c.want {
			t.Errorf("%s: %q, want %q", c.name, got.ID, c.want)
		}
	}
}
