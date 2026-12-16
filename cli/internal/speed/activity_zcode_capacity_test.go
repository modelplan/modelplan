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
	var starts, completions strings.Builder
	starts.WriteString(zc6Line("turn.started", "synthetic-session", "still-live", now.Add(-5*time.Second)))
	for i := 0; i < 1000; i++ {
		turn := fmt.Sprintf("synthetic-turn-%d", i)
		starts.WriteString(zc6Line("turn.started", "synthetic-session", turn, now.Add(-3*time.Second)))
		completions.WriteString(zc6Line("turn.completed", "", turn, now.Add(-2*time.Second)))
	}
	dir := t.TempDir()
	var logs []LiveLog
	for name, body := range map[string]string{"zcode-1.jsonl": starts.String(), "zcode-2.jsonl": completions.String()} {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, now, now); err != nil {
			t.Fatal(err)
		}
		logs = append(logs, LiveLog{Path: path, Source: "zcode"})
	}
	got := NewActivityObserver().Observe(context.Background(), logs, nil, now)
	if len(got) != 1 {
		t.Fatalf("got %d sessions, want 1", len(got))
	}
	if got[0].Phase != "model" {
		t.Fatalf("phase=%s, want model", got[0].Phase)
	}
}
