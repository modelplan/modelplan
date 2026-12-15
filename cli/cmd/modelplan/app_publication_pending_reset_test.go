// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"sync/atomic"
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

func pendingResetFixture(t *testing.T, now time.Time) publicationFixture {
	t.Helper()
	return newPublicationFixture(t, func(doc map[string]json.RawMessage) {
		var data map[string]json.RawMessage
		if err := json.Unmarshal(doc["data"], &data); err != nil {
			t.Fatal(err)
		}
		data["resets"] = publicationJSON(t, []map[string]any{{
			"id":          "next-reset",
			"status":      "upstream-announced",
			"publishedAt": now.Add(-time.Hour),
		}})
		doc["data"] = publicationJSON(t, data)
	})
}

func TestAppPublicationHonorsPersistedBackoff(t *testing.T) {
	start := time.Date(2026, 12, 2, 8, 0, 0, 0, time.UTC)
	clock := start
	ctx := context.Background()
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/publications/current.json" {
			t.Errorf("unexpected request %s", r.URL.Path)
			http.NotFound(w, r)
			return
		}
		if hits.Add(1) == 1 {
			w.Header().Set("Retry-After", "3600")
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		w.WriteHeader(http.StatusNotModified)
	}))
	t.Cleanup(srv.Close)

	st := &store.Store{Dir: t.TempDir()}
	saveFixture(t, st, pendingResetFixture(t, start), store.State{
		Base: srv.URL, CheckedAt: start.Add(-staleAfter - time.Minute),
		LastAttemptAt: start.Add(-staleAfter - time.Minute), ETag: `"cached"`,
	})
	state := func() store.State {
		t.Helper()
		s, err := st.State()
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	client, err := publication.New(srv.URL, st, "test")
	if err != nil {
		t.Fatal(err)
	}
	client.Now = func() time.Time { return clock }
	client.NoCheckDelay = true
	client.Jitter = func() time.Duration { return 0 }

	var result publication.Result
	var syncs int
	extendBackoff := false
	a := &appPublication{
		st: st, base: srv.URL, now: client.Now, subscribed: func() bool { return true }, jitter: client.Jitter,
		sync: func(ctx context.Context) (publication.Result, error) {
			syncs++
			if extendBackoff {
				// A different process can extend the deadline after pass reads the cache.
				s := state()
				s.NextCheckAt = clock.Add(5 * time.Minute)
				if err := st.SaveState(s); err != nil {
					t.Fatal(err)
				}
			}
			res, err := client.Sync(ctx, false)
			result = res
			return res, err
		},
	}
	failures := 0
	delay := a.pass(ctx, &failures)
	next := state().NextCheckAt
	if !next.Equal(start.Add(time.Hour)) || hits.Load() != 1 {
		t.Fatalf("HTTP 429 did not persist the one-hour deadline: deadline=%v requests=%d", next, hits.Load())
	}
	if delay != time.Hour || failures != 1 {
		t.Errorf("after HTTP 429: delay=%v failures=%d, want 1h and 1 failure", delay, failures)
	}

	retryAt := a.retryAt
	clock = start.Add(30 * time.Minute)
	if delay := a.pass(ctx, &failures); delay != 30*time.Minute || syncs != 1 ||
		failures != 1 || !a.retryAt.Equal(retryAt) {
		t.Errorf("during backoff: delay=%v syncs=%d skipped=%v failures=%d retry=%v, want 30m, no new sync, and preserved retry",
			delay, syncs, result.Skipped, failures, a.retryAt)
	}

	clock = next
	extendBackoff = true
	syncsBefore := syncs
	if delay := a.pass(ctx, &failures); delay != 5*time.Minute || syncs != syncsBefore+1 ||
		!result.Skipped || hits.Load() != 1 || failures != 1 || !a.retryAt.Equal(retryAt) {
		t.Errorf("concurrent backoff: delay=%v syncs=%d skipped=%v requests=%d failures=%d retry=%v, want a real skipped sync and preserved retry",
			delay, syncs-syncsBefore, result.Skipped, hits.Load(), failures, a.retryAt)
	}

	clock = state().NextCheckAt
	extendBackoff = false
	a.pass(ctx, &failures)
	if hits.Load() != 2 || !result.NotModified || failures != 0 || !a.retryAt.IsZero() || !state().CheckedAt.Equal(clock) {
		t.Errorf("after deadline: requests=%d result=%+v failures=%d retry=%v checked=%v",
			hits.Load(), result, failures, a.retryAt, state().CheckedAt)
	}
}

