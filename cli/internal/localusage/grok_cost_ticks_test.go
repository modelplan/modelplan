// SPDX-License-Identifier: MIT
package localusage

import (
	"context"
	"math"
	"path/filepath"
	"testing"
)

// Tokei 915e33b CALCULATION.md "Grok Build cost" (behaviour only): a usage.json turn carries
// costUsdTicks, ten billion ticks to the dollar, and that recorded cost is preferred over any
// estimate. A model-level cost is used only when the models add up to the turn's cost.
func TestGrokUsageRecordsCostUsdTicks(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		want       []*float64 // cost per datum, in decode order of the models listed
	}{
		{"turn cost on a single-model turn",
			`{"turns":[{"turnNumber":1,"endedAt":"2026-12-07T10:00:00Z","totalTokens":1000,"costUsdTicks":2400000000,"primaryModelId":"grok-a","modelUsage":{"grok-a":{"totalTokens":1000}}}]}`,
			[]*float64{usd(0.24)}},
		{"model cost when the turn has none",
			`{"turns":[{"turnNumber":1,"endedAt":"2026-12-07T10:00:00Z","totalTokens":1000,"primaryModelId":"grok-a","modelUsage":{"grok-a":{"totalTokens":1000,"costUsdTicks":50000000000}}}]}`,
			[]*float64{usd(5)}},
		{"no cost field stays unpriced, never zero",
			`{"turns":[{"turnNumber":1,"endedAt":"2026-12-07T10:00:00Z","totalTokens":1000,"primaryModelId":"grok-a","modelUsage":{"grok-a":{"totalTokens":1000}}}]}`,
			[]*float64{nil}},
		{"negative ticks are ignored",
			`{"turns":[{"turnNumber":1,"endedAt":"2026-12-07T10:00:00Z","totalTokens":10,"costUsdTicks":-5,"primaryModelId":"grok-a","modelUsage":{"grok-a":{"totalTokens":10}}}]}`,
			[]*float64{nil}},
		{"turn total without a breakdown keeps the turn cost",
			`{"turns":[{"turnNumber":1,"endedAt":"2026-12-07T10:00:00Z","totalTokens":300,"costUsdTicks":10000000000,"primaryModelId":"grok-a"}]}`,
			[]*float64{usd(1)}},
		{"two models whose costs add up to the turn keep their own cost",
			`{"turns":[{"turnNumber":1,"endedAt":"2026-12-07T10:00:00Z","totalTokens":30,"costUsdTicks":30000000000,"modelUsage":{"grok-a":{"totalTokens":10,"costUsdTicks":10000000000},"grok-b":{"totalTokens":20,"costUsdTicks":20000000000}}}]}`,
			[]*float64{usd(1), usd(2)}},
		{"two models whose costs disagree with the turn carry no model cost",
			`{"turns":[{"turnNumber":1,"endedAt":"2026-12-07T10:00:00Z","totalTokens":30,"costUsdTicks":30000000000,"modelUsage":{"grok-a":{"totalTokens":10,"costUsdTicks":1},"grok-b":{"totalTokens":20,"costUsdTicks":2}}}]}`,
			[]*float64{nil, nil}},
	} {
		var state historyDecodeState
		rows, err := decodeHistory("grok", []byte(tc.body), false, &state)
		if err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		if len(rows) != len(tc.want) {
			t.Fatalf("%s: %d rows, want %d", tc.name, len(rows), len(tc.want))
		}
		// Models come from a map: match by the model's total, which is unique in each case.
		for i, r := range rows {
			want := tc.want[i]
			if len(rows) > 1 {
				want = tc.want[map[int64]int{10: 0, 20: 1}[*r.Counts.Total]]
			}
			if (want == nil) != (r.CostUSD == nil) || (want != nil && math.Abs(*want-*r.CostUSD) > 1e-9) {
				t.Errorf("%s: row %q cost = %v, want %v", tc.name, r.ID, r.CostUSD, want)
			}
		}
	}
}

func usd(v float64) *float64 { return &v }

func TestGrokHistoryRowsSumRecordedCost(t *testing.T) {
	a := historyTestAccess(t)
	cache, root := t.TempDir(), t.TempDir()
	fixtureFile(t, filepath.Join(root, "project/s1/summary.json"), `{"info":{},"created_at":"2026-10-23T09:00:00Z","num_messages":1}`)
	fixtureFile(t, filepath.Join(root, "project/s1/usage.json"), `{"turns":[{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","totalTokens":100,"costUsdTicks":10000000000,"primaryModelId":"grok-a","modelUsage":{"grok-a":{"totalTokens":100}}},{"turnNumber":2,"endedAt":"2026-10-23T11:00:00Z","totalTokens":100,"costUsdTicks":5000000000,"primaryModelId":"grok-a","modelUsage":{"grok-a":{"totalTokens":100}}}]}`)
	r := RefreshHistory(context.Background(), "grok", root, cache, a, testNow)
	if len(r.Rows) != 1 || r.Rows[0].RecordedCostUSD == nil || math.Abs(*r.Rows[0].RecordedCostUSD-1.5) > 1e-9 {
		t.Fatalf("rows = %+v, want one row recording $1.50", r.Rows)
	}
}
