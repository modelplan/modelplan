package quota

import "time"

// readingLease is one read's claim on a provider's reader-attempt reservation. A read reserves the
// provider's next attempt before it asks, and moves the reservation again when it ends. When the
// reading is then thrown away unpublished (consent changed while it ran, or the key it was made with
// changed), the user is left waiting out a reservation for a reading they never got. release gives
// that reservation back so the next read goes at once.
//
// Invariant: a reading that was thrown away because consent or the key changed leaves no wait behind
// for the next one. Limits, all checked in release:
//   - only this attempt's own reservation is undone, never a newer one (held vs the file);
//   - a wait the provider asked for (ServerUntil, 429) and the wait after a real failure stay (keep);
//   - one early retry per floor: a second discard inside releaseFloor keeps its reservation, so
//     switching consent back and forth cannot cause a burst of requests;
//   - nothing here decides whether the retry may read: the next read goes through the normal
//     consent check, so a revoke for the tool still stops it.
//
// Use: lease := leaseReading(cache, provider, now) before the first reservation; lease.hold() after
// each write of the reservation; lease.release(keep) where a discarded reading is dropped. A caller
// that already holds the provider lock (every read does) may call it from any branch.
type readingLease struct {
	cache, provider string
	at              time.Time
	prior           readerAttempt
	priorOK         bool
	held            time.Time
}

// releaseFloor is the five-minute floor between reads of one provider.
const releaseFloor = 5 * time.Minute

func leaseReading(cache, provider string, now time.Time) *readingLease {
	l := &readingLease{cache: cache, provider: provider, at: now.UTC()}
	if prior, err := readReaderAttempt(cache, provider); err == nil {
		l.prior, l.priorOK = prior, true
	}
	return l
}

// hold records what the reservation file holds after this attempt wrote it.
func (l *readingLease) hold() {
	if cur, err := readReaderAttempt(l.cache, l.provider); err == nil {
		l.held = cur.NextAttemptAt
	}
}

// release gives the reservation back and reports whether it did. keep is true when the discarded
// reading ended in a failure or a provider-requested wait that must stay.
func (l *readingLease) release(keep bool) bool {
	if l == nil || keep || !l.priorOK || l.held.IsZero() {
		return false
	}
	cur, err := readReaderAttempt(l.cache, l.provider)
	if err != nil || !cur.NextAttemptAt.Equal(l.held) {
		return false // a newer reservation, or an unreadable file: leave it
	}
	if cur.ServerUntil != nil && cur.ServerUntil.After(l.at) {
		return false
	}
	if cur.ReleasedAt != nil && l.at.Sub(*cur.ReleasedAt) < releaseFloor {
		return false
	}
	back := l.prior
	released := l.at
	back.ReleasedAt = &released
	if writeReaderAttempt(l.cache, l.provider, back) != nil {
		return false
	}
	return true
}
