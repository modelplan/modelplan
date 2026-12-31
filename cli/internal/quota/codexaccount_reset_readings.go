// SPDX-License-Identifier: MIT
package quota

import (
	"time"
)

// ResetReading is the clock of a fixed window, without balances or public event IDs.
// Unlike pace samples, these readings must straddle changes of cycle.
type ResetReading struct {
	Kind    string    `json:"kind"`
	Limit   string    `json:"limit,omitempty"`
	Minutes int       `json:"minutes"`
	At      time.Time `json:"at"`
	Reset   time.Time `json:"reset"`
}

func (r ResetReading) Matches(w Window) bool {
	return r.Kind == w.Kind && r.Limit == w.Limit && r.Minutes == w.WindowMinutes
}

// ResetClock returns the observable clock of a long fixed window.
func (w Window) ResetClock() (ResetReading, bool) {
	if w.ResetMode != "fixed" || w.WindowMinutes <= 300 || w.WindowMinutes > 366*24*60 ||
		w.DurationUnreported || w.Disabled || w.UsedPercent == nil || w.ResetsAt == nil ||
		w.ObservedAt.IsZero() || !w.ResetsAt.After(w.ObservedAt) {
		return ResetReading{}, false
	}
	return ResetReading{w.Kind, w.Limit, w.WindowMinutes, w.ObservedAt, *w.ResetsAt}, true
}

// Keep the last observation of each period. An older snapshot supplies one
// baseline, never a fabricated transition. A missing window breaks the chain.
func resetReadings(old, next *accountSnap) []ResetReading {
	if old == nil || old.Withheld || next.Withheld || old.SubscriptionRef == "" ||
		old.SubscriptionRef != next.SubscriptionRef || old.Plan != next.Plan ||
		!old.ObservedAt.Before(next.ObservedAt) {
		return nil
	}
	var out []ResetReading
	for _, w := range next.Windows {
		current, ok := w.ResetClock()
		if !ok || !current.At.Equal(next.ObservedAt) {
			continue
		}
		for _, prior := range old.Windows {
			last, ok := prior.ResetClock()
			if !ok || !last.Matches(w) || !last.At.Before(current.At) {
				continue
			}
			var history []ResetReading
			for _, r := range old.ResetReadings {
				if r.Matches(w) && r.At.Before(last.At) {
					history = append(history, r)
				}
			}
			if len(history) == 0 || !last.Reset.Equal(current.Reset) {
				history = append(history, last)
			}
			history = append(history, current)
			// Bound growth even when the provider changes its clock on every read.
			out = append(out, history[max(0, len(history)-16):]...)
			break
		}
	}
	return out
}