func TestPublicationPendingResetSchedulesDetachedSync(t *testing.T) {
	for _, cmd := range []struct {
		args  []string
		input string
	}{
		{[]string{"statusline", "--harness", "claude-code"}, `{"model":{"id":"claude-sonnet-4-6"}}`},
		{[]string{"advise", "--hook", "claude-code"}, `{"hook_event_name":"UserPromptSubmit"}`},
		{[]string{"desktop", "--json"}, ""},
	} {
		t.Run(cmd.args[0], func(t *testing.T) {
			_, cache := freshAppHome(t)
			t.Setenv("MODELPLAN_READERS", "off")
			st := &store.Store{Dir: cache}
			now := time.Now().UTC()
			pending, ordinary := pendingResetFixture(t, now), newPublicationFixture(t, nil)
			for _, c := range []struct {
				name string
				f    publicationFixture
				age  time.Duration
				next time.Time
				flag string
				want bool
			}{
				{name: "pending due", f: pending, age: 4 * time.Minute, next: now.Add(-time.Minute), want: true},
				{name: "pending due without stored deadline", f: pending, age: 4 * time.Minute, want: true},
				{name: "pending before deadline", f: pending, age: 2 * time.Minute},
				{name: "pending in backoff", f: pending, age: 4 * time.Minute, next: now.Add(time.Hour)},
				{name: "ordinary fresh", f: ordinary, age: 4 * time.Minute},
				{name: "ordinary stale", f: ordinary, age: staleAfter + time.Minute, want: true},
				{name: "ordinary stale in backoff", f: ordinary, age: staleAfter + time.Minute, next: now.Add(time.Hour)},
				{name: "offline", f: pending, age: 4 * time.Minute, flag: "--offline"},
				{name: "read only", f: pending, age: 4 * time.Minute, flag: "--read-only"},
			} {
				if c.flag == "--read-only" && cmd.args[0] != "desktop" {
					continue
				}
				t.Run(c.name, func(t *testing.T) {
					var scheduled int
					var launched atomic.Bool
					srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
						if !launched.Load() || r.URL.Path != "/publications/current.json" {
							t.Errorf("unexpected request %s before scheduled sync or outside the pointer check", r.URL.Path)
							http.NotFound(w, r)
							return
						}
						w.WriteHeader(http.StatusNotModified)
					}))
					t.Cleanup(srv.Close)
					checked := now.Add(-c.age)
					saveFixture(t, st, c.f, store.State{
						Base: srv.URL, CheckedAt: checked, LastAttemptAt: checked, NextCheckAt: c.next,
					})
					if _, _, err := publication.Load(st); err != nil {
						t.Fatalf("cache fixture: %v", err)
					}
					old := startDetached
					t.Cleanup(func() { startDetached = old })
					startDetached = func(args ...string) error {
						if !slices.Equal(args, []string{"sync", "--quiet", "--scheduled", "--base", srv.URL}) {
							t.Fatalf("unexpected detached command %q", args)
						}
						scheduled++
						client, err := publication.New(srv.URL, st, "test")
						if err != nil {
							t.Fatal(err)
						}
						client.NoCheckDelay = true
						client.Jitter = func() time.Duration { return 0 }
						launched.Store(true)
						res, err := client.Sync(context.Background(), false)
						if err != nil || !res.NotModified {
							t.Errorf("scheduled sync did not check the pointer: result=%+v error=%v", res, err)
						}
						return nil
					}
					args := append(slices.Clone(cmd.args), "--base", srv.URL)
					if c.flag != "" {
						args = append(args, c.flag)
					}
					if code, _, stderr := consentRun(args, cmd.input); code != 0 {
						t.Fatalf("exit code %d: %s", code, stderr)
					}
					want := 0
					if c.want {
						want = 1
					}
					if scheduled != want {
						t.Errorf("scheduled %d syncs, want %d", scheduled, want)
					}
				})
			}
		})
	}
}
