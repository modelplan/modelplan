// SPDX-License-Identifier: MIT
package main

import (
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
)

const (
	cockpitUsageMeasured    = "measured"
	cockpitUsageNotReported = "not-reported"
)

// cockpitSubscriptionUsage fills every subscription's per-range usage from the bucket lists already on out (D794). A
// source counts for a subscription only when no other listed subscription binds it. A subscription with usage in the
// range reports it; with none, it reports a measured zero only when the daily history reaches back to the range start
// (covered, no use); otherwise it is not reported.
func cockpitSubscriptionUsage(out *wire.CockpitHistory, now time.Time) {
	now = now.Local()
	owners := map[string]int{}
	for _, sub := range out.Subscriptions {
		for _, src := range sub.Sources {
			owners[src.Source]++
		}
	}
	day := func(back int) string { return now.AddDate(0, 0, -back).Format("2006-01-02") }
	midnight := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	for i := range out.Subscriptions {
		sources := map[string]bool{}
		for _, src := range out.Subscriptions[i].Sources {
			if owners[src.Source] == 1 {
				sources[src.Source] = true
			}
		}
		usage := &wire.CockpitSubscriptionUsage{}
		for _, r := range []struct {
			back  int
			today bool
			into  *wire.CockpitRangeUsage
		}{{0, true, &usage.Today}, {6, false, &usage.Recent7d}, {29, false, &usage.Recent30d}} {
			*r.into = cockpitRangeUsage(out, sources, day(r.back), day(0), midnight, now, r.today)
		}
		out.Subscriptions[i].Usage = usage
	}
}

func cockpitRangeUsage(out *wire.CockpitHistory, sources map[string]bool, from, today string, midnight, now time.Time, hourly bool) wire.CockpitRangeUsage {
	// Nothing is measured until the daily history reaches the range start (a ledger that begins inside the range
	// has only seen part of it, whatever its buckets say).
	if out.DailyFrom == nil || *out.DailyFrom > from {
		return wire.CockpitRangeUsage{State: cockpitUsageNotReported, Unit: "total"}
	}
	var tokens int64
	var usd float64
	var priced, costed bool
	var output int64
	var outputSeen bool
	inHour := func(stamp string) bool {
		t, err := time.Parse(time.RFC3339, stamp)
		return err == nil && !t.Before(midnight) && !t.After(now)
	}
	if out.Cost != nil {
		pricedToday := map[string]bool{}
		for _, b := range out.Cost.Daily {
			if !sources[b.Source] || b.At < from || b.At > today {
				continue
			}
			if b.At == today {
				pricedToday[b.Source] = true
			}
			costed, tokens = true, tokens+b.PricedTokens+b.UnpricedTokens
			if b.PricedTokens > 0 {
				priced, usd = true, usd+b.EstimatedUsd
			}
		}
		if hourly {
			for _, b := range out.Cost.Hourly {
				if !sources[b.Source] || pricedToday[b.Source] || !inHour(b.At) {
					continue
				}
				costed, tokens = true, tokens+b.PricedTokens+b.UnpricedTokens
				if b.PricedTokens > 0 {
					priced, usd = true, usd+b.EstimatedUsd
				}
			}
		}
	}
	if costed {
		r := wire.CockpitRangeUsage{State: cockpitUsageMeasured, Tokens: tokens, Unit: "total"}
		if priced {
			r.EstimatedUsd = &usd
		}
		return r
	}
	outputToday := map[string]bool{}
	for _, b := range out.Daily {
		if !sources[b.Source] || b.At < from || b.At > today {
			continue
		}
		if b.At == today {
			outputToday[b.Source] = true
		}
		outputSeen, output = true, output+b.ObservedOutputTokens
	}
	if hourly {
		for _, b := range out.Hourly {
			if sources[b.Source] && !outputToday[b.Source] && inHour(b.At) {
				outputSeen, output = true, output+b.ObservedOutputTokens
			}
		}
	}
	if outputSeen {
		return wire.CockpitRangeUsage{State: cockpitUsageMeasured, Tokens: output, Unit: "output"}
	}
	if len(sources) != 0 {
		return wire.CockpitRangeUsage{State: cockpitUsageMeasured, Unit: "total"}
	}
	return wire.CockpitRangeUsage{State: cockpitUsageNotReported, Unit: "total"}
}
