package speed

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/idlework"
	"github.com/modelplan/modelplan/cli/internal/logindex"
)

// b8-owner-64: a long turn pushes its turn_context out of the 256 KiB live tail; the session is still listed.
func TestLiveReadWidensWhenTheTurnConfigIsOutOfTail(t *testing.T) {
	utc(t)
	cache, dir := t.TempDir(), t.TempDir()
	seedPerf(t, cache, t0.Add(-time.Minute))
	p := filepath.Join(dir, "big.jsonl")
	lines := cxTurnLines(1, `{"model":"real-model","effort":"high","cwd":"/nonexistent/proj"}`, 5, req{40, 1, 2})
	// The running turn: a task_started and turn_context, then more output than the tail holds.
	head := lines[:2]
	filler := cx(3, "response_item", fmt.Sprintf(`{"type":"function_call_output","call_id":"c","output":%q}`, strings.Repeat("x", 4000)))
	var body []string
	body = append(body, head...)
	for range 100 { // about 400 KiB
		body = append(body, filler)
	}
	writeLines(t, p, body...)
	if fi, _ := os.Stat(p); fi.Size() <= liveTail {
		t.Fatalf("fixture too small: %d", fi.Size())
	}
	now := t0.Add(10 * time.Second)
	if err := ObserveLive(cache, []LiveLog{{Path: p, Source: "codex"}}, false, nil, now); err != nil {
		t.Fatal(err)
	}
	got := view(t, cache, now).LiveSessions()
	if len(got) != 1 || got[0].Model != "real-model" {
		t.Fatalf("the session must be listed: %+v", got)
	}
}

func TestLiveReadStopsAtEightMiB(t *testing.T) {
	utc(t)
	for _, tc := range []struct {
		mib   int
		model string
	}{{6, "real-model"}, {10, ""}} {
		t.Run(fmt.Sprintf("%dMiB", tc.mib), func(t *testing.T) {
			p := filepath.Join(t.TempDir(), "long.jsonl")
			lines := cxTurnLines(1, `{"model":"real-model","effort":"high"}`, 5, req{40, 1, 2})[:2]
			filler := cx(3, "response_item", fmt.Sprintf(`{"type":"function_call_output","output":%q}`, strings.Repeat("x", 4000)))
			for range (tc.mib << 20) / len(filler) {
				lines = append(lines, filler)
			}
			writeLines(t, p, lines...)
			before := idlework.Snapshot().Bytes
			got, ok := probeLog(LiveLog{Path: p, Source: "codex"}, t0.Add(10*time.Second))
			if !ok || got.cfg.model != tc.model {
				t.Errorf("model = %q, want %q (ok=%v)", got.cfg.model, tc.model, ok)
			}
			if read := idlework.Snapshot().Bytes - before; read > 8<<20 {
				t.Errorf("read %d bytes, want at most 8 MiB", read)
			}
		})
	}
}

func TestWorkflowAgentDoesNotDisplaceIdleSession(t *testing.T) {
	home := filepath.Join(t.TempDir(), "subagents", "home")
	project := filepath.Join(home, "projects", "p")
	agent := filepath.Join(project, "s0", "subagents", "workflows", "wf", "agent-a.jsonl")
	now := time.Now()
	writeLog := func(path string, at time.Time) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		writeLines(t, path, "{}")
		if err := os.Chtimes(path, at, at); err != nil {
			t.Fatal(err)
		}
	}
	newest := now.Add(-LiveWithin - time.Minute)
	writeLog(agent, newest)
	var sessions []string
	for i := range LiveIdleMax {
		path := filepath.Join(project, fmt.Sprintf("s%d.jsonl", i))
		writeLog(path, newest.Add(-time.Duration(i+1)*time.Minute))
		sessions = append(sessions, path)
	}
	idle := IdleLogsIn(nil, consent.Fence{}, logindex.Ticket{}, home, "", now)
	if len(idle) != LiveIdleMax {
		t.Fatalf("got %d idle logs, want %d", len(idle), LiveIdleMax)
	}
	for i, log := range idle {
		if log.Path != sessions[i] || log.Sidechain {
			t.Errorf("idle place %d: got %s (sidechain=%v), want %s", i, log.Path, log.Sidechain, sessions[i])
		}
	}

	active := ActiveLogs(home, "", newest)
	if len(active) != LiveIdleMax+1 || active[0].Path != agent || !active[0].Sidechain {
		t.Fatalf("expected the workflow agent first, marked as a sidechain: %+v", active)
	}
	for _, log := range active[1:] {
		if log.Sidechain {
			t.Errorf("session marked as a sidechain: %s", log.Path)
		}
	}
}

// b8-owner-64: a session that went quiet before the observer started is seeded once as idle, never as running,
// and is not re-read once recorded.
func TestIdleLogSeedsAnIdleSession(t *testing.T) {
	utc(t)
	cache, home := t.TempDir(), t.TempDir()
	seedPerf(t, cache, t0.Add(-time.Minute))
	day := filepath.Join(home, "sessions", "2026", "01", "01")
	os.MkdirAll(day, 0o700)
	p := filepath.Join(day, "rollout-2026-01-01T00-00-00-01a18f29-d8d9-7832-84f6-1ea90a899eaa.jsonl")
	writeLines(t, p, cxTurnLines(1, `{"model":"real-model","effort":"high"}`, 5, req{40, 1, 2})[:3]...) // an open turn
	now := t0.Add(30 * time.Minute)
	if err := os.Chtimes(p, t0.Add(time.Minute), t0.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	logs := IdleLogsIn(nil, consent.Fence{}, logindex.Ticket{}, "", home, now)
	if len(logs) != 1 || !logs[0].Idle {
		t.Fatalf("one idle log expected: %+v", logs)
	}
	if err := ObserveLive(cache, logs, false, nil, now); err != nil {
		t.Fatal(err)
	}
	got := view(t, cache, now).LiveSessions()
	if len(got) != 1 || got[0].Status != "idle" || got[0].Model != "real-model" {
		t.Fatalf("an idle session expected: %+v", got)
	}
	if again := IdleLogsIn(nil, consent.Fence{}, logindex.Ticket{}, "", home, now.Add(25*time.Hour)); len(again) != 0 {
		t.Fatalf("a log older than a day is not seeded: %+v", again)
	}
}
