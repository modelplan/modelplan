// SPDX-License-Identifier: MIT
package speed

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// macrevb-1641-2 (CR-1641-race). Invariant: a completion that names no session never finishes a session
// by memory once a second session is seen to carry the same turn id; warm and fresh observers agree.
func TestZCodeSessionlessCompletionDroppedWhenASecondClaimantAppears(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Millisecond)
	write := func(path, body string, at time.Time) {
		t.Helper()
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, at, at); err != nil {
			t.Fatal(err)
		}
	}
	dir := t.TempDir()
	first, second, third := filepath.Join(dir, "zcode-1.jsonl"), filepath.Join(dir, "zcode-2.jsonl"), filepath.Join(dir, "zcode-3.jsonl")
	write(first, zc6Line("turn.started", "sess_1", "turn_1", now), now)
	write(second, zc6Line("turn.completed", "", "turn_1", now.Add(2*time.Second)), now.Add(2*time.Second))
	one := []LiveLog{{Path: second, Source: "zcode"}, {Path: first, Source: "zcode"}}
	o := NewActivityObserver()
	got := o.Observe(context.Background(), one, nil, now.Add(3*time.Second))
	if len(got) != 1 || got[0].Phase != "finished" {
		t.Fatalf("setup: the one claimant is finished by the anonymous completion, got %+v", got)
	}
	// A log that was not readable before shows another session's earlier start of the same turn id.
	write(third, zc6Line("turn.started", "sess_2", "turn_1", now.Add(-time.Second)), now.Add(-time.Second))
	two := []LiveLog{{Path: third, Source: "zcode"}, {Path: second, Source: "zcode"}, {Path: first, Source: "zcode"}}
	check := func(name string, got []SessionActivity) {
		t.Helper()
		working := map[string]bool{}
		for _, v := range got {
			if v.Phase != "finished" {
				working[v.SessionKey] = true
			}
		}
		if len(got) != 2 || !working[fileKey("zcode:sess_1")] || !working[fileKey("zcode:sess_2")] {
			t.Fatalf("%s: both sessions must stay active, got %+v", name, got)
		}
	}
	check("warm observer", o.Observe(context.Background(), two, nil, now.Add(4*time.Second)))
	check("fresh observer", NewActivityObserver().Observe(context.Background(), two, nil, now.Add(4*time.Second)))
	// A completion that names its session then settles that session only.
	write(second, zc6Line("turn.completed", "sess_1", "turn_1", now.Add(5*time.Second)), now.Add(5*time.Second))
	got = o.Observe(context.Background(), two, nil, now.Add(6*time.Second))
	if len(got) != 2 {
		t.Fatalf("named completion: %+v", got)
	}
	for _, v := range got {
		if (v.SessionKey == fileKey("zcode:sess_1")) != (v.Phase == "finished") {
			t.Fatalf("named completion must settle sess_1 only, got %+v", got)
		}
	}
}
