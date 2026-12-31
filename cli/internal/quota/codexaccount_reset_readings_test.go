// SPDX-License-Identifier: MIT
package quota

import (
	"testing"
	"time"
)

func TestResetReadingsAcrossEngineRestart(t *testing.T) {
	clock := time.Date(2026, 12, 26, 21, 30, 0, 0, time.UTC)
	snapshot := func(at, reset time.Time) *accountSnap {
		used := 20.0
		return &accountSnap{SchemaVersion: 1, Status: "ok", SubscriptionRef: "first", Plan: "plus", LoginGeneration: "same", ObservedAt: at, Windows: []Window{
			{Kind: "weekly", WindowMinutes: 10080, ResetMode: "fixed", ObservedAt: at, ResetsAt: &reset, UsedPercent: &used},
		}}
	}
	cache := t.TempDir()
	before := snapshot(clock.Add(-time.Hour), clock.Add(3*24*time.Hour))
	if err := save(cache, before); err != nil {
		t.Fatal(err)
	}
	after := snapshot(clock, clock.Add(7*24*time.Hour))
	reconcileCodexWindows(loadAccount(cache), after, clock, true)
	if err := save(cache, after); err != nil {
		t.Fatal(err)
	}
	reloaded := loadAccount(cache)
	if len(reloaded.ResetReadings) != 2 || !reloaded.ResetReadings[0].Reset.Equal(*before.Windows[0].ResetsAt) || !reloaded.ResetReadings[1].At.Equal(clock) {
		t.Fatalf("history after reload: %+v", reloaded.ResetReadings)
	}
	for _, change := range []func(*accountSnap){
		func(s *accountSnap) { s.SubscriptionRef = "other" },
		func(s *accountSnap) { s.LoginGeneration = "new" },
		func(s *accountSnap) { s.Route = "oauth" },
		func(s *accountSnap) { s.Plan = "pro" },
	} {
		next := snapshot(clock.Add(time.Minute), clock.Add(7*24*time.Hour))
		change(next)
		reconcileCodexWindows(reloaded, next, next.ObservedAt, true)
		if len(next.ResetReadings) != 0 {
			t.Fatal("history crossed account, grant or plan")
		}
	}
}
