// SPDX-License-Identifier: MIT
package speed

import (
	"path/filepath"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// TopSession is the session that used the most of one account since a moment, as far as the
// ledgers know. It carries no title, path or session id.
type TopSession struct {
	This    bool      // the session whose log was asked about
	FirstAt time.Time // the session's first counted turn, to the minute
}

// TopSessionSince compares what each session of source recorded at or after from: the tokens of
// its own responses, each counted once, subagents left out. log is the asking session's log; it is
// only hashed, never opened. ok is false whenever the ledgers cannot tell: recording off, refused,
// cleared or begun after from; no known account; no use at all; a tie; or the largest use belongs
// to a log that is not known to be a session of this account.
func TopSessionSince(cache, source, log, subscription string, from time.Time, a consent.Admission, now time.Time) (top TopSession, ok bool) {
	epoch := currentEpoch(a, source)
	if Off() || subscription == "" || !filepath.IsAbs(log) || from.IsZero() || !from.Before(now) ||
		epoch == nil || grantStart(a, source).After(from) || LoadCleared(cache).floor(source).After(from) {
		return top, false
	}
	l, loaded := LoadPerf(cache)
	if !loaded || l.Since.IsZero() || l.Since.After(from) {
		return top, false
	}
	l = (PerfView{Ledger: l, OK: true, Now: now}).Admitted(a).Ledger
	// Keep the per-log groups for pricing. For the notice, resolve every log, including
	// the asking one, through the same admitted rollout header.
	sessionKey := func(file string) string {
		if source != toolid.Codex || l.usageScans == nil {
			return file
		}
		if l.Files[file].Skip {
			return ""
		}
		r := l.usageScans.codex[file]
		if !sameEpoch(r.epoch, epoch) {
			return file
		}
		if r.background {
			return ""
		}
		if r.thread != "" {
			return r.thread
		}
		return file
	}
	first := map[string]time.Time{}
	sessions := map[string]*PerfSession{}
	for i := range l.Sessions {
		s := &l.Sessions[i]
		if s.Source != source {
			continue
		}
		sessions[s.Key] = s
		if s.SubscriptionRef != subscription {
			continue
		}
		key := sessionKey(s.Key)
		if key != "" && (first[key].IsZero() || s.FirstAt.Before(first[key])) {
			first[key] = s.FirstAt
		}
	}
	own := fileKey(log)
	ownKnown := sessions[own] != nil
	totals := map[string]int64{}
	for file, responses := range l.UsageSessions {
		key := sessionKey(file)
		if key == "" {
			continue
		}
		s := sessions[file]
		if s != nil && s.SubscriptionRef != "" && s.SubscriptionRef != subscription {
			continue // another account's session
		}
		if s == nil || s.SubscriptionRef == "" {
			key = file // an unbound log cannot borrow another rollout's account
		}
		for _, r := range responses {
			if r.Source == source && !r.sidechain && !r.At.Before(from) && !r.At.After(now) {
				totals[key] += r.Sum()
			}
		}
		if file == own {
			ownKnown = true
		}
	}
	best, tie, bestKey := int64(0), false, ""
	for key, used := range totals {
		switch {
		case used <= 0 || used < best:
		case used == best:
			tie = true
		default:
			best, tie, bestKey = used, false, key
		}
	}
	if best == 0 || tie || first[bestKey].IsZero() {
		return top, false
	}
	// Claude Code's hook records the very path it is given, so a log without an entry has no use
	// yet. Codex logs are discovered separately: one that is not found says nothing.
	asking := sessionKey(own)
	if source == toolid.Codex && (!ownKnown || asking == "") {
		return top, false
	}
	return TopSession{This: bestKey == asking, FirstAt: first[bestKey]}, true
}
