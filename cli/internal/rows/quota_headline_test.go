// SPDX-License-Identifier: MIT
package rows

import (
	"testing"
	"time"
)

// perModel makes q2Base a card with one weekly quota per model and no window of the plan, as Antigravity's route does.
func perModel(a *Account, windows ...Window) {
	a.Windows = windows
}

func modelWindow(id, name string, left float64, change ...func(*Window)) Window {
	w := q2Window(id, RoleWeekly, 604_800, left, 72*time.Hour)
	w.Label, w.LimitKey = Text{EN: name, ZH: name}, "other"
	w.ModelScope = &ModelScope{Models: []string{id}}
	for _, c := range change {
		c(&w)
	}
	return w
}

// #3206: a card with no window of the plan speaks of the model with the least share left.
func TestQuotaHeadline(t *testing.T) {
	pace := func(name string, runsOut *time.Time) func(*Window) {
		return func(w *Window) { w.Forecast = &WindowForecast{Pace: name, Basis: "recent-rate", RunsOutAt: runsOut} }
	}
	kept := func(r *Row, a *Account) {
		for i := range a.Windows {
			a.Windows[i].Current = false
		}
		a.ValueState, a.LastFailure = ValueStateRetained, &Failure{Code: CodeNetwork}
		r.State, r.Reason.Code = StateStale, CodeStaleReading
	}
	// An overage (Copilot premium requests): Full and the "full" pace are one fact (values.go).
	overage := func(left float64) []Window {
		return []Window{modelWindow("premium", "Premium", left, pace("full", nil),
			func(w *Window) { w.Role, w.Full, w.ModelScope = RoleMonthly, true, nil })}
	}
	two := func(change ...func(*Window)) []Window {
		return []Window{modelWindow("flash", "Flash", 80), modelWindow("pro", "Pro", 20, change...)}
	}
	for _, c := range []struct {
		name    string
		windows []Window
		change  func(*Row, *Account)
		window  string
		en, zh  string
	}{
		{name: "safe pace", windows: two(pace("on_track", nil)),
			window: "pro", en: "Pro lasts to its reset", zh: "Pro够用到下次重置"},
		{name: "early run-out", windows: two(pace("over", q2In(70*time.Hour))),
			window: "pro", en: "! Pro out ~2 h early", zh: "! Pro预计早用完约 2 小时"},
		{name: "no pace", windows: two(),
			window: "pro", en: "Pro 20% left", zh: "Pro剩 20%"},
		{name: "used up", windows: []Window{modelWindow("flash", "Flash", 80), modelWindow("pro", "Pro", 0)},
			window: "pro", en: "Pro used up", zh: "Pro已用完"},
		{name: "an overage with nothing left is used up", windows: overage(0),
			window: "premium", en: "Premium used up", zh: "Premium已用完"},
		{name: "an overage with quota left lasts", windows: overage(40),
			window: "premium", en: "Premium lasts to its reset", zh: "Premium够用到下次重置"},
		{name: "kept reading", windows: two(pace("on_track", nil)), change: kept,
			window: "pro", en: "Pro was 20%", zh: "Pro上次剩 20%"},
		{name: "a tie goes to the first row", windows: []Window{modelWindow("flash", "Flash", 20), modelWindow("pro", "Pro", 20)},
			window: "flash", en: "Flash 20% left", zh: "Flash剩 20%"},
		{name: "a long name is cut in the middle", windows: []Window{modelWindow("long", "Claude Sonnet Thinking 4.5", 20)},
			window: "long", en: "Claude Sonn… 4.5 20% left", zh: "Claude Sonn… 4.5剩 20%"},
		{name: "a count that stops nobody stays behind a model", windows: []Window{
			modelWindow("mcp", "MCP", 5, func(w *Window) { w.Role, w.LimitKey, w.ModelScope = RoleMonthly, "mcp", nil }),
			modelWindow("pro", "Pro", 50)},
			window: "pro", en: "Pro 50% left", zh: "Pro剩 50%"},
		{name: "a count alone says nothing", windows: []Window{
			modelWindow("mcp", "MCP", 0, func(w *Window) { w.Role, w.LimitKey, w.ModelScope = RoleMonthly, "mcp", nil })}},
		{name: "no reading", windows: []Window{}, change: func(_ *Row, a *Account) { a.ValueState = ValueStateNone }},
		{name: "a plan window speaks for itself", windows: []Window{
			q2Window("w", RoleWeekly, 604_800, 70, 72*time.Hour), modelWindow("pro", "Pro", 20)}},
	} {
		row, account := q2Base()
		perModel(&account, c.windows...)
		if c.change != nil {
			c.change(&row, &account)
		}
		got := quotaTimeline(row, account, q2Now)[0].Headline
		if c.window == "" {
			if got != nil {
				t.Errorf("%s: headline %+v", c.name, got)
			}
			continue
		}
		if got == nil || got.WindowID != c.window || got.Text != (Text{EN: c.en, ZH: c.zh}) {
			t.Errorf("%s: headline %+v", c.name, got)
		}
	}
}
