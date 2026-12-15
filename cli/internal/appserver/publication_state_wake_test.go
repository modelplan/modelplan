// SPDX-License-Identifier: MIT
package appserver

import (
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

// AUD-06: the app's publication scheduler sleeps to a deadline; another client that rewrites the shared
// state.json (an earlier NextCheckAt) must wake it. The change watcher is the only observer of that file.
func TestWatcherWakesPublicationSchedulerOnStateChange(t *testing.T) {
	_, paths, cache := refreshFixture(t, consent.ScopeCodexRuntimeUsage)
	b, err := NewSharedBackend(SharedConfig{Detect: func() detect.Report { return detect.Report{} },
		Paths: func(a consent.Admission) quota.Paths { return paths(a) }, Cleanup: func(string, bool, consent.EraseGuard) error { return nil }})
	if err != nil {
		t.Fatal(err)
	}
	var wakes atomic.Int32
	b.SetPublicationChanged(func() { wakes.Add(1) })
	steps := b.IdleSteps()
	at := time.Now()
	poll := func() int32 {
		steps.Watch(at)
		at = at.Add(200 * time.Millisecond)
		return wakes.Load()
	}
	state := filepath.Join(cache, "state.json")
	if err := os.WriteFile(state, []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	// The first sample wakes once: a write after the scheduler's read and before this tick must not become the baseline.
	if got := poll(); got != 1 {
		t.Fatalf("the first watcher sample woke the scheduler %d times, want 1", got)
	}
	if got := poll(); got != 1 {
		t.Fatalf("an unchanged state file woke the scheduler again: %d", got)
	}
	if err := os.WriteFile(state, []byte(`{"base":"https://modelplan.ai","nextCheckAt":"2026-12-03T00:00:00Z"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := poll(); got != 2 {
		t.Fatalf("a rewritten state.json woke the scheduler %d times, want 2 in all", got)
	}
	if got := poll(); got != 2 {
		t.Fatalf("no further change woke it again: %d", got)
	}
}
