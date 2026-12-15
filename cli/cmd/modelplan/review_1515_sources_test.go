// SPDX-License-Identifier: MIT
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/publication"
	"github.com/modelplan/modelplan/cli/internal/store"
)

// macrevb-1515-1: modelplan doctor never prints what another source recorded in raw form: the source key, its
// base, its error and its ETag, nor the legacy otherBase.
func TestDoctorRedactsEverySourceState(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("MODELPLAN_CACHE", dir)
	st := &store.Store{Dir: dir}
	f := newPublicationFixture(t, nil)
	saveFixture(t, st, f, store.State{
		Base:      "https://a.example",
		OtherBase: "https://user:canary-other@c.example/?q=canary-other",
		Sources: map[string]store.State{
			"https://user:canary-key@b.example/?q=canary-key#canary-key": {
				Base: "https://user:canary-base@b.example/?q=canary-base", LastError: "GET /x?token=canary-error: HTTP 503",
				ETag: `"canary-etag"`, PublicationID: "0123456789abcdef01234567", NextCheckAt: time.Now().Add(time.Hour), Failures: 2,
			},
		},
	})
	var out, stderr bytes.Buffer
	if code := run([]string{"doctor", "--offline"}, nil, &out, &stderr); code != 0 {
		t.Fatalf("doctor exited %d: %s", code, stderr.String())
	}
	if strings.Contains(out.String(), "canary") || strings.Contains(stderr.String(), "canary") {
		t.Fatalf("doctor printed raw per-source state:\n%s", out.String())
	}
	var got struct {
		State struct {
			Sources []struct {
				Base      string `json:"base"`
				LastError string `json:"lastError"`
				Failures  int    `json:"failures"`
			} `json:"sources"`
		} `json:"state"`
	}
	if err := json.Unmarshal(out.Bytes(), &got); err != nil || len(got.State.Sources) != 2 {
		t.Fatalf("doctor no longer reports the other sources: %v\n%s", err, out.String())
	}
	seen := map[string]bool{}
	for _, s := range got.State.Sources {
		seen[s.Base] = true
		if s.Base == "https://b.example/" && (s.LastError != "previous sync failed" || s.Failures != 2) {
			t.Fatalf("source B summary: %+v", s)
		}
	}
	if !seen["https://b.example/"] || !seen["https://c.example/"] {
		t.Fatalf("source bases: %v", seen)
	}
}

// twoSourceFixtures caches publication pa for source a and pb for source b, b displayed.
func twoSourceFixtures(t *testing.T, st *store.Store, a, b string, pa, pb publicationFixture, ownA, ownB store.State) {
	t.Helper()
	saveFixture(t, st, pa, ownA)
	sa, _ := st.State()
	sa.Base = a
	ownB.Base = b
	saveFixture(t, st, pb, ownB)
	sb, _ := st.State()
	sb.Sources = map[string]store.State{a: sa}
	if err := st.SaveState(sb); err != nil {
		t.Fatal(err)
	}
}

func withPendingReset(now time.Time) func(map[string]json.RawMessage) {
	return func(doc map[string]json.RawMessage) {
		var data map[string]json.RawMessage
		_ = json.Unmarshal(doc["data"], &data)
		data["resets"] = json.RawMessage(`[{"status":"upstream-announced","schedule":{"from":"` + now.Add(time.Hour).Format(time.RFC3339) + `"}}]`)
		doc["data"], _ = json.Marshal(data)
	}
}

// macrevb-1515-3: the app's cadence for source A follows A's own verified publication, never the displayed
// publication of another source B: A's due pending reset is checked at A's deadline while B is displayed, and B's
// pending reset does not drive A's checks.
func TestAppPublicationCadenceUsesOwnSourcePublication(t *testing.T) {
	const a, b = "https://a.example", "https://b.example"
	now := time.Now()
	pending := newPublicationFixture(t, withPendingReset(now))
	plain := newPublicationFixture(t, nil)
	if pending.id == plain.id {
		t.Fatal("fixtures share an ID")
	}
	checked := now.Add(-4 * time.Minute) // past the 3-minute pending interval, inside the ordinary ten minutes
	for _, c := range []struct {
		name      string
		pa, pb    publicationFixture
		ownA      store.State
		wantSyncs int
	}{
		{"A's pending reset is due while B is displayed", pending, plain, store.State{CheckedAt: checked, LastAttemptAt: checked, NextCheckAt: checked.Add(publication.PendingResetCheckInterval)}, 1},
		{"B's pending reset does not drive A", plain, pending, store.State{CheckedAt: checked, LastAttemptAt: checked}, 0},
	} {
		t.Run(c.name, func(t *testing.T) {
			st := &store.Store{Dir: t.TempDir()}
			twoSourceFixtures(t, st, a, b, c.pa, c.pb, c.ownA, store.State{CheckedAt: now, LastAttemptAt: now, NextCheckAt: now.Add(10 * time.Minute)})
			if d, s, err := publication.Load(st); err != nil || s.Base != b || d.PublicationID != c.pb.id {
				t.Fatalf("B is not displayed: %v", err)
			}
			app, _, syncs := scriptedAppPublication(st, now, []func() error{func() error { return nil }})
			app.base = a
			failures := 0
			delay := app.pass(context.Background(), &failures)
			if *syncs != c.wantSyncs {
				t.Fatalf("%d syncs, want %d (delay %v)", *syncs, c.wantSyncs, delay)
			}
			d, s, _ := publication.Load(st)
			if got := scheduledPublicationSyncDue(st, d, s, a, now); got != (c.wantSyncs == 1) {
				t.Fatalf("background gate for A due=%v", got)
			}
		})
	}
}

// macrevb-1515-4: a failed check of source B, recorded while the app waits on displayed source A, keeps B's
// backoff and the shared failure diagnostic but does not end A's wait; a change to A's own state still does.
func TestAppPublicationIgnoresOtherSourceFailure(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("MODELPLAN_CACHE", dir)
	st := &store.Store{Dir: dir}
	const a = "https://a.example"
	now := time.Now()
	saveFixture(t, st, newPublicationFixture(t, nil), store.State{Base: a, CheckedAt: now, LastAttemptAt: now, NextCheckAt: now.Add(time.Hour)})
	app := newAppPublication(context.Background(), st, a)
	defer app.Close()
	failures := 0
	if delay := app.pass(context.Background(), &failures); delay <= 0 {
		t.Fatalf("A is inside its interval, got delay %v", delay)
	}
	other, err := publication.New("http://127.0.0.1:1", st, "test")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := other.Sync(context.Background(), false); err == nil {
		t.Fatal("unreachable base synced")
	}
	s, _ := st.State()
	if s.Base != a || s.LastError == "" || publication.StateFor(s, other.Base).Failures != 1 {
		t.Fatalf("B's failure was not recorded as before: %+v", s)
	}
	app.Wake()
	start := time.Now()
	if err := app.wait(context.Background(), 300*time.Millisecond); err != nil {
		t.Fatal(err)
	}
	if took := time.Since(start); took < 250*time.Millisecond {
		t.Fatalf("source B's failure woke source A's scheduler after %v", took)
	}
	s.NextCheckAt = now.Add(2 * time.Hour)
	if err := st.SaveState(s); err != nil {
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
