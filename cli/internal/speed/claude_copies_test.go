// SPDX-License-Identifier: MIT
package speed

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

var copiesNow = time.Date(2026, 12, 22, 12, 0, 0, 0, time.UTC)

// copyLine is a synthetic Claude Code assistant record. extra holds further top-level members, each
// ending in a comma.
func copyLine(session, id, extra, usage string) string {
	return fmt.Sprintf(`{"type":"assistant","timestamp":"2026-12-22T11:00:00Z","sessionId":%q,%s"requestId":"req-%s","message":{"id":"msg-%s","model":"claude-fixture","usage":{%s}}}`,
		session, extra, id, id, usage)
}

// copyTotals observes each transcript (name under projects/p, then its lines) and returns today's sums.
func copyTotals(t *testing.T, logs ...[]string) (input, output, write, requests int64) {
	t.Helper()
	utc(t)
	grantLocalHistory(t)
	cache, root := t.TempDir(), t.TempDir()
	for _, log := range logs {
		path := filepath.Join(root, "projects", "p", filepath.FromSlash(log[0]))
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		writeLines(t, path, log[1:]...)
		if err := ObserveClaude(cache, path, false, Ingest{}, copiesNow); err != nil {
			t.Fatal(err)
		}
	}
	return todaySums(t, cache)
}

func todaySums(t *testing.T, cache string) (input, output, write, requests int64) {
	t.Helper()
	totals := view(t, cache, copiesNow).TodayTotals()
	if len(totals) == 0 {
		return 0, 0, 0, 0
	}
	s := totals[0].Sums
	if len(totals) != 1 || s.InputTokens == nil || s.CacheWriteTokens == nil {
		t.Fatalf("unexpected totals: %+v", totals)
	}
	return *s.InputTokens, s.ObservedOutputTokens, *s.CacheWriteTokens, int64(s.ObservedRequests)
}

const (
	keptSplit = `"cache_creation":{"ephemeral_1h_input_tokens":7765,"ephemeral_5m_input_tokens":0},"iterations":[{"type":"message","input_tokens":2,"output_tokens":1637,"cache_creation_input_tokens":7765,"cache_creation":{"ephemeral_1h_input_tokens":7765}}]`
	original  = `"input_tokens":2,"output_tokens":1637,"cache_creation_input_tokens":7765,` + keptSplit
	zeroed    = `"input_tokens":0,"output_tokens":0,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,` + keptSplit
)

// ccusage d1450843: the copy auto-compact leaves behind counts nothing, with or without its original.
func TestClaudeCompactionCopyCountsNothing(t *testing.T) {
	copyOf := copyLine("continued", "a", "", zeroed)
	t.Run("original deleted", func(t *testing.T) {
		in, out, write, n := copyTotals(t, []string{"continued.jsonl", copyOf})
		if in != 0 || out != 0 || write != 0 || n != 0 {
			t.Fatalf("input=%d output=%d write=%d requests=%d, want nothing", in, out, write, n)
		}
	})
	t.Run("beside original", func(t *testing.T) {
		in, out, write, n := copyTotals(t, []string{"continued.jsonl", copyOf},
			[]string{"original.jsonl", copyLine("original", "a", "", original)})
		if in != 2 || out != 1637 || write != 7765 || n != 1 {
			t.Fatalf("input=%d output=%d write=%d requests=%d, want the original once", in, out, write, n)
		}
	})
}

// ccusage d1450843: a stated total is the count; a split covering only part of it (advisor turns) or
// more than it does not replace it.
func TestClaudeStatedCacheWriteTotalIsTheCount(t *testing.T) {
	for name, usage := range map[string]string{
		"first message only":     `"input_tokens":1,"output_tokens":1,"cache_creation_input_tokens":40,"cache_creation":{"ephemeral_5m_input_tokens":30}`,
		"split above total":      `"input_tokens":1,"output_tokens":1,"cache_creation_input_tokens":40,"cache_creation":{"ephemeral_5m_input_tokens":90}`,
		"iterations above total": `"input_tokens":1,"output_tokens":1,"cache_creation_input_tokens":40,"iterations":[{"type":"message","cache_creation":{"ephemeral_5m_input_tokens":90}}]`,
	} {
		t.Run(name, func(t *testing.T) {
			if _, _, write, _ := copyTotals(t, []string{"s.jsonl", copyLine("s", "a", "", usage)}); write != 40 {
				t.Fatalf("write=%d, want 40", write)
			}
		})
	}
}

