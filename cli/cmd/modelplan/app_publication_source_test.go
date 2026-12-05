// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/publication"
	"github.com/modelplan/modelplan/cli/internal/store"
)

// AUD-03: freshness, attempt spacing and backoff recorded for one source never hold back another.
func TestPublicationScheduleIsPerSource(t *testing.T) {
	const a, b = "https://a.example", "https://b.example"
	now := time.Now()
	st := &store.Store{Dir: t.TempDir()}
	f := newPublicationFixture(t, nil)
	// Source A was throttled a minute ago and is backed off for another hour.
	saveFixture(t, st, f, store.State{Base: a, CheckedAt: now.Add(-time.Hour), LastAttemptAt: now.Add(-time.Minute), NextCheckAt: now.Add(time.Hour), Failures: 1})
	d, s, err := publication.Load(st)
	if err != nil || d == nil {
		t.Fatal(d, err)
	}
	if scheduledPublicationSyncDue(st, d, s, a, now) {
		t.Error("source A is inside its own backoff")
	}
	if !scheduledPublicationSyncDue(st, d, s, b, now) {
		t.Error("source A's backoff held back source B (background CLI entry points)")
	}
	if !scheduledPublicationSyncDue(st, d, s, b+"/", now) == scheduledPublicationSyncDue(st, d, s, b, now) {
		t.Error("a trailing slash changed the schedule")
	}

	// The app scheduler for B syncs now, and keeps A's cached state out of its sleep.
	for name, c := range map[string]struct {
		base      string
		wantSyncs int
	}{"same source stays backed off": {a, 0}, "other source checks at once": {b, 1}} {
		app, _, syncs := scriptedAppPublication(st, now, []func() error{func() error { return nil }, func() error { return nil }})
		app.base = c.base
		failures := 0
		delay := app.pass(context.Background(), &failures)
		if *syncs != c.wantSyncs {
			t.Errorf("%s: %d syncs, want %d (delay %v)", name, *syncs, c.wantSyncs, delay)
		}
		if c.wantSyncs == 0 && delay != time.Hour {
			t.Errorf("%s: sleeps %v, want the remaining hour", name, delay)
		}
	}
}

// AUD-06: Wake ends a long wait at once and never blocks.
func TestAppPublicationWakeEndsWait(t *testing.T) {
	app := newAppPublication(context.Background(), &store.Store{Dir: t.TempDir()}, "http://127.0.0.1:1")
	defer app.Close()
	app.Wake()
	app.Wake() // a second wake while one is pending must not block
	done := make(chan error, 1)
	go func() { done <- app.wait(context.Background(), time.Hour) }()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("a pending wake did not end the hour-long wait")
	}
}

// AUD-01: a state-file wake restarts the app's scheduler only when its own source's state changed;
// another source's check (a hook on another base) leaves the wait alone.
func TestAppPublicationWakesOnlyForOwnSource(t *testing.T) {
	const a, b = "https://a.example", "https://b.example"
	st := &store.Store{Dir: t.TempDir()}
	now := time.Now()
	state := store.State{Base: a, CheckedAt: now, LastAttemptAt: now, NextCheckAt: now.Add(time.Hour), ETag: `"a1"`}
	if err := st.SaveState(state); err != nil {
		t.Fatal(err)
	}
	app := newAppPublication(context.Background(), st, a)
	defer app.Close()
	failures := 0
	if delay := app.pass(context.Background(), &failures); delay <= 0 {
		t.Fatalf("A is inside its interval, got delay %v", delay)
	}
	// The hook checks source B: only B's entry changes.
	state.Sources = map[string]store.State{b: {Base: b, CheckedAt: now, LastAttemptAt: now, NextCheckAt: now.Add(10 * time.Minute), ETag: `"b1"`}}
	if err := st.SaveState(state); err != nil {
		t.Fatal(err)
	}
	app.Wake()
	start := time.Now()
	if err := app.wait(context.Background(), 300*time.Millisecond); err != nil {
		t.Fatal(err)
	}
	if took := time.Since(start); took < 250*time.Millisecond {
		t.Fatalf("source B's check woke source A's scheduler after %v", took)
	}
	// Another client checks A itself: that wakes it.
	state.ETag, state.NextCheckAt = `"a2"`, now.Add(2*time.Hour)
	if err := st.SaveState(state); err != nil {
		t.Fatal(err)
	}
	app.Wake()
	done := make(chan error, 1)
	go func() { done <- app.wait(context.Background(), time.Hour) }()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("a change to A's own state did not wake A's scheduler")
	}
}
