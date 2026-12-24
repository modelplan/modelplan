// SPDX-License-Identifier: MIT
package rows

import "time"

// StaleHintAfter (D712): a reading this old is marked as an old value. It changes the display, so it is
// one of the instants a client asks for a new snapshot at; whether the value is still usable is Q2's.
const StaleHintAfter = 10 * time.Minute

// windowDisplayEnd (Q1): the earlier of the window's reset and the producer's retention ceiling for its
// own observation, and which of the two set it (a tie is a reset). Both zero when neither is known.
// A one-time grant has no reset; its expiry is folded into keepUntil, so it ends as "retention".
func windowDisplayEnd(resetsAt, keepUntil *time.Time) (*time.Time, DisplayEnd) {
	until := earlier(knownTime(keepUntil), resetsAt)
	switch {
	case until == nil:
		return nil, ""
	case resetsAt != nil && !resetsAt.After(*until):
		return until, DisplayEndReset
	default:
		return until, DisplayEndRetention
	}
}

// creditsDisplayUntil: a balance keeps its own ceiling, never a window's. A ceiling before the
// observation is no ceiling at all.
func creditsDisplayUntil(observedAt, keepUntil *time.Time) *time.Time {
	if observedAt == nil || keepUntil == nil || !validTime(keepUntil) || keepUntil.Before(*observedAt) {
		return nil
	}
	return knownTime(keepUntil)
}

// nextAfter returns the earliest of the given instants strictly after now.
func nextAfter(now time.Time, at ...*time.Time) *time.Time {
	var next *time.Time
	for _, t := range at {
		if t != nil && t.After(now) {
			next = earlier(next, t)
		}
	}
	return next
}

func windowNextChange(w Window, now time.Time) *time.Time {
	if w.RemainingPercent == nil {
		return nil // Nothing shown, nothing to withdraw.
	}
	var hint *time.Time
	if w.ObservedAt != nil {
		at := w.ObservedAt.Add(StaleHintAfter)
		hint = &at
	}
	var valid *time.Time
	if w.Current {
		valid = w.ValidUntil
	}
	return nextAfter(now, hint, valid, w.DisplayUntil)
}

// accountNextChange is the earliest clock-only change of anything the account shows.
func accountNextChange(a Account, now time.Time) *time.Time {
	var at []*time.Time
	for _, w := range a.Windows {
		at = append(at, w.NextChangeAt)
	}
	if a.Credits != nil && a.Credits.Balance != nil {
		at = append(at, a.Credits.DisplayUntil)
	}
	if a.ValueState == ValueStateCurrent {
		at = append(at, a.FreshUntil)
	}
	for i := range a.Activity {
		at = append(at, &a.Activity[i].ExpiresAt)
	}
	return nextAfter(now, at...)
}
