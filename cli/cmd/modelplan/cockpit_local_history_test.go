// SPDX-License-Identifier: MIT
package main

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// Recovered residual credits are a row with cost and a placeholder zero total.
// Beside a receipt that reports input and output but no total, that row must
// not decide the measure: the receipt's 115 tokens stay.
func TestLocalCountIgnoresCreditOnlyCopilotRow(t *testing.T) {
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_HISTORY", "")
	now := time.Date(2026, 11, 4, 12, 30, 0, 0, time.UTC)
	if err := consent.Change(consent.Path(), func(state *consent.State) error {
		state.Scopes["copilot.local_history"] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion, ReaderID: "native:copilot", Backend: "native", At: now.AddDate(0, 0, -1)}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	home, _ := os.UserHomeDir()
	root, _ := localusage.ProductionHistoryAccess(home, "copilot", false)
	path := filepath.Join(root, "session-1", "events.jsonl")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	at := func(minutes int) string { return now.Add(time.Duration(minutes) * time.Minute).Format(time.RFC3339) }
	// The shape of TestCopilotRecoversOnlyVerifiedResidualCredits.
	body := fmt.Sprintf(`{"type":"session.start","timestamp":%q}
{"type":"session.usage_record","id":"receipt","timestamp":%q,"data":{"usage":{"model":"gpt-5.4","inputTokens":100,"outputTokens":15,"accounting":{"sourceSessionId":"session-1","sequence":1},"copilotUsage":{"totalNanoAiu":10000000000}}}}
{"type":"session.usage_checkpoint","id":"checkpoint","timestamp":%q,"data":{"totalNanoAiu":15000000000,"usageAccountingWatermarks":{"session-1":1}}}
{"type":"session.shutdown","id":"shutdown","timestamp":%q,"data":{"totalNanoAiu":15000000000,"modelMetrics":{},"usageAccountingWatermarks":{"session-1":1}}}
`, at(-4), at(-3), at(-2), at(-1))
	if err := os.WriteFile(path, []byte(body), 0600); err != nil {
		t.Fatal(err)
	}
	cache := t.TempDir()
	result := localusage.ProductionHistory(home, cache, "copilot", false, now)
	if result.Availability != "ok" || len(result.Rows) != 2 || result.Rows[1].Model != "unknown" ||
		result.Rows[1].RecordedCostUSD == nil || *result.Rows[1].RecordedCostUSD != .05 {
		t.Fatalf("the fixture no longer recovers residual credits: %+v", result)
	}
	out := wire.CockpitHistory{}
	projectLocalHistory(&out, cache, []string{"copilot.local_history"}, consent.Capture(), nil, nil, nil, nil, nil, now)
	if len(out.LocalCounts) != 1 {
		t.Fatalf("the source was left out of local counts: %+v", out.LocalCounts)
	}
	source := out.LocalCounts[0]
	if source.SubscriptionRef != nil {
		t.Fatal("unverified local counts must stay tool-wide")
	}
	for name, win := range map[string]wire.CockpitLocalCountWindow{"today": source.Today, "7d": source.Recent7d, "30d": source.Recent30d} {
		if win.Measure != "input-output" || win.Tokens == nil || *win.Tokens != 115 {
			t.Errorf("%s: got measure %q tokens %v, want input-output 115", name, win.Measure, win.Tokens)
		}
	}
}

func TestCountWindowCreditOnlyAndZeroRows(t *testing.T) {
	n := func(v int64) *int64 { return &v }
	const day = "2026-11-04"
	conversation := localusage.HistoryRow{Day: day, Model: "unknown"}
	if win := countWindow([]localusage.HistoryRow{conversation}, day, day, "copilot", nil); win.Tokens != nil || len(win.Models) != 0 {
		t.Fatalf("a conversation without counters became usage: %+v", win)
	}
	credit := localusage.HistoryRow{Day: day, Model: "unknown", CreditOnly: true, HistoryCounts: localusage.HistoryCounts{Total: n(0)}}
	for name, tc := range map[string]struct {
		zero    localusage.HistoryCounts
		measure string
	}{
		"reported zero total":   {localusage.HistoryCounts{Total: n(0)}, "reader-total"},
		"reported zero buckets": {localusage.HistoryCounts{Input: n(0), Output: n(0)}, "input-output"},
	} {
		rows := []localusage.HistoryRow{{Day: day, Model: "fixture", HistoryCounts: tc.zero}, credit}
		win := countWindow(rows, day, day, "copilot", nil)
		if win.Measure != tc.measure || win.Tokens == nil || *win.Tokens != 0 || len(win.Models) != 1 {
			t.Errorf("%s was dropped: %+v", name, win)
		}
	}
	if win := countWindow([]localusage.HistoryRow{credit}, day, day, "copilot", nil); win.Tokens != nil || len(win.Models) != 0 {
		t.Errorf("credits alone became a token count: %+v", win)
	}
}
