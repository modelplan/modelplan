// SPDX-License-Identifier: MIT
package speed

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// forkTurn is one finished Claude Code turn at s seconds after t0. A fork copies it with its request
// id, usage and timestamps.
func forkTurn(s float64, out int) []string {
	reply := func(at float64) string {
		line := strings.Replace(ccReply(at, fmt.Sprintf("req-%g", s), "claude-fixture", "high", "", out, 0, "end_turn", false),
			`"input_tokens":5`, `"input_tokens":5,"cache_read_input_tokens":0,"cache_creation_input_tokens":0`, 1)
		return strings.Replace(line, `"message":{`, fmt.Sprintf(`"message":{"id":"msg_%g",`, s), 1)
	}
	return []string{ccPrompt(s), reply(s + 2), reply(s + 3)} // two blocks of one response
}

func observeClaudeLog(t *testing.T, cache string, now time.Time, path string) {
	t.Helper()
	if err := ObserveClaude(cache, path, false, Ingest{}, now); err != nil {
		t.Fatal(err)
	}
}

// A Claude Code fork (--resume --fork-session) copies the responses of the session it continues. When
// that session was recorded before the accounting and its log is not read again, each response still
// counts once, and what only the older session holds stays.
func TestAccountingForkOfUnreadClaudeSession(t *testing.T) {
	utc(t)
	a, b, c, own := forkTurn(-7200, 100), forkTurn(-7100, 200), forkTurn(-7000, 400), forkTurn(0, 1000)
	join := func(turns ...[]string) []string { return slices.Concat(turns...) }
	noCache := func(lines []string) []string {
		return strings.Split(strings.ReplaceAll(strings.Join(lines, "\n"), `,"cache_read_input_tokens":0`, ""), "\n")
	}
	for _, tc := range []struct {
		name         string
		parent, fork []string
		before       []string // what the older engine timed, in order
		pruned       bool     // the older engine's record of counted request ids is gone
		requests     int
		output       int64
		unknown      bool // a token kind is unknown, so the total is
	}{
		{"parent recorded first", join(a, b, c), join(a, b, c, own), []string{"parent"}, false, 4, 1700, false},
		{"parent, then fork recorded", join(a, b, c), join(a, b, c, own), []string{"parent", "fork"}, false, 4, 1700, false},
		{"fork recorded first, the parent went on", join(a, b, c), join(a, b, own), []string{"fork", "parent"}, false, 4, 1700, false},
		{"fork from the middle", join(a, b, c), join(a, own), []string{"parent"}, false, 4, 1700, false},
		{"fork without a turn of its own", join(a, b, c), join(a, b, c), []string{"parent"}, false, 3, 700, false},
		{"fork within the parent's last minute", join(a, forkTurn(-20, 200)), join(a, forkTurn(-20, 200), forkTurn(-10, 400)), []string{"parent"}, false, 3, 700, false},
		{"counted request ids pruned", join(a, b, c), join(a, b, c, own), []string{"parent"}, true, 4, 1700, false},
		{"parent on an earlier day", join(forkTurn(-dayS, 100), forkTurn(-dayS+60, 200)), join(forkTurn(-dayS, 100), forkTurn(-dayS+60, 200), own), []string{"parent"}, false, 3, 1300, false},
		{"unknown kind of what stays", noCache(join(a, b, c)), join(a, own), []string{"parent"}, false, 4, 1700, true},
		{"unrelated session at the same time", join(a, b, c), join(forkTurn(-7130, 100), forkTurn(-7050, 100)), []string{"parent"}, false, 5, 900, false},
		{"unrelated session from the same minute", join(a, b, c), join(forkTurn(-7150, 1000)), []string{"parent"}, false, 4, 1700, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			grantLocalHistory(t)
			cache, now := t.TempDir(), t0.Add(time.Hour)
			seedPerf(t, cache, t0.AddDate(0, 0, -5))
			dir := t.TempDir()
			paths := map[string]string{"parent": filepath.Join(dir, "parent.jsonl"), "fork": filepath.Join(dir, "fork.jsonl")}
			writeLines(t, paths["parent"], tc.parent...)
			writeLines(t, paths["fork"], tc.fork...)
			for _, log := range tc.before {
				observeClaudeLog(t, cache, now, paths[log])
			}
			dropAccounting(t, cache)
			if tc.pruned {
				l, _ := loadPerf(cache)
				l.Counted = nil
				raw, _ := json.Marshal(l)
				if err := os.WriteFile(PerfPath(cache), raw, 0o600); err != nil {
					t.Fatal(err)
				}
			}
			observeClaudeLog(t, cache, now, paths["fork"])
			var memo PerfReadMemo
			for name, v := range map[string]PerfView{"direct": view(t, cache, now), "memoized": memo.Read(cache, consent.Capture(), now)} {
				if n, out := usageOf(t, v, "claude-code"); n != tc.requests || out != tc.output {
					t.Errorf("%s usage = %d requests, %d output; want %d, %d", name, n, out, tc.requests, tc.output)
				}
				want := tc.output + 5*int64(tc.requests)
				if total := v.HistoryWindows()[0].Recent30d.TotalTokens; (total == nil) != tc.unknown || total != nil && *total != want {
					t.Errorf("%s total = %v, want %d (unknown %v)", name, total, want, tc.unknown)
				}
			}
		})
	}
}

