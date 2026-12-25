// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"os"
	"slices"
	"sync"
	"time"

	"github.com/modelplan/modelplan/cli/internal/speed"
)

// When a saved-login reader reads again (#3166). The interval is Pulse's (refresh_rhythm.go), from
// three signals: a local agent wrote a record, a read found a number moved, the user looked. A wake
// or a reset that has passed since the last read makes the next one due at the five-minute floor.
// The floor, Retry-After and the failure back-off are not the rhythm's to shorten.

// RefreshSavedLogins asks the saved-login readers alone, for a refresh the user asked for: each
// still waits for its five-minute floor and any Retry-After, and reads under its own consent.
func RefreshSavedLogins(ctx context.Context, p Paths, now time.Time) error {
	var ids []string
	for id, n := range nativeReaders {
		if n.Managed != nil {
			ids = append(ids, id)
		}
	}
	return RefreshNativeProviders(WithManualRefresh(ctx), p, now, ids)
}

// storedDeadline is this state's recorded next attempt, zero when the read that recorded it gave
// its reservation back (readinglease.go). The reader-attempt file is a separate gate.
func (s *readerState) storedDeadline(cache string) time.Time {
	if readingReleased(cache, s.Provider, s.AttemptedAt) {
		return time.Time{}
	}
	return s.NextAttemptAt
}

// deadline is when this reader's next automatic read is due, as seen at now: after a read that
// succeeded the rhythm, and never before the recorded deadline; otherwise the recorded one.
func (s *readerState) deadline(p Paths, now time.Time) time.Time {
	stored := s.storedDeadline(p.Cache)
	if stored.IsZero() || s.Failures > 0 || s.KeychainRetries > 0 || !s.succeeded() {
		return stored
	}
	next := s.AttemptedAt.Add(readerFloor)
	if !p.WokeAt.After(s.AttemptedAt) && !s.resetPassed(now) {
		next = s.AttemptedAt.Add(rhythmInterval(rhythmSignals{
			lastAgentActivity: lastAgentActivity(p.Cache, now),
			lastChange:        lastReadingChange(p.Cache),
			lastLooked:        p.LookedAt,
		}, now))
	}
	return laterRefreshTime(next, stored)
}

// succeeded: the newest attempt published a reading. One that did not finish keeps the floor.
func (s *readerState) succeeded() bool {
	return slices.ContainsFunc(s.Entries, func(e readerEntry) bool {
		return e.Status == "ok" && e.AttemptedAt.Equal(s.AttemptedAt)
	})
}

// resetPassed: a window of the stored reading has reset since that reading was taken.
func (s *readerState) resetPassed(now time.Time) bool {
	return slices.ContainsFunc(s.Entries, func(e readerEntry) bool {
		return e.Account != nil && slices.ContainsFunc(e.Account.Windows, func(w Window) bool {
			return w.ResetsAt != nil && w.ResetsAt.After(s.AttemptedAt) && !w.ResetsAt.After(now)
		})
	})
}

// lastReadingChange is the newest moved number of any saved-login reader: as in Pulse, one signal
// for all of them.
func lastReadingChange(cache string) time.Time {
	var newest time.Time
	for provider, n := range nativeReaders {
		if n.Managed == nil {
			continue
		}
		if s, err := loadReaderState(cache, provider); err == nil && s.ChangedAt.After(newest) {
			newest = s.ChangedAt
		}
	}
	return newest
}

// lastAgentActivity is the newest record of a local agent session, from this engine's own
// observation of the session logs (speed.ObserveLive, under the local-history grant). It is a time
// only; no log is opened here. The ledger is decoded again only when its file changed, for every
// plan of every reader asks.
func lastAgentActivity(cache string, now time.Time) time.Time {
	info, err := os.Stat(speed.PerfPath(cache))
	if err != nil {
		return time.Time{}
	}
	activityMemo.Lock()
	defer activityMemo.Unlock()
	m := &activityMemo.last
	if m.cache != cache || !m.modified.Equal(info.ModTime()) || m.size != info.Size() {
		ledger, ok := speed.LoadPerf(cache)
		*m = activityRead{cache: cache, modified: info.ModTime(), size: info.Size()}
		if ok {
			for _, r := range ledger.Live {
				if r.LastAt.After(m.newest) {
					m.newest = r.LastAt
				}
			}
		}
	}
	if m.newest.After(now) {
		return time.Time{}
	}
	return m.newest
}

type activityRead struct {
	cache            string
	modified, newest time.Time
	size             int64
}

var activityMemo struct {
	sync.Mutex
	last activityRead
}
