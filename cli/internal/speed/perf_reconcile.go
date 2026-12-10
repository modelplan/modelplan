// SPDX-License-Identifier: MIT
package speed

import (
	"database/sql"
	"encoding/json"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"
)

// One-time repairs of saved usage against the rows the tool's database still holds (AUD-04, AUD-05).
//
// Saved usage is aggregated per local day and model, so a writer's accounting mistake cannot be undone
// request by request. It is undone per bucket, and only where the database vouches for the whole bucket:
// every request the bucket holds is still a row of it, the bucket's stored figure is exactly what one
// accounting (the stale one or the current one) gives for those rows, and the bucket provably came from
// this database (below). Anything else (a replaced, switched or pruned database, a day the upgrade split
// between two writers, a ledger without provenance) is ambiguous and is left exactly as stored; nothing is
// fabricated for a request the database no longer holds.
//
// Provenance, proved apart for each saved ledger (macrev2-1591-1/2):
//   - live and long: the live cursor of this path still anchors the same request (a replaced database is
//     never repaired), the bucket's day is after every request another cursor of the source counted (a
//     database read at another path; a cursor goes only with its rows, so a day inside the live window
//     has all of them), after a reset still in progress, inside the live window, and for the long ledger
//     not before the live ledger's own start; and the per-session view agrees request for request (the
//     tool's own session ids: a database that merely coincides in day, model, count and figure holds
//     other sessions).
//   - imported: the span records the database it read (path key, last row and that row's anchor), and that
//     row is still the same request. An import saved without it (an earlier build) has no provenance and
//     is left as saved; one from another database waits.
//
//   - reconInput, ZCode (zcode-db/2): the uncached input. The writer between #1382 and #1561 saved input
//     already split from the cache while still stamped zcode-db/1; the in-place migration then took the
//     cache out a second time. The stale figure is that second subtraction, the current one the first.
//   - reconOutput, OpenCode (opencode-db/2): the output. Before #1433 the part of a reported total the
//     buckets leave unexplained was counted as output; since then it is kept apart as an unclassified total.
//
// Order and retry. The long and the imported ledger are repaired and written first, the live ledger last,
// and the live ledger's stamp is set only in that last step. When a secondary ledger cannot be read or
// written the run repairs nothing in the live ledger and does not scan (no request is counted meanwhile),
// so the next run sees the same buckets and repeats. Until the live stamp is set, an imported ledger that
// cannot be read holds the live ledger the same way (macrev2-1591-3). Every repair is idempotent (a bucket
// that already equals the current accounting only stamps), so a repeat never counts anything twice. The
// imported ledger carries its own stamp: an older build that rewrites it drops the stamp (and the span's
// database record, so it is then left as saved).
//
// Own migration of our stored ledgers; the references (ccusage zcode parser.rs row_to_entry, ccusage
// opencode parser.rs) only fix the row semantics.

type reconMode int

const (
	reconInput reconMode = iota
	reconOutput
)

const (
	reconStampZCode    = "zcode-input/1"
	reconStampOpenCode = "opencode-output/1"
	reconUnverified    = ":unverified"
)

// reconFig: what a writer stores for one request.
type reconFig struct {
	in, total *int64 // uncached input; the recorded total (nil: not kept)
	out       int64
}

// reconReq: one request of the database as the stale and the current writer count it.
type reconReq struct {
	start, end   int64
	model        string
	session      string
	stale, fresh reconFig
}

// reconTarget: one stored aggregate that may hold requests of a bucket.
type reconTarget struct {
	day, model string
	requests   int
	out        *int64
	kinds      *TokenKinds
	stamp      func() // runs when the bucket is vouched for; nil: nothing to stamp
}

type reconBucket struct{ day, model string }

func bucketOf(start int64, model string) reconBucket {
	return reconBucket{day(time.UnixMilli(start)), clip(model)}
}

func sumPtr(dst *int64, n *int64) bool {
	if n == nil {
		return false
	}
	*dst += *n
	return true
}

