// SPDX-License-Identifier: MIT
package speed

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// ccusage 65d3859e: JSON whitespace around usage must not affect token counting.
func TestD507ClaudeUsageWithJSONWhitespace(t *testing.T) {
	utc(t)
	for _, variant := range []struct {
		name, key, separator string
	}{
		{"space after colon", "usage", ": "},
		{"space before colon", "usage", " : "},
		{"tab after colon", "usage", ":\t"},
		{"escaped key", `\u0075sage`, ": "},
	} {
		t.Run(variant.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "session-a.jsonl")
			prompt := strings.Replace(ccPrompt(0), `"type":"user"`, `"type" : "user"`, 1)
			answer := strings.Replace(ccReply(2, "request-a", "claude-fixture", "", "", 2, 0, "end_turn", false),
				`"type":"assistant"`, `"type" : "assistant"`, 1)
			answer = strings.Replace(answer, `"usage":`, `"`+variant.key+`"`+variant.separator, 1)
			writeLines(t, path, prompt, answer)
			now := t0.Add(time.Minute)
			parser, usage := newClaude(now), newAccountingParser("claude-code", fileKey(path))
			turns, err := readWhole(func() error { return nil }, path, &accountingTee{parser: parser, usage: usage})
			if err != nil || len(turns) != 1 || turns[0].out != 2 || len(usage.records) != 1 || usage.records[0].Output != 2 {
				t.Fatalf("turns=%+v, accounting=%+v, err=%v", turns, usage.records, err)
			}
		})
	}
}

// ccusage 63c448cb: a restored in-window transcript may have an out-of-window mtime.
func TestD507ClaudeImportKeepsRestoredTranscript(t *testing.T) {
	f := newFixture(t)
	path := f.claudeLog("restored.jsonl", -1)
	old := f.now.AddDate(0, 0, -20)
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
	f.run(7, both())
	ledger, ok := LoadImported(f.cache)
	if !ok || len(ledger.Rows) != 1 || ledger.Rows[0].ObservedOutputTokens != 400 {
		t.Fatalf("restored transcript missing: %+v", ledger.Rows)
	}
}

// ccusage 45ab8193: a gateway ID and a changed timestamp do not split linked content blocks.
func TestD507ClaudeGroupsProxiedBlocksByResponseChain(t *testing.T) {
	utc(t)
	for _, tc := range []struct {
		name, toolResult string
		requests         int
		output           int64
	}{
		{"own tool result", "tool-a", 1, 120},
		{"unrelated tool result", "tool-b", 2, 220},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newFixture(t)
			path := filepath.Join(f.claude, "projects", canaryPath, "session-a.jsonl")
			block := func(s float64, id, parent, content, stop string, output int) string {
				return fmt.Sprintf(`{"type":"assistant","timestamp":%q,"sessionId":"session-a","uuid":%q,"parentUuid":%q,"message":{"id":"gateway-a","model":"claude-fixture","stop_reason":%q,"content":%s,"usage":{"input_tokens":200,"output_tokens":%d}}}`, at(s), id, parent, stop, content, output)
			}
			result := fmt.Sprintf(`{"type":"user","timestamp":%q,"sessionId":"session-a","uuid":"result","parentUuid":"a1","message":{"content":[{"type":"tool_result","tool_use_id":%q}]}}`, at(3), tc.toolResult)
			writeLines(t, path, ccPrompt(0), block(2, "a1", "", `[{"type":"tool_use","id":"tool-a"}]`, "tool_use", 100), result,
				block(5, "a2", "result", `[{"type":"text","text":"synthetic"}]`, "end_turn", 120))
			now := t0.Add(time.Minute)
			parser, usage := newClaude(now), newAccountingParser("claude-code", fileKey(path))
			turns, err := readWhole(func() error { return nil }, path, &accountingTee{parser: parser, usage: usage})
			if err != nil || len(turns) != 1 || len(turns[0].all) != tc.requests || turns[0].out != tc.output {
				t.Fatalf("turns=%+v err=%v", turns, err)
			}
			collapsed := map[string]int64{}
			for _, record := range usage.records {
				collapsed[record.Key] = max(collapsed[record.Key], record.Output)
			}
			var total int64
			for _, count := range collapsed {
				total += count
			}
			if len(collapsed) != tc.requests || total != tc.output {
				t.Fatalf("accounting requests=%d, output=%d", len(collapsed), total)
			}
		})
	}
}

