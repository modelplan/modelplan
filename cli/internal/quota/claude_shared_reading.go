// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"math"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// Several Claude Code sessions of one subscription feed one shared reading. Claude Code renders an
// idle session's status line again and again with the rate_limits of that session's last response,
// so the time of a render says nothing about the age of its numbers (issue 2542). What does: a
// session's own numbers changing, which takes a new response. The snapshot therefore remembers what
// each session last reported and since when, and:
//
//   - a session whose numbers changed is current: its reading is adopted, up or down;
//   - a session repeating its numbers changes nothing, not even the reading's age when they agree;
//   - a session seen for the first time is adopted when its numbers can only be newer (a later
//     reset, or more used in the same cycle; under another spend limit also more dollars used), and
//     otherwise waits, unproven, for its next response.

// ccSessionReading is what one session last reported. It is saved as one compact line (MarshalText),
// so that many open sessions fit in the snapshot.
type ccSessionReading struct {
	Key        string    // the snapshot's one-way session key
	ObservedAt time.Time // its latest render
	// Since: when these numbers were first seen, the only evidence of their age.
	Since time.Time
	// Unproven: first seen with numbers that could not be ordered against the shared reading.
	Unproven bool
	// Answered: Since is when a response brought these numbers, not merely when they were first seen.
	Answered bool
	Ref      string // the subscription they were reported under
	Windows  []ccReportedUsage
	// Endpoint is a one-way key of the custom endpoint they were reported on, "" for Claude's own. A
	// session id that moves between endpoints has one reading on each.
	Endpoint string
}

func (r ccSessionReading) is(o ccSessionReading) bool {
	return r.Key == o.Key && r.Endpoint == o.Endpoint
}

type ccReportedUsage struct {
	Kind     string
	Used     *float64
	ResetsAt *time.Time
	// USD and LimitUSD of a spend window: either can change while the used share does not.
	USD, LimitUSD *float64
}

// MarshalText: key|since|observed|subscription|endpoint|flags|kind=used@reset/usd/limit,... with times in Unix
// milliseconds and resets in seconds, amounts only on a spend window; the flags are u (Unproven) and a (Answered).
func (r ccSessionReading) MarshalText() ([]byte, error) {
	flags := ""
	if r.Unproven {
		flags += "u"
	}
	if r.Answered {
		flags += "a"
	}
	ws := make([]string, len(r.Windows))
	for i, w := range r.Windows {
		used, reset := number(w.Used), ""
		if w.ResetsAt != nil {
			reset = strconv.FormatInt(w.ResetsAt.Unix(), 10)
		}
		if w.USD != nil || w.LimitUSD != nil {
			reset += "/" + number(w.USD) + "/" + number(w.LimitUSD)
		}
		ws[i] = w.Kind + "=" + used + "@" + reset
	}
	return []byte(strings.Join([]string{r.Key, strconv.FormatInt(r.Since.UnixMilli(), 10), strconv.FormatInt(r.ObservedAt.UnixMilli(), 10),
		r.Ref, r.Endpoint, flags, strings.Join(ws, ",")}, "|")), nil
}

