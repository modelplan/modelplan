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
	if Off() || subscription == "" || !filepath.IsAbs(log) || from.IsZero() || !from.Before(now) ||
		currentEpoch(a, source) == nil || grantStart(a, source).After(from) || LoadCleared(cache).floor(source).After(from) {
		return top, false
	}
	l, loaded := LoadPerf(cache)
	if !loaded || l.Since.IsZero() || l.Since.After(from) {
		return top, false
	}
	l = (PerfView{Ledger: l, OK: true, Now: now}).Admitted(a).Ledger
	sessions := map[string]*PerfSession{}
	for i := range l.Sessions {
		if s := &l.Sessions[i]; s.Source == source {
			sessions[s.Key] = s
		}
	}
	own := fileKey(log)
	best, tie, bestKey, ownKnown := int64(0), false, "", sessions[own] != nil
	for key, responses := range l.UsageSessions {
		if s := sessions[key]; s != nil && s.SubscriptionRef != "" && s.SubscriptionRef != subscription {
			continue // another account's session
		}
		used := int64(0)
		for _, r := range responses {
			if r.Source == source && !r.sidechain && !r.At.Before(from) && !r.At.After(now) {
				used += r.Sum()
			}
		}
		if key == own {
			ownKnown = true
		}
		switch {
		case used <= 0 || used < best:
		case used == best:
			tie = true
		default:
			best, tie, bestKey = used, false, key
		}
	}
	s := sessions[bestKey]
	if best == 0 || tie || s == nil || s.SubscriptionRef != subscription {
		return top, false
	}
	// Claude Code's hook records the very path it is given, so a log without an entry has no use
	// yet. Codex logs are discovered separately: one that is not found says nothing.
	if !ownKnown && source == toolid.Codex {
		return top, false
	}
	return TopSession{This: bestKey == own, FirstAt: s.FirstAt}, true
}
