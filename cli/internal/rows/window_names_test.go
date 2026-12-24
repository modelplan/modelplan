// SPDX-License-Identifier: MIT
package rows

import (
	"testing"
	"time"
)

func namedWindows(t *testing.T, inputs ...WindowInput) []Window {
	t.Helper()
	in := sampleInput()
	for i := range inputs {
		if inputs[i].ObservedAt == nil {
			inputs[i].ObservedAt = ptr(testNow.Add(-time.Minute))
		}
		if inputs[i].ResetsAt == nil {
			inputs[i].ResetsAt = ptr(testNow.Add(24 * time.Hour))
		}
	}
	in.Accounts[0].Windows = inputs
	got := Build(in)
	if err := Validate(in, got); err != nil {
		t.Fatalf("validate: %v", err)
	}
	return rowByID(t, got, "codex").Accounts[0].Windows
}

func weekWindow(limit string, left float64) WindowInput {
	return WindowInput{Kind: "weekly", Limit: limit, DurationSeconds: ptr(int64(604800)), RemainingPercent: ptr(left)}
}

// #2988: the plan's included quota keeps its period's name whatever the reader calls it (Grok Build and Cursor say
// "Included", MiniMax says "Coding"), so the 7-day window is "Weekly" and never "Other limit".
func TestPlanQuotaIsNamedByItsPeriod(t *testing.T) {
	for _, limit := range []string{"", "Included", "Coding"} {
		ws := namedWindows(t, weekWindow(limit, 100))
		if len(ws) != 1 || ws[0].LimitKey != "main" || ws[0].Label != (Text{EN: "Weekly", ZH: "每周"}) {
			t.Fatalf("limit %q: %+v", limit, ws)
		}
	}
	ws := namedWindows(t, WindowInput{Kind: "monthly", Limit: "Legacy included", RemainingPercent: ptr(40.0)})
	if len(ws) != 1 || ws[0].Label != (Text{EN: "Monthly", ZH: "每月"}) {
		t.Fatalf("legacy: %+v", ws)
	}
}

// #2988: a window with no value and no period (Grok Build's "Additional usage" with a cap and no amount used, an
// unlimited pool) is no row. A period window stays without a value, as does one whose value was withdrawn.
func TestWindowWithoutAValueOrPeriodIsNotListed(t *testing.T) {
	ws := namedWindows(t, weekWindow("Included", 100), WindowInput{Kind: "spend", Limit: "Additional usage"}, WindowInput{Kind: "unknown", Limit: "chat"})
	if len(ws) != 1 || ws[0].Label.EN != "Weekly" {
		t.Fatalf("%+v", ws)
	}
	old := weekWindow("", 50)
	old.ResetsAt = ptr(testNow.Add(-time.Hour))
	ws = namedWindows(t, old, WindowInput{Kind: "five_hour", DurationSeconds: ptr(int64(18000))}, WindowInput{Kind: "monthly", RemainingPercent: ptr(90.0)})
	if len(ws) != 3 || ws[0].RemainingPercent != nil || ws[1].RemainingPercent != nil {
		t.Fatalf("a period window keeps its row: %+v", ws)
	}
}

// #2988: two windows of one subscription never have the same name for the same period.
func TestWindowsOfOneAccountHaveDistinctNames(t *testing.T) {
	monthly := func(limit string, left float64) WindowInput {
		return WindowInput{Kind: "monthly", Limit: limit, RemainingPercent: ptr(left)}
	}
	// Cursor: the included quota beside its two lanes.
	ws := namedWindows(t, monthly("Included", 60), monthly("Grok Build Models", 70), monthly("Other Models", 20))
	got := map[string]bool{}
	for _, w := range ws {
		got[w.Label.EN+"/"+w.Label.ZH] = true
	}
	for _, want := range []string{"Monthly/每月", "Other limit 1/其他限额 1", "Other limit 2/其他限额 2"} {
		if !got[want] {
			t.Fatalf("missing %q in %v", want, got)
		}
	}
	// The numbers follow the reader's order, not what is left, so they stay put between readings.
	for _, left := range []float64{10, 90} {
		for _, w := range namedWindows(t, monthly("Grok Build Models", left), monthly("Other Models", 50)) {
			if want := map[bool]string{true: "Other limit 1", false: "Other limit 2"}[*w.RemainingPercent == left]; w.Label.EN != want {
				t.Fatalf("%v left: %+v", left, w)
			}
		}
	}
	// Codex: the GPT Reserve week beside the plan's own. The plan's window keeps the plain name.
	ws = namedWindows(t, weekWindow("reserve", 30), weekWindow("", 80))
	for _, w := range ws {
		want := map[string]Text{"main": {EN: "Weekly", ZH: "每周"}, "reserve": {EN: "Weekly 2", ZH: "每周 2"}}[w.LimitKey]
		if w.Label != want {
			t.Fatalf("reserve: %+v", w)
		}
	}
}

func TestValidateRejectsAnInventedNumberedName(t *testing.T) {
	in := sampleInput()
	got := Build(in)
	got.Rows = append([]Row(nil), got.Rows...)
	row := &got.Rows[0]
	row.Accounts[0].Windows[0].Label = Text{EN: "Weekly 2", ZH: "每周 2"}
	if err := Validate(in, got); err == nil {
		t.Fatal("a numbered name of another period must not validate")
	}
}
