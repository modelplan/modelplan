// SPDX-License-Identifier: MIT
package speed

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func zc6Line(event, session, turn string, at time.Time) string {
	ids := fmt.Sprintf(`,"turnId":%q`, turn)
	if session != "" {
		ids = fmt.Sprintf(`,"sessionId":%q`, session) + ids
	}
	return fmt.Sprintf(`{"timestamp":%q,"level":"info","event":%q,"module":"core.runtime","message":"m"%s}`, at.Format(time.RFC3339Nano), event, ids) + "\n"
}

// #1641 review ZC-6. Invariant: a ZCode turn's completion settles that turn whether or not either
// record carries the session id, and never another overlapping turn.
func TestB11ZC6CompletionPairsOnTurnIDAlone(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Millisecond)
	for _, c := range []struct{ name, startSession, endSession string }{
		{"start with session, completion without", "sess_1", ""},
		{"start without session, completion with", "", "sess_1"},
	} {
		t.Run(c.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "log.jsonl")
			body := zc6Line("turn.started", c.startSession, "turn_1", now.Add(-20*time.Second)) +
				zc6Line("turn.started", "sess_2", "turn_2", now.Add(-15*time.Second)) +
				zc6Line("turn.completed", c.endSession, "turn_1", now.Add(-10*time.Second))
			if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
				t.Fatal(err)
			}
			_ = os.Chtimes(path, now, now)
			got := NewActivityObserver().Observe(context.Background(), []LiveLog{{Path: path, Source: "zcode"}}, nil, now)
			phases := map[string]int{}
			for _, v := range got {
				phases[v.Phase]++
			}
			if len(got) != 2 || phases["finished"] != 1 || phases["model"] != 1 {
				t.Fatalf("want turn_1 finished and the overlapping turn_2 working, got %+v", got)
			}
		})
	}
}

