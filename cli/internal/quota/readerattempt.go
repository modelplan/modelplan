package quota

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"
)

// This reservation contains no reading, identity, profile or consent data. Keep
// it across Forget/disconnect so a new grant or process cannot reset the budget.
type readerAttempt struct {
	SchemaVersion int        `json:"schemaVersion"`
	NextAttemptAt time.Time  `json:"nextAttemptAt"`
	AttemptAt     *time.Time `json:"attemptAt,omitempty"`
	ServerUntil   *time.Time `json:"serverUntil,omitempty"`
}

func readerAttemptPath(cache, provider string) string {
	return filepath.Join(cache, "observed", "reader-attempts", provider+".json")
}

func loadReaderAttempt(cache, provider string) (time.Time, error) {
	s, err := readReaderAttempt(cache, provider)
	return antigravityClamp(cache, provider, s.NextAttemptAt), err
}

func readReaderAttempt(cache, provider string) (readerAttempt, error) {
	b, status := readBounded(readerAttemptPath(cache, provider), 4096)
	if status == "missing" {
		return readerAttempt{SchemaVersion: 1}, nil
	}
	var s readerAttempt
	if status != "" || json.Unmarshal(b, &s) != nil || s.SchemaVersion != 1 {
		return readerAttempt{}, errors.New("reader budget unavailable")
	}
	return s, nil
}

func readerAttemptDue(cache, provider string, now time.Time) bool {
	next, err := loadReaderAttempt(cache, provider)
	return err == nil && !now.Before(next)
}

// Caller holds the provider lock. Reservations can only move forward, including
// during migration from the older combined reading/attempt file.
func reserveReaderAttempt(cache, provider string, next time.Time) error {
	previous, err := loadReaderAttempt(cache, provider)
	if err != nil {
		return err
	}
	if previous.After(next) {
		next = previous
	}
	return setReaderAttempt(cache, provider, next)
}

// setReaderAttempt writes the reservation as given, even earlier than the present one. Only a
// read the user asked for uses it directly, after it has read (Codex manual refresh): its own
// result, not an older failure's back-off, decides the next automatic read. Caller holds the lock.
func setReaderAttempt(cache, provider string, next time.Time) error {
	s, err := readReaderAttempt(cache, provider)
	if err != nil {
		return err
	}
	s.NextAttemptAt = next.UTC()
	return writeReaderAttempt(cache, provider, s)
}

func writeReaderAttempt(cache, provider string, s readerAttempt) error {
	path := readerAttemptPath(cache, provider)
	if os.MkdirAll(filepath.Dir(path), 0700) != nil {
		return errors.New("reader budget unavailable")
	}
	b, _ := json.Marshal(s)
	if writeAtomic(path, append(b, '\n')) != nil {
		return errors.New("reader budget unavailable")
	}
	return nil
}

// legacyNativeDue is shared by scheduling and every legacy dispatcher. Check
// the persisted provider reservation even without an aggregate capture. Older
// captures still enforce their own interval/backoff; unrelated session sweeps
// may update the aggregate envelope without postponing a provider's deadline.
func legacyNativeDue(cache, provider string, e codexbarEntry, now time.Time) bool {
	next, err := legacyNativeNext(cache, provider, e)
	return err == nil && !now.Before(next)
}

func legacyNativeNext(cache, provider string, e codexbarEntry) (time.Time, error) {
	next, err := legacyNativeNextRaw(cache, provider, e)
	return antigravityClamp(cache, provider, next), err
}

func legacyNativeNextRaw(cache, provider string, e codexbarEntry) (time.Time, error) {
	next, err := loadReaderAttempt(cache, provider)
	if err != nil || !next.IsZero() {
		return next, err
	}
	if e.NativeNextAttemptAt != nil {
		return *e.NativeNextAttemptAt, nil
	}
	if e.ObservedAt.IsZero() {
		return time.Time{}, nil
	}
	wait := NativeEvery
	if e.Status != "ok" {
		wait = nativeRetryAfter
	}
	return e.ObservedAt.Add(wait), nil
}

// replaceReaderAttempt is for a read admitted early after a new sign-in or grant (G3-103). The
// caller holds the provider lock. It may move the reservation back only from that reader's own
// failure deadline; a later reservation from anything else still holds.
func replaceReaderAttempt(cache, provider string, failureDeadline, next time.Time) error {
	previous, err := loadReaderAttempt(cache, provider)
	if err != nil {
		return err
	}
	if previous.After(next) && !previous.Equal(failureDeadline) {
		next = previous
	}
	path := readerAttemptPath(cache, provider)
	if os.MkdirAll(filepath.Dir(path), 0700) != nil {
		return errors.New("reader budget unavailable")
	}
	b, _ := json.Marshal(readerAttempt{SchemaVersion: 1, NextAttemptAt: next.UTC()})
	if writeAtomic(path, append(b, '\n')) != nil {
		return errors.New("reader budget unavailable")
	}
	return nil
}