// The fork is read by the live observer and by the import, on both sides of the live ledger's start.
func TestAccountingForkOfUnreadClaudeSessionLiveAndImported(t *testing.T) {
	early, late, own := forkTurn(-3600, 100), forkTurn(1800, 200), forkTurn(7200, 1000)
	for _, order := range []string{"live first", "import first"} {
		t.Run(order, func(t *testing.T) {
			f := newFixture(t)
			grantLocalHistory(t)
			a := consent.Capture()
			seedPerf(t, f.cache, t0)
			dir := filepath.Join(f.claude, "projects", canaryPath)
			parent, fork := filepath.Join(dir, "parent.jsonl"), filepath.Join(dir, "fork.jsonl")
			writeLines(t, parent, slices.Concat(early, late)...)
			observeClaudeLog(t, f.cache, f.now, parent)
			f.run(30, &a)
			imp, _ := LoadImported(f.cache) // as an engine from before the accounting imported it
			span := imp.Coverage["claude-code"]
			span.AccountingVersion = 0
			imp.Coverage["claude-code"] = span
			if err := writeImported(f.cache, imp); err != nil {
				t.Fatal(err)
			}
			dropAccounting(t, f.cache)
			if err := os.Remove(parent); err != nil {
				t.Fatal(err)
			}
			writeLines(t, fork, slices.Concat(early, late, own)...)
			check := func(step string, requests int, output int64) {
				t.Helper()
				imp, _ := LoadImported(f.cache)
				v := view(t, f.cache, f.now).Admitted(a)
				w := v.WithImported(v.ImportedRows(imp, a)).HistoryWindows()
				if len(w) != 1 || w[0].Recent30d.ObservedRequests != requests || w[0].Recent30d.ObservedOutputTokens != output {
					t.Fatalf("%s = %+v, want %d requests, %d output", step, w, requests, output)
				}
			}
			if order == "live first" {
				observeClaudeLog(t, f.cache, f.now, fork)
				check("after the live read", 3, 1300)
				f.run(30, &a)
			} else {
				f.run(30, &a)
				check("after the import", 2, 300)
				observeClaudeLog(t, f.cache, f.now, fork)
			}
			check("after both reads", 3, 1300)
		})
	}
}

// Imported rows from before the accounting give up only the responses a live scan read again: those
// from before the live ledger's start. Another response of the same day takes nothing away.
func TestAccountingImportedDayKeepsUnrelatedUsage(t *testing.T) {
	unfinished := func(s float64) []string {
		return cxTurnLines(s, `{"model":"codex-fixture","effort":"high"}`, 30, req{out: 100, gen: 10, ttft: 1})[:4]
	}
	for _, tc := range []struct {
		name     string
		sameLog  bool
		requests int
		output   int64
	}{
		{"unrelated log", false, 2, 400},
		{"the imported log itself", true, 2, 400},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newFixture(t)
			grantLocalHistory(t)
			a := consent.Capture()
			path := f.codexLog("rollout-imported.jsonl", -0.05) // the live ledger's first day, before its start
			seedPerf(t, f.cache, t0)
			f.run(30, &a)
			dropAccounting(t, f.cache)
			if !tc.sameLog {
				path = filepath.Join(t.TempDir(), "rollout-unrelated.jsonl")
			}
			writeLines(t, path, unfinished(600)...) // accounted, but no timing row
			observeCx(t, f.cache, f.now, path)
			imp, _ := LoadImported(f.cache)
			v := view(t, f.cache, f.now).Admitted(a)
			if len(v.Ledger.Rows) != 0 || len(v.Ledger.UsageRows) == 0 {
				t.Fatalf("fixture: %d timing rows, %d accounted", len(v.Ledger.Rows), len(v.Ledger.UsageRows))
			}
			w := v.WithImported(v.ImportedRows(imp, a)).HistoryWindows()
			if len(w) != 1 || w[0].Recent30d.ObservedRequests != tc.requests || w[0].Recent30d.ObservedOutputTokens != tc.output {
				t.Fatalf("usage = %+v, want %d requests, %d output", w, tc.requests, tc.output)
			}
		})
	}
}

// A Codex fork rewrites the times of what it copies. Accounting never read this parent, so nothing
// shows that the two responses are copies: they count on the fork beside the parent's timing usage.
// Known cost of #2741: guessing them from their times also dropped a fork's own usage.
func TestAccountingForkOfUnreadCodexSession(t *testing.T) {
	utc(t)
	grantLocalHistory(t)
	cache, dir, now := t.TempDir(), t.TempDir(), t0.Add(3*time.Hour)
	seedPerf(t, cache, t0)
	parent, fork := filepath.Join(dir, "rollout-parent.jsonl"), filepath.Join(dir, "rollout-fork.jsonl")
	writeLines(t, parent, slices.Concat([]string{cx(0, "session_meta", `{"id":"parent","source":"cli"}`)},
		cxTurnLines(100, high, 60, req{out: 100, gen: 10, ttft: 1}), cxTurnLines(300, high, 60, req{out: 200, gen: 10, ttft: 1}))...)
	observeCx(t, cache, now, parent)
	dropAccounting(t, cache)
	count := func(s float64, out int) string {
		return cx(s, "event_msg", fmt.Sprintf(`{"type":"token_count","info":{"last_token_usage":{"output_tokens":%d}}}`, out))
	}
	writeLines(t, fork, slices.Concat([]string{cx(3600, "session_meta", `{"id":"fork","forked_from_id":"parent","source":"cli"}`), cx(3600, "turn_context", high),
		count(3600.1, 100), count(3600.2, 200)}, cxTurnLines(4000, high, 60, req{out: 1000, gen: 10, ttft: 1}))...)
	observeCx(t, cache, now, fork)
	if n, out := usageOf(t, view(t, cache, now), "codex"); n != 5 || out != 1600 {
		t.Fatalf("usage = %d requests, %d output; want 5, 1600", n, out)
	}
}