// reconcileBuckets repairs the vouched buckets of targets from reqs and returns the requests of the
// buckets whose figure was replaced (the caller carries the difference into its derived views) and
// whether anything changed.
// vouch, when set, must also accept a bucket's requests.
func reconcileBuckets(mode reconMode, targets []reconTarget, reqs []reconReq, vouch func(reconBucket, []reconReq) bool) (replaced []reconReq, changed bool) {
	byReq := map[reconBucket][]reconReq{}
	for _, r := range reqs {
		if r.start > 0 && clip(r.model) != "" {
			b := bucketOf(r.start, r.model)
			byReq[b] = append(byReq[b], r)
		}
	}
	byTarget := map[reconBucket][]reconTarget{}
	var order []reconBucket
	for _, t := range targets {
		b := reconBucket{t.day, t.model}
		if _, ok := byTarget[b]; !ok {
			order = append(order, b)
		}
		byTarget[b] = append(byTarget[b], t)
	}
	for _, b := range order {
		ts, rs := byTarget[b], byReq[b]
		if len(rs) == 0 {
			continue
		}
		stored, requests := int64(0), 0
		ok := true
		for _, t := range ts {
			requests += t.requests
			switch mode {
			case reconInput:
				ok = ok && t.kinds != nil && sumPtr(&stored, t.kinds.InputTokens)
			case reconOutput:
				stored += *t.out
			}
		}
		if !ok || requests != len(rs) || (vouch != nil && !vouch(b, rs)) {
			continue
		}
		var stale, fresh, total int64
		haveTotal := true
		for _, r := range rs {
			switch mode {
			case reconInput:
				if !sumPtr(&stale, r.stale.in) || !sumPtr(&fresh, r.fresh.in) {
					ok = false
				}
			case reconOutput:
				stale += r.stale.out
				fresh += r.fresh.out
				haveTotal = haveTotal && sumPtr(&total, r.fresh.total)
			}
		}
		if !ok {
			continue
		}
		setTotal := func() {
			// The recorded total of a single aggregate is known exactly; split over several it is not.
			if mode == reconOutput && haveTotal && len(ts) == 1 && ts[0].kinds != nil && ts[0].kinds.TotalTokens == nil {
				n := total
				ts[0].kinds.TotalTokens = &n
				changed = true
			}
		}
		switch {
		case stored == fresh:
			setTotal()
			for _, t := range ts {
				if t.stamp != nil {
					t.stamp()
					changed = true
				}
			}
		case stored == stale && len(ts) == 1:
			// Only a bucket held by one saved row is rewritten: rows kept apart (by grant epoch) cannot be split
			// back request by request, so such a bucket is ambiguous and left as saved (Codex PRRT_kwDOVFx3487BeKv5).
			switch mode {
			case reconInput:
				n := fresh
				ts[0].kinds.InputTokens = &n
			case reconOutput:
				*ts[0].out += fresh - stale
				if ts[0].kinds != nil {
					ts[0].kinds.TotalTokens = nil
				}
				setTotal()
			}
			for _, t := range ts {
				if t.stamp != nil {
					t.stamp()
				}
			}
			replaced = append(replaced, rs...)
			changed = true
		}
	}
	return replaced, changed
}

// perfTargets: the rows of source from minDay on ("": all).
func perfTargets(rows []PerfRow, source, origin, parser, to, minDay string) []reconTarget {
	var out []reconTarget
	for i := range rows {
		r := &rows[i]
		if r.Source != source || r.Origin != origin || (parser != "" && r.Parser != parser) || r.Day < minDay {
			continue
		}
		t := reconTarget{day: r.Day, model: r.Model, requests: r.ObservedRequests, out: &r.ObservedOutputTokens, kinds: &r.TokenKinds}
		if to != "" {
			t.stamp = func() { r.Parser = to }
		}
		out = append(out, t)
	}
	return out
}

func dailyTargets(rows []Daily, source, minDay string) []reconTarget {
	var out []reconTarget
	for i := range rows {
		if r := &rows[i]; r.Source == source && r.Day >= minDay {
			out = append(out, reconTarget{day: r.Day, model: r.Model, requests: r.ObservedRequests, out: &r.ObservedOutputTokens, kinds: &r.TokenKinds})
		}
	}
	return out
}

// readAllRows reads every row a reader returns, a batch at a time.
func readAllRows(db *sql.DB, read func(*sql.DB, int64, []int64) ([]dbRow, error)) ([]dbRow, error) {
	var out []dbRow
	var after int64
	for {
		rows, err := read(db, after, nil)
		if err != nil {
			return nil, err
		}
		for _, r := range rows {
			after = max(after, r.rowid)
		}
		out = append(out, rows...)
		if len(rows) < dbBatch {
			return out, nil
		}
	}
}

