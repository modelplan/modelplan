// SPDX-License-Identifier: MIT
package main

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/history"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

func TestCockpitBucketsSumModelsAndKeepAdmittedSourcesOnly(t *testing.T) {
	old := time.Local
	time.Local = time.UTC
	t.Cleanup(func() { time.Local = old })
	now := time.Date(2026, 11, 5, 12, 0, 0, 0, time.UTC)
	day, older := "2026-11-04", now.AddDate(0, 0, -200).Format("2006-01-02")
	hour := "2026-11-05T10:00:00Z"
	perf := speed.PerfView{OK: true, LongOK: true, Recording: true, Now: now,
		Ledger: speed.PerfLedger{Since: now.AddDate(0, 0, -300), Hourly: []speed.Hourly{
			{Hour: hour, Source: "codex", Model: "a", ObservedOutputTokens: 5},
			{Hour: hour, Source: "codex", Model: "b", ObservedOutputTokens: 6},
			{Hour: hour, Source: "zcode", Model: "c", ObservedOutputTokens: 7},
		}},
		Long: speed.LongLedger{Since: now.AddDate(0, 0, -300), Rows: []speed.Daily{
			{Day: day, Source: "codex", Model: "a", ObservedOutputTokens: 10},
			{Day: day, Source: "codex", Model: "b", ObservedOutputTokens: 20},
			{Day: day, Source: "zcode", Model: "c", ObservedOutputTokens: 40},
			{Day: older, Source: "codex", Model: "a", ObservedOutputTokens: 80},
		}}}
	from, days, hours := cockpitBuckets(perf, nil, map[string]bool{"codex": true}, now)
	if len(days) != 1 || days[0].At != day || days[0].Source != "codex" || days[0].ObservedOutputTokens != 30 || days[0].Origin != "live" {
		t.Fatalf("days = %+v", days)
	}
	if from == nil || *from != now.AddDate(0, 0, -181).Format("2006-01-02") {
		t.Fatalf("from = %v", from)
	}
	if len(hours) != 1 || hours[0].ObservedOutputTokens != 11 {
		t.Fatalf("hours = %+v", hours)
	}
}

func TestCockpitProjectsCarryLabelsOnlyWhileTheyAreOn(t *testing.T) {
	label, unsafe := "desktop", "a/b"
	r := speed.ProjectRanking{Recent7d: speed.ProjectWindow{Top: []speed.RankedProject{
		{Ref: "p1", Label: &label, ObservedOutputTokens: 9, Share: .9, Configs: []speed.SessionConfig{{Model: "sol", Effort: "high"}}}, {Ref: "p2", Label: &unsafe, ObservedOutputTokens: 1, Share: .1}}}}
	on := cockpitProjects(r, true, []digest.Model{{ID: "sol"}})
	if m, e := on.Recent7d[0].Model, on.Recent7d[0].Effort; m == nil || *m != "sol" || e == nil || *e != "high" || on.Recent7d[1].Model != nil {
		t.Fatalf("config = %+v", on.Recent7d)
	}
	if len(on.Recent7d) != 2 || on.Recent7d[0].Label == nil || *on.Recent7d[0].Label != label || on.Recent7d[1].Label != nil || on.Recent30d == nil {
		t.Fatalf("on = %+v", on)
	}
	if off := cockpitProjects(r, false, nil); off.Recent7d[0].Label != nil {
		t.Fatalf("off = %+v", off)
	}
}

func TestCockpitModelRankingCarriesOnlyPublishedModels(t *testing.T) {
	window := wire.CockpitEntityWindow{Entities: 3, TotalObservedOutputTokens: 30, Top: []wire.CockpitRankedEntity{
		{Name: "sol", ObservedOutputTokens: 10}, {Name: "harness-alias", ObservedOutputTokens: 10}, {Name: "synthetic-unverified-model-alias", ObservedOutputTokens: 10}}}
	models := []digest.Model{{ID: "sol"}, {ID: "opus", HarnessIDs: map[string][]string{"claude-code": {"harness-alias"}}}}
	got := cockpitPublishedModels(wire.CockpitEntityRanking{Recent7d: window, Recent30d: window}, models).Recent7d
	if len(got.Top) != 2 || got.Top[0].Name != "sol" || got.Top[1].Name != "opus" || got.TotalObservedOutputTokens != 30 {
		t.Fatalf("top = %+v", got)
	}
}

