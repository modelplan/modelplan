package speed

import (
	"strings"
	"time"
)

// A request counted from a tool's database can turn out to be another source's: an OpenCode claude-agent row names
// its Claude Code session in a session_part that may be written after the row was read (opencode_link_test.go). The
// Claude transcript counts the request, so the ledger takes it out of every aggregate addDBRow put it in, once
// (the cursor's Seen entry is the proof it was counted, and is dropped with it). Only the live ledger is touched, and
// only an aggregate that still holds the request's own figures: an hour compacted past its model, or a row already
// below the request, is left as it is, never driven negative. Older requests, whose Seen entry is gone, stay as saved.

// uncountLinked takes the linked request r out of the ledger when this cursor counted it.
func (l *PerfLedger) uncountLinked(c *DBCursor, source, parser string, r dbRow, since int64) {
	if !l.claudeCounts(r) {
		return
	}
	id := hashID(r.key)
	start, ok := c.Seen[id]
	if !ok {
		return
	}
	delete(c.Seen, id)
	// Seen also holds requests that were never added: older than the ledger, still running, before the grant or nameless.
	if r.end <= 0 || r.start <= 0 || start < since || time.UnixMilli(start).Before(l.start(source)) || clip(r.model) == "" {
		return
	}
	l.subDBRow(source, parser, r)
}

// subDBRow is addDBRow undone: the day row, the hour and the session day the request was added to.
func (l *PerfLedger) subDBRow(source, parser string, r dbRow) {
	at, end := time.UnixMilli(r.start), time.UnixMilli(r.end)
	cfg := config{model: clip(r.model)}
	q := dbRequest(r, cfg, end)
	q.slot = slotted(source)
	epoch := currentEpoch(l.admission, source)
	for i := range l.Rows {
		x := &l.Rows[i]
		if x.Day == day(at) && x.Source == source && x.Model == cfg.model && x.EffortStatus == "unreported" && x.Effort == "" && x.Speed == "" &&
			x.Parser == parser && x.Eligibility == EligibilityV1 && sameEpoch(x.GrantEpoch, epoch) {
			if x.ObservedRequests >= 1 && x.ObservedOutputTokens >= q.out {
				x.ObservedRequests--
				x.ObservedOutputTokens -= q.out
				x.TokenKinds.sub(q.TokenKinds)
				if q.slot {
					x.subSlot(q)
				}
				if x.ObservedRequests == 0 && x.Turns == 0 && x.MixedConfigTurnsExcluded == 0 {
					l.Rows = append(l.Rows[:i], l.Rows[i+1:]...)
				}
			}
			break
		}
	}
	h := localHour(end)
	for i := range l.Hourly {
		x := &l.Hourly[i]
		if x.Hour == h && x.Source == source && x.Model == cfg.model && sameEpoch(x.GrantEpoch, epoch) {
			if x.ObservedRequests >= 1 && x.ObservedOutputTokens >= q.out {
				x.ObservedRequests--
				x.ObservedOutputTokens -= q.out
				x.TokenKinds.sub(q.TokenKinds)
				if x.ObservedRequests == 0 {
					l.Hourly = append(l.Hourly[:i], l.Hourly[i+1:]...)
				}
			}
			break
		}
	}
	if r.session == "" {
		return
	}
	key := fileKey(source + ":" + r.session)
	for i := range l.Sessions {
		s := &l.Sessions[i]
		if s.Key != key || s.Source != source || !sameEpoch(s.GrantEpoch, epoch) {
			continue
		}
		for j := range s.Days {
			x := &s.Days[j]
			if x.Day == day(at) && x.Model == cfg.model && x.EffortStatus == "unreported" && x.Effort == "" && x.Speed == "" {
				if x.ObservedRequests >= 1 && x.ObservedOutputTokens >= q.out {
					x.ObservedRequests--
					x.ObservedOutputTokens -= q.out
					if x.Kinds != nil {
						x.Kinds.sub(q.TokenKinds)
					}
					if x.ObservedRequests == 0 {
						s.Days = append(s.Days[:j], s.Days[j+1:]...)
					}
				}
				break
			}
		}
		if len(s.Days) == 0 {
			l.Sessions = append(l.Sessions[:i], l.Sessions[i+1:]...)
		}
		break
	}
}

