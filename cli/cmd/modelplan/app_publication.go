// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"sync"
	"time"

	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/publication"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/store"
)

const (
	// While there is nothing to show, retry soon and back off to the ordinary spacing.
	appPublicationRetry = 30 * time.Second
	// Another client holds sync.lock, or an abandoned lock is waiting out its two minutes.
	appPublicationBusyRetry = 15 * time.Second
	// The foreground sync command's limit; each request also has its own timeout.
	appPublicationSyncLimit = 2 * time.Minute
	// DOCK-3.8-30 (D148): announced reset notices travel in the publication, so while the user
	// has an enabled subscription the app re-checks the pointer (a conditional ETag request, a
	// 304 when nothing changed) every 15-30 minutes instead of every six hours. Each client
	// draws its own point in that range so clients do not sync in lockstep.
	resetNoticeMin    = 15 * time.Minute
	resetNoticeSpread = 15 * time.Minute
	resetNoticeMax    = resetNoticeMin + resetNoticeSpread
)

// publicationSyncDue is the ordinary background cadence for missing or stale data.
func publicationSyncDue(d *digest.Digest, s store.State, now time.Time) bool {
	return (d == nil || now.Sub(s.CheckedAt) > staleAfter) && now.Sub(s.LastAttemptAt) > backgroundEvery
}

// hasTrackedSubscription is the DOCK-3.8-30 gate: an account that a permitted (enabled) reader of a tracked provider
// bound to a subscription it saw. A user declaration or an unbound reading does not count (macrevc-895-2).
func hasTrackedSubscription(accounts []quota.Account) bool {
	for _, a := range accounts {
		if a.Subscription != nil && a.Subscription.Status == "verified" && a.Subscription.Ref != "" {
			return true
		}
	}
	return false
}

// resetNoticeDue is the faster rule for reset notices only; everything else keeps staleAfter.
func (a *appPublication) resetNoticeDue(s store.State, now time.Time) bool {
	if a.subscribed == nil || !a.subscribed() {
		return false
	}
	if a.resetAfter <= 0 {
		a.resetAfter = a.drawResetAfter()
	}
	return now.Sub(s.CheckedAt) > a.resetAfter && now.Sub(s.LastAttemptAt) > a.every()
}

// pendingResetAt is the next check for a verified publication with a pending reset (D530).
// A later deadline in the cache can reflect jitter or backoff.
func pendingResetAt(d *digest.Digest, s store.State, now time.Time) time.Time {
	if d == nil || s.CheckedAt.IsZero() || !publication.HasPendingReset(d.Resets, now) {
		return time.Time{}
	}
	at := s.CheckedAt.Add(publication.PendingResetCheckInterval)
	if s.NextCheckAt.After(at) {
		at = s.NextCheckAt
	}
	return at
}

// scheduledPublicationSyncDue is the shared background-sync gate for base; the cached state of
// another source carries no deadline, spacing or backoff for it (AUD-03), and d (the displayed
// publication) counts only when it is base's own: otherwise base's own verified copy decides
// (macrevb-1515-3).
func scheduledPublicationSyncDue(st *store.Store, d *digest.Digest, s store.State, base string, now time.Time) bool {
	displayed := s.Base
	s = publication.StateFor(s, base)
	if displayed != s.Base {
		d, _ = publication.LoadOwn(st, s, false)
	}
	if now.Before(s.NextCheckAt) {
		return false
	}
	if publicationSyncDue(d, s, now) {
		return true
	}
	at := pendingResetAt(d, s, now)
	return !at.IsZero() && !now.Before(at)
}

// every is the wake-up and the minimum gap between two attempts (ten minutes unless a test build says otherwise).
func (a *appPublication) every() time.Duration {
	if a.testCadence > 0 {
		return a.testCadence
	}
	return backgroundEvery
}

