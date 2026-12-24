// SPDX-License-Identifier: MIT
package localusage

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func qwenUnkeyedLine(at string, input string) string {
	return `{"sessionId":"s","cwd":"p","type":"assistant","timestamp":"` + at + `","model":"qwen-test","usageMetadata":{"promptTokenCount":` + input + `,"candidatesTokenCount":0}}` + "\n"
}

// ccusage identifies a Qwen record by session, time, model and counts, never by uuid, and
// ModelPlan's windowed totals already do (tokenacct.Qwen). The per-model history dropped a record
// without a uuid and still read "ok".
func TestQwenUsageWithoutUUID(t *testing.T) {
	const at, later = "2026-10-23T10:00:00Z", "2026-10-23T10:00:01Z"
	keyed := qwenHistoryLine("same", 100)
	for _, tc := range []struct {
		name, body string
		messages   int
		input      int64
	}{
		{"counted beside a keyed record", keyed + qwenUnkeyedLine(at, "10"), 2, 110},
		{"exact copy counts once", keyed + qwenUnkeyedLine(at, "10") + qwenUnkeyedLine(at, "10"), 2, 110},
		{"another time is another response", keyed + qwenUnkeyedLine(at, "10") + qwenUnkeyedLine(later, "10"), 3, 120},
		{"other counts are another response", keyed + qwenUnkeyedLine(at, "10") + qwenUnkeyedLine(at, "20"), 3, 130},
		{"no time, no identity", keyed + qwenUnkeyedLine("", "10"), 1, 100},
		{"no usable count", keyed + qwenUnkeyedLine(at, "-1"), 1, 100},
		{"zero usage", keyed + qwenUnkeyedLine(at, "0"), 1, 100},
		{"not a response", keyed + strings.Replace(qwenUnkeyedLine(at, "10"), `"assistant"`, `"user"`, 1), 1, 100},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			fixtureFile(t, filepath.Join(root, "projects", "p", "chats", "s.jsonl"), tc.body)
			r := RefreshHistory(context.Background(), "qwen", root, t.TempDir(), historyTestAccess(t), testNow)
			if len(r.Rows) != 1 || r.Rows[0].Input == nil || *r.Rows[0].Input != tc.input {
				t.Fatalf("history rows = %+v, want input %d", r.Rows, tc.input)
			}
			home, qwen := setupQwen(t)
			fixtureFile(t, filepath.Join(qwen, "projects", "p", "chats", "s.jsonl"), strings.ReplaceAll(tc.body, `"uuid":"same",`, `"uuid":"same","cwd":"p",`))
			report := ReadQwen(home, testNow)
			if len(report.Rows) != 1 || report.Rows[0].Messages != tc.messages || report.Rows[0].Input == nil || *report.Rows[0].Input != tc.input {
				t.Fatalf("report = %+v, want %d messages and input %d", report, tc.messages, tc.input)
			}
		})
	}
}

// A log read to its end by the earlier decoder is read once more, without counting twice.
func TestQwenRereadsLogOnceForUnkeyedUsage(t *testing.T) {
	root, cache, a := t.TempDir(), t.TempDir(), historyTestAccess(t)
	fixtureFile(t, filepath.Join(root, "projects", "p", "chats", "s.jsonl"), qwenHistoryLine("same", 100)+qwenUnkeyedLine("2026-10-23T10:00:00Z", "10"))
	RefreshHistory(context.Background(), "qwen", root, cache, a, testNow)
	s := historyReadState(cache, "qwen", a)
	s.QwenDecoder = 0
	for id, e := range s.Entries {
		if *e.Input == 10 {
			delete(s.Entries, id) // the old decoder never stored it
		}
	}
	if len(s.Entries) != 1 || !historySave(historyPath(cache, "qwen", a), s) {
		t.Fatal("seed old cache")
	}
	r := RefreshHistory(context.Background(), "qwen", root, cache, a, testNow.Add(time.Hour))
	if len(r.Rows) != 1 || r.Rows[0].Input == nil || *r.Rows[0].Input != 110 {
		t.Fatalf("upgraded rows = %+v", r.Rows)
	}
	if r = RefreshHistory(context.Background(), "qwen", root, cache, a, testNow.Add(2*time.Hour)); r.BytesRead != 0 {
		t.Fatalf("unchanged upgraded log read again: %+v", r)
	}
}

// Deliberate (#2515): ccusage, Amp's primary reference, counts the ledger alone when it records
// usage (run: ccusage 20.1.4). Nothing proves that a message no event points to is an extra call.
func TestAmpLedgerIsNotExtendedByUnreferencedMessages(t *testing.T) {
	rows, err := decodeHistory("amp", []byte(`{"usageLedger":{"events":[
		{"id":"e","timestamp":"2026-10-23T10:00:00Z","model":"gpt-5","tokens":{"input":100,"output":10},"toMessageId":2}]},"messages":[
		{"role":"assistant","messageId":2,"usage":{"model":"gpt-5","inputTokens":100,"outputTokens":10,"timestamp":"2026-10-23T10:00:00Z"}},
		{"role":"assistant","messageId":4,"usage":{"model":"gpt-5","inputTokens":50,"outputTokens":5,"timestamp":"2026-10-23T10:05:00Z"}}]}`), false, &historyDecodeState{})
	if err != nil || len(rows) != 1 || *rows[0].Counts.Input != 100 || *rows[0].Counts.Output != 10 {
		t.Fatalf("rows = %+v, %v", rows, err)
	}
}
