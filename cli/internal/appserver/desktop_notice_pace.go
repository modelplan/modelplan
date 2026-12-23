// SPDX-License-Identifier: MIT
package appserver

import (
	"math"
	"time"

	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// DesktopQuotaPace evaluates D889 from the admitted window, including managed
// profiles. The rows forecast carries the absolute deadline from the reader.
func DesktopQuotaPace(_ quota.Report, _ rows.Row, _ rows.Account, window rows.Window, now time.Time) []DesktopPaceFact {
	if window.ObservedAt == nil || window.ResetsAt == nil || window.RemainingPercent == nil ||
		window.DurationSeconds == nil || window.ModelScope != nil || window.PoolKey != "main" || window.Full {
		return nil
	}
	used := 100 - *window.RemainingPercent
	remaining := int(math.Ceil(window.ResetsAt.Sub(now).Minutes()))
	input := quota.Window{UsedPercent: &used, WindowMinutes: int(*window.DurationSeconds / 60),
		ResetsAt: window.ResetsAt, ResetsInMinutes: &remaining, ResetMode: string(window.ResetMode),
		ObservedAt: *window.ObservedAt}
	fact := DesktopPaceFact{UsedPercent: used, ValidUntil: window.ObservedAt.Add(rows.StaleHintAfter)}
	switch {
	case window.Role == rows.RoleWeekly:
		input.Kind = "weekly"
		facts, ok := input.WeeklyFacts(now)
		if !ok || !facts.TooFast() && !facts.NearlyOut() {
			return nil
		}
		fact.Key, fact.DaysBegun = DesktopPaceNearlyOut, facts.DaysBegun
		if facts.TooFast() {
			fact.Key = DesktopPaceTooFast
		} else {
			fact.ValidUntil = minTime(fact.ValidUntil, window.ResetsAt.Add(-time.Duration(quota.NearMinResetMinutes)*time.Minute))
		}
		// The days begun, and with them the even share, step up a full minute into the next day.
		if facts.DaysBegun < facts.DaysTotal {
			left := input.WindowMinutes - facts.DaysBegun*24*60 - 1
			fact.ValidUntil = minTime(fact.ValidUntil, window.ResetsAt.Add(-time.Duration(left)*time.Minute))
		}
		// State the cycle-average deadline from the actual observation.
		// Rechecking an unchanged reading must not move that deadline.
		observedRemaining := int(math.Ceil(window.ResetsAt.Sub(*window.ObservedAt).Minutes()))
		input.ResetsInMinutes = &observedRemaining
		observed, ok := input.WeeklyFacts(*window.ObservedAt)
		if ok && observed.RunsOutIn != nil {
			at := window.ObservedAt.Add(time.Duration(*observed.RunsOutIn) * time.Minute)
			fact.RunsOutAt = &at
		}
	case window.Role == rows.RoleSession && input.WindowMinutes == 300:
		outlook := window.Forecast
		if outlook == nil || outlook.Basis != "recent-rate" || outlook.RunsOutAt == nil ||
			!outlook.RunsOutAt.After(now) || window.ResetsAt.Sub(*outlook.RunsOutAt) < time.Duration(quota.FiveHourMinLead)*time.Minute {
			return nil
		}
		out := int(math.Ceil(outlook.RunsOutAt.Sub(now).Minutes()))
		input.Kind, input.RunsOutInMinutes = "five_hour", &out
		if input.FiveHourRunout(now) == nil {
			return nil
		}
		fact.Key, fact.RunsOutAt = DesktopPaceFiveHour, outlook.RunsOutAt
	default:
		return nil
	}
	for _, deadline := range []*time.Time{window.ValidUntil, window.DisplayUntil} {
		if deadline != nil {
			fact.ValidUntil = minTime(fact.ValidUntil, *deadline)
		}
	}
	return []DesktopPaceFact{fact}
}

func minTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}
