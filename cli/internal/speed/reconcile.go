// SPDX-License-Identifier: MIT
package speed

import (
	"database/sql"
	"encoding/json"
	"slices"
	"time"
)

// One-time repairs of saved usage against the rows the tool's database still holds (AUD-04, AUD-05).
//
// Saved usage is aggregated per local day and model, so a writer's accounting mistake cannot be undone
// request by request. It is undone per bucket, and only where the database vouches for the whole bucket:
// the database is the one the live reader has been following (its cursor's anchor row is still there),
// every request the bucket holds is still a row of it, and the bucket's stored figure is exactly what one
// accounting (the stale one or the current one) gives for those rows. Anything else (a replaced or pruned
// database, a day the upgrade split between two writers) is ambiguous and is left exactly as stored;
// nothing is fabricated for a request the database no longer holds.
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
// so the next run sees the same buckets and repeats. Every repair is idempotent (a bucket that already
// equals the current accounting only stamps), so a repeat never counts anything twice. The imported
// ledger carries its own stamp: an older build that rewrites it drops the stamp and the repair runs again.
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
	parserOpenCodeV1   = "opencode-db/1"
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
func reconcileBuckets(mode reconMode, targets []reconTarget, reqs []reconReq) (replaced []reconReq, changed bool) {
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
		if !ok || requests != len(rs) {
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
		case stored == stale:
			switch mode {
			case reconInput:
				n := fresh
				ts[len(ts)-1].kinds.InputTokens = &n
			case reconOutput:
				*ts[0].out += fresh - stale
				if len(ts) == 1 && ts[0].kinds != nil {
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

func perfTargets(rows []PerfRow, source, origin, parser, to string) []reconTarget {
	var out []reconTarget
	for i := range rows {
		r := &rows[i]
		if r.Source != source || r.Origin != origin || (parser != "" && r.Parser != parser) {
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

func dailyTargets(rows []Daily, source string) []reconTarget {
	var out []reconTarget
	for i := range rows {
		if r := &rows[i]; r.Source == source {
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
func (l *PerfLedger) reconcileFromDB(cache, path string, spec reconSpec) (changed, proceed bool) {
	needPerf := !l.Reconciled[spec.stamp]
	unverified := l.Reconciled[spec.stamp+reconUnverified]
	var led ImportLedger
	needImported := false
	if spec.imported && !unverified {
		if x, ok := LoadImported(cache); ok && !x.Reconciled[spec.stamp] {
			if c, has := x.Coverage[spec.source]; has && !c.Through.IsZero() {
				led, needImported = x, true
			}
		}
	}
	if !needPerf && !needImported {
		return false, true
	}
	db, err := openRO(path)
	if err != nil {
		return false, true
	}
	defer db.Close()
	// Identity: the repair trusts the database only while it is the one the live reader has been following,
	// i.e. the request at its watermark is still the one it anchored. Without a cursor there is nothing
	// to compare yet (the next run has one); a mismatch is a replaced database and is never repaired.
	c, had := l.Stores[spec.source+":"+fileKey(path)]
	if !had || c.RowID <= 0 || c.Anchor == "" {
		return false, true
	}
	at, err := anchorOf(db, spec.anchor, c.RowID)
	if err != nil {
		return false, true
	}
	if at != c.Anchor {
		if l.Reconciled == nil {
			l.Reconciled = map[string]bool{}
		}
		l.Reconciled[spec.stamp], l.Reconciled[spec.stamp+reconUnverified] = true, true
		return true, true
	}
	all, err := readAllRows(db, spec.read)
	if err != nil {
		return false, true
	}
	var reqs []reconReq
	if needPerf {
		since := max(l.Since.UnixMilli(), l.start(spec.source).UnixMilli())
		seen := map[string]bool{}
		var rows []dbRow
		for _, r := range all {
			if r.rowid <= c.RowID && !slices.Contains(c.Pending, r.rowid) && r.start > 0 && r.end > 0 && r.start >= since && !seen[r.key] {
				seen[r.key] = true
				rows = append(rows, r)
			}
		}
		reqs = spec.reqs(rows)
		// Secondary ledger first, written before the live ledger can claim the repair is done.
		long, ok := LoadLong(cache)
		if !ok {
			return false, false
		}
		if !long.Since.IsZero() {
			if _, ch := reconcileBuckets(spec.mode, dailyTargets(long.Rows, spec.source), reqs); ch || long.zsplit {
				b, _ := json.Marshal(long)
				if write(LongPath(cache), append(b, '\n')) != nil {
					return false, false
				}
			}
		}
	}
	if needImported {
		cov := led.Coverage[spec.source]
		cleared := l.cleared.floor(spec.source)
		seen := map[string]bool{}
		var rows []dbRow
		for _, r := range all {
			t := time.UnixMilli(r.start)
			if r.start > 0 && r.end > 0 && !t.Before(cov.From) && t.Before(cov.Through) && !t.Before(cleared) && !seen[r.key] {
				seen[r.key] = true
				rows = append(rows, r)
			}
		}
		reconcileBuckets(spec.mode, perfTargets(led.Rows, spec.source, OriginImport, "", ""), spec.reqs(rows))
		if led.Reconciled == nil {
			led.Reconciled = map[string]bool{}
		}
		led.Reconciled[spec.stamp] = true
		if writeImported(cache, led) != nil {
			return false, false
		}
	}
	if needPerf {
		l.repairLive(spec, reqs)
	}
	return needPerf, true
}

// repairLive repairs the live ledger's buckets from reqs and sets the stamp. It runs last.
func (l *PerfLedger) repairLive(spec reconSpec, reqs []reconReq) {
	if replaced, ok := reconcileBuckets(spec.mode, perfTargets(l.Rows, spec.source, "", spec.from, spec.to), reqs); ok {
		l.reconcileDerived(spec.source, spec.mode, replaced)
	}
	if l.Reconciled == nil {
		l.Reconciled = map[string]bool{}
	}
	l.Reconciled[spec.stamp] = true
}

// reconcileDerived carries the replaced requests into the hourly and per-session views. An aggregate whose
// every request was replaced takes the exact recorded total of them (OpenCode); any other keeps none.
func (l *PerfLedger) reconcileDerived(source string, mode reconMode, replaced []reconReq) {
	type group struct {
		n          int
		delta      int64
		total      int64
		totalKnown bool
	}
	hours := map[[2]string]*group{}
	sessions := map[[3]string]*group{}
	var hourOrder [][2]string
	var sessOrder [][3]string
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
		hk := [2]string{localHour(time.UnixMilli(r.end)), model}
		sk := [3]string{fileKey(source + ":" + r.session), day(time.UnixMilli(r.start)), model}
		if hours[hk] == nil {
			hours[hk] = &group{totalKnown: true}
			hourOrder = append(hourOrder, hk)
		}
		if sessions[sk] == nil {
			sessions[sk] = &group{totalKnown: true}
			sessOrder = append(sessOrder, sk)
		}
		for _, g := range []*group{hours[hk], sessions[sk]} {
			g.n++
			g.delta += delta
			if r.fresh.total == nil {
				g.totalKnown = false
			} else {
				g.total += *r.fresh.total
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
	for _, hk := range hourOrder {
		for _, want := range []string{hk[1], ""} {
			done := false
			for i := range l.Hourly {
				if h := &l.Hourly[i]; h.Hour == hk[0] && h.Source == source && h.Model == want {
					apply(hours[hk], h.ObservedRequests, &h.ObservedOutputTokens, &h.TokenKinds)
					done = true
					break
				}
			}
			if done {
				break
			}
		}
	}
	for _, sk := range sessOrder {
		for i := range l.Sessions {
			s := &l.Sessions[i]
			if s.Source != source || s.Key != sk[0] {
				continue
			}
			for j := range s.Days {
				if x := &s.Days[j]; x.Day == sk[1] && x.Model == sk[2] {
					apply(sessions[sk], x.ObservedRequests, &x.ObservedOutputTokens, x.Kinds)
					break
				}
			}
		}
	}
}
