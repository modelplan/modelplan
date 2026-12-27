// SPDX-License-Identifier: MIT
package main

import (
	"math"
	"slices"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/history"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// Join through the admitted report, never through a plan name. A cached row
// without a matching observation cannot borrow another feed's history.
func remainingCurves(ledger history.PercentLedger, report quota.Report, groups map[string][]wire.CockpitAccount,
	admission consent.Admission, scopes []string, now time.Time) []wire.CockpitRemainingCurve {
	var out []wire.CockpitRemainingCurve
	var meters []history.PercentCycle
	budget := 24000 // bound the contribution to the shared cockpit frame
	for _, account := range report.Accounts {
		for _, w := range account.Windows {
			if len(out) == 64 || budget == 0 {
				return out
			}
			key, ok := history.PercentReading(account, w, admission)
			if !ok || !key.ResetsAt.After(now) || !slices.Contains(scopes, key.Feeds[0]) {
				continue
			}
			tool := rows.CanonicalTool(key.Source)
			id := meterWindow(groups[key.SubscriptionRef], tool, key, w.ObservedAt, now)
			if id == "" {
				continue
			}
			for _, cycle := range ledger.Cycles {
				if !cycle.Matches(key) {
					continue
				}
				points := remainingPoints(cycle.Points, key, w.ObservedAt, min(budget, 10000))
				if len(points) != 0 {
					meters = append(meters, key)
					out = append(out, wire.CockpitRemainingCurve{Source: tool, SubscriptionRef: key.SubscriptionRef,
						WindowID: id, ResetsAt: key.ResetsAt, Points: points})
					budget -= len(points)
				}
				break
			}
		}
	}
	// Give current windows the frame budget first. Visit closed cycles
	// newest first and omit an older cycle if it no longer fits in full.
	counts := make([]int, len(meters))
	for _, cycle := range slices.Backward(ledger.Cycles) {
		if len(out) == 64 || budget == 0 {
			break
		}
		if cycle.ResetsAt.After(now) || len(cycle.Points) > min(10000, budget) {
			continue
		}
		for i, meter := range meters {
			if counts[i] == 10 || !cycle.SameMeter(meter) || cycle.Matches(meter) {
				continue
			}
			past := out[i]
			past.ResetsAt = cycle.ResetsAt
			past.Points = remainingPoints(cycle.Points, cycle, cycle.ResetsAt, len(cycle.Points))
			if len(past.Points) > 0 {
				out = append(out, past)
				budget -= len(past.Points)
				counts[i]++
			}
			break
		}
	}
	return out
}

func meterWindow(group []wire.CockpitAccount, tool string, key history.PercentCycle, observed, now time.Time) string {
	var id string
	for _, member := range group {
		if member.Tool != tool || member.Account.ValueState != rows.ValueStateCurrent {
			continue
		}
		for _, w := range member.Account.Windows {
			if !w.Current || w.RemainingPercent == nil || w.ValidUntil == nil || !now.Before(*w.ValidUntil) ||
				!w.MatchesMeter(key.Kind, key.Limit, key.Pool, key.WindowMinutes, observed, key.ResetsAt) {
				continue
			}
			if id != "" {
				return "" // ambiguous window
			}
			id = w.ID
		}
	}
	return id
}

// Do not extend an older snapshot with a concurrent writer's newer points.
// A disputed point is neither a measurement nor a bridge between its neighbours.
func remainingPoints(points []history.PercentPoint, key history.PercentCycle, observed time.Time, limit int) []wire.CockpitRemainingPoint {
	start := key.ResetsAt.Unix() - int64(key.WindowMinutes)*60
	end := observed.Unix()
	var out []wire.CockpitRemainingPoint
	broken := false
	for _, p := range points {
		if p.At < start || p.At > end {
			continue
		}
		if p.Disputed {
			broken = true
			continue
		}
		out = append(out, wire.CockpitRemainingPoint{At: p.At, Remaining: int(math.Round(100 - p.Used)),
			BreakBefore: broken || p.Break})
		broken = false
	}
	if len(out) > limit {
		out = out[len(out)-limit:]
	}
	return out
}