// zcodeReconReqs: the stale figure is the one the in-place migration leaves on a row that is already
// split: the cache taken out of the input once more.
func zcodeReconReqs(rows []dbRow) []reconReq {
	out := make([]reconReq, 0, len(rows))
	for _, r := range rows {
		again := r.TokenKinds
		splitZCodeKinds(&again)
		out = append(out, reconReq{start: r.start, end: r.end, model: r.model, session: r.session,
			stale: reconFig{in: again.InputTokens, out: r.out}, fresh: reconFig{in: r.InputTokens, out: r.out}})
	}
	return out
}

// openCodeReconReqs: the stale figure is the output before #1433, which added whatever part of the
// recorded total the classified buckets leave unexplained.
func openCodeReconReqs(rows []dbRow) []reconReq {
	out := make([]reconReq, 0, len(rows))
	for _, r := range rows {
		stale := r.out
		if r.TotalTokens != nil {
			classified := r.out
			for _, n := range []*int64{r.InputTokens, r.CacheReadTokens, r.CacheWriteTokens} {
				if n != nil {
					classified = sat(classified, *n)
				}
			}
			if *r.TotalTokens > classified {
				stale = sat(stale, *r.TotalTokens-classified)
			}
		}
		out = append(out, reconReq{start: r.start, end: r.end, model: r.model, session: r.session,
			stale: reconFig{out: stale}, fresh: reconFig{out: r.out, total: r.TotalTokens}})
	}
	return out
}

type reconSpec struct {
	source, stamp string
	mode          reconMode
	read          func(*sql.DB, int64, []int64) ([]dbRow, error)
	reqs          func([]dbRow) []reconReq
	anchor        string // the query that names a row's identity (as scanDB's)
	from, to      string // the parser of the rows to repair and the one they carry afterwards ("": unchanged)
	imported      bool   // the imported history of the source is repaired too
}

// reconcileFromDB runs spec against the database at path. changed: the ledger must be written. proceed:
// false when a secondary ledger could not be repaired this run; the caller then neither scans nor writes,
// and the next run repeats the repair from the same state.
func (l *PerfLedger) reconcileFromDB(cache, path string, spec reconSpec, now time.Time) (changed, proceed bool) {
	needPerf := !l.Reconciled[spec.stamp]
	var led ImportLedger
	needImported := false
	if spec.imported {
		x, ok := LoadImported(cache)
		switch {
		case !ok && needPerf:
			// Imported history that may still owe its repair cannot be read: the live ledger waits with it
			// (no stamp, no scan), so its first commit never runs ahead of that repair (macrev2-1591-3).
			return false, false
		case ok && !x.Reconciled[spec.stamp]:
			if c, has := x.Coverage[spec.source]; has && !c.Through.IsZero() {
				led, needImported = x, true
			}
		}
	}
	// Identity: the live and long ledgers are repaired only from the database the live reader is following
	// now, i.e. the request at its watermark is still the one it anchored. Without a cursor there is nothing
	// to compare yet (the next run has one); a mismatch is a replaced database and is never repaired.
	key := spec.source + ":" + fileKey(path)
	c, had := l.Stores[key]
	needLive := needPerf && had && c.RowID > 0 && c.Anchor != ""
	if !needLive && !needImported {
		return false, true
	}
	db, err := openRO(path)
	if err != nil {
		return false, true
	}
	defer db.Close()
	if needLive {
		at, err := anchorOf(db, spec.anchor, c.RowID)
		if err != nil {
			return false, true
		}
		if at != c.Anchor {
			if l.Reconciled == nil {
				l.Reconciled = map[string]bool{}
			}
			l.Reconciled[spec.stamp], l.Reconciled[spec.stamp+reconUnverified] = true, true
			changed, needLive = true, false
		}
	}
	if !needLive && !needImported {
		return changed, true
	}
	all, err := readAllRows(db, spec.read)
	if err != nil {
		return changed, true
	}
	// Secondary ledgers first, each written before the live ledger can claim the repair is done.
	if needImported && !l.repairImported(cache, path, db, spec, &led, all) && needPerf {
		return false, false
	}
	if !needLive {
		return changed, true
	}
	floor := l.provenFloor(spec.source, key, now)
	since := max(l.Since.UnixMilli(), l.start(spec.source).UnixMilli())
	seen := map[string]bool{}
	var rows []dbRow
	for _, r := range all {
		if r.rowid <= c.RowID && !slices.Contains(c.Pending, r.rowid) && r.start > 0 && r.end > 0 && r.start >= since && !seen[r.key] {
			seen[r.key] = true
			rows = append(rows, r)
		}
	}
	reqs := spec.reqs(rows)
	vouch := l.sessionsVouch(spec.source)
	long, ok := LoadLong(cache)
	if !ok {
		return false, false
	}
	if !long.Since.IsZero() {
		// A long ledger older than the live one also holds days the live ledger never saw (its cursors are gone).
		longFloor := floor
		if long.Since.Before(l.Since) {
			longFloor = max(longFloor, nextDay(day(l.Since)))
		}
		if _, ch := reconcileBuckets(spec.mode, dailyTargets(long.Rows, spec.source, longFloor), reqs, vouch); ch || long.zsplit {
			b, _ := json.Marshal(long)
			if write(LongPath(cache), append(b, '\n')) != nil {
				return false, false
			}
		}
	}
	if replaced, ok := reconcileBuckets(spec.mode, perfTargets(l.Rows, spec.source, "", spec.from, spec.to, floor), reqs, vouch); ok {
		l.reconcileDerived(spec.source, spec.mode, replaced)
	}
	if l.Reconciled == nil {
		l.Reconciled = map[string]bool{}
	}
	l.Reconciled[spec.stamp] = true
	return true, true
}