func TestD507ClaudeCountsWrappedProgressUsage(t *testing.T) {
	path := filepath.Join(t.TempDir(), "session-a.jsonl")
	writeLines(t, path, fmt.Sprintf(`{"type":"progress","sessionId":"session-a","data":{"message":{"timestamp":%q,"message":{"id":"m1","model":"claude-fixture","usage": {"input_tokens":100,"output_tokens":2}}}}}`, at(2)))
	usage := newAccountingParser("claude-code", fileKey(path))
	if _, err := readWhole(func() error { return nil }, path, usage); err != nil {
		t.Fatal(err)
	}
	if len(usage.records) != 1 || usage.records[0].Input != 100 || usage.records[0].Output != 2 {
		t.Fatalf("wrapped progress usage=%+v", usage.records)
	}
}

func claudeWrapped(t *testing.T, lines ...string) ([]PerfRow, map[string][]SessionResponse) {
	t.Helper()
	cache := t.TempDir()
	path := filepath.Join(t.TempDir(), "mixed.jsonl")
	writeLines(t, path, lines...)
	usage := newAccountingParser("claude-code", fileKey(path))
	if _, err := readWhole(func() error { return nil }, path, usage); err != nil {
		t.Fatal(err)
	}
	os.MkdirAll(filepath.Dir(accountingPath(cache)), 0700)
	l := accountingLedger{Version: 1, Files: map[string]usageFile{"f": {Source: "claude-code", Records: usage.records}}}
	if err := saveAccounting(cache, l); err != nil {
		t.Fatal(err)
	}
	rows, _, sessions := accountingRowsBySession(cache)
	return rows, sessions
}

func claudeTotals(rows []PerfRow, sessions map[string][]SessionResponse) (requests, output, sessionRequests, sessionOutput int64) {
	for _, r := range rows {
		requests += int64(r.ObservedRequests)
		output += int64(r.ObservedOutputTokens)
	}
	for _, rs := range sessions {
		for _, r := range rs {
			sessionRequests++
			sessionOutput += r.Output
		}
	}
	return
}

// macrev2-1427-1: a primary response also wrapped in a sidechain progress envelope counts once.
func TestReview1427WrappedSidechainCountsOnce(t *testing.T) {
	utc(t)
	primary := fmt.Sprintf(`{"type":"assistant","timestamp":%q,"sessionId":"session-a","requestId":"req-a","message":{"id":"msg_1","model":"claude-fixture","usage":{"input_tokens":100,"output_tokens":20}}}`, at(2))
	wrapped := fmt.Sprintf(`{"type":"progress","sessionId":"session-a","isSidechain":false,"data":{"message":{"type":"assistant","isSidechain":true,"timestamp":%q,"requestId":"req-b","sessionId":"session-a","message":{"id":"msg_1","model":"claude-fixture","usage":{"input_tokens":100,"output_tokens":20}}}}}`, at(2))
	for name, lines := range map[string][]string{"primary first": {primary, wrapped}, "wrapped first": {wrapped, primary}} {
		t.Run(name, func(t *testing.T) {
			r, o, sr, so := claudeTotals(claudeWrapped(t, lines...))
			if r != 1 || o != 20 || sr != 1 || so != 20 {
				t.Fatalf("daily %d requests %d output, sessions %d requests %d output", r, o, sr, so)
			}
		})
	}
}

// macrev2-1427-2: a copied UUID in another session must not split the original chain.
func TestReview1427CopiedUUIDAcrossSessionsKeepsChains(t *testing.T) {
	utc(t)
	block := func(s float64, session, id, parent, message, content, stop string, output int) string {
		return fmt.Sprintf(`{"type":"assistant","timestamp":%q,"sessionId":%q,"uuid":%q,"parentUuid":%q,"message":{"id":%q,"model":"claude-fixture","stop_reason":%q,"content":%s,"usage":{"input_tokens":200,"output_tokens":%d}}}`, at(s), session, id, parent, message, stop, content, output)
	}
	result := fmt.Sprintf(`{"type":"user","timestamp":%q,"sessionId":"session-a","uuid":"result","parentUuid":"copied","message":{"content":[{"type":"tool_result","tool_use_id":"tool-a"}]}}`, at(3))
	rows, sessions := claudeWrapped(t,
		block(2, "session-a", "copied", "", "gateway-a", `[{"type":"tool_use","id":"tool-a"}]`, "tool_use", 10),
		block(2.5, "session-b", "copied", "", "gateway-b", `[{"type":"text","text":"x"}]`, "end_turn", 20),
		result,
		block(5, "session-a", "a2", "result", "gateway-a", `[{"type":"text","text":"x"}]`, "end_turn", 30))
	r, o, sr, so := claudeTotals(rows, sessions)
	if r != 2 || o != 50 || sr != 2 || so != 50 {
		t.Fatalf("daily %d requests %d output, sessions %d requests %d output", r, o, sr, so)
	}
}
