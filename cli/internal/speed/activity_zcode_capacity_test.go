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

func TestZCodeSettledTurnsDoNotCrowdOutALiveTurnAtTheMemoryBound(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Millisecond)
	liveStart := now.Add(-5 * time.Second)
	const session = "synthetic-session"
	dir := t.TempDir()
	var logs []LiveLog
	writeLog := func(name, body string) {
		t.Helper()
		if len(body) > zcodeTail {
			t.Fatalf("fixture log %s exceeds the ZCode tail size", name)
		}
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, now, now); err != nil {
			t.Fatal(err)
		}
		logs = append(logs, LiveLog{Path: path, Source: "zcode"})
	}
	writeLog("zcode-live.jsonl", zc6Line("turn.started", session, "still-live", liveStart))
	// Fill the shared budget with newer settled turns while staying below the per-tail cap.
	// Naming the session on both records makes each settled turn cost one memory entry.
	const turnsPerTail = 1000
	for first := 0; first < maxSessions; first += turnsPerTail {
		var tail strings.Builder
		for i := first; i < min(first+turnsPerTail, maxSessions); i++ {
			turn := fmt.Sprintf("synthetic-turn-%d", i)
			tail.WriteString(zc6Line("turn.started", session, turn, now.Add(-3*time.Second)))
			tail.WriteString(zc6Line("turn.completed", session, turn, now.Add(-2*time.Second)))
		}
		writeLog(fmt.Sprintf("zcode-%d.jsonl", first), tail.String())
	}
	got := NewActivityObserver().Observe(context.Background(), logs, nil, now)
	if len(got) != 1 {
		t.Fatalf("got %d sessions, want 1", len(got))
	}
	if got[0].Phase != "model" || !got[0].StartedAt.Equal(liveStart) {
		t.Fatalf("got phase %q with start %s, want model with start %s", got[0].Phase, got[0].StartedAt, liveStart)
	}
}
