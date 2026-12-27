// SPDX-License-Identifier: MIT
package quota

import (
	"math"
	"os"
	"sort"
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

const dayRateLook = 24 * time.Hour

// LastDayRunout projects from a full day of this cycle's local readings, never
// the short burst rate. Missing coverage, meter drops and stale readings abstain.
// A boundary between nearby samples is interpolated in percentage points only.
// Endpoint observations define the average; unobserved interior drops are unknown.
func (w Window) LastDayRunout(now time.Time) *int {
	rise := w.sampledRise(now, dayRateLook)
	if rise < recentMinRise {
		return nil
	}
	return projectedRunout(&w, rise/dayRateLook.Hours(), now)
}

// sampledRise measures usage over a fully covered lookback in the current cycle.
func (w Window) sampledRise(now time.Time, lookback time.Duration) float64 {
	if os.Getenv("MODELPLAN_HISTORY") == "off" || w.UsedPercent == nil || w.ResetsAt == nil ||
		w.ElapsedPercent == nil || w.ResetsInMinutes == nil || w.ResetMode == "rolling" ||
		w.ObservedAt.IsZero() || w.ObservedAt.After(now) || now.Sub(w.ObservedAt) > recentFresh ||
		!w.ResetsAt.After(now) || *w.UsedPercent >= 100 {
		return 0
	}
	samples := append([]Sample(nil), w.recent...)
	samples = append(samples, Sample{At: w.ObservedAt, Used: *w.UsedPercent, ResetsAt: w.ResetsAt})
	sort.SliceStable(samples, func(i, j int) bool { return samples[i].At.Before(samples[j].At) })
	boundary := w.ObservedAt.Add(-lookback)
	var before, after, previous *Sample
	for i := range samples {
		sample := &samples[i]
		if !sameCycle(sample.ResetsAt, w.ResetsAt) || sample.At.After(w.ObservedAt) {
			continue
		}
		if math.IsNaN(sample.Used) || math.IsInf(sample.Used, 0) || sample.Used < 0 {
			return 0
		}
		if !sample.At.After(boundary) {
			before, previous = sample, sample
			continue
		}
		if before == nil || sample.Used < previous.Used {
			return 0
		}
		if after == nil {
			after = sample
		}
		previous = sample
	}
	if before == nil || after == nil || boundary.Sub(before.At) > time.Hour {
		return 0
	}
	used := before.Used
	if !before.At.Equal(boundary) {
		span := after.At.Sub(before.At)
		if span <= 0 || span > time.Hour || after.Used < used {
			return 0
		}
		used += (after.Used - used) * float64(boundary.Sub(before.At)) / float64(span)
	}
	return *w.UsedPercent - used
}

// RunOutForecast is the window's outlook for a consumer that needs a stable moment rather
// than a countdown: it is derived from the reading, so it does not move with the clock. A
// trusted recent run-out takes precedence for current-pace views. The cycle average
// can still supply a deadline when the pace label is inside its five-point margin.
// Both rates come from the account's own percent readings, which the provider counts for the whole
// account, so use on another machine is already in them; this machine's token log never enters.
func (w Window) RunOutForecast() *rows.WindowForecast {
	if w.OneTime() {
		return nil // A grant has no cycle to run out before.
	}
	switch w.Pace {
	case "tight", "on_track", "surplus", "exhausted", "full":
	default:
		return nil
	}
	out := &rows.WindowForecast{Pace: w.Pace, Basis: "none"}
	if w.Pace == "exhausted" || w.Pace == "full" {
		return out
	}
	if w.UsedPercent == nil || w.ObservedAt.IsZero() {
		return nil
	}
	recent := w.recentRateExact
	if recent == 0 && w.RecentPercentPerHour != nil {
		// An already evaluated report can carry only the displayed rate.
		recent = *w.RecentPercentPerHour
	}
	left := 100 - *w.UsedPercent
	var minutes float64
	if w.RunsOutInMinutes != nil && recent > 0 {
		out.Basis, minutes = "recent-rate", left/recent*60
	} else {
		// Project the time from the reading's age within the cycle. The public
		// report's projected percentage is evaluated against the current clock.
		if w.ProjectedPercent == nil || w.ResetsAt == nil {
			return nil
		}
		length := float64(w.WindowMinutes)
		elapsed := length - w.ResetsAt.Sub(w.ObservedAt).Minutes()
		if elapsed <= 0 || (elapsed < length/10 && *w.UsedPercent < 50) {
			return nil
		}
		if *w.UsedPercent <= 0 || *w.UsedPercent <= 100*elapsed/length {
			leftAtReset := math.Max(0, 100-*w.ProjectedPercent)
			out.ProjectedRemainingPercent = &leftAtReset
			return out
		}
		out.Basis, minutes = "cycle-average", left*elapsed / *w.UsedPercent
	}
	at := w.ObservedAt.Add(time.Duration(minutes * float64(time.Minute)))
	if w.ResetsAt != nil && !at.Before(*w.ResetsAt) {
		out.Basis = "none"
		return out
	}
	out.RunsOutAt = &at
	return out
}

// projectedRunout is shared by the short burst and full-day rates. Count from
// the latest reading; a forecast at or after reset is not a run-out warning.
// With no reset time known (CKP-ENG-26), every run-out counts.
func projectedRunout(w *Window, rate float64, now time.Time) *int {
	if rate <= 0 || math.IsNaN(rate) || math.IsInf(rate, 0) || (w.ResetsAt != nil && w.ResetsInMinutes == nil) {
		return nil
	}
	out := int(math.Ceil((100-*w.UsedPercent)/rate*60 - now.Sub(w.ObservedAt).Minutes()))
	if out < 1 {
		out = 1
	}
	if w.ResetsInMinutes != nil && out >= *w.ResetsInMinutes {
		return nil
	}
	return &out
}