// The real ledger path: Groups lists newest first, and an open cycle sits above the closed ones.
func paceCycles(ref, source, plan, limit string, now time.Time, closed int, newest time.Duration) []history.PaceCycle {
	out := []history.PaceCycle{{SubscriptionRef: ref, Source: source, Plan: plan, Limit: limit, Kind: "five_hour", ResetsAt: now.Add(time.Hour), FirstObservedAt: now.Add(-time.Hour), LastObservedAt: now, Points: 99}}
	for i := 0; i < closed; i++ {
		reset := now.Add(-newest - time.Duration(i)*5*time.Hour)
		out = append(out, history.PaceCycle{SubscriptionRef: ref, Source: source, Plan: plan, Limit: limit, Kind: "five_hour", ResetsAt: reset, FirstObservedAt: reset.Add(-4 * time.Hour), LastObservedAt: reset.Add(-time.Hour), Points: float64(i + 1),
			Spent: []history.Share{{Model: "sol", Effort: "high", Points: 1}, {Model: "local-alias", Effort: "custom", Points: 1}}})
	}
	return out
}

func TestCockpitCyclesListTheNewestTenClosedOldestFirst(t *testing.T) {
	ref, now := "0123456789abcdef", time.Date(2026, 11, 5, 12, 0, 0, 0, time.UTC)
	view := history.PaceView{OK: true, Recording: true, Now: now, Ledger: history.PaceLedger{SchemaVersion: 1, Since: now.Add(-1000 * time.Hour), Cycles: paceCycles(ref, "codex", "plus", "", now, 12, time.Hour)}}
	got := cockpitCycles(view.GroupsShowing(cockpitCycleScan), map[string]string{"codex": ref}, map[string]bool{"codex": true}, map[string][]wire.CockpitAccount{ref: {}}, []digest.Model{{ID: "sol"}})
	if len(got) != 1 || len(got[0].Cycles) != 10 {
		t.Fatalf("groups = %+v", got)
	}
	cycles := got[0].Cycles
	// Points 1 is the newest closed cycle, 10 the oldest kept; 11, 12 and the open cycle (99) are out.
	for i, c := range cycles {
		if want := float64(10 - i); c.Points != want {
			t.Fatalf("cycle %d points = %v, want %v", i, c.Points, want)
		}
		if i > 0 && !c.ResetsAt.After(cycles[i-1].ResetsAt) {
			t.Fatalf("cycles are not oldest first: %+v", cycles)
		}
	}
	spent := cycles[0].Spent
	if *spent[0].Model != "sol" || *spent[0].Effort != "high" || spent[1].Model != nil || spent[1].Effort != nil {
		t.Fatalf("spent = %+v", spent)
	}
}

func TestCockpitCyclesPickTheMainLimitThenTheCurrentPlan(t *testing.T) {
	ref, now := "0123456789abcdef", time.Date(2026, 11, 5, 12, 0, 0, 0, time.UTC)
	cycles := append(append(paceCycles(ref, "codex", "a-old-plan", "", now, 1, 100*time.Hour), paceCycles(ref, "codex", "b-new-plan", "", now, 2, time.Hour)...), paceCycles(ref, "codex", "z", "code_review", now, 3, time.Minute)...)
	view := history.PaceView{OK: true, Recording: true, Now: now, Ledger: history.PaceLedger{SchemaVersion: 1, Since: now.Add(-1000 * time.Hour), Cycles: cycles}}
	got := cockpitCycles(view.GroupsShowing(cockpitCycleScan), map[string]string{"codex": ref, "denied": ref}, map[string]bool{"codex": true}, map[string][]wire.CockpitAccount{ref: {}}, nil)
	if len(got) != 1 || len(got[0].Cycles) != 2 {
		t.Fatalf("the current plan's main limit should win: %+v", got)
	}
	unbound := cockpitCycles(view.GroupsShowing(cockpitCycleScan), map[string]string{}, map[string]bool{"codex": true}, map[string][]wire.CockpitAccount{ref: {}}, nil)
	denied := cockpitCycles(view.GroupsShowing(cockpitCycleScan), map[string]string{"codex": ref}, map[string]bool{}, map[string][]wire.CockpitAccount{ref: {}}, nil)
	if len(unbound) != 0 || len(denied) != 0 {
		t.Fatalf("unbound %+v denied %+v", unbound, denied)
	}
}

