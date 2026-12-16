// SPDX-License-Identifier: MIT
package main

import (
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
)

func usageHistory(dailyFrom string, subs ...wire.CockpitSubscriptionHistory) wire.CockpitHistory {
	from := dailyFrom
	h := wire.CockpitHistory{Version: 1, Sources: []string{"local-history"}, Coverage: "local-history", Subscriptions: subs,
		Daily: []wire.CockpitSourceBucket{}, Hourly: []wire.CockpitSourceBucket{}}
	if dailyFrom != "" {
		h.DailyFrom = &from
	}
	return h
}

func boundSub(ref string, sources ...string) wire.CockpitSubscriptionHistory {
	sub := wire.CockpitSubscriptionHistory{SubscriptionRef: ref, Sources: []wire.CockpitSourceHistory{}}
	for _, source := range sources {
		sub.Sources = append(sub.Sources, wire.CockpitSourceHistory{Source: source, BindingBasis: "source-wide-current-binding"})
	}
	return sub
}

// macrevb-1775-1: Go's provenance tag is "local-history" and the vendor binding is separate; a covered range without
// use of a uniquely bound subscription is a measured zero, never "not reported".
func TestCockpitSubscriptionUsageCoveredUnusedIsMeasuredZero(t *testing.T) {
	now := time.Date(2026, 11, 4, 12, 0, 0, 0, time.Local)
	h := usageHistory("2026-09-20", boundSub("00000000000000a1", "codex"), boundSub("00000000000000a2", "claude", "cursor"))
	h.Daily = append(h.Daily, wire.CockpitSourceBucket{At: "2026-09-20", Source: "codex", Origin: "live", ObservedOutputTokens: 9})
	cockpitSubscriptionUsage(&h, sameCoverage(h), nil, now)
	for _, r := range []wire.CockpitRangeUsage{h.Subscriptions[0].Usage.Today, h.Subscriptions[0].Usage.Recent7d, h.Subscriptions[0].Usage.Recent30d,
		h.Subscriptions[1].Usage.Today, h.Subscriptions[1].Usage.Recent7d, h.Subscriptions[1].Usage.Recent30d} {
		if r.State != "measured" || r.Tokens != 0 || r.EstimatedUsd != nil {
			t.Fatalf("covered, unused range = %+v, want measured zero", r)
		}
	}
}

func TestCockpitSubscriptionUsageNotReportedWithoutCoverageOrUniqueBinding(t *testing.T) {
	now := time.Date(2026, 11, 4, 12, 0, 0, 0, time.Local)
	// History starts inside the 30-day range: 30 days are not covered, today and 7 days are.
	h := usageHistory("2026-10-20", boundSub("00000000000000a1", "codex"))
	cockpitSubscriptionUsage(&h, sameCoverage(h), nil, now)
	u := h.Subscriptions[0].Usage
	if u.Today.State != "measured" || u.Recent7d.State != "measured" || u.Recent30d.State != "not-reported" {
		t.Fatalf("partial coverage = %+v", u)
	}
	// A source bound to two subscriptions belongs to neither.
	shared := usageHistory("2026-10-06", boundSub("00000000000000a1", "codex"), boundSub("00000000000000a2", "codex"))
	cockpitSubscriptionUsage(&shared, sameCoverage(shared), nil, now)
	for _, sub := range shared.Subscriptions {
		if sub.Usage.Today.State != "not-reported" || sub.Usage.Recent30d.State != "not-reported" {
			t.Fatalf("ambiguous binding = %+v", sub.Usage)
		}
	}
	// No dailyFrom (no history at all): never a zero.
	none := usageHistory("", boundSub("00000000000000a1", "codex"))
	cockpitSubscriptionUsage(&none, sameCoverage(none), nil, now)
	if none.Subscriptions[0].Usage.Recent7d.State != "not-reported" {
		t.Fatalf("no history = %+v", none.Subscriptions[0].Usage)
	}
}

func TestCockpitSubscriptionUsageSumsCostAndOutputByRange(t *testing.T) {
	now := time.Date(2026, 11, 4, 12, 0, 0, 0, time.Local)
	h := usageHistory("2026-10-06", boundSub("00000000000000a1", "codex"), boundSub("00000000000000a2", "kimi"))
	h.Cost = &wire.CockpitCost{Daily: []wire.CockpitCostBucket{
		{At: "2026-11-03", Source: "codex", PricedTokens: 3_600_000_000, EstimatedUsd: 380},
		{At: "2026-11-04", Source: "codex", PricedTokens: 300_000_000, UnpricedTokens: 5, EstimatedUsd: 30},
		{At: "2026-10-18", Source: "codex", PricedTokens: 100_000_000, EstimatedUsd: 10},
	}, Hourly: []wire.CockpitCostBucket{}}
	h.Daily = append(h.Daily, wire.CockpitSourceBucket{At: "2026-11-02", Source: "kimi", Origin: "live", ObservedOutputTokens: 40})
	cockpitSubscriptionUsage(&h, sameCoverage(h), nil, now)
	codex, kimi := h.Subscriptions[0].Usage, h.Subscriptions[1].Usage
	if codex.Today.Tokens != 300_000_005 || codex.Today.EstimatedUsd == nil || *codex.Today.EstimatedUsd != 30 || codex.Today.Unit != "total" {
		t.Fatalf("codex today = %+v", codex.Today)
	}
	if codex.Recent7d.Tokens != 3_900_000_005 || *codex.Recent7d.EstimatedUsd != 410 {
		t.Fatalf("codex 7d = %+v", codex.Recent7d)
	}
	if codex.Recent30d.Tokens != 4_000_000_005 || *codex.Recent30d.EstimatedUsd != 420 {
		t.Fatalf("codex 30d = %+v", codex.Recent30d)
	}
	if kimi.Today.State != "measured" || kimi.Today.Tokens != 0 || kimi.Recent7d.Unit != "output" || kimi.Recent7d.Tokens != 40 {
		t.Fatalf("kimi = %+v", kimi)
	}
}