func number(v *float64) string {
	if v == nil {
		return ""
	}
	return strconv.FormatFloat(*v, 'g', -1, 64)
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
		Unproven: strings.Contains(f[5], "u"), Answered: strings.Contains(f[5], "a")}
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
		reset, amounts, _ := strings.Cut(reset, "/")
		usd, limit, _ := strings.Cut(amounts, "/")
		for _, x := range []struct {
			text string
			to   **float64
		}{{used, &u.Used}, {usd, &u.USD}, {limit, &u.LimitUSD}} {
			if x.text == "" {
				continue
			}
			v, err := strconv.ParseFloat(x.text, 64)
			if err != nil {
				return nil
			}
			*x.to = &v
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

// ccPool is the shared reading of one endpoint. Claude's own endpoint and each custom one (another
// vendor, a gateway with its own spend limit) meter different things, so sessions share a reading
// only with sessions on the same endpoint. The snapshot's top level is the pool of its latest writer,
// as it was before there were several; the others wait in Pools.
type ccPool struct {
	Endpoint   string                `json:"endpoint"`
	ObservedAt time.Time             `json:"observedAt"`
	Ref        string                `json:"subscriptionRef,omitempty"`
	Windows    []Window              `json:"windows"`
	Evidence   map[string]ccEvidence `json:"evidence,omitempty"`
	Conflict   bool                  `json:"conflict,omitempty"`
	// History is Recent as text, "unix=used,..." per kind, every sample in its window's cycle.
	History map[string]string `json:"history,omitempty"`

	recent map[string][]Sample
}

const ccPoolsKept = 3

// pools lists the saved shared readings, the latest writer's first.
func (s ccSnapshot) pools() []ccPool {
	top := ccPool{Endpoint: s.Harness.Endpoint, ObservedAt: s.ObservedAt, Ref: s.WindowsRef, Windows: s.Windows, Evidence: s.Evidence, Conflict: s.Conflict, recent: s.Recent}
	if top.Ref == "" && !s.Unbound && s.Identity != nil && top.Endpoint == "" {
		top.Ref = s.Identity.Ref // saved before windows carried their own
	}
	out := []ccPool{top}
	for _, p := range s.Pools {
		if p.Endpoint == top.Endpoint {
			continue
		}
		p.recent = map[string][]Sample{}
		for _, w := range p.Windows {
			for _, f := range strings.Split(p.History[w.Kind], ",") {
				at, used, _ := strings.Cut(f, "=")
				t, err1 := strconv.ParseInt(at, 10, 64)
				v, err2 := strconv.ParseFloat(used, 64)
				if err1 == nil && err2 == nil {
					p.recent[w.Kind] = append(p.recent[w.Kind], Sample{At: time.Unix(t, 0).UTC(), Used: v, ResetsAt: w.ResetsAt})
				}
			}
		}
		out = append(out, p)
	}
	return out
}

// pool is the shared reading of endpoint; it has no windows when none was reported there.
func (s ccSnapshot) pool(endpoint string) ccPool {
	for _, p := range s.pools() {
		if p.Endpoint == endpoint {
			return p
		}
	}
	return ccPool{Endpoint: endpoint, ObservedAt: s.ObservedAt}
}

// windowsFor is the one way to the windows a session on endpoint is given, on every surface: the full
// shared set of its endpoint, once the session has reported a window there itself. One that has not is
// starting up or on an API key, and whether it draws on the subscription is not known. key is "" for a
// caller that asks for the account rather than for a session; a session the snapshot does not know is
// answered the same way.
//
// It also marks what must not be called surplus: a reading that is disputed by an open session, or was
// recorded under another account than the one signed in. Evaluate adds a stale one (Window.unsure).
func (s ccSnapshot) windowsFor(key, endpoint string) (ccPool, []Window) {
	p := s.pool(endpoint)
	if r := s.reading(key, endpoint); r != nil && len(r.Windows) == 0 {
		return p, nil
	}
	otherAccount := endpoint == "" && p.Ref != "" && s.Identity != nil && s.Identity.Ref != "" && s.Identity.Ref != p.Ref
	ws := p.shared()
	for i := range ws {
		ws[i].fromSession, ws[i].disputed = true, p.Conflict || otherAccount
	}
	return p, ws
}

// binding is the subscription p's windows are returned with: the account they were recorded under,
// while it is the signed-in one. The signed-in account meters nothing on a custom endpoint, and a
// reading that names no account is nobody's: neither inherits it.
func (s ccSnapshot) binding(p ccPool) *Binding {
	id := s.Identity
	if p.Endpoint != "" || id == nil || id.Ref == "" || p.Ref != id.Ref || IdentityOff() {
		return nil
	}
	return &Binding{Ref: id.Ref, Status: "verified", Basis: "claude-config", ObservedAt: id.ObservedAt}
}

// endpointOf is the endpoint of a session whose harness entry is gone, from its newest reading. ok is
// false when it was on an endpoint that has no windows here: the latest writer's are not its own. A
// session whose reading was dropped after it ran on a custom endpoint is not answered either, nor is
// any session without a reading once too many were dropped to tell them apart. Any other session
// without a reading was never seen, or last seen on Claude's own; it is answered as the latest writer.
func (s ccSnapshot) endpointOf(key, latest string) (endpoint string, ok bool) {
	if slices.Contains(strings.Fields(s.Elsewhere), elsewhereKey(key)) {
		return "", false // also when an older reading of it, on another endpoint, is still here
	}
	var newest *ccSessionReading
	for i := range s.Readings {
		if r := &s.Readings[i]; r.Key == key && (newest == nil || r.ObservedAt.After(newest.ObservedAt)) {
			newest = r
		}
	}
	if newest == nil {
		return latest, !s.ElsewhereFull
	}
	if newest.Endpoint == "" {
		return "", true
	}
	for _, p := range s.pools() {
		if SessionKey(p.Endpoint) == newest.Endpoint {
			return p.Endpoint, true
		}
	}
	return "", false
}

// answeredAt is when the newest of ws was reported by a response, else at.
func answeredAt(ws []Window, at time.Time) time.Time {
	if len(ws) == 0 {
		return at
	}
	newest := ws[0].ObservedAt
	for _, w := range ws {
		if w.ObservedAt.After(newest) {
			newest = w.ObservedAt
		}
	}
	return newest
}

func (s ccSnapshot) reading(key, endpoint string) *ccSessionReading {
	want := ccSessionReading{Key: key, Endpoint: SessionKey(endpoint)}
	for i := range s.Readings {
		if key != "" && s.Readings[i].is(want) {
			return &s.Readings[i]
		}
	}
	return nil
}

// stored is p with its history as text, for Pools.
func (p ccPool) stored() ccPool {
	p.History = map[string]string{}
	for kind, ss := range p.recent {
		f := make([]string, len(ss))
		for i, x := range ss {
			f[i] = strconv.FormatInt(x.At.Unix(), 10) + "=" + strconv.FormatFloat(x.Used, 'g', -1, 64)
		}
		p.History[kind] = strings.Join(f, ",")
	}
	return p
}

// shared is p's windows with their history attached, for a reader.
func (p ccPool) shared() []Window {
	out := append([]Window(nil), p.Windows...)
	for i := range out {
		out[i].Origin = "local_history" // PRIV-09: the status-line snapshot (Origin is not saved)
		out[i].recent = append([]Sample(nil), p.recent[out[i].Kind]...)
		out[i].recent = trueSamples(out[i]) // a snapshot saved before readings were settled
	}
	return out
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
	// AnsweredAt: when a response reported the numbers now shared; nil when they are only known from
	// a session's first sight, which says nothing about their age.
	AnsweredAt *time.Time `json:"answeredAt,omitempty"`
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
	return ccReportedUsage{Kind: w.Kind, Used: used, ResetsAt: w.ResetsAt, USD: w.UsedUSD, LimitUSD: w.LimitUSD}
}

func (u ccReportedUsage) same(o ccReportedUsage) bool {
	return u.Kind == o.Kind && equalAmount(u.Used, o.Used) && equalAmount(u.USD, o.USD) && equalAmount(u.LimitUSD, o.LimitUSD) && sameOrUnknownCycle(u.ResetsAt, o.ResetsAt)
}

func equalAmount(a, b *float64) bool { return a == b || a != nil && b != nil && *a == *b }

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

// omits detects a response that drops a running window. Each omitted window must still
// match this session's last report or already be absent from the shared reading.
func (r ccSessionReading) omits(us []ccReportedUsage, shared []Window, now time.Time) bool {
	if len(us) == 0 {
		return false
	}
	omitted := false
	for _, old := range r.Windows {
		if expired(old.ResetsAt, now) || slices.ContainsFunc(us, func(u ccReportedUsage) bool { return u.Kind == old.Kind }) {
			continue
		}
		if cur := windowOf(shared, old.Kind); cur != nil && !old.same(reportedUsage(*cur)) {
			return false
		}
		omitted = true
	}
	return omitted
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

// shareReading collects what one render is evidence of and applies decideDisplay's answer. snap
// carries the rendering session's own windows; on return it carries those of its endpoint's pool,
// with their history and evidence.
func shareReading(prev *ccSnapshot, snap *ccSnapshot, now time.Time) {
	own := snap.Windows
	seen := now.UTC().Truncate(time.Millisecond) // the precision a reading is saved with
	usage := make([]ccReportedUsage, len(own))
	for i, w := range own {
		usage[i] = reportedUsage(w)
	}
	endpoint, account, ref := snap.Harness.Endpoint, "", ""
	if snap.Identity != nil {
		account = snap.Identity.Ref
	}
	if endpoint == "" {
		ref = account // the signed-in Claude account pays for nothing on another endpoint
	}
	base, switched := ccPool{Endpoint: endpoint}, false
	var readings []ccSessionReading
	if prev != nil {
		readings = prev.Readings
		for _, p := range prev.pools() {
			// Another subscription, also when another endpoint is the first to render under it: its
			// predecessor's numbers and history say nothing about it.
			changed := p.Endpoint == "" && p.Ref != "" && account != "" && p.Ref != account
			switch {
			case p.Endpoint == endpoint:
				base, switched = p, changed
			case !changed && len(p.Windows) > 0 && now.Sub(p.ObservedAt) < ccSessionAge && len(snap.Pools) < ccPoolsKept:
				snap.Pools = append(snap.Pools, p.stored())
			}
		}
	}
	snap.WindowsRef = ref
	if ref == "" && endpoint == "" {
		// The account cannot be read just now. The windows are still its, and so is what is reported
		// meanwhile: numbers without an account would pass for the next one's after a switch.
		ref = base.Ref
		snap.WindowsRef = ref
	}

	reading := ccSessionReading{Key: snap.SessionKey, ObservedAt: snap.ObservedAt, Since: seen, Ref: ref, Windows: usage, Endpoint: SessionKey(endpoint)}
	var mine *ccSessionReading
	others := make([]ccSessionReading, 0, len(readings))
	for _, r := range readings {
		switch {
		case r.is(reading):
			mine = &r
		case r.Key != "" && now.Sub(r.ObservedAt) < ccSessionAge:
			others = append(others, r)
		}
	}
	repeat := mine != nil && mine.repeats(usage, now)
	if repeat && mine.omits(usage, base.Windows, now) && !slices.ContainsFunc(own, func(w Window) bool {
		cur := windowOf(base.Windows, w.Kind)
		return cur == nil || !reportedUsage(w).same(reportedUsage(*cur))
	}) {
		// Trusted only while its other numbers are the shared ones: an idle session's old numbers
		// must not become current because a window went missing beside them.
		repeat = false
	}
	fresh := mine != nil && !repeat
	reading.Answered = fresh
	if repeat { // also a render without windows: what the session reported before still stands
		reading.Since, reading.Unproven, reading.Ref, reading.Windows = mine.Since, mine.Unproven, mine.Ref, mine.Windows
		reading.Answered = mine.Answered
	} else if slices.ContainsFunc(usage, func(u ccReportedUsage) bool { return !expired(u.ResetsAt, now) }) && mine == nil {
		// One process can change its session id (/clear) and carry old numbers along. From a session
		// not seen before, or no longer remembered, exactly another session's report is that report
		// again. A known session's changed numbers are its own response, whatever others reported.
		for _, r := range others {
			if r.Endpoint == reading.Endpoint && r.repeats(usage, now) {
				reading.Since, reading.Unproven, reading.Ref, reading.Answered = r.Since, r.Unproven, r.Ref, r.Answered
				repeat, fresh = true, false
				break
			}
		}
	}
	said := map[string]windowSaid{}
	for _, kind := range ccKinds {
		switch {
		case windowOf(own, kind) != nil && fresh:
			said[kind] = saidResponse
		case windowOf(own, kind) != nil && repeat:
			said[kind] = saidRepeat
		case windowOf(own, kind) != nil:
			said[kind] = saidFirstSight
		case fresh && len(own) > 0:
			said[kind] = saidOmitted
		}
	}
	if fresh {
		// A new response settles what was open: numbers first seen before it are older.
		for i := range others {
			others[i].Unproven = others[i].Unproven && others[i].Endpoint != reading.Endpoint
		}
	}

	decided := decideDisplay(base.reading(), displayAttempt{ok: true, windows: own, observedAt: seen, endpoint: endpoint,
		sessions: &sessionEvidence{said: said, report: reading, others: others, subscription: ref}},
		now, displayBoundary{accountChanged: switched})
	reading.Unproven = reading.Unproven || decided.unordered
	if base.Ref == "" && decided.carried && !fresh {
		// Recorded before any account was known; only a response under this one binds them.
		snap.WindowsRef, snap.Unbound = "", ref != ""
	}
	if reading.Key != "" {
		others, reading.Key = makeRoom(others, reading, mine != nil, now)
	}
	if reading.Key != "" {
		snap.Readings = append(snap.Readings, reading)
	}
	snap.Readings = append(snap.Readings, others...)
	rememberElsewhere(prev, snap)
	snap.Windows, snap.Evidence, snap.Conflict, snap.Recent = decided.windows, decided.backing, decided.disputed, nil
	for _, w := range decided.windows {
		if len(w.recent) > 0 {
			if snap.Recent == nil {
				snap.Recent = map[string][]Sample{}
			}
			snap.Recent[w.Kind] = w.recent
		}
	}
}

// ccElsewhereKept is about 5 KB of the snapshot's budget.
const ccElsewhereKept = 512

// elsewhereKey is the part of a session key that Elsewhere holds. Two sessions sharing it is
// improbable, and costs the second its windows, never the first its answer.
func elsewhereKey(key string) string { return key[:min(8, len(key))] }

// rememberElsewhere notes in snap.Elsewhere the sessions last seen on a custom endpoint whose reading
// there snap no longer holds, so that they are not taken for sessions never seen and given Claude's
// windows (issue 2825). A session leaves the list when it renders again and its reading is kept, or
// when it renders on Claude's own endpoint. The oldest go when the list is full, and from then on a
// session without a reading may be one of them.
func rememberElsewhere(prev, snap *ccSnapshot) {
	var seen []ccSessionReading // the newest of each session
	see := func(r ccSessionReading) {
		i := slices.IndexFunc(seen, func(x ccSessionReading) bool { return x.Key == r.Key })
		switch {
		case r.Key == "":
		case i < 0:
			seen = append(seen, r)
		case r.ObservedAt.After(seen[i].ObservedAt):
			seen[i] = r
		}
	}
	var list []string
	if prev != nil {
		snap.ElsewhereFull = prev.ElsewhereFull
		list = strings.Fields(prev.Elsewhere)
		for _, r := range prev.Readings {
			if r.Key != snap.SessionKey {
				see(r)
			}
		}
		for _, x := range prev.Sessions { // also a session whose reading was never kept
			if x.Key != snap.SessionKey {
				see(ccSessionReading{Key: x.Key, ObservedAt: x.ObservedAt, Endpoint: SessionKey(x.Harness.Endpoint)})
			}
		}
	}
	see(ccSessionReading{Key: snap.SessionKey, ObservedAt: snap.ObservedAt, Endpoint: SessionKey(snap.Harness.Endpoint)})
	for _, r := range seen {
		key := elsewhereKey(r.Key)
		dropped := r.Endpoint != "" && !slices.ContainsFunc(snap.Readings, r.is)
		listed := slices.Contains(list, key)
		if dropped && !listed {
			list = append(list, key)
		} else if listed && !dropped && r.Key == snap.SessionKey {
			list = slices.DeleteFunc(list, func(x string) bool { return x == key })
		}
	}
	if n := len(list) - ccElsewhereKept; n > 0 {
		list, snap.ElsewhereFull = list[n:], true
	}
	snap.Elsewhere = strings.Join(list, " ")
}

// ccKinds are the windows Claude Code reports, in the order they are shared.
var ccKinds = []string{"five_hour", "weekly", "spend"}

// reading is p as decideDisplay takes it, each window with its history.
func (p ccPool) reading() displayReading {
	ws := slices.Clone(p.Windows)
	for i := range ws {
		ws[i].recent = p.recent[ws[i].Kind]
	}
	return displayReading{windows: ws, endpoint: p.Endpoint, backing: p.Evidence}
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
		dup := slices.ContainsFunc(others, func(y ccSessionReading) bool {
			return !y.is(x) && y.Endpoint == x.Endpoint && !y.Unproven && y.repeats(x.Windows, now)
		})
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
	was, is := reportedUsage(cur), reportedUsage(w)
	if !equalAmount(was.LimitUSD, is.LimitUSD) && (was.USD == nil || is.USD == nil || *is.USD <= *was.USD) {
		// Under another limit the used share moves without any use (issue 2649): only more spent is newer.
		return false
	}
	return was.below(is)
}

// disputes: an open session's numbers for the same window and reset differ from the shared ones, by
// however little and also when they are known to be older. An unproven one disputes another reset too.
func disputes(r ccSessionReading, shared []Window, ref string, now time.Time) bool {
	if now.Sub(r.ObservedAt) > ccSessionLive || r.Ref != "" && ref != "" && r.Ref != ref {
		return false
	}
	for _, w := range shared {
		u, ok := r.window(w.Kind)
		if !ok || u.Used == nil || expired(u.ResetsAt, now) {
			continue
		}
		s := reportedUsage(w)
		same := sameOrUnknownCycle(u.ResetsAt, s.ResetsAt)
		if s.Used == nil || same && !u.same(s) || !same && r.Unproven {
			return true
		}
	}
	return false
}

// claudeSessionAnswers is what Claude Code's sessions proved for the subscription a saved-login
// reading is of (#3166): the shared windows of Claude's own endpoint, while the account signed in
// there is that one, each at the time of the response that reported it and never of a render. A
// disputed window is returned marked: it decides nothing on screen, and a fall in it still brings
// the next login read forward. Another provider's account key is hashed apart, so it proves nothing.
func claudeSessionAnswers(p Paths, provider string, meta readerMetadata) []Window {
	if p.Cache == "" || meta.AccountKey == "" || IdentityOff() {
		return nil
	}
	b, status := readBounded(snapshotPath(p.Cache), 64<<10)
	var s ccSnapshot
	if status != "" || json.Unmarshal(b, &s) != nil || s.SchemaVersion != 1 {
		return nil
	}
	admission := admissionFor(p)
	state := admission.State()
	if !state.Allows(provider, consent.Local, admission.Mode()) || !state.CaptureAllowed(s.Admission, consent.ScopeClaudeLocalHistory) {
		return nil
	}
	id, pool := s.Identity, s.pool("")
	if id == nil || pool.Ref == "" || pool.Ref != id.Ref || id.AccountKey != meta.AccountKey || id.OrganizationKey != meta.OrganizationKey {
		return nil
	}
	var out []Window
	for _, w := range pool.shared() {
		if at := pool.Evidence[w.Kind].AnsweredAt; at != nil {
			w.ObservedAt, w.ScopeKnown, w.fromSession, w.disputed = *at, true, true, pool.Conflict
			out = append(out, w)
		}
	}
	return out
}

// planWideWindow: a limit of the whole plan, the only kind a session and the saved login both report.
func planWideWindow(w Window) bool { return w.ScopeKnown && w.Limit == "" && len(w.ModelIDs) == 0 }

// mergeClaudeAnswers is the one place that chooses between the two routes of a Claude subscription:
// for one window the newest proven answer counts, up or down. A window only one route has stays,
// except that a session's five-hour or weekly window the login reading lacks needs the newer answer:
// an older one is what the login reading no longer reports. a.Windows must be the caller's own copy.
func mergeClaudeAnswers(a *Account, answers []Window) {
	for _, s := range answers {
		if s.disputed {
			continue
		}
		i := slices.IndexFunc(a.Windows, func(w Window) bool { return w.Kind == s.Kind && planWideWindow(w) })
		switch {
		case i >= 0:
			if s.ObservedAt.After(quotaWindowObservedAt(a.Windows[i], a.ObservedAt)) {
				a.Windows[i] = s
			}
		case s.Kind == "spend" || s.ObservedAt.After(a.ObservedAt):
			a.Windows = append(a.Windows, s)
		}
	}
}

// fallAt (#3166): a session answered, after the login reading, with less used than it found in the
// same cycle. The next login read is then due at the five-minute floor instead of after its interval
// of up to 30 minutes. The floor and a later reservation still hold, and the read it brings is newer
// than the answer, so one answer gives one early read.
func (s *readerState) fallAt(p Paths, provider string) (time.Time, bool) {
	if s.Failures != 0 || s.AttemptedAt.IsZero() {
		return time.Time{}, false
	}
	fell := slices.ContainsFunc(s.Entries, func(e readerEntry) bool {
		if e.Status != "ok" || e.Account == nil || !captureAllowed(p, provider, e.Admission, false) {
			return false
		}
		return slices.ContainsFunc(claudeSessionAnswers(p, provider, e.Metadata), func(w Window) bool {
			return w.ObservedAt.After(e.AttemptedAt) && slices.ContainsFunc(e.Account.Windows, func(old Window) bool {
				return old.Kind == w.Kind && planWideWindow(old) && old.UsedPercent != nil && w.UsedPercent != nil &&
					*old.UsedPercent-*w.UsedPercent >= recentMinRise && sameOrUnknownCycle(old.ResetsAt, w.ResetsAt)
			})
		})
	})
	if !fell {
		return time.Time{}, false
	}
	gate, err := loadReaderAttempt(p.Cache, provider)
	if err != nil {
		return time.Time{}, false
	}
	next := s.AttemptedAt.Add(5 * time.Minute)
	if !gate.Equal(s.NextAttemptAt) && gate.After(next) {
		next = gate
	}
	return next.UTC(), true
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
