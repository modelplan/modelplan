// SPDX-License-Identifier: MIT
package localusage

import (
	"context"
	"path/filepath"
	"testing"
	"time"
)

func TestD507AmpLedgerWinsAndKeepsTotalOnlyUsage(t *testing.T) {
	raw := []byte(`{"id":"T-ledger","usageLedger":{"events":[
		{"id":"event-a","timestamp":"2026-01-30T23:30:00Z","model":"gpt-5","tokens":{"input":100,"output":50,"total":180},"toMessageId":2},
		{"id":"event-b","timestamp":"2026-01-31T10:00:00Z","model":"gpt-5","tokens":{"total":345}}
	]},"messages":[
		{"role":"assistant","messageId":2,"usage":{"model":"gpt-5","inputTokens":100,"outputTokens":50,"cacheReadInputTokens":20,"timestamp":"2026-01-30T23:30:00Z"}}
	]}`)
	rows, err := decodeHistory("amp", raw, false, &historyDecodeState{})
	if err != nil || len(rows) != 2 {
		t.Fatalf("ledger and mirrored messages: %+v, %v", rows, err)
	}
	first, second := rows[0].Counts, rows[1].Counts
	if first.Total == nil || *first.Total != 180 || first.Output == nil || *first.Output != 50 || first.CacheRead == nil || *first.CacheRead != 20 ||
		second.Total == nil || *second.Total != 345 || second.Output != nil {
		t.Fatalf("wrong recorded Amp categories: %+v", rows)
	}
}

func TestD507AmpFallsBackToMessageTotalsWhenLedgerIsEmpty(t *testing.T) {
	raw := []byte(`{"id":"T-messages","usageLedger":{"events":[]},"messages":[
		{"role":"assistant","messageId":"m1","usage":{"model":"gpt-5","timestamp":"2026-02-01T23:59:59Z","totalTokens":432}}
	]}`)
	rows, err := decodeHistory("amp", raw, false, &historyDecodeState{})
	if err != nil || len(rows) != 1 || rows[0].Counts.Total == nil || *rows[0].Counts.Total != 432 || rows[0].Counts.Output != nil {
		t.Fatalf("wrong Amp fallback counts: %+v, %v", rows, err)
	}
}

func TestD507AmpReparsesUnchangedSnapshotOnce(t *testing.T) {
	root, cache := t.TempDir(), t.TempDir()
	a := historyTestAccess(t)
	fixtureFile(t, filepath.Join(root, "T-usage.json"), `{"id":"T-usage","usageLedger":{"events":[
		{"id":"call","timestamp":"2026-10-23T10:00:00Z","model":"gpt-5","tokens":{"total":345}}
	]}}`)
	RefreshHistory(context.Background(), "amp", root, cache, a, testNow)
	s := historyReadState(cache, "amp", a)
	s.AmpDecoder = 0
	clear(s.Entries) // the old decoder never read the event
	if !historySave(historyPath(cache, "amp", a), s) {
		t.Fatal("seed old cache")
	}
	report := RefreshHistory(context.Background(), "amp", root, cache, a, testNow.Add(time.Hour))
	if len(report.Rows) != 1 || report.Rows[0].Total == nil || *report.Rows[0].Total != 345 {
		t.Fatalf("unchanged legacy cache lost the Amp ledger: %+v", report.Rows)
	}
	if r := RefreshHistory(context.Background(), "amp", root, cache, a, testNow.Add(2*time.Hour)); r.BytesRead != 0 {
		t.Fatalf("unchanged upgraded snapshot read again: %+v", r)
	}
}
