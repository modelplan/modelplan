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
// source counts for a subscription only when no other listed subscription binds it. coverage holds each source's own
// first fully recorded local day (speed.SourceCoverageFrom); a range is measured, as a total or a zero, only when every
// source the subscription counts covers it from its start, and is not reported otherwise (F03: one source's long
// history never stands in for another's late grant or clear). costFrom holds the first day each source's cost rows are
// whole when some were lost (speed.CostCoverageFrom): it bounds only a total summed from those rows (AUD-03).
func cockpitSubscriptionUsage(out *wire.CockpitHistory, coverage, costFrom map[string]string, now time.Time) {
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
			*r.into = cockpitRangeUsage(out, sources, coverage, costFrom, day(r.back), day(0), midnight, now, r.today)
			if out.Usage != nil {
				window := &out.Usage.Recent30d
				if r.today {
					window = &out.Usage.Today
				} else if r.back == 6 {
					window = &out.Usage.Recent7d
				}
				if window.Bindings != nil {
					*r.into = sessionRangeUsage(*window.Bindings, out.Subscriptions[i].SubscriptionRef, sources, coverage, costFrom, day(r.back))
				}
			}
		}
		out.Subscriptions[i].Usage = usage
	}
}

func cockpitRangeUsage(out *wire.CockpitHistory, sources map[string]bool, coverage, costFrom map[string]string, from, today string, midnight, now time.Time, hourly bool) wire.CockpitRangeUsage {
	// Nothing is measured until every counted source's own history reaches the range start (a source whose history
	// begins inside the range has only seen part of it, whatever its or another source's buckets say).
	if len(sources) == 0 {
		return wire.CockpitRangeUsage{State: cockpitUsageNotReported, Unit: "total"}
	}
	for source := range sources {
		if c := coverage[source]; c == "" || c > from {
			return wire.CockpitRangeUsage{State: cockpitUsageNotReported, Unit: "total"}
		}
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
		for source := range sources {
			if costFrom[source] > from {
				return wire.CockpitRangeUsage{State: cockpitUsageNotReported, Unit: "total"}
			}
		}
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
	return wire.CockpitRangeUsage{State: cockpitUsageMeasured, Unit: "total"}
}

// sessionRangeUsage uses the same uncapped attribution as the session and model pages.
func sessionRangeUsage(bindings []wire.CockpitUsageBinding, ref string, sources map[string]bool, coverage, costFrom map[string]string, from string) wire.CockpitRangeUsage {
	result := wire.CockpitRangeUsage{State: cockpitUsageNotReported, Unit: "total"}
	for source := range sources {
		if coverage[source] == "" || coverage[source] > from || costFrom[source] > from {
			return result
		}
	}
	if len(sources) > 0 {
		result.State = cockpitUsageMeasured
	}
	var output int64
	complete := true
	for _, b := range bindings {
		if b.SubscriptionRef == nil || *b.SubscriptionRef != ref {
			continue
		}
		if coverage[b.Source] == "" || coverage[b.Source] > from || costFrom[b.Source] > from {
			return wire.CockpitRangeUsage{State: cockpitUsageNotReported, Unit: "total"}
		}
		result.State = cockpitUsageMeasured
		result.Tokens += b.Tokens.Total
		output += b.Tokens.Output
		complete = complete && b.Tokens.Complete
		if b.CostUsd != nil {
			if result.EstimatedUsd == nil {
				zero := 0.0
				result.EstimatedUsd = &zero
			}
			*result.EstimatedUsd += *b.CostUsd
		}
	}
	if !complete {
		result.Unit, result.Tokens = "output", output
	}
	return result
}