// Only the compaction signature is skipped: zero counters alone, or iterations that report nothing,
// stay a request.
func TestClaudeZeroUsageWithoutReportingIterationsStays(t *testing.T) {
	for name, usage := range map[string]string{
		"no iterations":    `"input_tokens":0,"output_tokens":0`,
		"silent iteration": `"input_tokens":0,"output_tokens":0,"iterations":[{"type":"message","input_tokens":0}]`,
		"advisor only":     `"input_tokens":0,"output_tokens":0,"iterations":[{"type":"advisor_message","input_tokens":5}]`,
	} {
		t.Run(name, func(t *testing.T) {
			if _, _, _, n := copyTotals(t, []string{"s.jsonl", copyLine("s", "a", "", usage)}); n != 1 {
				t.Fatalf("requests=%d, want 1", n)
			}
		})
	}
}

// ccusage 0720eaef: forkSession copies are the parent's usage, even when the parent log is gone.
func TestClaudeForkCopiesAreSkipped(t *testing.T) {
	const usage = `"input_tokens":100,"output_tokens":10`
	const own = `"input_tokens":20,"output_tokens":4`
	const marked = `"forkedFrom":{"sessionId":"parent","messageUuid":"u"},`
	wrapped := `{"type":"progress","sessionId":"fork",` + marked + `"data":{"message":{"type":"assistant","timestamp":"2026-12-22T11:00:00Z","requestId":"req-w","message":{"id":"msg-w","model":"claude-fixture","usage":{` + usage + `}}}}}`
	in, out, _, n := copyTotals(t, []string{"fork.jsonl",
		copyLine("fork", "a", marked, usage), wrapped, copyLine("fork", "b", "", own)})
	if in != 20 || out != 4 || n != 1 {
		t.Fatalf("input=%d output=%d requests=%d, want only the fork's own", in, out, n)
	}
}

// A marker that does not name another session never drops usage, and neither does one on a record
// that has no session id to compare it with.
func TestClaudeForkMarkersThatKeepUsage(t *testing.T) {
	const usage = `"input_tokens":100,"output_tokens":10`
	for _, marker := range []string{
		`null`, `{}`, `{"sessionId":null}`, `{"sessionId":""}`, `{"sessionId":"s"}`, `{"sessionId":42}`,
		`{"sessionId":["parent"]}`, `"parent"`, `["parent"]`, `42`, `true`,
	} {
		t.Run(marker, func(t *testing.T) {
			if in, _, _, _ := copyTotals(t, []string{"s.jsonl", copyLine("s", "a", `"forkedFrom":`+marker+`,`, usage)}); in != 100 {
				t.Fatalf("input=%d, want 100", in)
			}
		})
	}
	t.Run("no session id", func(t *testing.T) {
		line := `{"type":"assistant","timestamp":"2026-12-22T11:00:00Z","forkedFrom":{"sessionId":"parent"},"requestId":"r","message":{"id":"m","model":"claude-fixture","usage":{` + usage + `}}}`
		if in, _, _, _ := copyTotals(t, []string{"s.jsonl", line}); in != 100 {
			t.Fatalf("input=%d, want 100", in)
		}
	})
}

