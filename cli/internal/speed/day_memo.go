// SPDX-License-Identifier: MIT
package speed

import (
	"sync"
	"sync/atomic"
	"time"
)

// day and windowFrom run once per accounting record in every observation pass and view: after a
// history import that is hundreds of thousands of calls a pass, and formatting a date for each was
// most of an observation pass in the first-run profile (first-run-cpu-throttle). Records next to
// each other fall on the same local day, so the last day computed is kept and reused while the
// time stays inside it. The results are exactly those of the plain computation.

// localDay is one local calendar day, [lo, hi) in Unix seconds, under the time.Local it was
// computed with, and the name it stands for.
type localDay struct {
	loc    *time.Location
	lo, hi int64
	name   string
}

func (d *localDay) has(t time.Time) bool {
	u := t.Unix()
	return d != nil && d.loc == time.Local && u >= d.lo && u < d.hi
}

func localDayOf(t time.Time, name func(l time.Time) string) *localDay {
	loc := time.Local
	l := t.In(loc)
	y, m, d := l.Date()
	// Zone offsets are whole seconds, so a day's bounds are too and Unix() compares exactly.
	lo := time.Date(y, m, d, 0, 0, 0, 0, loc).Unix()
	hi := time.Date(y, m, d+1, 0, 0, 0, 0, loc).Unix()
	// time.Date does not promise which instant it picks for a midnight that a zone skips or
	// repeats, so the bounds are checked against the zone itself: both ends must be inside this
	// date and the instants just outside it must not be. Otherwise the day is not memoised (an
	// empty interval never matches) and every call computes plainly.
	same := func(u int64) bool {
		ly, lm, ld := time.Unix(u, 0).In(loc).Date()
		return ly == y && lm == m && ld == d
	}
	if lo >= hi || !same(lo) || !same(hi-1) || same(lo-1) || same(hi) {
		lo, hi = 0, 0
	}
	return &localDay{loc: loc, lo: lo, hi: hi, name: name(l)}
}

var lastDay atomic.Pointer[localDay]

// localDayName is t's local day, YYYY-MM-DD.
func localDayName(t time.Time) string {
	if d := lastDay.Load(); d.has(t) {
		return d.name
	}
	d := localDayOf(t, func(l time.Time) string { return l.Format("2006-01-02") })
	lastDay.Store(d)
	return d.name
}

// windowMemo: per window length n, the last windowStart result and the local day of now it holds for.
var windowMemo sync.Map

// windowStart is the first local day of a window of n calendar days including now's day.
func windowStart(now time.Time, n int) string {
	if v, ok := windowMemo.Load(n); ok {
		if d := v.(*localDay); d.has(now) {
			return d.name
		}
	}
	d := localDayOf(now, func(l time.Time) string {
		return time.Date(l.Year(), l.Month(), l.Day()-(n-1), 12, 0, 0, 0, time.Local).Format("2006-01-02")
	})
	windowMemo.Store(n, d)
	return d.name
}
