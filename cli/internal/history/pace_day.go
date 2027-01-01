// SPDX-License-Identifier: MIT
package history

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/quota"
)

// PaceDay is a local calendar day's observations, even if several cycles ran
// that day. Times are UTC and ResetsAt is the last reading's reported boundary.
type PaceDay struct {
	Day             string    `json:"day"`
	Source          string    `json:"source"`
	SubscriptionRef string    `json:"subscriptionRef,omitempty"`
	Plan            string    `json:"plan,omitempty"`
	Limit           string    `json:"limit,omitempty"`
	Kind            string    `json:"kind"`
	WindowMinutes   int       `json:"windowMinutes,omitempty"`
	FirstObservedAt time.Time `json:"firstObservedAt"`
	FirstUsed       float64   `json:"firstUsed"`
	LastObservedAt  time.Time `json:"lastObservedAt"`
	LastUsed        float64   `json:"lastUsed"`
	ResetsAt        time.Time `json:"resetsAt"`
	Drop            bool      `json:"drop,omitempty"`
	Reset           bool      `json:"reset,omitempty"`
	LongGap         bool      `json:"longGap,omitempty"`
	// Broken: a drop, a reset or a long gap fell between two readings of this day itself, so the first and last
	// cannot be subtracted. The three marks above are also set for what happened since the day before. Nil in a day
	// written before this was kept: any mark then counts.
	Broken   *bool    `json:"broken,omitempty"`
	Feeds    []string `json:"feeds"`
	LastFeed string   `json:"lastFeed"`
}

// Older days kept only the last reset. A retained cycle must cover both readings
// without another boundary being observed between them.
func (d PaceDay) withinOneCycle(cycles []PaceCycle) bool {
	covered := false
	for _, c := range cycles {
		if c.Source != d.Source || c.SubscriptionRef != d.SubscriptionRef || c.Plan != d.Plan ||
			c.Limit != d.Limit || c.Kind != d.Kind || c.WindowMinutes != d.WindowMinutes {
			continue
		}
		if c.LastObservedAt.Before(d.FirstObservedAt) || c.FirstObservedAt.After(d.LastObservedAt) {
			continue
		}
		if !sameBoundary(c.ResetsAt, d.ResetsAt) {
			return false
		}
		if !c.FirstObservedAt.After(d.FirstObservedAt) && !c.LastObservedAt.Before(d.LastObservedAt) {
			covered = true
		}
	}
	return covered
}

func (l *PaceLedger) addDay(a *quota.Account, w quota.Window, ref string) {
	if ref == "" {
		return
	}
	at := w.ObservedAt.UTC()
	day := at.Local().Format(time.DateOnly)
	used := *w.UsedPercent
	var previous, current *PaceDay
	for i := len(l.Days) - 1; i >= 0; i-- {
		d := &l.Days[i]
		if d.Source == a.Source && d.SubscriptionRef == ref && d.Plan == a.Plan &&
			d.Limit == w.Limit && d.Kind == w.Kind && d.WindowMinutes == w.WindowMinutes {
			if previous == nil || d.LastObservedAt.After(previous.LastObservedAt) {
				previous = d
			}
			if d.Day == day {
				current = d
			}
		}
	}
	if previous != nil && !at.After(previous.LastObservedAt) {
		return
	}
	// A date seen again after a later one: the clock's zone moved back, and the date no longer holds one day.
	revisited := current != nil && current != previous
	if current == nil {
		l.Days = append(l.Days, PaceDay{
			Day: day, Source: a.Source, SubscriptionRef: ref, Plan: a.Plan,
			Limit: w.Limit, Kind: w.Kind, WindowMinutes: w.WindowMinutes,
			FirstObservedAt: at, FirstUsed: used, Broken: new(bool), Feeds: []string{w.Provenance()},
		})
		current = &l.Days[len(l.Days)-1]
	}
	if previous != nil {
		drop := used < previous.LastUsed
		reset := quota.ObservedCycleReset(&previous.ResetsAt, w.ResetsAt, at)
		gap := at.Sub(previous.LastObservedAt) > GapLimit(w.Kind)
		current.Drop = current.Drop || drop
		current.Reset = current.Reset || reset
		current.LongGap = current.LongGap || gap
		// A boundary that moved after use ends what can be subtracted, also when no percentage fell. One nobody has
		// used moves with every reading.
		moved := previous.LastUsed > 0 && !sameBoundary(previous.ResetsAt, *w.ResetsAt)
		if revisited || current == previous && (drop || reset || gap || moved) {
			broken := true
			current.Broken = &broken
		}
		if current != previous && (drop || reset || gap) {
			// A mark across midnight also depends on the previous reading,
			// but not on the full history of feeds behind earlier marks.
			current.Feeds = addFeed(current.Feeds, previous.LastFeed)
		}
	}
	current.LastFeed = w.Provenance()
	current.Feeds = addFeed(current.Feeds, current.LastFeed)
	current.LastObservedAt, current.LastUsed = at, used
	current.ResetsAt = w.ResetsAt.UTC()
}

func (l *PaceLedger) pruneDays(now time.Time) {
	cutoff := now.Local().AddDate(0, 0, -83).Format(time.DateOnly)
	l.Days = slices.DeleteFunc(l.Days, func(d PaceDay) bool { return d.Day < cutoff })
	slices.SortStableFunc(l.Days, func(a, b PaceDay) int { return strings.Compare(a.Day, b.Day) })
}

// Keep cycles first. If the file fills, discard the oldest days independently
// of cycle pruning.
func (l PaceLedger) marshal() ([]byte, error) {
	data, err := json.Marshal(l)
	if err != nil {
		return nil, err
	}
	if len(data)+1 <= paceMaxFile {
		return data, nil
	}
	// Count each removed row and its separator before encoding the remainder.
	size := len(data) + 1
	for size > paceMaxFile && len(l.Days) > 0 {
		first, err := json.Marshal(l.Days[0])
		if err != nil {
			return nil, err
		}
		size -= len(first) + 1
		l.Days = l.Days[1:]
	}
	data, err = json.Marshal(l)
	if len(data)+1 > paceMaxFile {
		return nil, errors.New("pace cycles exceed file limit")
	}
	return data, err
}

// sameBoundary is one cycle's reset, within the jitter the ledger's cycles allow (PaceLedger.find).
func sameBoundary(a, b time.Time) bool {
	d := a.Sub(b)
	return d < 2*time.Minute && d > -2*time.Minute
}
