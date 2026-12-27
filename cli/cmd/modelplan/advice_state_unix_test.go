//go:build darwin || linux

// SPDX-License-Identifier: MIT
package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/advise"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/publication"
)

func holdAdviceLock(t *testing.T, cache string) *os.File {
	t.Helper()
	dir := filepath.Join(cache, "observed")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	f, err := os.OpenFile(filepath.Join(dir, "advice.json.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		t.Fatal(err)
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() { f.Close() })
	return f
}

func TestJSONAdviceSaveWithConsentLockHeld(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	store, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	lock, err := os.OpenFile(consent.Path()+".lock", os.O_RDWR, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		t.Fatal(err)
	}

	state := advise.Load(cache)
	record := filepath.Join(cache, "observed", "advice-save-error.json")
	start := time.Now()
	saveJSONAdviceState(state, cache, start, store.Fence())
	if elapsed := time.Since(start); elapsed >= time.Second {
		t.Errorf("unchanged state waited for consent: %s", elapsed)
	}
	if _, err := os.Stat(record); !os.IsNotExist(err) {
		t.Errorf("unchanged state recorded a save failure: %v", err)
	}

	state.Once("synthetic", start)
	saveJSONAdviceState(state, cache, start, store.Fence())
	if data, err := os.ReadFile(record); err != nil || string(data) != "{\"code\":\""+adviceStateSaveFailed+"\"}\n" {
		t.Errorf("changed state did not report the busy consent lock: %s %v", data, err)
	}
	if _, err := os.Stat(filepath.Join(cache, "observed", "advice.json")); !os.IsNotExist(err) {
		t.Errorf("changed state saved under a held consent lock: %v", err)
	}
}

func TestHookAdviceSaveRetriesBusyLock(t *testing.T) {
	h := newQuotaHookTest(t, "claude-code", "en")
	now := time.Date(2026, 10, 31, 12, 0, 0, 0, time.UTC)
	h.reading("claude-code", now, hookWindow("weekly", 0, now.Add(72*time.Hour)))
	lock := holdAdviceLock(t, h.st.Dir)
	done := make(chan error, 1)
	go func() {
		time.Sleep(1500 * time.Millisecond) // exceeds the first one-second wait
		done <- syscall.Flock(int(lock.Fd()), syscall.LOCK_UN)
	}()
	start := time.Now()
	if got := h.prompt("synthetic-thread", now); !strings.Contains(got, "used up") {
		t.Fatalf("first notice missing: %q", got)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if time.Since(start) < time.Second {
		t.Fatal("fixture did not hold the lock through the first attempt")
	}
	if got := h.prompt("synthetic-thread", now); strings.Contains(got, "used up") {
		t.Fatalf("notice repeated after successful retry: %q", got)
	}
	if _, err := os.Stat(filepath.Join(h.st.Dir, "observed", "advice-save-error.json")); !os.IsNotExist(err) {
		t.Fatalf("successful retry recorded an error: %v", err)
	}
}

func TestHookAdviceSavePersistentBusyRecordsOnlyCode(t *testing.T) {
	h := newQuotaHookTest(t, "claude-code", "en")
	now := time.Date(2026, 10, 31, 12, 0, 0, 0, time.UTC)
	h.reading("claude-code", now, hookWindow("weekly", 0, now.Add(72*time.Hour)))
	holdAdviceLock(t, h.st.Dir)
	if got := h.prompt("synthetic-thread", now); !strings.Contains(got, "used up") {
		t.Fatalf("notice missing: %q", got)
	}
	file := filepath.Join(h.st.Dir, "observed", "advice-save-error.json")
	b, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	var record map[string]string
	if json.Unmarshal(b, &record) != nil || len(record) != 1 || record["code"] != adviceStateBusy {
		t.Fatalf("unexpected error record: %s", b)
	}
	if info, err := os.Stat(file); err != nil || info.Mode().Perm() != 0600 {
		t.Fatalf("error record permissions: %v", err)
	}
}

func TestAdviceSaveOtherFailureRecordsOnlyCode(t *testing.T) {
	cache := t.TempDir()
	if err := os.MkdirAll(filepath.Join(cache, "observed", "advice.json"), 0700); err != nil {
		t.Fatal(err)
	}
	state := advise.Load(cache)
	state.Once("synthetic", time.Now())
	saveAdviceState(state, cache, time.Now())
	b, err := os.ReadFile(filepath.Join(cache, "observed", "advice-save-error.json"))
	if err != nil || string(b) != "{\"code\":\""+adviceStateSaveFailed+"\"}\n" {
		t.Fatalf("wrong fixed failure code: %s %v", b, err)
	}
}

func TestAdviceSaveFailureFallsBackToFixedCode(t *testing.T) {
	cache := filepath.Join(t.TempDir(), "not-a-directory")
	if err := os.WriteFile(cache, nil, 0600); err != nil {
		t.Fatal(err)
	}
	var fallback bytes.Buffer
	reportAdviceSaveError(cache, adviceStateSaveFailed, &fallback)
	if got := fallback.String(); got != adviceStateSaveFailed+"\n" {
		t.Fatalf("fallback exposed non-code details: %q", got)
	}
	fallback.Reset()
	reportAdviceSaveError(cache, "untrusted-error-details", &fallback)
	if got := fallback.String(); got != adviceStateSaveFailed+"\n" {
		t.Fatalf("fallback accepted an unknown code: %q", got)
	}
}

func TestAdviceSaveHonorsRemainingHookBudget(t *testing.T) {
	cache := t.TempDir()
	holdAdviceLock(t, cache)
	state := advise.Load(cache)
	state.Once("synthetic", time.Now())
	start := time.Now()
	saveAdviceStateUntil(state, cache, start, start.Add(100*time.Millisecond))
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Fatalf("lock retry exceeded the caller's budget: %s", elapsed)
	}
	b, err := os.ReadFile(filepath.Join(cache, "observed", "advice-save-error.json"))
	if err != nil || string(b) != "{\"code\":\""+adviceStateBusy+"\"}\n" {
		t.Fatalf("deadline lost fixed busy code: %s %v", b, err)
	}
}

// A save that finds the lock busy because `modelplan reset` holds it leaves no record behind, and the
// record itself is not written while the reset holds its lock.
func TestAdviceSaveDuringAResetLeavesNoRecord(t *testing.T) {
	cache := t.TempDir()
	lock := holdAdviceLock(t, cache)
	state := advise.Load(cache)
	state.Once("synthetic", time.Now())
	if err := lock.Truncate(1); err != nil { // the reset's mark (package resetmark)
		t.Fatal(err)
	}
	start := time.Now()
	saveAdviceStateUntil(state, cache, start, start.Add(50*time.Millisecond))
	record := filepath.Join(cache, "observed", "advice-save-error.json")
	if _, err := os.Stat(record); !os.IsNotExist(err) {
		t.Errorf("a record was written during the reset: %v", err)
	}
	unlock, ok := consent.TryCacheLock(filepath.Join(cache, "observed", "advice-save-error.lock"))
	if !ok {
		t.Fatal("the record's lock is busy")
	}
	defer unlock()
	var fallback bytes.Buffer
	reportAdviceSaveError(cache, adviceStateBusy, &fallback)
	if _, err := os.Stat(record); !os.IsNotExist(err) || fallback.String() != adviceStateBusy+"\n" {
		t.Errorf("record %v, fallback %q", err, fallback.String())
	}
}

type waitForPublicationTimeout struct{}

func (waitForPublicationTimeout) RoundTrip(r *http.Request) (*http.Response, error) {
	<-r.Context().Done()
	return nil, r.Context().Err()
}

func TestHookFirstSyncAndBusySaveFitHostTimeout(t *testing.T) {
	h := newQuotaHookTest(t, "claude-code", "en")
	now := time.Now().UTC()
	h.reading("claude-code", now, hookWindow("weekly", 0, now.Add(72*time.Hour)))
	holdAdviceLock(t, h.st.Dir)
	startDetached = func(...string) error { return nil }
	client, err := publication.New("https://example.invalid", h.st, "test")
	if err != nil {
		t.Fatal(err)
	}
	client.HTTP.Transport = waitForPublicationTimeout{}
	var out bytes.Buffer
	start := time.Now()
	code := adviseHookAt(strings.NewReader(`{"session_id":"synthetic-thread"}`), &out, h.style, h.st, client, common{}, "claude-code", "", "", now)
	elapsed := time.Since(start)
	// The lower bound is the deterministic part (the stalled sync waits its full budget). The
	// upper bound proves the busy save stays tied to hookSaveBudget; its slack is wide because a
	// loaded CI runner once took 7.5 s of unrelated hook work, which says nothing about the budget.
	if code != 0 || !strings.Contains(out.String(), "used up") || elapsed < firstSyncWait || elapsed >= hookSaveBudget+5*time.Second {
		t.Fatalf("hook time/output: code=%d elapsed=%s output=%s", code, elapsed, out.String())
	}
	b, err := os.ReadFile(filepath.Join(h.st.Dir, "observed", "advice-save-error.json"))
	if err != nil || string(b) != "{\"code\":\""+adviceStateBusy+"\"}\n" {
		t.Fatalf("hook failed to record busy before host timeout: %s %v", b, err)
	}
}
