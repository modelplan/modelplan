// SPDX-License-Identifier: MIT
package appserver

import (
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

// A05: the AIhot fallback's deadlines (the publication's staleness transition, a feed's next
// retry) are evaluated only while a view is built. An idle subscribed engine must be woken at
// each deadline, once, without another input changing.
func TestWatcherWakesAnIdleEngineAtTheFallbackDeadline(t *testing.T) {
	_, paths, _ := refreshFixture(t, consent.ScopeCodexRuntimeUsage)
	var deadline atomic.Pointer[time.Time]
	var offered atomic.Bool
	b, err := NewSharedBackend(SharedConfig{Detect: func() detect.Report { return detect.Report{} },
		Paths:   func(a consent.Admission) quota.Paths { return paths(a) },
		Cleanup: func(string, bool, consent.EraseGuard) error { return nil },
		ResetFallbackWake: func() (time.Time, bool) {
			offered.Store(true)
			if d := deadline.Load(); d != nil {
				return *d, true
			}
			return time.Time{}, false
		}})
	if err != nil {
		t.Fatal(err)
	}
	steps := b.IdleSteps()
	at := time.Now()
	poll := func() bool {
		steps.Watch(at)
		at = at.Add(200 * time.Millisecond)
		return steps.Pending()
	}
	poll() // the first sample's own wake
	poll()
	if poll() {
		t.Fatal("an idle engine with no fallback deadline signalled a change")
	}
	due := at.Add(30 * time.Minute)
	deadline.Store(&due)
	if poll() {
		t.Fatal("the engine woke before the deadline")
	}
	at = due
	if !poll() {
		t.Fatal("the engine did not wake at the fallback deadline")
	}
	if poll() {
		t.Fatal("the same deadline woke the engine twice")
	}
	next := due.Add(15 * time.Minute) // the retry the fetch scheduled
	deadline.Store(&next)
	if poll() {
		t.Fatal("the engine woke before the retry deadline")
	}
	at = next
	if !poll() {
		t.Fatal("the engine did not wake at the retry deadline")
	}
	deadline.Store(nil) // the publication is fresh again, then stale again at the same instant
	poll()
	deadline.Store(&next)
	if !poll() {
		t.Fatal("a deadline that returned after a fresh spell did not wake the engine")
	}
}