// untilDue wakes at the earliest applicable cadence or the regular wake-up to
// notice subscription changes, subject to the cache's eligibility deadline.
func (a *appPublication) untilDue(d *digest.Digest, s store.State, now time.Time) time.Duration {
	wake := a.every()
	eligibleIn := s.NextCheckAt.Sub(now)
	if s.CheckedAt.IsZero() {
		return max(wake, eligibleIn)
	}
	gap := s.LastAttemptAt.Add(a.every())
	consider := func(t time.Time) {
		if t.Before(gap) {
			t = gap
		}
		if w := t.Sub(now) + time.Second; w < wake {
			wake = w
		}
	}
	consider(s.CheckedAt.Add(staleAfter))
	if at := pendingResetAt(d, s, now); a.testCadence == 0 && !at.IsZero() {
		// Not held to the ten-minute gap: the pending interval is the whole point (D530).
		if w := at.Sub(now) + time.Second; w < wake {
			wake = w
		}
	}
	if a.subscribed != nil && a.subscribed() {
		if a.resetAfter <= 0 {
			a.resetAfter = a.drawResetAfter()
		}
		consider(s.CheckedAt.Add(a.resetAfter))
		if !a.retryAt.IsZero() {
			consider(a.retryAt)
		}
	}
	return max(wake, eligibleIn, time.Second)
}

func (a *appPublication) drawResetAfter() time.Duration {
	if a.testCadence > 0 {
		return a.testCadence // test builds only, see app_publication_testcadence.go
	}
	j := time.Duration(0)
	if a.jitter != nil {
		j = a.jitter()
	} else {
		j = time.Duration(rand.Int64N(int64(resetNoticeSpread) + 1))
	}
	return resetNoticeMin + min(max(j, 0), resetNoticeSpread)
}

func appPublicationBase() string { return env("MODELPLAN_BASE", publication.DefaultBase) }

// appPublication keeps the verified publication current for an app that nothing else syncs for:
// the status line and hooks do it only where a plugin is installed. It is the ordinary
// publication.Client.Sync, so the same lock, interval and verification apply. The publication
// is public: a request carries no account data, and no consent scope or reader setting applies.
// Sync writes state.json last, and the backend already watches that file, so subscribers get the
// rows event the cockpit refreshes on without being told.
type appPublication struct {
	st   *store.Store
	sync func(context.Context) (publication.Result, error)
	now  func() time.Time
	wait func(context.Context, time.Duration) error
	// subscribed reports whether the user has at least one enabled subscription; nil means no.
	subscribed func() bool
	// jitter returns a duration in [0, resetNoticeSpread]; tests may inject it.
	jitter func() time.Duration
	// resetAfter is this client's current reset-notice interval, redrawn after each check.
	resetAfter time.Duration
	// retryAt is the deadline of a failed reset-notice check's 10/20/30-minute backoff. It is kept apart from
	// resetAfter so the next normal draw cannot defer the retry; zero when no retry is pending.
	retryAt time.Time
	// testCadence is set only by a binary built with the modelplan_test_cadence tag (never in a release): it replaces
	// the 10-minute wake-up and the 15-30 minute reset-notice interval.
	testCadence time.Duration
	// base is the publication source this scheduler serves; cached timing state of another source is ignored.
	base string
	// wake interrupts the wait when the shared publication state file changes (AUD-06), but only once
	// this source's own state differs from seen, the state the last pass decided on (AUD-01): another
	// source's check rewrites the same file without changing anything this scheduler reads.
	wake    chan struct{}
	seen    string
	seenSet bool

	ctx    context.Context
	cancel context.CancelFunc
	once   sync.Once
	done   chan struct{}
}

// newAppPublication returns nil for an unusable base. The app-server then runs on what is
// cached, as it does with --offline.
func newAppPublication(ctx context.Context, st *store.Store, base string) *appPublication {
	if _, err := publication.New(base, st, version); err != nil {
		return nil
	}
	ctx, cancel := context.WithCancel(ctx)
	a := &appPublication{st: st, base: publication.NormalizeBase(base), wake: make(chan struct{}, 1), now: time.Now, ctx: ctx, cancel: cancel, done: make(chan struct{})}
	a.wait = func(ctx context.Context, d time.Duration) error {
		timer := time.NewTimer(d)
		defer timer.Stop()
		for {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-timer.C:
				return nil
			case <-a.wake: // another client changed the shared state: look again if it changed this source
				if a.ownStateChanged() {
					return nil
				}
			}
		}
	}
	a.sync = func(ctx context.Context) (publication.Result, error) {
		// The app-server only locates its cache so that read-only sessions create nothing.
		opened, err := store.Open()
		if err != nil {
			return publication.Result{}, err
		}
		client, err := publication.New(base, opened, version)
		if err != nil {
			return publication.Result{}, err
		}
		if testCadenceOn() { // test builds only
			client.NoCheckDelay = true
			client.Jitter = func() time.Duration { return 0 }
		}
		ctx, cancel := context.WithTimeout(ctx, appPublicationSyncLimit)
		defer cancel()
		return client.Sync(ctx, false)
	}
	return a
}

