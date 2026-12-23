// SPDX-License-Identifier: MIT
package speed

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// ccIn puts a fixture line in session, as a copy of from's entry when from is set.
func ccIn(session, from, line string) string {
	fields := `"sessionId":"` + session + `",`
	if from != "" {
		fields += `"forkedFrom":{"sessionId":"` + from + `","messageUuid":"uuid-parent"},`
	}
	return "{" + fields + line[1:]
}

// forkFixture: a parent session with one reply of 100 output tokens, and an Agent SDK fork of it
// that holds the copied turn and one turn of its own with 200.
func forkFixture(t *testing.T, dir string) (parent, fork string) {
	prompt, reply := ccPrompt(0), ccReply(2, "request-parent", "claude-fixture", "", "", 100, 0, "end_turn", false)
	parent, fork = filepath.Join(dir, "session-parent.jsonl"), filepath.Join(dir, "session-fork.jsonl")
	writeLines(t, parent, ccIn("session-parent", "", prompt), ccIn("session-parent", "", reply))
	writeLines(t, fork,
		ccIn("session-fork", "session-parent", prompt), ccIn("session-fork", "session-parent", reply),
		ccIn("session-fork", "", ccPrompt(60)),
		ccIn("session-fork", "", ccReply(63, "request-fork", "claude-fixture", "", "", 200, 0, "end_turn", false)))
	return parent, fork
}

func timingUse(rows []PerfRow) (requests int, out int64) {
	for _, r := range rows {
		requests += r.ObservedRequests
		out += r.ObservedOutputTokens
	}
	return requests, out
}

// ccusage 0720eaef: a fork copy is not the fork's usage, also when the parent is never read.
func TestClaudeTimingSkipsForkCopies(t *testing.T) {
	utc(t)
	dir := t.TempDir()
	parent, fork := forkFixture(t, dir)
	now := t0.Add(5 * time.Minute)
	cache := filepath.Join(dir, "cache")
	seedPerf(t, cache, t0.Add(-time.Minute))
	observe := func(path string) (int, int64) {
		t.Helper()
		if err := ObserveClaude(cache, path, false, Ingest{}, now); err != nil {
			t.Fatal(err)
		}
		l, ok := LoadPerf(cache)
		if !ok {
			t.Fatal("no timing ledger")
		}
		return timingUse(l.Rows)
	}
	if requests, out := observe(fork); requests != 1 || out != 200 {
		t.Fatalf("fork alone: requests=%d out=%d, want its own 1 and 200", requests, out)
	}
	// The copy claimed no request id, so the parent still counts its reply.
	if requests, out := observe(parent); requests != 2 || out != 300 {
		t.Fatalf("fork then parent: requests=%d out=%d, want 2 and 300", requests, out)
	}
}

func TestClaudeImportSkipsForkCopies(t *testing.T) {
	f := newFixture(t)
	_, fork := forkFixture(t, filepath.Join(f.claude, "projects", canaryPath))
	parser := newClaude(f.now)
	parser.prior, parser.mine = map[string]bool{}, map[string]bool{}
	turns, err := readWhole(func() error { return nil }, fork, parser)
	if err != nil || len(turns) != 1 || turns[0].out != 200 || len(parser.mine) != 1 {
		t.Fatalf("turns=%+v claimed=%d err=%v, want only the fork's own reply", turns, len(parser.mine), err)
	}
	f.run(7, both())
	ledger, ok := LoadImported(f.cache)
	if requests, out := total(ledger, "claude-code"); !ok || requests != 2 || out != 300 {
		t.Fatalf("imported requests=%d out=%d, want 2 and 300", requests, out)
	}
}

// Only a forkedFrom.sessionId that names another session marks a copy; any other shape keeps the line.
func TestClaudeTimingKeepsUnmarkedForkedFrom(t *testing.T) {
	utc(t)
	reply := ccReply(2, "request-a", "claude-fixture", "", "", 100, 0, "end_turn", false)
	for name, line := range map[string]string{
		"own session":    ccIn("session-a", "session-a", reply),
		"no session id":  `{"forkedFrom":{"sessionId":"session-parent"},` + reply[1:],
		"empty parent":   `{"sessionId":"session-a","forkedFrom":{"sessionId":""},` + reply[1:],
		"no parent":      `{"sessionId":"session-a","forkedFrom":{},` + reply[1:],
		"null":           `{"sessionId":"session-a","forkedFrom":null,` + reply[1:],
		"a string":       `{"sessionId":"session-a","forkedFrom":"session-parent",` + reply[1:],
		"an array":       `{"sessionId":"session-a","forkedFrom":["session-parent"],` + reply[1:],
		"numeric parent": `{"sessionId":"session-a","forkedFrom":{"sessionId":7},` + reply[1:],
	} {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "session-a.jsonl")
			writeLines(t, path, ccPrompt(0), line)
			turns, err := readWhole(func() error { return nil }, path, newClaude(t0.Add(time.Minute)))
			if err != nil || len(turns) != 1 || turns[0].out != 100 {
				t.Fatalf("turns=%+v err=%v, want the reply counted", turns, err)
			}
		})
	}
}

// A copied reply still ends its copied turn: a fork waiting for its first prompt is not running.
func TestClaudeForkCopiesAreNotRunning(t *testing.T) {
	utc(t)
	path := filepath.Join(t.TempDir(), "session-fork.jsonl")
	writeLines(t, path, ccIn("session-fork", "session-parent", ccPrompt(0)),
		ccIn("session-fork", "session-parent", ccReply(2, "request-parent", "claude-fixture", "", "", 100, 0, "end_turn", false)))
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	p := newClaude(t0.Add(time.Minute))
	scanLiveTail(data, 0, p)
	if p.probe.running || p.probe.cfg.model != "" || len(p.probe.requests) != 0 {
		t.Fatalf("probe=%+v, want nothing running or counted", p.probe)
	}
}
