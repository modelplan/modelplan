// SPDX-License-Identifier: MIT
package quota

import (
	"math"
	"time"
)

// The notice rule for pushed quota notices (owner decision D889). A working-hours peak is not
// a pace: the weekly window is judged against the even share of the days begun since its reset
// (elapsed time rounded up to whole days), so only use far ahead of that is "too fast".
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
	noticeFresh = time.Hour
)

// WeeklyFacts are the numbers a weekly notice states: the share used, the days begun of the
// window's days, the even share of those days, and when the window runs out at the average
// pace so far (nil when nothing has been used).
type WeeklyFacts struct {
	Used, Left, EvenShare float64
	DaysBegun, DaysTotal  int
	ResetsIn              int
	RunsOutIn             *int
}

// WeeklyFacts reads a fresh weekly window with a known reset. ok is false for any other window,
// a stale or missing reading, a window that is used up, or an unreadable reset time.
func (w Window) WeeklyFacts(now time.Time) (f WeeklyFacts, ok bool) {
	if w.Kind != "weekly" || w.UsedPercent == nil || w.ResetsAt == nil || w.ResetsInMinutes == nil ||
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
	if rate := w.cycleAverageRate(w.cycleElapsedMinutes(w.ObservedAt)); rate > 0 {
		out := max(1, int(math.Ceil((100-used)/rate-now.Sub(w.ObservedAt).Minutes())))
		f.RunsOutIn = &out
	}
	return f, true
}

// TooFast: used at least FastFactor times the even share of the days begun.
func (f WeeklyFacts) TooFast() bool { return f.Used >= FastFactor*f.EvenShare }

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

func (w Window) cycleElapsedMinutes(at time.Time) float64 {
	if w.ResetsAt == nil || at.IsZero() {
		return 0
	}
	return max(0, float64(w.WindowMinutes)-w.ResetsAt.Sub(at).Minutes())
}

// cycleAverageRate is the percent of the allowance used per minute at the
// reading. The caller applies its own evidence requirement before projecting.
func (w Window) cycleAverageRate(elapsedMinutes float64) float64 {
	if w.UsedPercent == nil || elapsedMinutes <= 0 {
		return 0
	}
	return *w.UsedPercent / elapsedMinutes
}
