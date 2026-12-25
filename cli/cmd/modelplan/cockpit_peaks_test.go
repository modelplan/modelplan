// SPDX-License-Identifier: MIT
package main

import (
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// D63: the declared plan's raised-rate window crosses to the cockpit under its row, from the verified client
// publication only, and never for a plan the projection does not show.
func TestCockpitPeaksCarryTheDeclaredPlansRaisedRateWindow(t *testing.T) {
	at := time.Date(2026, 11, 8, 6, 0, 0, 0, time.UTC)
	rate := func(v float64) *float64 { return &v }
	window := func(rule string, v float64, prio int, from, to time.Duration, status string) digest.MultiplierWindow {
		return digest.MultiplierWindow{RuleID: rule, Provider: "synthetic", PlanIDs: []string{"pro plan"}, Multiplier: rate(v), Priority: prio,
			StartsAt: at.Add(from).Format(time.RFC3339), EndsAt: at.Add(to).Format(time.RFC3339), Status: status}
	}
	published := &digest.Digest{Source: digest.ComponentClient,
		MultiplierHorizon: &digest.MultiplierHorizon{From: at.Add(-time.Hour).Format(time.RFC3339), To: at.Add(48 * time.Hour).Format(time.RFC3339), Selection: "highest-priority-no-stacking"},
		Multipliers:       []digest.MultiplierWindow{window("base", 1, 0, -time.Hour, 48*time.Hour, "CONFIRMED"), window("peak", 2, 10, 2*time.Hour, 5*time.Hour, "TENTATIVE")}}
	view := appserver.View{Projection: rows.Projection{Rows: []rows.Row{{ID: "declared:pro%20plan"}}},
		QuotaReport: quota.Report{Accounts: []quota.Account{{Source: "user", Plan: "pro plan"}}}}
	got := cockpitPeaks(published, view, at)
	if len(got) != 1 || got[0].RowID != "declared:pro%20plan" || !got[0].StartsAt.Equal(at.Add(2*time.Hour)) || got[0].EndsAt == nil ||
		!got[0].EndsAt.Equal(at.Add(5*time.Hour)) || got[0].Status != "tentative" {
		t.Fatalf("peak under the declared row: %+v", got)
	}
	if got := cockpitPeaks(published, appserver.View{QuotaReport: view.QuotaReport}, at); len(got) != 0 {
		t.Fatalf("no row, no peak: %+v", got)
	}
	foreign := *published
	foreign.Source = "other"
	if got := cockpitPeaks(&foreign, view, at); len(got) != 0 {
		t.Fatalf("only the verified client publication: %+v", got)
	}
	if got := cockpitPeaks(nil, view, at); len(got) != 0 {
		t.Fatalf("no publication: %+v", got)
	}
}

// D328/D145: a ZCode subscription read by the tool (QR sign-in or key; never declared with `declare`) has the
// "zai" tool row, not a declared row. The provider's published plan-wide time windows still reach it, as tentative.
func TestCockpitPeaksReachAZCodeToolRowWithoutADeclaredPlan(t *testing.T) {
	at := time.Date(2026, 11, 24, 6, 0, 0, 0, time.UTC)
	rate := func(v float64) *float64 { return &v }
	window := func(rule string, v float64, prio int, from, to time.Duration) digest.MultiplierWindow {
		return digest.MultiplierWindow{RuleID: rule, Provider: "zai", PlanIDs: []string{"zhipu-cn-max"}, Generations: []string{"credits-2026"}, Multiplier: rate(v), Priority: prio,
			StartsAt: at.Add(from).Format(time.RFC3339), EndsAt: at.Add(to).Format(time.RFC3339), Status: "CONFIRMED"}
	}
	published := &digest.Digest{Source: digest.ComponentClient,
		MultiplierHorizon: &digest.MultiplierHorizon{From: at.Add(-time.Hour).Format(time.RFC3339), To: at.Add(48 * time.Hour).Format(time.RFC3339), Selection: "highest-priority-no-stacking"},
		Multipliers:       []digest.MultiplierWindow{window("glm-credits-base", 0.5, 0, -time.Hour, 48*time.Hour), window("glm-credits-peak", 1, 10, 6*time.Hour, 10*time.Hour)}}
	view := appserver.View{Projection: rows.Projection{Rows: []rows.Row{{ID: "zai"}, {ID: "codex"}}},
		QuotaReport: quota.Report{Accounts: []quota.Account{{Source: "native:zcode", Plan: "Max"}, {Source: "codex", Plan: "pro"}}}}
	got := cockpitPeaks(published, view, at)
	if len(got) != 1 || got[0].RowID != "zai" || !got[0].StartsAt.Equal(at.Add(6*time.Hour)) || got[0].EndsAt == nil || got[0].Status != "tentative" {
		t.Fatalf("zai row peak: %+v", got)
	}
}

func TestCockpitPeakCalendarCarriesPublishedZCodeAndDeepSeekIntervals(t *testing.T) {
	at := time.Date(2026, 12, 1, 5, 34, 0, 0, time.UTC)
	rate := 1.0
	makePeak := func(provider, plan string, day int, offset, duration time.Duration) digest.MultiplierWindow {
		start := time.Date(2026, 12, day, 0, 0, 0, 0, time.UTC).Add(offset)
		return digest.MultiplierWindow{
			Provider: provider, PlanIDs: []string{plan}, Kind: "peak", Region: "global",
			StartsAt: start.Format(time.RFC3339), EndsAt: start.Add(duration).Format(time.RFC3339),
			Status: "CONFIRMED", Conditions: []string{"calendarEligibility:conditional"}, Multiplier: &rate,
		}
	}
	publication := &digest.Digest{Source: digest.ComponentClient}
	for _, day := range []int{1, 2, 9, 25} {
		publication.CalendarIntervals = append(publication.CalendarIntervals,
			makePeak("zai", "zhipu-global-max", day, 6*time.Hour, 4*time.Hour),
			makePeak("deepseek", "deepseek-api", day, 1*time.Hour, 3*time.Hour),
			makePeak("deepseek", "deepseek-api", day, 6*time.Hour, 4*time.Hour))
	}
	view := appserver.View{
		Projection: rows.Projection{Rows: []rows.Row{{ID: "zai"}, {ID: "declared:deepseek-api"}, {ID: "codex"}}},
		QuotaReport: quota.Report{Accounts: []quota.Account{
			{Source: "native:zcode", Plan: "Max"}, {Source: "user", Plan: "deepseek-api"},
			{Source: "codex", Plan: "pro"},
		}},
	}
	got := cockpitPeakCalendar(publication, view, at)
	if len(got) != 12 {
		t.Fatalf("every published interval for admitted plans, including today's earlier interval: %+v", got)
	}
	if got[0].RowID != "declared:deepseek-api" || !got[0].StartsAt.Equal(at.Truncate(24*time.Hour).Add(time.Hour)) ||
		got[2].RowID != "zai" || got[2].Status != "tentative" || got[2].EndsAt.Sub(got[2].StartsAt) != 4*time.Hour ||
		got[11].StartsAt.Day() != 25 {
		t.Fatalf("published interval details: %+v", got)
	}
}

// The strip of the native Glance hatches seven days, so its windows reach past the next day. A row that the calendar does
// not have keeps its current or next window.
func TestSurfacePeaksReachOverTheDaysOfTheStrip(t *testing.T) {
	at := time.Date(2026, 12, 1, 5, 34, 0, 0, time.UTC)
	rate := 1.0
	window := func(provider string, day int) digest.MultiplierWindow {
		start := time.Date(2026, 12, day, 6, 0, 0, 0, time.UTC)
		return digest.MultiplierWindow{Provider: provider, Kind: "peak", Status: "CONFIRMED", Multiplier: &rate,
			StartsAt: start.Format(time.RFC3339), EndsAt: start.Add(4 * time.Hour).Format(time.RFC3339)}
	}
	published := &digest.Digest{Source: digest.ComponentClient}
	for day := 1; day <= 5; day++ {
		published.CalendarIntervals = append(published.CalendarIntervals, window("zai", day))
	}
	view := appserver.View{Projection: rows.Projection{Rows: []rows.Row{{ID: "zai"}}},
		QuotaReport: quota.Report{Accounts: []quota.Account{{Source: "native:zcode", Plan: "Max"}}}}
	if got := surfacePeakWindows(published, view, at); len(got) != 5 || got[4].StartsAt.Day() != 5 || got[4].RowID != "zai" {
		t.Errorf("five days of windows: %+v", got)
	}
	if got := surfacePeakWindows(nil, view, at); len(got) != 0 {
		t.Errorf("without a publication: %+v", got)
	}
}
