// SPDX-License-Identifier: MIT
// Package deadline compares a provider's announced reset with one account's quota.
package deadline

import "time"

const (
	Arrived    = "arrived"
	NotArrived = "not_arrived"
	Lead       = 24 * time.Hour
)

// Upcoming uses the end of a stated range. A missing or inconclusive
// account reading is insufficient.
func Upcoming(now, through time.Time, own *time.Time, arrival string) bool {
	return arrival == NotArrived && own != nil && through.After(now) &&
		through.Sub(now) <= Lead && through.Before(*own)
}
