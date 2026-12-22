// SPDX-License-Identifier: MIT
package quota

import (
	"math"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Several Claude Code sessions of one subscription feed one shared reading. Claude Code renders an
// idle session's status line again and again with the rate_limits of that session's last response,
// so the time of a render says nothing about the age of its numbers (issue 2542). What does: a
// session's own numbers changing, which takes a new response. The snapshot therefore remembers what
// each session last reported and since when, and:
//
//   - a session whose numbers changed is current: its reading is adopted, up or down;
//   - a session repeating its numbers only confirms the shared reading when they agree;
//   - a session seen for the first time is adopted when its numbers can only be newer (a later
//     reset, or more used in the same cycle), and otherwise waits, unproven, for its next response.

// ccSessionReading is what one session last reported. It is saved as one compact line (MarshalText),
// so that many open sessions fit in the snapshot.
type ccSessionReading struct {
	Key        string    // the snapshot's one-way session key
	ObservedAt time.Time // its latest render
	// Since: when these numbers were first seen, the only evidence of their age.
	Since time.Time
	// Unproven: first seen with numbers that could not be ordered against the shared reading.
	Unproven bool
	Ref      string // the subscription they were reported under
	Windows  []ccReportedUsage
	// Endpoint is a one-way key of the custom endpoint of its latest render. NoLimits: the session
	// has reported no window on it; Windows may still hold what it reported on another one.
	Endpoint string
	NoLimits bool
}

type ccReportedUsage struct {
	Kind     string
	Used     *float64
	ResetsAt *time.Time
}

// MarshalText: key|since|observed|subscription|endpoint|flags|kind=used@reset,... with times in Unix
// milliseconds and resets in seconds; the flags are u (Unproven) and n (NoLimits). The Python skill
// reader uses the first, sixth and seventh fields.
func (r ccSessionReading) MarshalText() ([]byte, error) {
	flags := ""
	if r.Unproven {
		flags += "u"
	}
	if r.NoLimits {
		flags += "n"
	}
	ws := make([]string, len(r.Windows))
	for i, w := range r.Windows {
		used, reset := "", ""
		if w.Used != nil {
			used = strconv.FormatFloat(*w.Used, 'g', -1, 64)
		}
		if w.ResetsAt != nil {
			reset = strconv.FormatInt(w.ResetsAt.Unix(), 10)
		}
		ws[i] = w.Kind + "=" + used + "@" + reset
	}
	return []byte(strings.Join([]string{r.Key, strconv.FormatInt(r.Since.UnixMilli(), 10), strconv.FormatInt(r.ObservedAt.UnixMilli(), 10),
		r.Ref, r.Endpoint, flags, strings.Join(ws, ",")}, "|")), nil
}

// UnmarshalText leaves the reading empty, and so forgotten, when a line cannot be read: one bad line
// must not cost the snapshot.
func (r *ccSessionReading) UnmarshalText(b []byte) error {
	*r = ccSessionReading{}
	f := strings.Split(string(b), "|")
	if len(f) != 7 {
		return nil
	}
	since, err1 := strconv.ParseInt(f[1], 10, 64)
	observed, err2 := strconv.ParseInt(f[2], 10, 64)
	if err1 != nil || err2 != nil {
		return nil
	}
	x := ccSessionReading{Key: f[0], Since: time.UnixMilli(since).UTC(), ObservedAt: time.UnixMilli(observed).UTC(), Ref: f[3], Endpoint: f[4],
		Unproven: strings.Contains(f[5], "u"), NoLimits: strings.Contains(f[5], "n")}
	for _, w := range strings.Split(f[6], ",") {
		if w == "" {
			continue
		}
		kind, rest, ok := strings.Cut(w, "=")
		used, reset, ok2 := strings.Cut(rest, "@")
		if !ok || !ok2 {
			return nil
		}
		u := ccReportedUsage{Kind: kind}
		if used != "" {
			v, err := strconv.ParseFloat(used, 64)
			if err != nil {
				return nil
			}
			u.Used = &v
		}
		if reset != "" {
			v, err := strconv.ParseInt(reset, 10, 64)
			if err != nil {
				return nil
			}
			u.ResetsAt = unixTime(&v)
		}
		x.Windows = append(x.Windows, u)
	}
	*r = x
	return nil
}

// ccEvidence is what backs a shared window.
type ccEvidence struct {
	// Since: when the numbers now shared were first reported.
	Since time.Time `json:"since"`
	// FirstSeen: they came from a session not seen before, so they may be older than Since, and the
	// step from them to the next reading is not a rise observed in that time.
	FirstSeen bool `json:"firstSeen,omitempty"`
	// LoweredReset is the reset time of a cycle whose usage was seen to fall (an early reset). In
	// that cycle more used no longer means newer.
	Lowered      bool       `json:"lowered,omitempty"`
	LoweredReset *time.Time `json:"loweredReset,omitempty"`
	// Dropped: a response omitted this window at Since, so it is not running. DroppedReset is the
	// reset it had; numbers from before the response do not bring it back.
	Dropped      bool       `json:"dropped,omitempty"`
	DroppedReset *time.Time `json:"droppedReset,omitempty"`
}

const (
	// More open sessions than ccSessionsKept are common under an orchestrator, and forgetting one
	// loses the evidence of how old its numbers are. The snapshot must stay under its readers' 64 KB.
	ccReadingsKept = 48
	// A session that has not rendered for this long is closed and disputes nothing.
	ccSessionLive = 10 * time.Minute
)

func reportedUsage(w Window) ccReportedUsage {
	used := w.UsedPercent
	if used == nil {
		used = w.UsedUSD
	}
	return ccReportedUsage{Kind: w.Kind, Used: used, ResetsAt: w.ResetsAt}
}

func (u ccReportedUsage) same(o ccReportedUsage) bool {
	return u.Kind == o.Kind && (u.Used == nil) == (o.Used == nil) && (u.Used == nil || *u.Used == *o.Used) && sameOrUnknownCycle(u.ResetsAt, o.ResetsAt)
}

// below: less used than o in the same cycle.
func (u ccReportedUsage) below(o ccReportedUsage) bool {
	return u.Used != nil && o.Used != nil && *u.Used < *o.Used && sameOrUnknownCycle(u.ResetsAt, o.ResetsAt)
}

func rise(from, to ccReportedUsage) float64 {
	if from.Used == nil || to.Used == nil {
		return 0
	}
	return *to.Used - *from.Used
}

func (r ccSessionReading) window(kind string) (ccReportedUsage, bool) {
	for _, w := range r.Windows {
		if w.Kind == kind {
			return w, true
		}
	}
	return ccReportedUsage{}, false
}

// repeats: every window in us is what r already reported. An expired window is no part of a new
// response, and Claude Code may leave it out or not, so it is not compared.
func (r ccSessionReading) repeats(us []ccReportedUsage, now time.Time) bool {
	for _, u := range us {
		if expired(u.ResetsAt, now) {
			continue
		}
		if old, ok := r.window(u.Kind); !ok || !old.same(u) {
			return false
		}
	}
	return true
}

// omits: us, not empty, lacks a window r reported that was still running. Claude Code can leave out
// an expired window by itself; leaving out a running one takes a response.
func (r ccSessionReading) omits(us []ccReportedUsage, now time.Time) bool {
	return len(us) > 0 && slices.ContainsFunc(r.Windows, func(old ccReportedUsage) bool {
		return !expired(old.ResetsAt, now) && !slices.ContainsFunc(us, func(u ccReportedUsage) bool { return u.Kind == old.Kind })
	})
}

func windowOf(ws []Window, kind string) *Window {
	for i := range ws {
		if ws[i].Kind == kind {
			return &ws[i]
		}
	}
	return nil
}

func expired(reset *time.Time, now time.Time) bool { return reset != nil && !now.Before(*reset) }

// shareReading settles which windows the snapshot shares. snap carries the rendering session's own
// windows; on return it carries the subscription's, with their history and evidence.
func shareReading(prev *ccSnapshot, snap *ccSnapshot, now time.Time) {
	own := snap.Windows
	seen := now.UTC().Truncate(time.Millisecond) // the precision a reading is saved with
	usage := make([]ccReportedUsage, len(own))
	for i, w := range own {
		usage[i] = reportedUsage(w)
	}
	ref := ""
	if snap.Identity != nil {
		ref = snap.Identity.Ref
	}
	base := ccSnapshot{}
	if prev != nil {
		base = *prev
	}
	if prev != nil && prev.Identity != nil && ref != "" && prev.Identity.Ref != ref {
		// Another subscription: its predecessor's numbers and history say nothing about it.
		base.Windows, base.Recent, base.Evidence = nil, nil, nil
	}

	var mine *ccSessionReading
	others := make([]ccSessionReading, 0, len(base.Readings))
	for _, r := range base.Readings {
		switch {
		case r.Key == snap.SessionKey:
			mine = &r
		case r.Key != "" && now.Sub(r.ObservedAt) < ccSessionAge:
			others = append(others, r)
		}
	}
	reading := ccSessionReading{Key: snap.SessionKey, ObservedAt: snap.ObservedAt, Since: seen, Ref: ref, Windows: usage, Endpoint: SessionKey(snap.Harness.Endpoint)}
	reading.NoLimits = len(usage) == 0 && (mine == nil || mine.NoLimits || mine.Endpoint != reading.Endpoint)
	repeat := mine != nil && mine.repeats(usage, now)
	if repeat && mine.omits(usage, now) && !slices.ContainsFunc(own, func(w Window) bool {
		cur := windowOf(base.Windows, w.Kind)
		return cur == nil || !reportedUsage(w).same(reportedUsage(*cur))
	}) {
		// Trusted only while its other numbers are the shared ones: an idle session's old numbers
		// must not become current because a window went missing beside them.
		repeat = false
	}
	fresh := mine != nil && !repeat
	if repeat { // also a render without windows: what the session reported before still stands
		reading.Since, reading.Unproven, reading.Ref, reading.Windows = mine.Since, mine.Unproven, mine.Ref, mine.Windows
	} else if slices.ContainsFunc(usage, func(u ccReportedUsage) bool { return !expired(u.ResetsAt, now) }) && slices.ContainsFunc(own, func(w Window) bool {
		cur := windowOf(base.Windows, w.Kind)
		return mine == nil || cur != nil && reportedUsage(w).below(reportedUsage(*cur))
	}) {
		// One process can change its session id (/clear, /resume) and carry old numbers along.
		// Exactly another session's older report is that report again, not a new response. The same
		// holds for a session not seen before, or no longer remembered.
		for _, r := range others {
			if r.repeats(usage, now) {
				reading.Since, reading.Unproven, reading.Ref = r.Since, r.Unproven, r.Ref
				repeat, fresh = true, false
				break
			}
		}
	}
	current := reading.Ref == "" || ref == "" || reading.Ref == ref

	evidence := map[string]ccEvidence{}
	shared := []Window{}
	for _, kind := range []string{"five_hour", "weekly", "spend"} {
		cur, w := windowOf(base.Windows, kind), windowOf(own, kind)
		ev := base.Evidence[kind]
		take := false
		switch {
		case w == nil:
			// A session without this window (no response yet, another endpoint) says nothing about
			// it; a new response that omits it says the window is not running.
			if fresh && len(own) > 0 {
				if cur != nil {
					ev = ccEvidence{Dropped: true, DroppedReset: cur.ResetsAt}
				}
				if ev.Dropped {
					ev.Since = seen
				}
			}
			if ev.Dropped {
				evidence[kind] = ev
			}
			if cur == nil || ev.Dropped || expired(cur.ResetsAt, now) || now.Sub(cur.ObservedAt) > ccSessionAge {
				continue
			}
		case cur == nil:
			// current is false for the previous subscription's numbers, repeated after the change.
			take = current
			if ev.Dropped && !fresh {
				later := w.ResetsAt != nil && (ev.DroppedReset == nil || w.ResetsAt.After(*ev.DroppedReset)) && !sameCycle(w.ResetsAt, ev.DroppedReset)
				take = take && (repeat && reading.Since.After(ev.Since) || !repeat && later && !expired(w.ResetsAt, now))
			}
			if !take {
				if ev.Dropped {
					evidence[kind] = ev
				}
				continue
			}
			ev = ccEvidence{Since: ev.Since}
		case reportedUsage(*w).same(reportedUsage(*cur)):
			take = current
		case fresh:
			take = !expired(w.ResetsAt, now) || expired(cur.ResetsAt, now)
		case repeat:
			take = current && !reading.Unproven && reading.Since.After(ev.Since)
		default:
			take = canOnlyBeNewer(*w, *cur, ev, now)
			reading.Unproven = reading.Unproven || !take
		}
		out, older := Window{}, Window{}
		if cur != nil {
			older = *cur
		}
		older.recent = base.Recent[kind]
		if take {
			out = *w
			u := reportedUsage(out)
			if cur == nil || !u.same(reportedUsage(*cur)) {
				fell := cur != nil && u.below(reportedUsage(*cur))
				if fell && rise(u, reportedUsage(*cur)) >= recentMinRise {
					ev.Lowered, ev.LoweredReset = true, out.ResetsAt
					older = Window{} // the readings before an early reset are another cycle's
				} else if ev.Lowered && !sameOrUnknownCycle(ev.LoweredReset, out.ResetsAt) {
					ev.Lowered, ev.LoweredReset = false, nil
				}
				if ev.FirstSeen && cur != nil && rise(reportedUsage(*cur), u) >= recentMinRise {
					older = withoutValue(older, *cur)
				}
				ev.Since, ev.FirstSeen = reading.Since, !fresh && !repeat && reading.Key != ""
			}
		} else {
			out = *cur
			if w != nil && !repeat && !fresh {
				// First seen repeating an old value, as after an update from a version that
				// recorded it: what it left in the history goes too.
				older.recent = withoutValue(older, *w).recent
			}
		}
		if fresh {
			ev.Since, ev.FirstSeen = seen, false // a new response vouches for the numbers it leaves unchanged too
		}
		out.recent = nil
		out.recent = trueSamples(withHistory(out, older))
		evidence[kind] = ev
		shared = append(shared, out)
	}
	if fresh {
		// A new response settles what was open: numbers first seen before it are older.
		for i := range others {
			others[i].Unproven = false
		}
	}
	if reading.Key != "" {
		others, reading.Key = makeRoom(others, reading, mine != nil, now)
	}
	if reading.Key != "" {
		snap.Readings = append(snap.Readings, reading)
	}
	snap.Readings = append(snap.Readings, others...)
	reading.Key = snap.SessionKey
	snap.Conflict = disputes(reading, shared, ref, now) || slices.ContainsFunc(others, func(r ccSessionReading) bool {
		return disputes(r, shared, ref, now)
	})
	snap.Windows, snap.Evidence, snap.Recent = shared, evidence, nil
	for i := range shared {
		if len(shared[i].recent) > 0 {
			if snap.Recent == nil {
				snap.Recent = map[string][]Sample{}
			}
			snap.Recent[shared[i].Kind] = shared[i].recent
		}
	}
}

// makeRoom keeps at most ccReadingsKept readings, r's included; an empty key means r is not kept.
// Among more open sessions than fit, replacing the least recent would forget each one before its
// next render, and no response would ever be recognised. So a closed session makes room first, and
// otherwise only an unproven newcomer, whose next response is what is waited for, displaces one: a
// session whose numbers another one also holds, else the one unchanged for longest.
func makeRoom(others []ccSessionReading, r ccSessionReading, known bool, now time.Time) ([]ccSessionReading, string) {
	if len(others) < ccReadingsKept {
		return others, r.Key
	}
	if last := len(others) - 1; known || now.Sub(others[last].ObservedAt) > ccSessionLive {
		return others[:ccReadingsKept-1], r.Key
	}
	if !r.Unproven {
		return others[:ccReadingsKept], ""
	}
	out, copied := -1, false
	for i, x := range others {
		if x.Unproven {
			continue
		}
		dup := slices.ContainsFunc(others, func(y ccSessionReading) bool { return y.Key != x.Key && !y.Unproven && y.repeats(x.Windows, now) })
		if out < 0 || dup && !copied || dup == copied && x.Since.Before(others[out].Since) {
			out, copied = i, dup
		}
	}
	if out < 0 {
		return others[:ccReadingsKept], ""
	}
	return slices.Delete(slices.Clone(others), out, out+1)[:ccReadingsKept-1], r.Key
}

// withoutValue is w without the readings, its own included, that repeat old's value in old's cycle.
func withoutValue(w, old Window) Window {
	repeats := func(s Sample) bool {
		return old.UsedPercent != nil && s.Used == *old.UsedPercent && sameOrUnknownCycle(s.ResetsAt, old.ResetsAt)
	}
	kept := slices.DeleteFunc(slices.Clone(w.recent), repeats)
	if s, ok := w.sampleOf(); ok && repeats(s) {
		w = Window{ResetsAt: w.ResetsAt}
	}
	w.recent = kept
	return w
}

// canOnlyBeNewer: w, from a session not seen before, is newer than the shared cur whatever its age.
func canOnlyBeNewer(w, cur Window, ev ccEvidence, now time.Time) bool {
	switch {
	case expired(w.ResetsAt, now):
		return false
	case expired(cur.ResetsAt, now):
		return true
	case !sameOrUnknownCycle(w.ResetsAt, cur.ResetsAt):
		return w.ResetsAt != nil && (cur.ResetsAt == nil || w.ResetsAt.After(*cur.ResetsAt))
	case ev.Lowered && sameOrUnknownCycle(ev.LoweredReset, w.ResetsAt):
		return false
	}
	return reportedUsage(cur).below(reportedUsage(w))
}

// disputes: an open session's unproven numbers differ from the shared ones by enough to change
// what the pace says.
func disputes(r ccSessionReading, shared []Window, ref string, now time.Time) bool {
	if !r.Unproven || now.Sub(r.ObservedAt) > ccSessionLive || r.Ref != "" && ref != "" && r.Ref != ref {
		return false
	}
	for _, w := range shared {
		u, ok := r.window(w.Kind)
		if !ok || u.Used == nil || expired(u.ResetsAt, now) {
			continue
		}
		s := reportedUsage(w)
		if s.Used == nil || !sameOrUnknownCycle(u.ResetsAt, s.ResetsAt) || math.Abs(*u.Used-*s.Used) > PaceMargin {
			return true
		}
	}
	return false
}

// trueSamples is w's history without the readings an idle session left in it. Within a cycle usage
// only rises, so a reading above the current one is not of this cycle's present run, and one below
// an earlier reading is an old value written again; its other copies go with it, because the first
// may have been written before the higher one.
func trueSamples(w Window) []Sample {
	if w.ResetsAt == nil || w.UsedPercent == nil {
		return w.recent // without a reset time a drop stands for a reset (afterLastDrop)
	}
	in := slices.DeleteFunc(slices.Clone(w.recent), func(s Sample) bool { return s.Used > *w.UsedPercent })
	sort.SliceStable(in, func(i, j int) bool { return in[i].At.Before(in[j].At) })
	old, top := map[float64]bool{}, math.Inf(-1)
	out := in[:0]
	for _, s := range in {
		if s.Used < top {
			if top-s.Used >= recentMinRise {
				old[s.Used] = true
			}
			continue
		}
		top = s.Used
		out = append(out, s)
	}
	return slices.DeleteFunc(out, func(s Sample) bool { return old[s.Used] })
}