// explicitReaderSpacing applies to every ZCode and Codex dispatch, including a
// manual refresh following an automatic read. Server holds survive restarts.
const explicitReaderSpacing = 30 * time.Second

func (s readerAttempt) deadline(local, last time.Time, code string, manual bool) time.Time {
	if s.AttemptAt != nil {
		last = *s.AttemptAt
	}
	next := local
	if manual {
		spacing := last.Add(explicitReaderSpacing)
		if code == "" {
			next = laterRefreshTime(local, spacing)
		} else {
			next = spacing
		}
	}
	if s.ServerUntil != nil {
		next = laterRefreshTime(next, *s.ServerUntil)
	} else if s.AttemptAt == nil && code == "http_429" {
		// Older caches combined the server hold and local deadline.
		next = laterRefreshTime(next, local)
	}
	return next
}

// These adapters share D692's failure-only manual override while preserving the
// runtime and saved-login floors. Older reservations lack an attempt timestamp,
// so honor their combined deadline until the first read records one.
func stabilityReader(provider string) bool {
	switch provider {
	case "claude", "antigravity", "kiro", "copilot":
		return true
	}
	return false
}

func stabilityManualAt(cache, provider string, automatic time.Time, failed bool) (time.Time, error) {
	gate, err := readReaderAttempt(cache, provider)
	if err != nil || !failed || gate.AttemptAt == nil {
		return automatic, err
	}
	if provider == "copilot" && loadCopilotState(cache).Availability == "expired_login" ||
		provider == "antigravity" && loadAntigravityState(cache).Availability == "expired_login" {
		return automatic, nil
	}
	at := gate.AttemptAt.Add(5 * time.Minute)
	if gate.ServerUntil != nil {
		at = laterRefreshTime(at, *gate.ServerUntil)
	}
	if automatic.Before(at) {
		return automatic, nil // e.g. Antigravity's earlier app-not-running recheck
	}
	return at, nil
}

type readerAttemptKey struct{}

type admittedReaderAttempt struct {
	at          time.Time
	mu          sync.Mutex // Antigravity may receive several concurrent loopback answers.
	serverUntil time.Time
}

func startReaderAttempt(ctx context.Context, cache, provider string, now, next time.Time) (context.Context, error) {
	attempt := readerAttempt{SchemaVersion: 1, AttemptAt: readerTime(now.UTC()), NextAttemptAt: next.UTC()}
	if err := writeReaderAttempt(cache, provider, attempt); err != nil {
		return ctx, err
	}
	return context.WithValue(ctx, readerAttemptKey{}, &admittedReaderAttempt{at: now}), nil
}

func currentReaderAttempt(ctx context.Context) *admittedReaderAttempt {
	round, _ := ctx.Value(readerAttemptKey{}).(*admittedReaderAttempt)
	return round
}

func noteReaderRateLimit(ctx context.Context, response *http.Response) {
	round := currentReaderAttempt(ctx)
	if round == nil || response.StatusCode != http.StatusTooManyRequests && response.StatusCode != http.StatusServiceUnavailable {
		return
	}
	header := response.Header.Get("Retry-After")
	var until time.Time
	if seconds, err := strconv.ParseInt(header, 10, 64); err == nil && seconds >= 0 && seconds <= int64((1<<63-1)/time.Second) {
		until = round.at.Add(time.Duration(seconds) * time.Second)
	} else if at, err := http.ParseTime(header); err == nil && at.After(round.at) {
		until = at
	}
	round.hold(until)
}

func (round *admittedReaderAttempt) hold(until time.Time) {
	round.mu.Lock()
	defer round.mu.Unlock()
	round.serverUntil = laterRefreshTime(round.serverUntil, until)
}

func finishReaderAttempt(ctx context.Context, cache, provider, code string, next time.Time) error {
	round := currentReaderAttempt(ctx)
	round.mu.Lock()
	defer round.mu.Unlock()
	if code == "http_429" && round.serverUntil.IsZero() {
		round.serverUntil = next
	}
	return writeReaderAttempt(cache, provider, readerAttempt{
		SchemaVersion: 1, AttemptAt: readerTime(round.at.UTC()), ServerUntil: readerTime(round.serverUntil),
		NextAttemptAt: laterRefreshTime(next, round.serverUntil).UTC(),
	})
}