// D402. Invariant: the wire carries the hourly buckets of the whole 30-day window, not only today and yesterday.
func TestCockpitBucketsCarryThirtyDaysOfHours(t *testing.T) {
	old := time.Local
	time.Local = time.UTC
	t.Cleanup(func() { time.Local = old })
	now := time.Date(2026, 11, 24, 12, 0, 0, 0, time.UTC)
	var rows []speed.Hourly
	for at := now.AddDate(0, 0, -29).Truncate(24 * time.Hour); !at.After(now); at = at.Add(time.Hour) {
		rows = append(rows, speed.Hourly{Hour: at.Format(time.RFC3339), Source: "codex", Model: "a", ObservedOutputTokens: 1})
	}
	perf := speed.PerfView{OK: true, LongOK: true, Recording: true, Now: now, Ledger: speed.PerfLedger{Since: now.AddDate(0, 0, -300), Hourly: rows}}
	_, _, hours := cockpitBuckets(perf, nil, map[string]bool{"codex": true}, now)
	if len(hours) != len(rows) || hours[0].At != "2026-10-26T00:00:00Z" {
		t.Fatalf("hours = %d (first %v), want %d", len(hours), hours[0], len(rows))
	}
}

// macrev2-1213-1: the dense multi-model ledger, written and reloaded as perf.json, projects every one of the 30 days
// through the cockpit query with the right per-hour totals.
func TestCockpitBucketsKeepThirtyDenseDaysAfterAReload(t *testing.T) {
	old := time.Local
	time.Local = time.UTC
	t.Cleanup(func() { time.Local = old })
	now := time.Date(2026, 11, 24, 12, 30, 0, 0, time.UTC)
	l := speed.PerfLedger{SchemaVersion: 1, Since: now.AddDate(0, 0, -60)}
	want := map[string]int64{}
	for at := time.Date(2026, 10, 26, 0, 0, 0, 0, time.UTC); at.Before(now); at = at.Add(time.Hour) {
		for _, s := range []string{"codex", "claude-code", "zcode", "opencode"} {
			for m := 0; m < 6; m++ {
				l.Hourly = append(l.Hourly, speed.Hourly{GrantEpoch: &speed.GrantEpoch{StoreEpoch: "e1"}, Hour: at.Format(time.RFC3339), Source: s, Model: string(rune('a' + m)), ObservedOutputTokens: int64(m + 1), ObservedRequests: 1})
			}
			want[at.Format(time.RFC3339)+s] = 21
		}
	}
	var reloaded speed.PerfLedger
	if err := json.Unmarshal(l.Encode(now), &reloaded); err != nil {
		t.Fatal(err)
	}
	_, _, hours := cockpitBuckets(speed.PerfView{OK: true, LongOK: true, Recording: true, Now: now, Ledger: reloaded}, nil, map[string]bool{"codex": true, "claude-code": true, "zcode": true, "opencode": true}, now)
	days := map[string]bool{}
	for _, h := range hours {
		days[h.At[:10]] = true
		if want[h.At+h.Source] != h.ObservedOutputTokens {
			t.Fatalf("%s %s: %d, want %d", h.At, h.Source, h.ObservedOutputTokens, want[h.At+h.Source])
		}
	}
	if len(days) != 30 || len(hours) != len(want) {
		t.Fatalf("%d days, %d buckets, want 30 and %d", len(days), len(hours), len(want))
	}
}

func TestCockpitCyclesExcludePreviousAccount(t *testing.T) {
	cache := t.TempDir()
	now := time.Date(2026, 11, 5, 12, 0, 0, 0, time.UTC)
	for i, ref := range []string{"account-a", "account-b"} {
		at := now.Add(time.Duration(i) * time.Minute)
		used, reset := 10.0, at.Add(time.Hour)
		report := quota.Report{Accounts: []quota.Account{{
			Source: "codex", Plan: "plus", Subscription: &quota.Binding{Ref: ref, Status: "verified"},
			Windows: []quota.Window{{Kind: "five_hour", UsedPercent: &used, ObservedAt: at, ResetsAt: &reset}},
		}}}
		if err := history.Observe(cache, report, at); err != nil {
			t.Fatal(err)
		}
	}
	ledger, ok := history.LoadPace(cache)
	view := history.PaceView{OK: ok, Ledger: ledger, Now: now.Add(2 * time.Hour)}
	got := cockpitCycles(view.Groups(), map[string]string{"codex": "account-b"}, map[string]bool{"codex": true}, map[string][]wire.CockpitAccount{"account-b": {}}, nil)
	if len(got) != 1 || len(got[0].Cycles) != 1 || !got[0].Cycles[0].StartedAt.Equal(now.Add(time.Minute)) {
		t.Fatalf("account B's history: %+v", got)
	}
}
