package quota

import "time"

// readingLease is one read's claim on a provider's reader-attempt reservation. A read reserves the
// provider's next attempt before it asks, and moves the reservation again when it ends. When the
// reading is then thrown away unpublished (consent changed while it ran, or the key it was made with
// changed), the user is left waiting out a reservation for a reading they never got. release gives
// that reservation back so the next read goes at once.
//
// Invariant: a reading that was thrown away because consent or the key changed leaves no wait behind
// for the next one. Every read calls settle once, on whichever exit it takes; readingEnd.keeps is the
// one place that decides. Limits, checked in keeps and release:
//   - only this attempt's own reservation is undone, never a newer one (held vs the file);
//   - a wait the provider asked for (ServerUntil, 429) and the wait after a real failure stay;
//   - one early retry per floor: a second discard inside releaseFloor keeps its reservation, so
//     switching consent back and forth cannot cause a burst of requests;
//   - nothing here decides whether the retry may read: the next read goes through the normal
//     consent check, so a revoke for the tool still stops it.
//
// Use: lease := leaseReading(cache, provider, now) before the first reservation; lease.hold() after
// each write of the reservation; a deferred lease.settle(end) that runs under the provider lock.
type readingLease struct {
	cache, provider string
	at              time.Time
	prior           readerAttempt
	priorOK         bool
	held            time.Time
}

// readingEnd is how a read that took a reservation ended. The zero value is a read that has not
// published anything.
type readingEnd struct {
	published      bool // the reading is in the cache, under the consent and key it was made with
	consentChanged bool // the consent it was admitted under is no longer current
	keyChanged     bool // the saved key it was made with was replaced or removed
	serverWait     bool // the provider asked for a wait: a 429, or a Retry-After
	failed         bool // it got a real failure, not a stop by the consent change itself
}

// keeps reports whether the reservation stays. The wait after a failure belongs to the key that
// failed, so a changed key ends it; a changed consent does not.
func (e readingEnd) keeps() bool {
	switch {
	case e.published, e.serverWait:
		return true
	case e.keyChanged:
		return false
	case e.consentChanged:
		return e.failed
	}
	return true // nothing changed: a storage or lock error keeps the floor
}

// settle ends the lease and reports whether the reservation was given back.
func (l *readingLease) settle(e readingEnd) bool { return l.release(e.keeps()) }

// readingReleased reports whether the reading attempted at `at` gave its reservation back, so a
// deadline another file recorded for that attempt is void. A newer reservation still holds in the
// reader-attempt file itself.
func readingReleased(cache, provider string, at time.Time) bool {
	if at.IsZero() {
		return false
	}
	cur, err := readReaderAttempt(cache, provider)
	return err == nil && cur.ReleasedAt != nil && cur.ReleasedAt.Equal(at)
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

// overrode is for a read admitted before an older deadline (a new sign-in, a grant, a user's retry): that
// deadline is spent, and giving the reservation back must not bring it back.
func (l *readingLease) overrode() {
	if l.prior.NextAttemptAt.After(l.at) {
		l.prior.NextAttemptAt = l.at
	}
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
