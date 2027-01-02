// SPDX-License-Identifier: MIT
package deadline_test

import (
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/resetevents/deadline"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

const (
	day = 24 * time.Hour
	ref = "0000000000000001"
)

var now = time.Date(2026, 12, 15, 2, 30, 0, 0, time.UTC)

func ptr[T any](v T) *T { return &v }

// A week that resets in five days, read a minute ago: its period began two days ago.
func week() rows.Window {
	return rows.Window{DurationSeconds: ptr(int64(7 * 24 * 3600)), PoolKey: "main", LimitKey: "main", ResetMode: rows.ResetModeFixed,
		ResetsAt: ptr(now.Add(5 * day)), ObservedAt: ptr(now.Add(-time.Minute)), Current: true}
}

func account() rows.Account {
	return rows.Account{SubscriptionRef: ptr(ref), Plan: rows.Plan{ID: "pro"}}
}

func announced(provider, precision string, from, through time.Time) rows.ResetEvent {
	return rows.ResetEvent{ID: "a", Provider: provider, RowID: provider, Status: "announced", Kind: "direct_reset", PublishedAt: now.Add(-time.Hour),
		Schedule: &rows.ResetSchedule{Precision: precision, From: from, Through: through}, ExpiresAt: now.Add(10 * day)}
}

func TestLatestMoment(t *testing.T) {
	from, through := now.Add(day), now.Add(2*day)
	for _, c := range []struct {
		name, precision string
		from, through   time.Time
		want            time.Time
	}{
		{"exact time", "deadline", from, from, from},
		{"window", "window", from, through, through},
		{"approximate without an end", "approximate", from, time.Time{}, from},
		{"date: the end of that day", "date", from, from, from.Add(day)},
		{"no time", "window", time.Time{}, time.Time{}, time.Time{}},
		{"date without a time", "date", time.Time{}, time.Time{}, time.Time{}},
	} {
		if got := deadline.Latest(c.precision, c.from, c.through); !got.Equal(c.want) {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}

func TestWindowEffectiveReset(t *testing.T) {
	exact, from, through := now.Add(2*day), now.Add(day), now.Add(3*day)
	regular := now.Add(5 * day)
	arrived := func(state string) func(*rows.ResetEvent, *rows.Window) {
		return func(e *rows.ResetEvent, _ *rows.Window) {
			e.Arrivals = []rows.ResetArrival{{SubscriptionRef: ref, State: state}}
		}
	}
	for _, provider := range []string{"openai", "anthropic", "google", "xai"} {
		base := []func(*rows.ResetEvent, *rows.Window){}
		// Codex alone has the arrival check; the others are judged by their own current reading.
		if provider == "openai" {
			base = append(base, arrived(deadline.NotArrived))
		}
		for _, c := range []struct {
			name   string
			event  rows.ResetEvent
			change func(*rows.ResetEvent, *rows.Window)
			want   time.Time
		}{
			{"exact time", announced(provider, "deadline", exact, exact), nil, exact},
			{"window: its latest moment", announced(provider, "window", from, through), nil, through},
			{"date: the end of the day", announced(provider, "date", exact, exact), nil, exact.Add(day)},
			{"no schedule", announced(provider, "window", from, through), func(e *rows.ResetEvent, _ *rows.Window) { e.Schedule = nil }, regular},
			{"no usable time", announced(provider, "window", time.Time{}, time.Time{}), nil, regular},
			{"passed", announced(provider, "deadline", now.Add(-time.Minute), now.Add(-time.Minute)), nil, regular},
			{"after the regular reset", announced(provider, "deadline", now.Add(6*day), now.Add(6*day)), nil, regular},
			{"already arrived", announced(provider, "deadline", exact, exact), arrived(deadline.Arrived), regular},
			{"another plan", announced(provider, "deadline", exact, exact), func(e *rows.ResetEvent, _ *rows.Window) { e.PlanIDs = []string{"max"} }, regular},
			{"banked resets", announced(provider, "deadline", exact, exact), func(e *rows.ResetEvent, _ *rows.Window) { e.Kind = "reset_credit" }, regular},
			{"lapsed", announced(provider, "deadline", exact, exact), func(e *rows.ResetEvent, _ *rows.Window) { e.ExpiresAt = now }, regular},
			{"five hours", announced(provider, "deadline", exact, exact), func(_ *rows.ResetEvent, w *rows.Window) { w.DurationSeconds = ptr(int64(5 * 3600)) }, regular},
			{"a model's own limit", announced(provider, "deadline", exact, exact), func(_ *rows.ResetEvent, w *rows.Window) { w.PoolKey = "spark" }, regular},
		} {
			w, e := week(), c.event
			for _, change := range base {
				change(&e, &w)
			}
			if c.change != nil {
				c.change(&e, &w)
			}
			at, by := deadline.Window(now, provider, account(), w, []rows.ResetEvent{e})
			if at == nil || !at.Equal(c.want) || (by != nil) == c.want.Equal(regular) {
				t.Errorf("%s, %s: %v (announced %t), want %v", provider, c.name, at, by != nil, c.want)
			}
		}
	}
}

// Without an answer from the account's own reading the regular reset counts.
func TestWindowKeepsTheRegularResetWhenTheReadingCannotTell(t *testing.T) {
	exact := now.Add(2 * day)
	for _, c := range []struct {
		name     string
		provider string
		change   func(*rows.ResetEvent, *rows.Window)
	}{
		{"Codex without an answer", "openai", func(*rows.ResetEvent, *rows.Window) {}},
		{"Codex cannot tell", "openai", func(e *rows.ResetEvent, _ *rows.Window) {
			e.Arrivals = []rows.ResetArrival{{SubscriptionRef: ref, State: "cannot_tell"}}
		}},
		{"read before the announcement", "anthropic", func(e *rows.ResetEvent, _ *rows.Window) { e.PublishedAt = now }},
		{"a kept reading", "anthropic", func(_ *rows.ResetEvent, w *rows.Window) { w.Current = false }},
		{"a rolling window", "google", func(_ *rows.ResetEvent, w *rows.Window) { w.ResetMode = rows.ResetModeRolling }},
		{"a period that began after the reset could have come", "xai", func(e *rows.ResetEvent, _ *rows.Window) { e.PublishedAt = now.Add(-2 * day) }},
	} {
		w, e := week(), announced(c.provider, "deadline", exact, exact)
		c.change(&e, &w)
		if at, by := deadline.Window(now, c.provider, account(), w, []rows.ResetEvent{e}); by != nil || !at.Equal(*w.ResetsAt) {
			t.Errorf("%s: %v, want the regular reset", c.name, at)
		}
	}
}

func TestWindowTakesTheEarliestAnnouncementThatIsNotReplaced(t *testing.T) {
	first := announced("anthropic", "deadline", now.Add(2*day), now.Add(2*day))
	later := announced("anthropic", "deadline", now.Add(3*day), now.Add(3*day))
	later.ID = "later"
	if at, by := deadline.Window(now, "anthropic", account(), week(), []rows.ResetEvent{later, first}); by == nil || by.ID != "a" || !at.Equal(now.Add(2*day)) {
		t.Errorf("earliest: %v", at)
	}
	confirmed := rows.ResetEvent{ID: "done", Status: "confirmed", Confirms: "a"}
	if at, by := deadline.Window(now, "anthropic", account(), week(), []rows.ResetEvent{later, first, confirmed}); by == nil || by.ID != "later" || !at.Equal(now.Add(3*day)) {
		t.Errorf("replaced by its confirmation: %v", at)
	}
}