// observe records the state a pass decides on: this source's own part (StateFor).
func (a *appPublication) observe(own store.State) store.State {
	a.seen, a.seenSet = ownStateKey(own), true
	return own
}

// ownStateChanged reports whether this source's state in the cache differs from what the last pass saw.
func (a *appPublication) ownStateChanged() bool {
	s, err := a.st.State()
	return err != nil || !a.seenSet || ownStateKey(publication.StateFor(s, a.base)) != a.seen
}

// ownStateKey leaves out lastError: the displayed record also reports another source's last failure (a shared
// diagnostic, see mergeState), which never moves this source's schedule; its own failure changes its attempt,
// deadline and failure count, which the key keeps (macrevb-1515-4).
func ownStateKey(s store.State) string {
	s.LastError = ""
	b, _ := json.Marshal(s)
	return string(b)
}

// Wake makes a sleeping scheduler recompute eligibility from the latest cache. It never blocks.
func (a *appPublication) Wake() {
	select {
	case a.wake <- struct{}{}:
	default:
	}
}

// Start begins on the first initialized session. It never holds up the session.
func (a *appPublication) Start() {
	a.once.Do(func() {
		go func() {
			defer close(a.done)
			a.run(a.ctx)
		}()
	})
}

// Close stops any request in flight and waits, so sync.lock is not left behind.
func (a *appPublication) Close() {
	a.cancel()
	a.once.Do(func() { close(a.done) })
	<-a.done
}

func (a *appPublication) run(ctx context.Context) {
	failures := 0
	for ctx.Err() == nil {
		if a.wait(ctx, a.pass(ctx, &failures)) != nil {
			return
		}
	}
}

// pass reads the verified cache, makes at most one sync, and returns the delay before
// the next look. An empty cache can bootstrap immediately once the persisted deadline passes.
func (a *appPublication) pass(ctx context.Context, failures *int) time.Duration {
	// This source's own publication, not the displayed one: another source's reset feed never sets its cadence.
	d, s, _ := publication.LoadFor(a.st, a.base)
	s = a.observe(s)
	now := a.now()
	if delay := s.NextCheckAt.Sub(now); delay > 0 {
		return delay
	}
	retryDue := !a.retryAt.IsZero() && !now.Before(a.retryAt) && a.subscribed != nil && a.subscribed()
	pendingAt := pendingResetAt(d, s, now)
	pendingDue := a.testCadence == 0 && !pendingAt.IsZero() && !now.Before(pendingAt)
	if d != nil && !retryDue && !pendingDue && !publicationSyncDue(d, s, now) && !a.resetNoticeDue(s, now) {
		return a.untilDue(d, s, now)
	}

	result, err := a.sync(ctx)
	if errors.Is(err, store.ErrBusy) {
		return appPublicationBusyRetry
	}
	now = a.now()
	if result.Skipped {
		// Another client can write a later deadline after this pass reads the cache.
		// Keep the retry and interval until a check actually runs.
		after, _ := a.st.State()
		after = a.observe(publication.StateFor(after, a.base))
		if delay := after.NextCheckAt.Sub(now); delay > 0 {
			return delay
		}
		return a.every()
	}

	a.resetAfter = 0 // redraw after every check
	a.retryAt = time.Time{}
	if err == nil {
		d, s, _ = publication.LoadFor(a.st, a.base)
		s = a.observe(s)
		if d != nil {
			*failures = 0
			return a.untilDue(d, s, now)
		}
	} else {
		s, _ = a.st.State()
		s = a.observe(publication.StateFor(s, a.base))
	}
	eligibleIn := s.NextCheckAt.Sub(now)
	if d != nil {
		if a.subscribed != nil && a.subscribed() {
			// A failed reset-notice check backs off 10, 20, then 30 minutes.
			delay := min(a.every()<<min(*failures, 2), resetNoticeMax)
			*failures++
			a.retryAt = now.Add(delay)
			return max(delay, eligibleIn)
		}
		*failures = 0
		return max(a.every(), eligibleIn)
	}
	delay := min(appPublicationRetry<<min(*failures, 5), backgroundEvery)
	*failures++
	return max(delay, eligibleIn)
}