// provenFloor: the first local day whose saved requests of source can only have come from the database of
// cursor key. Not before the live window (an older day's cursors are gone with its live rows); after the
// newest request any other cursor of the source counted (a database at another path, macrev2-1591-2), and
// after the requests counted before a reset of this cursor that is still being re-read.
func (l *PerfLedger) provenFloor(source, key string, now time.Time) string {
	floor := day(now.Add(-PerfKeep))
	after := func(ms int64) {
		if ms > 0 {
			floor = max(floor, nextDay(day(time.UnixMilli(ms))))
		}
	}
	after(l.Stores[key].ResetMark)
	for k, c := range l.Stores {
		if k != key && strings.HasPrefix(k, source+":") {
			after(c.Mark)
			after(c.ResetMark)
		}
	}
	return floor
}

// sessionsVouch: the per-session view agrees with a bucket's requests: for its day and model, the saved
// sessions hold exactly the requests of the bucket that carry their session id, and no others. Session
// ids are the tool's own, so a database that coincides only in day, model, count and figure does not vouch.
func (l *PerfLedger) sessionsVouch(source string) func(reconBucket, []reconReq) bool {
	return func(b reconBucket, rs []reconReq) bool {
		want := map[string]int{}
		for _, r := range rs {
			want[fileKey(source+":"+r.session)]++
		}
		got := map[string]int{}
		for _, s := range l.Sessions {
			if s.Source != source {
				continue
			}
			for _, d := range s.Days {
				if d.Day == b.day && d.Model == b.model && d.ObservedRequests > 0 {
					got[s.Key] += d.ObservedRequests
				}
			}
		}
		return maps.Equal(want, got)
	}
}

// repairImported repairs the imported history of spec.source from db when the span proves it was imported
// from it: the span records the path key, the last row the import read and that row's anchor, and the row
// is still the same request. Only requests up to that row are evidence. A span without that record has no
// provenance: it is stamped and left as saved. One recorded from another database waits, unstamped.
// It returns false when the ledger could not be written.
func (l *PerfLedger) repairImported(cache, path string, db *sql.DB, spec reconSpec, led *ImportLedger, all []dbRow) bool {
	cov := led.Coverage[spec.source]
	m := cov.DB
	if led.Reconciled == nil {
		led.Reconciled = map[string]bool{}
	}
	unverified := func() bool {
		led.Reconciled[spec.stamp], led.Reconciled[spec.stamp+reconUnverified] = true, true
		return writeImported(cache, *led) == nil
	}
	if m == nil || m.RowID <= 0 || m.Anchor == "" || len(m.Buckets) == 0 {
		return unverified()
	}
	if m.Key != fileKey(path) {
		return true // imported from a database at another path: not this one's to repair
	}
	if at, err := anchorOf(db, spec.anchor, m.RowID); err != nil || at != m.Anchor {
		return true // replaced since the import, or unreadable now
	}
	cleared := l.cleared.floor(spec.source)
	seen := map[string]bool{}
	var rows []dbRow
	for _, r := range all {
		t := time.UnixMilli(r.start)
		if r.rowid <= m.RowID && r.start > 0 && r.end > 0 && !t.Before(cov.From) && t.Before(cov.Through) && !t.Before(cleared) && !seen[r.key] {
			seen[r.key] = true
			rows = append(rows, r)
		}
	}
	// Request identity: every bucket the import recorded that the database still has rows for must hold
	// exactly the recorded requests (their id sums agree). A copy that shares the watermark request but
	// holds other requests in any such bucket is not the database that was read: nothing of the source is
	// repaired, and the saved rows stay as they are.
	sums := map[string]uint64{}
	for _, r := range rows {
		b := bucketOf(r.start, r.model)
		sums[b.day+"|"+b.model] += importIDSum(r.key)
	}
	for k, n := range sums {
		if want, ok := m.Buckets[k]; ok && want != strconv.FormatUint(n, 16) {
			return unverified()
		}
	}
	vouch := func(b reconBucket, _ []reconReq) bool {
		n, ok := sums[b.day+"|"+b.model]
		return ok && m.Buckets[b.day+"|"+b.model] == strconv.FormatUint(n, 16)
	}
	reconcileBuckets(spec.mode, perfTargets(led.Rows, spec.source, OriginImport, "", "", ""), spec.reqs(rows), vouch)
	led.Reconciled[spec.stamp] = true
	return writeImported(cache, *led) == nil
}

