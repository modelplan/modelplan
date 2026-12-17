// SPDX-License-Identifier: MIT
package quota

import (
	"math"
	"time"
)

// Weekly notices compare usage with the even share of the days begun and check for
// sustained recent use that would run out well before reset.
const (
	// FastFactor: the used share must reach this many times the even share of the days begun.
	FastFactor = 2.0
	// NearLeftPercent and NearMinResetMinutes: nearly out is this much or less left with more
	// than a day to the reset.
	NearLeftPercent     = 15.0
	NearMinResetMinutes = 24 * 60
	// FiveHourMinUsed and FiveHourMinLead: the 5-hour window is named only when half is used
	// and the recent rate runs it out at least this many minutes before its reset.
	FiveHourMinUsed = 50.0
	FiveHourMinLead = 60
	// noticeFresh is how old a reading may be and still start a notice.
	noticeFresh      = time.Hour
	weeklyRecentLook = 3 * time.Hour
)

// WeeklyFacts are the numbers a weekly notice states: the share used, the days begun of the
// window's days, the even share of those days, and a run-out forecast. RecentRunout
// indicates that the forecast comes from the recent rate reported by quota.
type WeeklyFacts struct {
	Used, Left, EvenShare float64
	DaysBegun, DaysTotal  int
	ResetsIn              int
	RunsOutIn             *int
	RecentRunout          bool
}

// WeeklyFacts reads a fresh weekly window with a known reset. ok is false for any other window,
// a stale or missing reading, an unknown recent rate, a used-up window or an unreadable reset.
func (w Window) WeeklyFacts(now time.Time) (f WeeklyFacts, ok bool) {
	if w.Kind != "weekly" || w.UsedPercent == nil || w.ResetsAt == nil || w.ResetsInMinutes == nil ||
		w.Stale || finite(w.RecentPercentPerHour, 0, math.MaxFloat64) == nil ||
		w.UnknownReason != "" || w.ResetMode == "rolling" || w.DurationUnreported || w.WindowMinutes < 1440 ||
		w.ObservedAt.IsZero() || w.ObservedAt.After(now) || now.Sub(w.ObservedAt) > noticeFresh ||
		!w.ResetsAt.After(now) {
		return f, false
	}
	used := *w.UsedPercent
	if math.IsNaN(used) || math.IsInf(used, 0) || used < 0 || used >= 100 {
		return f, false
	}
	total := w.WindowMinutes / 1440
	if total < 1 {
		return f, false
	}
	elapsed := w.WindowMinutes - *w.ResetsInMinutes
	if elapsed < 0 {
		return f, false
	}
	begun := (elapsed + 1439) / 1440
	begun = min(max(begun, 1), total)
	f = WeeklyFacts{Used: used, Left: 100 - used, DaysBegun: begun, DaysTotal: total,
		EvenShare: 100 * float64(begun) / float64(total), ResetsIn: *w.ResetsInMinutes}
	if w.weeklyRecentRunout(f) {
		f.RunsOutIn, f.RecentRunout = w.RunsOutInMinutes, true
	} else if used > 0 && elapsed > 0 {
		out := int(math.Ceil((100 - used) / (used / float64(elapsed))))
		f.RunsOutIn = &out
	}
	return f, true
}

// weeklyRecentRunout requires the reported forecast to run out over a day early
// and both the latest rate and the three-hour rate to exceed the sustainable rate.
func (w Window) weeklyRecentRunout(f WeeklyFacts) bool {
	if w.RunsOutInMinutes == nil || *w.RunsOutInMinutes >= f.ResetsIn-NearMinResetMinutes {
		return false
	}
	sustainable := f.Left * 60 / float64(f.ResetsIn)
	if *w.RecentPercentPerHour <= sustainable {
		return false
	}
	cutoff := w.ObservedAt.Add(-weeklyRecentLook)
	var before Sample
	after := Sample{At: w.ObservedAt, Used: f.Used}
	for _, s := range w.recent {
		if !sameCycle(s.ResetsAt, w.ResetsAt) {
			continue
		}
		if s.At.After(cutoff) {
			if s.At.Before(after.At) {
				after = s
			}
		} else if s.At.After(before.At) {
			before = s
		}
	}
	if before.At.IsZero() || before.Used > after.Used {
		return false
	}
	// Readings need not fall exactly on the three-hour boundary.
	fraction := float64(cutoff.Sub(before.At)) / float64(after.At.Sub(before.At))
	start := before.Used + fraction*(after.Used-before.Used)
	return (f.Used-start)/weeklyRecentLook.Hours() > sustainable
}

// TooFast reports a sustained early run-out or use at twice the even share of the days begun.
func (f WeeklyFacts) TooFast() bool { return f.RecentRunout || f.Used >= FastFactor*f.EvenShare }

// NearlyOut: little left with more than a day to the reset.
func (f WeeklyFacts) NearlyOut() bool {
	return f.Left <= NearLeftPercent && f.ResetsIn > NearMinResetMinutes
}

// FiveHourRunout is the minutes until the 5-hour window runs out at the recent rate, only when
// half of it is used and that is at least an hour before its reset; else nil.
func (w Window) FiveHourRunout(now time.Time) *int {
	if w.Kind != "five_hour" || w.UsedPercent == nil || w.RunsOutInMinutes == nil || w.ResetsInMinutes == nil ||
		w.ObservedAt.IsZero() || w.ObservedAt.After(now) || now.Sub(w.ObservedAt) > noticeFresh ||
		*w.UsedPercent < FiveHourMinUsed || *w.UsedPercent >= 100 ||
		*w.RunsOutInMinutes > *w.ResetsInMinutes-FiveHourMinLead {
		return nil
	}
	return w.RunsOutInMinutes
}

// LastsToReset reports whether the window holds to its reset at the average pace so far:
// known is false while that pace cannot be told (early window, no reset time, no reading).
// RunsOutInMinutes is a separate forecast at the recent rate.
func (w Window) LastsToReset() (lasts, known bool) {
	if w.UsedPercent == nil || w.ResetsAt == nil {
		return false, false
	}
	if *w.UsedPercent >= 100 {
		return false, true
	}
	if w.ProjectedPercent == nil || math.IsNaN(*w.ProjectedPercent) || math.IsInf(*w.ProjectedPercent, 0) {
		return false, false
	}
	return *w.ProjectedPercent <= 100, true
}
