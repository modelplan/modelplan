// SPDX-License-Identifier: MIT
// Package deadline compares a provider's announced reset with one account's quota.
package deadline

import "time"

const (
	Arrived    = "arrived"
	NotArrived = "not_arrived"
	Lead       = 24 * time.Hour
)

// Latest is the latest moment a schedule names: its one time, the end of its window, or for a date the end of that whole
// day. A zero time: the schedule names none.
func Latest(precision string, from, through time.Time) time.Time {
	at := through
	if at.IsZero() {
		at = from
	}
	if precision == "date" && !at.IsZero() {
		return at.AddDate(0, 0, 1)
	}
	return at
}

// Effective is the reset a window is reckoned to (#4668). It is the latest moment an announcement names, if this account's
// own reading says that reset has not arrived and it falls before the regular reset and after now. In every other case,
// also without a usable time or a reading that can tell, it is the regular reset. announced says which of the two.
func Effective(now time.Time, regular *time.Time, latest time.Time, arrival string) (at *time.Time, announced bool) {
	if arrival != NotArrived || regular == nil || !latest.After(now) || !latest.Before(*regular) {
		return regular, false
	}
	return &latest, true
}

// Upcoming: the announced reset is the effective one and no more than a day away.
func Upcoming(now, through time.Time, own *time.Time, arrival string) bool {
	_, announced := Effective(now, own, through, arrival)
	return announced && through.Sub(now) <= Lead
}