// macrevb-1641-2. Invariant: a completion settles its turn in whichever ZCode log the start was (ZCode
// starts a new log every day), never another turn, and nothing on a turn id two sessions carry.
func TestB11ZC6CompletionInTheNextLogSettlesTheTurn(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Millisecond)
	write := func(t *testing.T, path, body string, at time.Time) {
		t.Helper()
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, at, at); err != nil {
			t.Fatal(err)
		}
	}
	working := func(got []SessionActivity) (keys []string) {
		for _, v := range got {
			if v.Phase != "finished" {
				keys = append(keys, v.SessionKey)
			}
		}
		return
	}
	only := func(t *testing.T, when string, got []SessionActivity, key string) {
		t.Helper()
		if w := working(got); len(w) != 1 || w[0] != key {
			t.Fatalf("%s: want only the overlapping turn working, got %+v", when, got)
		}
	}
	for _, c := range []struct{ name, startSession, endSession string }{
		{"start with session, completion without", "sess_1", ""},
		{"start without session, completion with", "", "sess_1"},
	} {
		t.Run(c.name, func(t *testing.T) {
			dir := t.TempDir()
			before, after := filepath.Join(dir, "zcode-1.jsonl"), filepath.Join(dir, "zcode-2.jsonl")
			logs := []LiveLog{{Path: after, Source: "zcode"}, {Path: before, Source: "zcode"}}
			o := NewActivityObserver()
			observe := func(at time.Time) []SessionActivity { return o.Observe(context.Background(), logs, nil, at) }
			write(t, before, zc6Line("turn.started", c.startSession, "turn_1", now)+zc6Line("turn.started", "sess_2", "turn_2", now.Add(time.Second)), now.Add(time.Second))
			if got := observe(now.Add(2 * time.Second)); len(working(got)) != 2 {
				t.Fatalf("setup: both turns run, got %+v", got)
			}
			end := zc6Line("turn.completed", c.endSession, "turn_1", now.Add(10*time.Second))
			write(t, after, end, now.Add(10*time.Second))
			only(t, "after the rotation", observe(now.Add(12*time.Second)), fileKey("zcode:sess_2"))
			// A process that starts now reads the same from the two files alone.
			only(t, "new process", NewActivityObserver().Observe(context.Background(), logs, nil, now.Add(12*time.Second)), fileKey("zcode:sess_2"))
			// The completion leaves the new log's tail behind heartbeats while the old log still shows the start.
			beat := fmt.Sprintf("{\"timestamp\":%q,\"event\":\"process.heartbeat\",\"message\":%q}\n", now.Add(20*time.Second).Format(time.RFC3339Nano), strings.Repeat("x", 4000))
			flood := end + strings.Repeat(beat, (3<<20)/len(beat))
			write(t, after, flood, now.Add(20*time.Second))
			only(t, "completion out of the tail", observe(now.Add(21*time.Second)), fileKey("zcode:sess_2"))
			if os.Geteuid() != 0 {
				// One sample cannot read the new log: what it said before is not forgotten.
				write(t, after, flood+beat, now.Add(22*time.Second))
				_ = os.Chmod(after, 0)
				only(t, "unreadable log", observe(now.Add(23*time.Second)), fileKey("zcode:sess_2"))
				_ = os.Chmod(after, 0o600)
				only(t, "readable again", observe(now.Add(24*time.Second)), fileKey("zcode:sess_2"))
			}
		})
	}
	t.Run("ambiguous turn id", func(t *testing.T) {
		dir := t.TempDir()
		before, after := filepath.Join(dir, "zcode-1.jsonl"), filepath.Join(dir, "zcode-2.jsonl")
		logs := []LiveLog{{Path: after, Source: "zcode"}, {Path: before, Source: "zcode"}}
		write(t, before, zc6Line("turn.started", "sess_1", "turn_1", now), now)
		write(t, after, zc6Line("turn.started", "sess_2", "turn_1", now.Add(time.Second))+zc6Line("turn.completed", "", "turn_1", now.Add(2*time.Second)), now.Add(2*time.Second))
		o := NewActivityObserver()
		if got := o.Observe(context.Background(), logs, nil, now.Add(3*time.Second)); len(got) != 2 || len(working(got)) != 2 {
			t.Fatalf("a completion that names no session settled a turn id two sessions carry: %+v", got)
		}
		// With its session the completion settles that session's turn only.
		write(t, after, zc6Line("turn.started", "sess_2", "turn_1", now.Add(time.Second))+zc6Line("turn.completed", "sess_1", "turn_1", now.Add(4*time.Second)), now.Add(4*time.Second))
		only(t, "named completion", o.Observe(context.Background(), logs, nil, now.Add(5*time.Second)), fileKey("zcode:sess_2"))
	})
	t.Run("records after the completion do not reopen the turn, a new start does", func(t *testing.T) {
		dir := t.TempDir()
		before, after := filepath.Join(dir, "zcode-1.jsonl"), filepath.Join(dir, "zcode-2.jsonl")
		logs := []LiveLog{{Path: after, Source: "zcode"}, {Path: before, Source: "zcode"}}
		write(t, before, zc6Line("turn.started", "sess_1", "turn_1", now)+zc6Line("turn.completed", "sess_1", "turn_1", now.Add(2*time.Second)), now.Add(2*time.Second))
		late := zc6Line("model.request.completed", "", "turn_1", now.Add(3*time.Second))
		write(t, after, late, now.Add(3*time.Second))
		o := NewActivityObserver()
		if got := o.Observe(context.Background(), logs, nil, now.Add(4*time.Second)); len(got) != 1 || len(working(got)) != 0 {
			t.Fatalf("a late record reopened a completed turn: %+v", got)
		}
		write(t, after, late+zc6Line("turn.started", "sess_1", "turn_1", now.Add(5*time.Second)), now.Add(5*time.Second))
		if got := o.Observe(context.Background(), logs, nil, now.Add(6*time.Second)); len(got) != 1 || len(working(got)) != 1 {
			t.Fatalf("a turn started again is not working: %+v", got)
		}
	})
}
