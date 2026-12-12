// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

func TestD725IdleWatcherSlowsAndWakesOnChanges(t *testing.T) {
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" {
		t.Skip("native file notifications are tested on Linux and macOS")
	}
	_, _, cache := refreshFixture(t, consent.ScopeCodexRuntimeUsage)
	codexHome := filepath.Join(cache, "codex-home")
	if err := os.Mkdir(codexHome, 0o700); err != nil {
		t.Fatal(err)
	}
	var scans atomic.Int32
	paths := func(consent.Admission) quota.Paths {
		return quota.Paths{Cache: cache, LocalFile: filepath.Join(cache, "local.json"), CodexHome: codexHome}
	}
	b, err := NewSharedBackend(SharedConfig{
		Detect: func() detect.Report { return detect.Report{} }, Paths: paths,
		WatchPaths: func(a consent.Admission) quota.Paths {
			scans.Add(1)
			return paths(a)
		},
		Cleanup: func(string, bool, consent.EraseGuard) error { return nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		b.watchChanges(ctx)
		close(done)
	}()
	defer func() {
		cancel()
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Error("watcher did not release its native watches")
		}
	}()
	await := func(reason string) {
		t.Helper()
		select {
		case <-b.changes:
		case <-time.After(time.Second):
			t.Fatalf("watcher did not wake for %s before the idle scan", reason)
		}
	}
	await("initial sample")
	before := scans.Load()
	time.Sleep(900 * time.Millisecond)
	if got := scans.Load() - before; got > 2 {
		t.Errorf("idle watcher ran %d scans in 900 ms, want at most 2", got)
	}

	tmp := filepath.Join(cache, "pending.json")
	if err := os.WriteFile(tmp, []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(tmp, filepath.Join(cache, "local.json")); err != nil {
		t.Fatal(err)
	}
	await("an atomic local file replacement")

	if err := os.WriteFile(filepath.Join(codexHome, "auth.json"), []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	await("admitted Codex login metadata")

	if err := consent.Change(consent.Path(), func(state *consent.State) error {
		return consent.Set(state, "codex", false, "", "", time.Now())
	}); err != nil {
		t.Fatal(err)
	}
	await("external revocation")
	if consent.Capture().Allows("codex", consent.Runtime) {
		t.Fatal("the fixture failed to revoke Codex")
	}

	b.armAccountTodayDeadline(time.Now().Add(200 * time.Millisecond))
	await("the subscriber's Today deadline")
}

func TestD725IdleStepsCountsRoundsAndKeepsDeadlines(t *testing.T) {
	_, _, cache := refreshFixture(t, consent.ScopeCodexRuntimeUsage)
	var fallback time.Time
	b, err := NewSharedBackend(SharedConfig{
		Detect:  func() detect.Report { return detect.Report{} },
		Paths:   func(consent.Admission) quota.Paths { return quota.Paths{Cache: cache} },
		Cleanup: func(string, bool, consent.EraseGuard) error { return nil },
		ResetFallbackWake: func() (time.Time, bool) {
			return fallback, !fallback.IsZero()
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	start := time.Now()
	end := start.Add(30 * time.Minute)
	steps := b.IdleSteps()
	for at := start; at.Before(end); at = steps.NextWatch(at) {
		steps.Watch(at)
		if steps.Pending() && !at.Equal(start) {
			t.Fatal("stable idle inputs scheduled another snapshot")
		}
	}
	if got := steps.WatchRounds(); got != 900 {
		t.Fatalf("idle rounds in 30 virtual minutes = %d, want 900", got)
	}
	// Replay the previous fixed ticker against the same watcher seam and inputs.
	baseline := b.IdleSteps()
	for at := start; at.Before(end); at = at.Add(200 * time.Millisecond) {
		baseline.Watch(at)
	}
	if got := baseline.WatchRounds(); got != 9000 {
		t.Fatalf("200 ms baseline rounds = %d, want 9000", got)
	}
	steps.Pending() // consume the baseline observer's independent initial notice

	today := end.Add(125 * time.Millisecond)
	fallback = end.Add(450 * time.Millisecond)
	b.armAccountTodayDeadline(today)
	steps.Watch(end)
	if next := steps.NextWatch(end); !next.Equal(today) || steps.Pending() {
		t.Fatalf("next wake = %v, want the unconsumed Today deadline %v", next, today)
	}
	steps.Watch(today)
	if next := steps.NextWatch(today); !next.Equal(fallback) || !steps.Pending() {
		t.Fatalf("next wake = %v, want the fallback deadline %v after notifying Today", next, fallback)
	}
	steps.Watch(fallback)
	if !steps.Pending() {
		t.Fatal("fallback deadline produced no notification")
	}
	steps.Watch(fallback)
	if steps.Pending() {
		t.Fatal("fallback deadline produced a duplicate notification")
	}
}
