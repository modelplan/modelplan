// SPDX-License-Identifier: MIT
package publication

import (
	"encoding/json"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/store"
)

// B8OwnerFixtureDir holds the live publication 6d6f937184321db6707eb88d (published 2026-12-02T05:05Z) exactly as
// CLI 0.5.80 cached it: the client component and its manifest. Its resets carry the reset OpenAI confirmed on
// 2026-12-02 and the next one announced for 2026-12-03 16:00 +08:00 (b8-owner-62).
const b8OwnerFixtureDir = "testdata/b8-owner-62"

func TestPendingResetLivePublicationB8Owner62(t *testing.T) {
	client, err := os.ReadFile(b8OwnerFixtureDir + "/client.json")
	if err != nil {
		t.Fatal(err)
	}
	var o struct {
		Data struct {
			Resets []json.RawMessage `json:"resets"`
		} `json:"data"`
	}
	if err := json.Unmarshal(client, &o); err != nil || len(o.Data.Resets) != 4 {
		t.Fatalf("fixture resets: %d %v", len(o.Data.Resets), err)
	}
	reported := time.Date(2026, 12, 2, 5, 20, 0, 0, time.UTC)
	deadline := time.Date(2026, 12, 3, 8, 0, 0, 0, time.UTC)
	for _, c := range []struct {
		name string
		at   time.Time
		want bool
	}{
		{"owner report", reported, true},
		{"just before the deadline", deadline.Add(-time.Minute), true},
		{"awaiting confirmation after the deadline", deadline.Add(23 * time.Hour), true},
		{"a day after the deadline", deadline.Add(24*time.Hour + time.Minute), false},
	} {
		if got := HasPendingReset(o.Data.Resets, c.at); got != c.want {
			t.Errorf("%s: pending=%v, want %v", c.name, got, c.want)
		}
	}

	// The exported reader the app's scheduler uses reads the same cached object.
	t.Setenv("MODELPLAN_CACHE", t.TempDir())
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	hash := hashOf(client)
	if err := st.PutObject(hash, client); err != nil {
		t.Fatal(err)
	}
	if !ResetPending(st, store.State{ComponentHash: hash}, reported) {
		t.Fatal("ResetPending missed the live announcement")
	}
	if ResetPending(st, store.State{}, reported) {
		t.Fatal("no cached component must read as not pending")
	}
}

// The same live publication cached record-packed (schemaVersion 2, packed by the producer's codec from client.json)
// must schedule exactly like the plain body: the pending-reset check interval and the failure-backoff floor.
func TestPendingResetReadsRecordPackedClient(t *testing.T) {
	plain, err := os.ReadFile(b8OwnerFixtureDir + "/client.json")
	if err != nil {
		t.Fatal(err)
	}
	packed, err := os.ReadFile(b8OwnerFixtureDir + "/client-v2.json")
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("MODELPLAN_CACHE", t.TempDir())
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	plainHash, packedHash := hashOf(plain), hashOf(packed)
	if err := st.PutObject(plainHash, plain); err != nil {
		t.Fatal(err)
	}
	if err := st.PutObject(packedHash, packed); err != nil {
		t.Fatal(err)
	}
	c := &Client{Store: st, Jitter: func() time.Duration { return 0 }}
	deadline := time.Date(2026, 12, 3, 8, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name string
		at   time.Time
		want time.Duration
	}{
		{"in the announced window", deadline.Add(-time.Minute), PendingResetCheckInterval},
		{"awaiting confirmation", deadline.Add(23 * time.Hour), PendingResetCheckInterval},
		{"expired", deadline.Add(24*time.Hour + time.Minute), MinCheckInterval},
	} {
		v1 := store.State{ComponentHash: plainHash}
		v2 := store.State{ComponentHash: packedHash}
		if got := c.checkInterval(v1, tc.at); got != tc.want {
			t.Errorf("%s: plain interval %v, want %v", tc.name, got, tc.want)
		}
		if got := c.checkInterval(v2, tc.at); got != tc.want {
			t.Errorf("%s: packed interval %v, want %v", tc.name, got, tc.want)
		}
		v1.Failures, v2.Failures = 1, 1 // a 2 min backoff, raised to the pending floor while a reset is pending
		if a, b := c.failureWait(v1, errors.New("x"), tc.at), c.failureWait(v2, errors.New("x"), tc.at); a != b {
			t.Errorf("%s: failure backoff plain %v, packed %v", tc.name, a, b)
		}
	}
	// A packed object whose bytes no longer match its hash is not read.
	if err := os.WriteFile(st.ObjectPath(packedHash), append(packed[:len(packed)-1:len(packed)-1], ' ', '}'), 0o600); err != nil {
		t.Fatal(err)
	}
	if ResetPending(st, store.State{ComponentHash: packedHash}, deadline.Add(-time.Minute)) {
		t.Fatal("a tampered packed object was read")
	}
}
