package quota

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// Invariant (P2-06, audit F04): a refresh asked through the production doctor entry point
// (RefreshReaderDiagnostics) that is deferred before any ZCode/GLM read finished (shared native
// lock, provider lock, or an active attempt reservation) leaves the fixed cause refresh_deferred
// and a next-retry time, never "not_read" without a cause. The doctor entry point is not a manual
// refresh: its budget policy is unchanged.
func TestP206DoctorRefreshDeferredNamesCause(t *testing.T) {
	hold := func(t *testing.T, cache, name string) {
		t.Helper()
		lock := filepath.Join(cache, "observed", name)
		if err := os.MkdirAll(filepath.Dir(lock), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(lock, nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	cases := map[string]func(t *testing.T, cache string, now time.Time){
		"shared native lock": func(t *testing.T, cache string, _ time.Time) { hold(t, cache, "native.lock") },
		"provider lock":      func(t *testing.T, cache string, _ time.Time) { hold(t, cache, "zai.lock") },
		"attempt reservation": func(t *testing.T, cache string, now time.Time) {
			if _, err := startReaderAttempt(context.Background(), cache, "zai", zaiProviderFile, now.Add(-10*time.Second), now.Add(5*time.Minute)); err != nil {
				t.Fatal(err)
			}
		},
	}
	for name, setup := range cases {
		t.Run(name, func(t *testing.T) {
			p, cache := b15ZaiAdmitted(t)
			now := time.Now().UTC()
			setup(t, cache, now)
			_ = RefreshReaderDiagnostics(context.Background(), p, now)
			r := diagnosticRow(t, ReaderDiagnostics(p, now), "zai")
			if r.State != refreshDeferredState || r.Cause != "refresh_deferred" {
				t.Fatalf("deferred doctor refresh has no fixed cause: %+v", r)
			}
			if r.NextRetry == "" {
				t.Fatalf("deferred doctor refresh has no next retry: %+v", r)
			}
		})
	}
}

// Invariant (P2-06, macrevb-1805-1): a deferral note written after the first read's pre-fetch checkpoint
// (that read still holds the lock) wins over the unfinished-attempt timeout: refresh_deferred with a
// nextRetry. A checkpoint newer than the note (a later attempt that died) still reads as timeout.
func TestP206FreshDeferralBeatsUnfinishedCheckpoint(t *testing.T) {
	p, cache := b15ZaiAdmitted(t)
	now := time.Now().UTC()
	if !saveZaiConfigState(cache, zaiConfigState{SchemaVersion: 1, AttemptAt: now.Add(-10 * time.Second), NextAt: now.Add(5 * time.Minute)}) {
		t.Fatal("save")
	}
	lock := filepath.Join(cache, "observed", "native.lock")
	if err := os.MkdirAll(filepath.Dir(lock), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(lock, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	_ = RefreshReaderDiagnostics(context.Background(), p, now)
	r := diagnosticRow(t, ReaderDiagnostics(p, now), "zai")
	if r.State != refreshDeferredState || r.Cause != "refresh_deferred" || r.NextRetry == "" {
		t.Fatalf("fresh deferral lost to the unfinished checkpoint: %+v", r)
	}
	// A later attempt that never finished is newer than the note: timeout again.
	if !saveZaiConfigState(cache, zaiConfigState{SchemaVersion: 1, AttemptAt: now.Add(time.Minute), NextAt: now.Add(5 * time.Minute)}) {
		t.Fatal("save")
	}
	r = diagnosticRow(t, ReaderDiagnostics(p, now.Add(2*time.Minute)), "zai")
	if r.State != "unavailable:reader_error:timeout" {
		t.Fatalf("stale deferral hid a newer unfinished attempt: %+v", r)
	}
}
