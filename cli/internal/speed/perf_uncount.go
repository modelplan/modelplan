package speed

import (
	"slices"
	"time"
)

// A request counted from a tool's database can turn out to be another source's: an OpenCode claude-agent row names
// its Claude Code session in a session_part that may be written after the row was read (opencode_link_test.go). While the
// Claude history is admitted its transcript counts the request, so the ledger takes it out of every aggregate addDBRow put it in, once
// (the cursor's Seen entry is the proof it was counted, and is dropped with it). Only the live ledger is touched, and
// only an aggregate that still holds the request's own figures: an hour compacted past its model, or a row already
// below the request, is left as it is, never driven negative. Older requests, whose Seen entry is gone, stay as saved.

// uncountLinked takes the linked request r out of the ledger when this cursor counted it.
func (l *PerfLedger) uncountLinked(c *DBCursor, source, parser string, r dbRow, since int64) bool {
	if !l.claudeCounts(r) {
		return false
	}
	id := hashID(r.key)
	start, ok := c.Seen[id]
	if !ok || start != r.start {
		return false
	}
	delete(c.Seen, id)
	// Seen also holds requests that were never added: older than the ledger, still running, before the grant or nameless.
	if r.end <= 0 || r.start <= 0 || start < since || time.UnixMilli(start).Before(l.start(source)) || clip(r.model) == "" {
		return false
	}
	return l.subDBRow(source, parser, r)
}

// subDBRow is addDBRow undone: the day row, the hour and the session day the request was added to.
func (l *PerfLedger) subDBRow(source, parser string, r dbRow) bool {
	at, end := time.UnixMilli(r.start), time.UnixMilli(r.end)
	cfg := config{model: clip(r.model)}
	q := dbRequest(r, cfg, end)
	q.slot = slotted(source) || q.priceProvider != ""
	epoch := currentEpoch(l.admission, source)
	removed := false
	for i := range l.Rows {
		x := &l.Rows[i]
		if x.Day == day(at) && x.Source == source && x.Model == cfg.model && x.EffortStatus == "unreported" && x.Effort == "" && x.Speed == "" &&
			x.Parser == parser && x.Eligibility == EligibilityV1 && sameEpoch(x.GrantEpoch, epoch) {
			if x.ObservedRequests >= 1 && x.ObservedOutputTokens >= q.out {
				removed = true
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
		return removed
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
	return removed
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

// claudeCounts: the Claude Code reader may read the linked request r, so the Claude ledger counts it and OpenCode
// must not (MP-03). With the Claude history denied (or the request older than its grant or last clear) nothing else
// counts it and the OpenCode read the user allowed keeps it. Only consent is asked, never a Claude transcript.
func (l *PerfLedger) claudeCounts(r dbRow) bool {
	_, _, admitted := sourceAdmitted(l.admission, "claude-code")
	return admitted && !time.UnixMilli(r.start).Before(l.start("claude-code"))
}

// readyDeferredLinks selects only the recorded omissions eligible under both
// sources' current admission. A changed OpenCode grant invalidates its proof.
func (l *PerfLedger) readyDeferredLinks(c *DBCursor, source string, now time.Time) (ready []int64, floor time.Time, pruned bool) {
	floor = dayStart(now.Add(-PerfKeep))
	for _, at := range []time.Time{l.Since, l.start(source)} {
		if at.After(floor) {
			floor = at
		}
	}
	epoch := currentEpoch(l.admission, source)
	if !sameEpoch(c.DeferredLinkEpoch, epoch) {
		pruned = len(c.DeferredLinks) > 0
		c.DeferredLinks = nil
		c.DeferredLinkEpoch = epoch
	}
	if len(c.DeferredLinks) == 0 {
		return nil, floor, pruned
	}
	_, _, claudeAdmitted := sourceAdmitted(l.admission, "claude-code")
	claudeFloor := l.start("claude-code")
	for id, link := range c.DeferredLinks {
		at := time.UnixMilli(link.Start)
		if at.Before(floor) {
			delete(c.DeferredLinks, id)
			pruned = true
		} else if !claudeAdmitted || at.Before(claudeFloor) {
			ready = append(ready, link.RowID)
		}
	}
	slices.Sort(ready)
	ready = slices.Compact(ready)
	return ready[:min(len(ready), dbBatch)], floor, pruned
}

func (c *DBCursor) deferLink(r dbRow, floor time.Time) {
	if r.start <= 0 || time.UnixMilli(r.start).Before(floor) || clip(r.model) == "" || len(c.DeferredLinks) >= maxSeenRows {
		return
	}
	if c.DeferredLinks == nil {
		c.DeferredLinks = map[string]deferredLink{}
	}
	id := hashID(r.key)
	if _, exists := c.DeferredLinks[id]; !exists {
		c.DeferredLinks[id] = deferredLink{RowID: r.rowid, Start: r.start}
	}
}