// AUD-03: lost cost rows withhold only a total summed from cost rows. The output total of the long ledger, which lost
// nothing, stays, and so does the total of a range after the loss.
func TestCockpitSubscriptionUsageLostCostRowsKeepTheOutputTotal(t *testing.T) {
	now := time.Date(2026, 11, 4, 12, 0, 0, 0, time.Local)
	h := usageHistory("2026-10-06", boundSub("00000000000000a1", "codex"), boundSub("00000000000000a2", "kimi"), boundSub("00000000000000a3", "codebuddy", "opencode"))
	h.Cost = &wire.CockpitCost{Daily: []wire.CockpitCostBucket{
		{At: "2026-10-30", Source: "codex", UnpricedTokens: 500}, {At: "2026-11-04", Source: "codex", UnpricedTokens: 30},
		{At: "2026-10-30", Source: "codebuddy", UnpricedTokens: 70},
	}, Hourly: []wire.CockpitCostBucket{}}
	for _, source := range []string{"kimi", "opencode"} { // every cost row of both is lost
		h.Daily = append(h.Daily, wire.CockpitSourceBucket{At: "2026-10-30", Source: source, Origin: "live", ObservedOutputTokens: 40})
	}
	lost := map[string]string{"codex": "2026-10-31", "kimi": "2026-10-31", "opencode": "2026-10-31"}
	cockpitSubscriptionUsage(&h, sameCoverage(h), lost, now)
	codex, kimi, both := h.Subscriptions[0].Usage, h.Subscriptions[1].Usage, h.Subscriptions[2].Usage
	if codex.Recent7d.State != "not-reported" || codex.Today.State != "measured" || codex.Today.Tokens != 30 {
		t.Fatalf("codex = %+v", codex)
	}
	if kimi.Recent7d.State != "measured" || kimi.Recent7d.Unit != "output" || kimi.Recent7d.Tokens != 40 {
		t.Fatalf("kimi lost its complete output total: %+v", kimi.Recent7d)
	}
	if both.Recent7d.State != "not-reported" {
		t.Fatalf("a total without one source's lost rows = %+v, want not-reported", both.Recent7d)
	}
}

// macrevb-1775-3: a bucket does not make a range measured while the history starts inside it.
func TestCockpitSubscriptionUsagePartialCoverageWithZeroBucketIsNotReported(t *testing.T) {
	now := time.Date(2026, 11, 4, 12, 0, 0, 0, time.Local)
	h := usageHistory("2026-11-01", boundSub("00000000000000a1", "codex"))
	h.Daily = append(h.Daily, wire.CockpitSourceBucket{At: "2026-11-02", Source: "codex", Origin: "live", ObservedOutputTokens: 0})
	cockpitSubscriptionUsage(&h, sameCoverage(h), nil, now)
	u := h.Subscriptions[0].Usage
	if u.Recent30d.State != "not-reported" {
		t.Fatalf("30 days from a ledger starting Nov 1 = %+v, want not-reported", u.Recent30d)
	}
	if u.Recent7d.State != "not-reported" || u.Today.State != "measured" {
		t.Fatalf("7 days / today = %+v / %+v", u.Recent7d, u.Today)
	}
	// Control: fully covered and empty stays a measured zero.
	covered := usageHistory("2026-10-06", boundSub("00000000000000a1", "codex"))
	cockpitSubscriptionUsage(&covered, sameCoverage(covered), nil, now)
	if r := covered.Subscriptions[0].Usage.Recent30d; r.State != "measured" || r.Tokens != 0 {
		t.Fatalf("covered empty range = %+v", r)
	}
}

// sameCoverage: every bound source covered from the fixture's dailyFrom (none without one), as when all sources
// started recording together.
func sameCoverage(h wire.CockpitHistory) map[string]string {
	out := map[string]string{}
	for _, sub := range h.Subscriptions {
		for _, src := range sub.Sources {
			if h.DailyFrom != nil {
				out[src.Source] = *h.DailyFrom
			}
		}
	}
	return out
}