// reconcileDerived carries the replaced requests into the hourly and per-session views. An aggregate whose
// every request was replaced takes the exact recorded total of them (OpenCode); any other keeps none. The
// requests are gathered per aggregate first, so an hour compacted into one source-wide row takes the union
// of every model replaced in it (macrev2-1591-4).
func (l *PerfLedger) reconcileDerived(source string, mode reconMode, replaced []reconReq) {
	type group struct {
		n          int
		delta      int64
		total      int64
		totalKnown bool
	}
	hours := map[int]*group{}
	sessions := map[[2]int]*group{}
	var hourOrder []int
	var sessOrder [][2]int
	add := func(g *group, r reconReq, delta int64) {
		g.n++
		g.delta += delta
		if r.fresh.total == nil {
			g.totalKnown = false
		} else {
			g.total += *r.fresh.total
		}
	}
	for _, r := range replaced {
		var delta int64
		switch mode {
		case reconInput:
			if r.fresh.in == nil || r.stale.in == nil {
				continue
			}
			delta = *r.fresh.in - *r.stale.in
		case reconOutput:
			delta = r.fresh.out - r.stale.out
		}
		model := clip(r.model)
		// The hour's row of the model, else the hour's compacted row (all models).
		hour, hi := localHour(time.UnixMilli(r.end)), -1
		for i := range l.Hourly {
			if h := &l.Hourly[i]; h.Hour == hour && h.Source == source {
				if h.Model == model {
					hi = i
					break
				}
				if h.Model == "" && hi < 0 {
					hi = i
				}
			}
		}
		if hi >= 0 {
			if hours[hi] == nil {
				hours[hi] = &group{totalKnown: true}
				hourOrder = append(hourOrder, hi)
			}
			add(hours[hi], r, delta)
		}
		key, d := fileKey(source+":"+r.session), day(time.UnixMilli(r.start))
		for i := range l.Sessions {
			s := &l.Sessions[i]
			if s.Source != source || s.Key != key {
				continue
			}
			for j := range s.Days {
				if x := &s.Days[j]; x.Day == d && x.Model == model {
					k := [2]int{i, j}
					if sessions[k] == nil {
						sessions[k] = &group{totalKnown: true}
						sessOrder = append(sessOrder, k)
					}
					add(sessions[k], r, delta)
					break
				}
			}
		}
	}
	apply := func(g *group, requests int, out *int64, kinds *TokenKinds) {
		switch mode {
		case reconInput:
			if kinds != nil && kinds.InputTokens != nil {
				n := max(0, *kinds.InputTokens+g.delta)
				kinds.InputTokens = &n
			}
		case reconOutput:
			*out = max(0, *out+g.delta)
			if kinds != nil {
				kinds.TotalTokens = nil
				if g.totalKnown && requests == g.n {
					n := g.total
					kinds.TotalTokens = &n
				}
			}
		}
	}
	for _, i := range hourOrder {
		h := &l.Hourly[i]
		apply(hours[i], h.ObservedRequests, &h.ObservedOutputTokens, &h.TokenKinds)
	}
	for _, k := range sessOrder {
		x := &l.Sessions[k[0]].Days[k[1]]
		apply(sessions[k], x.ObservedRequests, &x.ObservedOutputTokens, x.Kinds)
	}
}
