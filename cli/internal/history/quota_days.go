// SPDX-License-Identifier: MIT
package history

import (
	"time"
)

// DayState says how far one local day's used figure can be stated.
type DayState string

const (
	DayComplete    DayState = "complete"
	DaySince       DayState = "since" // the first reading came late: used since then
	DayNothingUsed DayState = "nothing_used"
	DayNoReading   DayState = "no_reading"
	// DayNotEnough: one reading, or a long gap, a drop or a reset inside the day.
	DayNotEnough DayState = "not_enough_readings"
)

const (
	// A day whose first reading is later than this after local midnight is not stated as a whole day.
	dayStartSlack = time.Hour
	// No local day is longer: the day the clock goes back.
	longestDay = 25 * time.Hour
	// A month touches no more local dates than this.
	maxQuotaDays = 32
)

// QuotaDay is one local date of the present cycle. UsedPercent is the share of the window used between that date's own
// readings; a rise across midnight belongs to neither date. Since is set for DaySince alone.
type QuotaDay struct {
	Day            string
	Today          bool
	State          DayState
	UsedPercent    *float64
	Since          *time.Time
	LastObservedAt time.Time
}

// QuotaDaysQuery names the present cycle of one subscription's window.
type QuotaDaysQuery struct {
	SubscriptionRef, Source, Kind string
	// Limit: whether a reader's limit name is this window's.
	Limit    func(string) bool
	ResetsAt time.Time
	// Length is the window's reported length; 0 when the source reports none, and then the list starts at the first
	// date the cycle was seen.
	Length time.Duration
}

// QuotaDays lists the local dates of the present cycle, oldest first, through today. Nothing is listed once the reset
// has passed: the present cycle is then not known.
func (l PaceLedger) QuotaDays(q QuotaDaysQuery, now time.Time) []QuotaDay {
	if !q.ResetsAt.After(now) {
		return nil
	}
	var series []PaceDay
	var latest *PaceDay
	for i := range l.Days {
		d := &l.Days[i]
		if d.Source != q.Source || d.SubscriptionRef != q.SubscriptionRef || d.Kind != q.Kind || !q.Limit(d.Limit) {
			continue
		}
		series = append(series, *d)
		if latest == nil || d.LastObservedAt.After(latest.LastObservedAt) {
			latest = d
		}
	}
	// Noon stands for a date: adding days to it never skips or repeats one when the clock changes.
	noon := func(at time.Time) time.Time {
		y, m, d := at.In(time.Local).Date()
		return time.Date(y, m, d, 12, 0, 0, 0, time.Local)
	}
	present := func(d PaceDay) bool {
		return d.Plan == latest.Plan && d.WindowMinutes == latest.WindowMinutes && sameBoundary(d.ResetsAt, q.ResetsAt)
	}
	today := noon(now)
	first := today
	if q.Length > 0 {
		first = noon(q.ResetsAt.Add(-q.Length))
	} else {
		for _, d := range series {
			if at := noon(d.FirstObservedAt); present(d) && at.Before(first) {
				first = at
			}
		}
	}
	if oldest := today.AddDate(0, 0, 1-maxQuotaDays); first.Before(oldest) {
		first = oldest
	}
	var out []QuotaDay
	for date := first; !date.After(today); date = date.AddDate(0, 0, 1) {
		day := QuotaDay{Day: date.Format(time.DateOnly), Today: date.Equal(today), State: DayNoReading}
		for _, d := range series {
			if d.Day == day.Day && present(d) {
				day.read(d, series, l.Cycles, date)
			}
		}
		out = append(out, day)
	}
	return out
}

func (day *QuotaDay) read(d PaceDay, series []PaceDay, cycles []PaceCycle, date time.Time) {
	day.LastObservedAt = d.LastObservedAt
	broken := d.Drop || d.Reset || d.LongGap
	if d.Broken != nil {
		broken = *d.Broken
	} else if !broken {
		broken = !d.withinOneCycle(cycles)
	}
	span := d.LastObservedAt.Sub(d.FirstObservedAt)
	day.State = DayNotEnough
	if broken || span <= 0 || span > longestDay || d.LastUsed < d.FirstUsed {
		return
	}
	y, m, dayOfMonth := date.Date()
	late := d.FirstObservedAt.Sub(time.Date(y, m, dayOfMonth, 0, 0, 0, 0, time.Local)) > dayStartSlack
	// Another plan the same date: nothing is subtracted across the change, and what is left is not the whole day.
	for _, other := range series {
		if other.Day != d.Day || other.Plan == d.Plan && other.WindowMinutes == d.WindowMinutes {
			continue
		}
		if other.FirstObservedAt.Before(d.LastObservedAt) && other.LastObservedAt.After(d.FirstObservedAt) {
			return
		}
		late = late || other.FirstObservedAt.Before(d.FirstObservedAt)
	}
	used := round1(d.LastUsed - d.FirstUsed)
	day.UsedPercent = &used
	switch {
	case late:
		since := d.FirstObservedAt
		day.State, day.Since = DaySince, &since
	case used == 0:
		day.State = DayNothingUsed
	default:
		day.State = DayComplete
	}
}