// sub takes one request's kinds out of a sum. A kind the sum does not know stays unknown; one the sum cannot cover
// (it holds less than the request) becomes unknown.
func (k *TokenKinds) sub(src TokenKinds) {
	subKind(&k.TotalTokens, src.TotalTokens)
	subKind(&k.ReasoningTokens, src.ReasoningTokens)
	subKind(&k.InputTokens, src.InputTokens)
	subKind(&k.CacheReadTokens, src.CacheReadTokens)
	subKind(&k.CacheWriteTokens, src.CacheWriteTokens)
}

func subKind(dst **int64, src *int64) {
	if *dst == nil || src == nil || *src < 0 {
		return
	}
	if **dst < *src {
		*dst = nil
		return
	}
	x := **dst - *src
	*dst = &x
}

// linkRuleNow is the DBCursor.LinkRule this build writes.
const linkRuleNow = 1

// claudeCounts: the linked request r is in the admitted Claude Code view, so the Claude ledger counts it and OpenCode
// must not (MP-03). With the Claude history denied (or the request older than its grant or last clear) nothing else
// counts it and the OpenCode read the user allowed keeps it. Only consent is asked, never a Claude transcript.
func (l *PerfLedger) claudeCounts(r dbRow) bool {
	return currentEpoch(l.admission, "claude-code") != nil && !time.UnixMilli(r.start).Before(l.start("claude-code"))
}

// reconcileLinks is the bounded upgrade repair of MP-05: saved OpenCode day rows that counted linked requests before the
// rule existed, and whose requests are past the cursor's Seen window, so uncountLinked cannot prove them. A day and model
// bucket is repaired only when the database vouches for the whole of it: the stored requests and output equal exactly
// what the database's rows give for that bucket, linked ones included. A bucket that differs (it already left the linked
// ones out, or holds anything else) is never touched. It reads the OpenCode database the user admitted and the consent
// state, nothing of Claude; it runs once per cursor, when the Claude history is admitted, and then stamps the cursor.
func (l *PerfLedger) reconcileLinks(path, source, parser string) bool {
	key := source + ":" + fileKey(path)
	c, had := l.Stores[key]
	if !had || c.LinkRule >= linkRuleNow || currentEpoch(l.admission, "claude-code") == nil || c.RowID <= 0 {
		return false
	}
	db, err := openRO(path)
	if err != nil {
		return false
	}
	defer db.Close()
	type bucket struct {
		n, out int64
		linked []dbRow
	}
	buckets := map[string]*bucket{}
	floor := max(l.Since.UnixMilli(), l.start(source).UnixMilli())
	var after int64
	for {
		rows, err := queryOpenCode(db, "(m.rowid > ? AND m.rowid <= ? AND CAST(COALESCE(json_extract(m.data, '$.time.created'), 0) AS INTEGER) >= ?)", after, c.RowID, floor)
		if err != nil {
			return false // retried at the next observation
		}
		for _, r := range rows {
			after = max(after, r.rowid)
			if r.end <= 0 || r.start <= 0 || r.start < floor || clip(r.model) == "" {
				continue
			}
			k := day(time.UnixMilli(r.start)) + "\x00" + clip(r.model)
			b := buckets[k]
			if b == nil {
				b = &bucket{}
				buckets[k] = b
			}
			b.n++
			b.out += r.out
			if r.linked && l.claudeCounts(r) {
				b.linked = append(b.linked, r)
			}
		}
		if len(rows) < dbBatch {
			break
		}
	}
	epoch := currentEpoch(l.admission, source)
	for k, b := range buckets {
		if len(b.linked) == 0 {
			continue
		}
		d, model, _ := strings.Cut(k, "\x00")
		for i := range l.Rows {
			x := &l.Rows[i]
			if x.Day == d && x.Source == source && x.Model == model && x.EffortStatus == "unreported" && x.Effort == "" && x.Speed == "" &&
				x.Parser == parser && x.Eligibility == EligibilityV1 && sameEpoch(x.GrantEpoch, epoch) {
				if int64(x.ObservedRequests) != b.n || x.ObservedOutputTokens != b.out {
					break // not the whole of it from this database: left as saved
				}
				for _, r := range b.linked {
					l.subDBRow(source, parser, r)
				}
				break
			}
		}
	}
	c.LinkRule = linkRuleNow
	l.Stores[key] = c
	return true
}