// ccusage c0aab394: without a total, a split that sums past the count range refuses the record.
func TestClaudeOverflowingCacheWriteSplit(t *testing.T) {
	const max = "9223372036854775807"
	message := func(five string) string {
		return `{"type":"message","cache_creation":{"ephemeral_5m_input_tokens":` + five + `}}`
	}
	kept := copyLine("s", "kept", "", `"input_tokens":10,"output_tokens":2,"cache_creation_input_tokens":40`)
	for name, usage := range map[string]string{
		"iterations":          `"iterations":[` + message(max) + `,` + message("1") + `]`,
		"one counter too big": `"iterations":[` + message("18446744073709551615") + `,` + message("1") + `]`,
		"top-level split":     `"cache_creation":{"ephemeral_5m_input_tokens":` + max + `,"ephemeral_1h_input_tokens":1}`,
	} {
		t.Run(name, func(t *testing.T) {
			bad := copyLine("s", "bad", "", `"input_tokens":1,"output_tokens":1,`+usage)
			in, _, write, n := copyTotals(t, []string{"s.jsonl", kept, bad})
			if in != 10 || write != 40 || n != 1 {
				t.Fatalf("input=%d write=%d requests=%d, want only the sound record", in, write, n)
			}
		})
	}
	t.Run("total wins", func(t *testing.T) {
		line := copyLine("s", "a", "", `"input_tokens":1,"output_tokens":1,"cache_creation_input_tokens":100,"iterations":[`+message(max)+`,`+message("1")+`]`)
		if _, _, write, n := copyTotals(t, []string{"s.jsonl", line}); write != 100 || n != 1 {
			t.Fatalf("write=%d requests=%d, want 100 and 1", write, n)
		}
	})
}

// Stored totals: a transcript that changes is read again and its record from the older rules is
// replaced. (An unchanged one is not reread; its records leave with the 35-day retention.)
func TestClaudeChangedTranscriptReplacesStoredCopy(t *testing.T) {
	utc(t)
	grantLocalHistory(t)
	cache := t.TempDir()
	path := filepath.Join(t.TempDir(), "continued.jsonl")
	writeLines(t, path, copyLine("continued", "a", "", zeroed))
	if err := ObserveClaude(cache, path, false, Ingest{}, copiesNow); err != nil {
		t.Fatal(err)
	}
	// What the older reader stored for that line.
	ledger, ok := loadAccounting(cache)
	if !ok {
		t.Fatal("no ledger")
	}
	f := ledger.Files[fileKey(path)]
	f.Records = []usageRecord{{Key: "old", At: copiesNow.Add(-time.Hour), Model: "claude-fixture", usageBuckets: usageBuckets{CacheWrite: 7765, Total: 7765}}}
	ledger.Files[fileKey(path)] = f
	if err := saveAccounting(cache, ledger); err != nil {
		t.Fatal(err)
	}
	if _, _, write, _ := todaySums(t, cache); write != 7765 {
		t.Fatalf("seed not visible: write=%d", write)
	}
	writeLines(t, path, copyLine("continued", "a", "", zeroed), copyLine("continued", "b", "", `"input_tokens":3,"output_tokens":1`))
	if err := ObserveClaude(cache, path, false, Ingest{}, copiesNow); err != nil {
		t.Fatal(err)
	}
	if in, _, write, n := todaySums(t, cache); in != 3 || write != 0 || n != 1 {
		t.Fatalf("input=%d write=%d requests=%d after the reread", in, write, n)
	}
}

// ccusage 0720eaef iterations.rs: an iteration split with a null or negative counter is no split at
// all, so the sum is incomplete and reports no usage for the compaction signature.
func TestClaudeUncountableIterationSplitIsMissing(t *testing.T) {
	for _, bad := range []string{`null`, `-1`, `-0`} {
		split := `{"type":"message","cache_creation":{"ephemeral_5m_input_tokens":90,"ephemeral_1h_input_tokens":` + bad + `}}`
		t.Run("sum "+bad, func(t *testing.T) {
			usage := `"input_tokens":1,"output_tokens":1,"cache_creation":{"ephemeral_5m_input_tokens":30},"iterations":[` + split + `]`
			if _, _, write, _ := copyTotals(t, []string{"s.jsonl", copyLine("s", "a", "", usage)}); write != 30 {
				t.Fatalf("write=%d, want the top-level split, 30", write)
			}
		})
		t.Run("signature "+bad, func(t *testing.T) {
			usage := `"input_tokens":0,"output_tokens":0,"cache_creation_input_tokens":0,"iterations":[` + split + `]`
			if _, _, _, n := copyTotals(t, []string{"s.jsonl", copyLine("s", "a", "", usage)}); n != 1 {
				t.Fatalf("requests=%d, want 1", n)
			}
		})
	}
}
