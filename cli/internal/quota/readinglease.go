package quota

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"reflect"
	"sync"
	"sync/atomic"
	"time"

	"github.com/modelplan/modelplan/cli/internal/readers"
	"github.com/modelplan/modelplan/cli/internal/toolcli"
)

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
//     switching consent back and forth cannot cause a burst of requests. A read stopped before
//     its first dispatch does not spend the early retry;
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
	held            readerAttempt
	priorMissing    bool
	budget          *budgetReservation
}

// readingEnd is how a read that took a reservation ended. The zero value is a read that has not
// published anything.
type readingEnd struct {
	unsent         bool // the last admission check stopped the read before its first dispatch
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
	case e.unsent, e.keyChanged:
		return false
	case e.consentChanged:
		return e.failed
	}
	return true // nothing changed: a storage or lock error keeps the floor
}

// settle ends the lease and reports whether the reservation was given back.
func (l *readingLease) settle(e readingEnd) bool {
	if l == nil || e.keeps() {
		return false
	}
	if e.unsent {
		l.budget.release()
	}
	return l.release(e.unsent)
}

func (l *readingLease) reserveBudget(path func(string) string) error {
	if path == nil {
		return nil
	}
	budget, err := reserveReadBudget(path(l.cache), l.at.Add(releaseFloor))
	l.budget = budget
	return err
}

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
	_, err := os.Lstat(readerAttemptPath(cache, provider))
	l := &readingLease{cache: cache, provider: provider, at: now.UTC(), priorMissing: errors.Is(err, os.ErrNotExist)}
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
		l.held = cur
	}
}

// release returns the provider reservation if it still belongs to this attempt.
func (l *readingLease) release(unsent bool) bool {
	if !l.priorOK || l.held.NextAttemptAt.IsZero() {
		return false
	}
	cur, err := readReaderAttempt(l.cache, l.provider)
	if err != nil || !cur.NextAttemptAt.Equal(l.held.NextAttemptAt) ||
		cur.Route != l.held.Route || !reflect.DeepEqual(cur.AttemptAt, l.held.AttemptAt) {
		return false // a newer reservation, or an unreadable file: leave it
	}
	if cur.ServerUntil != nil && cur.ServerUntil.After(l.at) {
		return false
	}
	if !unsent && cur.ReleasedAt != nil && l.at.Sub(*cur.ReleasedAt) < releaseFloor {
		return false
	}
	if unsent && l.priorMissing {
		return os.Remove(readerAttemptPath(l.cache, l.provider)) == nil
	}
	back := l.prior
	if !unsent {
		released := l.at
		back.ReleasedAt = &released
	}
	if writeReaderAttempt(l.cache, l.provider, back) != nil {
		return false
	}
	return true
}

// A typed reader can use the same dispatch record as its enclosing native round.
type readingDispatchKey struct{}

func trackReadingDispatch(ctx context.Context) (context.Context, *atomic.Bool) {
	if sent, ok := ctx.Value(readingDispatchKey{}).(*atomic.Bool); ok {
		return ctx, sent
	}
	sent := new(atomic.Bool)
	return context.WithValue(ctx, readingDispatchKey{}, sent), sent
}

func markReadingDispatched(ctx context.Context) {
	if sent, ok := ctx.Value(readingDispatchKey{}).(*atomic.Bool); ok {
		sent.Store(true)
	}
}

// The typed readers checkpoint their floor in both the reading file and a
// process-local clock. The collector holds its lock until it restores both.
func restoreUnsentCheckpoint(path string, limit int64, attempts *sync.Map, cache string, at time.Time, checkpoint any) func() {
	prior, status := readBounded(path, limit)
	last, hadLast := attempts.Load(cache)
	held, err := json.Marshal(checkpoint)
	held = append(held, '\n')
	return func() {
		current, currentStatus := readBounded(path, limit)
		if err != nil || currentStatus != "" || !bytes.Equal(held, current) {
			return
		}
		switch status {
		case "missing":
			_ = os.Remove(path)
		case "":
			_ = writeAtomic(path, prior)
		}
		if hadLast {
			attempts.CompareAndSwap(cache, at, last)
		} else {
			attempts.CompareAndDelete(cache, at)
		}
	}
}

// A blocked runtime may never answer. Check the captured grant while it runs
// so a withdrawal in another process also stops the group. Join the watcher
// before reaping the launcher. Each dispatch checks again without waiting for
// a tick, including a retry that would start a new process.
func watchRuntime(ctx context.Context, stop func()) func() {
	done, joined := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(joined)
		ticker := time.NewTicker(100 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-done:
				return
			case <-ctx.Done():
				stop()
				return
			case <-ticker.C:
				if readers.CheckLiveAdmission(ctx) != nil {
					stop()
					return
				}
			}
		}
	}()
	return func() {
		close(done)
		<-joined
	}
}

func startRuntime(ctx context.Context, cmd *exec.Cmd, in, out io.Closer) (func(), error) {
	if err := toolcli.Start(cmd); err != nil {
		_ = in.Close()
		_ = out.Close()
		return nil, err
	}
	markReadingDispatched(ctx)
	return watchRuntime(ctx, func() {
		toolcli.KillGroup(cmd)
		_ = out.Close()
	}), nil
}

type runtimeWriter struct {
	ctx context.Context
	in  io.Writer
}

func (w runtimeWriter) Write(p []byte) (int, error) {
	if err := readers.CheckLiveAdmission(w.ctx); err != nil {
		return 0, err
	}
	return w.in.Write(p)
}
