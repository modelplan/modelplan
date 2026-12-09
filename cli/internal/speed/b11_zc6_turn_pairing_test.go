// SPDX-License-Identifier: MIT
package speed

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// #1641 review ZC-6. Invariant: a ZCode turn's completion settles that turn whether or not either
// record carries the session id, and never another overlapping turn.
func TestB11ZC6CompletionPairsOnTurnIDAlone(t *testing.T) {
	line := func(event, session, turn string, at time.Time) string {
		ids := fmt.Sprintf(`,"turnId":%q`, turn)
		if session != "" {
			ids = fmt.Sprintf(`,"sessionId":%q`, session) + ids
		}
		return fmt.Sprintf(`{"timestamp":%q,"level":"info","event":%q,"module":"core.runtime","message":"m"%s}`, at.Format(time.RFC3339Nano), event, ids) + "\n"
	}
	now := time.Now().UTC().Truncate(time.Millisecond)
	for _, c := range []struct{ name, startSession, endSession string }{
		{"start with session, completion without", "sess_1", ""},
		{"start without session, completion with", "", "sess_1"},
	} {
		t.Run(c.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "log.jsonl")
			body := line("turn.started", c.startSession, "turn_1", now.Add(-20*time.Second)) +
				line("turn.started", "sess_2", "turn_2", now.Add(-15*time.Second)) +
				line("turn.completed", c.endSession, "turn_1", now.Add(-10*time.Second))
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
