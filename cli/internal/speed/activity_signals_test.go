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

// lifecycleShape is the shared replay shape every adapted tool joins (D521): one synthetic log,
// stepped active -> idle (grace over) -> ended -> restart, asserting the phase after each step.
type lifecycleShape struct {
	source string
	// record renders one lifecycle record of the tool as it really writes it.
	record func(event string, at time.Time) string
	// start, mid and end are the tool's own event names for the three stages.
	start, mid, end string
}

func (s lifecycleShape) run(t *testing.T) {
	t.Helper()
	now := time.Now().UTC().Truncate(time.Millisecond)
	path := filepath.Join(t.TempDir(), "log.jsonl")
	body := ""
	write := func(at time.Time, line string) {
		t.Helper()
		body += line
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, at, at); err != nil {
			t.Fatal(err)
		}
	}
	o := NewActivityObserver()
	logs := []LiveLog{{Path: path, Source: s.source}}
	phase := func(at time.Time) string {
		t.Helper()
		got := o.Observe(context.Background(), logs, nil, at)
		if len(got) != 1 {
			return "none"
		}
		return got[0].Phase
	}
	write(now, s.record(s.start, now))
	if p := phase(now); p != "model" {
		t.Fatalf("%s active: %s", s.source, p)
	}
	mid := now.Add(time.Second)
	write(mid, s.record(s.mid, mid))
	if p := phase(mid); p == "finished" || p == "none" {
		t.Fatalf("%s mid-turn: %s", s.source, p)
	}
	if p := phase(mid.Add(2 * LiveWithin)); p != "finished" && p != "none" {
		t.Fatalf("%s idle past grace: %s", s.source, p)
	}
	end := mid.Add(time.Second)
	write(end, s.record(s.end, end))
	if p := phase(end); p != "finished" {
		t.Fatalf("%s ended: %s", s.source, p)
	}
	again := end.Add(time.Second)
	write(again, s.record(s.start, again))
	if p := phase(again); p != "model" {
		t.Fatalf("%s restart: %s", s.source, p)
	}
}

func TestActivityLifecycleShape(t *testing.T) {
	codex := func(event string, at time.Time) string {
		return fmt.Sprintf("{\"timestamp\":%q,\"type\":\"event_msg\",\"payload\":{\"type\":%q}}\n", at.Format(time.RFC3339Nano), event)
	}
	// ZCode's real records (cli/log, observed 2026-11): "message" is a human-readable string,
	// beside level, module, traceId and spans. Fixtures without them hid that the typed decoder
	// rejected every real line.
	zcode := func(event string, at time.Time) string {
		return fmt.Sprintf("{\"timestamp\":%q,\"level\":\"info\",\"event\":%q,\"module\":\"core.runtime\",\"message\":\"Turn started\",\"traceId\":\"t\",\"spanId\":\"s\",\"sessionId\":\"sess_1\",\"turnId\":\"turn_1\",\"status\":\"started\",\"context\":{\"queryId\":\"q\",\"turnNumber\":1}}\n", at.Format(time.RFC3339Nano), event)
	}
	for _, s := range []lifecycleShape{
		{"codex", codex, "task_started", "function_call", "task_complete"},
		{"zcode", zcode, "turn.started", "model.request.started", "turn.completed"},
	} {
		t.Run(s.source, s.run)
	}
}

func TestActivitySignalsDeclared(t *testing.T) {
	for _, s := range ActivitySignals {
		if s.Tool == "" || s.Kind == "" || s.Reference == "" {
			t.Fatalf("incomplete signal declaration: %+v", s)
		}
	}
	found := false
	for _, s := range ActivitySignals {
		found = found || s.Tool == "zcode" && s.Kind == "log"
	}
	if !found {
		t.Fatal("zcode is not declared")
	}
}
