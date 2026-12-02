// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/publication"
	"github.com/modelplan/modelplan/cli/internal/store"
)

// b8-owner-62: the live publication 6d6f937184321db6707eb88d (2026-12-02T05:05Z) carried OpenAI's confirmed reset and the
// next one announced for 2026-12-03 16:00 +08:00, but the app re-checked the pointer only every 15-30 minutes (6 hours
// without a tracked subscription), so the cockpit, widget and calendar showed neither. While an announcement is pending
// the app checks every 3 minutes (D530), with or without a tracked subscription.
func TestAppPublicationPendingResetLivePublication(t *testing.T) {
	const dir = "../../internal/publication/testdata/b8-owner-62"
	client, err := os.ReadFile(dir + "/client.json")
	if err != nil {
		t.Fatal(err)
	}
	manifest, err := os.ReadFile(dir + "/manifest.json")
	if err != nil {
		t.Fatal(err)
	}
	reported := time.Date(2026, 12, 2, 5, 20, 0, 0, time.UTC)
	st := &store.Store{Dir: t.TempDir()}
	t.Setenv("MODELPLAN_CACHE", st.Dir)
	if _, err := store.Open(); err != nil {
		t.Fatal(err)
	}
	const id = "6d6f937184321db6707eb88d"
	clientHash, manifestHash := publicationHash(client), publicationHash(manifest)
	if err := st.PutObject(clientHash, client); err != nil {
		t.Fatal(err)
	}
	if err := st.PutManifest(id, manifest); err != nil {
		t.Fatal(err)
	}
	save := func(state store.State) {
		t.Helper()
		state.Base, state.PublicationID, state.ManifestHash, state.Component, state.ComponentHash = publication.DefaultBase, id, manifestHash, "client", clientHash
		if err := st.SaveState(state); err != nil {
			t.Fatal(err)
		}
	}
	save(store.State{})
	if d, _, err := publication.Load(st); err != nil || d == nil {
		t.Fatalf("live publication fixture does not verify: %v", err)
	}
	cases := []struct {
		name       string
		now        time.Time
		checked    time.Duration // age of the last successful check
		next       time.Duration // the cache's own next check, relative to the last check (0: none)
		subscribed bool
		wantSyncs  int
	}{
		{"checked 2 min ago", reported, 2 * time.Minute, 0, false, 0},
		{"checked 3 min ago, no subscription", reported, 3*time.Minute + time.Second, 0, false, 1},
		{"checked 3 min ago, subscribed", reported, 3*time.Minute + time.Second, 0, true, 1},
		{"Sync's own next check is later", reported, 4 * time.Minute, 5 * time.Minute, false, 0},
		{"Sync's own next check has passed", reported, 6 * time.Minute, 5 * time.Minute, false, 1},
		{"nothing pending a day after the deadline", time.Date(2026, 12, 4, 8, 1, 0, 0, time.UTC), time.Hour, 0, false, 0},
	}
	for _, c := range cases {
		checked := c.now.Add(-c.checked)
		state := store.State{CheckedAt: checked, LastAttemptAt: checked}
		if c.next > 0 {
			state.NextCheckAt = checked.Add(c.next)
		}
		save(state)
		a, _, syncs := scriptedAppPublication(st, c.now, []func() error{func() error { return nil }})
		a.subscribed = func() bool { return c.subscribed }
		a.jitter = func() time.Duration { return resetNoticeSpread }
		failures := 0
		delay := a.pass(context.Background(), &failures)
		if *syncs != c.wantSyncs {
			t.Errorf("%s: %d syncs, want %d", c.name, *syncs, c.wantSyncs)
		}
		if c.wantSyncs == 0 && c.name == "checked 2 min ago" && delay != time.Minute+time.Second {
			t.Errorf("%s: next look in %v, want the pending interval (1m1s)", c.name, delay)
		}
	}
}
