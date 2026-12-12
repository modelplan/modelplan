// SPDX-License-Identifier: MIT
package localusage

import (
	"context"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"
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

// Review 1582-1: the turn's recorded cost is authoritative. When model costs conflict with it,
// the turn cost is kept in full and no model-level attribution is claimed; tokens do not change.
func TestGrokTurnCostSurvivesConflictingModelCosts(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		model      string
	}{
		{"single model with a conflicting cost",
			`{"turns":[{"turnNumber":1,"endedAt":"2026-12-07T10:00:00Z","totalTokens":30,"costUsdTicks":10000000000,"primaryModelId":"grok-a","modelUsage":{"grok-a":{"totalTokens":30,"costUsdTicks":50000000000}}}]}`, "grok-a"},
		{"several models whose costs disagree",
			`{"turns":[{"turnNumber":1,"endedAt":"2026-12-07T10:00:00Z","totalTokens":30,"costUsdTicks":10000000000,"modelUsage":{"grok-a":{"totalTokens":10,"costUsdTicks":1},"grok-b":{"totalTokens":20,"costUsdTicks":2}}}]}`, ""},
	} {
		var state historyDecodeState
		rows, err := decodeHistory("grok", []byte(tc.body), false, &state)
		if err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		var cost float64
		var tokens int64
		for _, r := range rows {
			if r.CostUSD != nil {
				cost += *r.CostUSD
			}
			if r.Counts.Total != nil {
				tokens += *r.Counts.Total
			}
			if tc.model != "" && r.Model != historyGrokModel(tc.model) {
				t.Errorf("%s: model = %q", tc.name, r.Model)
			}
		}
		if math.Abs(cost-1) > 1e-9 || tokens != 30 {
			t.Errorf("%s: cost %v tokens %d over %d rows, want $1 and 30 tokens", tc.name, cost, tokens, len(rows))
		}
		if len(rows) > 1 {
			for _, r := range rows {
				// Only the model-free row carries the turn cost (A08); no model row claims any of it.
				if r.Counts.Total != nil && r.CostUSD != nil && *r.CostUSD != 0 {
					t.Errorf("%s: unsupported model attribution kept on %q", tc.name, r.ID)
				}
			}
		}
	}
}

// A08: when the model token subtotals agree with the turn total but the model costs are missing or
// conflict with the turn cost, every model keeps its own tokens and the full turn cost is recorded
// once, on a row that claims no model and no tokens.
func TestGrokConflictingCostKeepsModelTokenRows(t *testing.T) {
	for name, models := range map[string]string{
		"conflicting model costs": `"grok-a":{"inputTokens":4,"outputTokens":6,"totalTokens":10,"costUsdTicks":1},"grok-b":{"inputTokens":15,"cachedReadTokens":3,"reasoningTokens":2,"totalTokens":20,"costUsdTicks":2}`,
		"model costs missing":     `"grok-a":{"inputTokens":4,"outputTokens":6,"totalTokens":10},"grok-b":{"inputTokens":15,"cachedReadTokens":3,"reasoningTokens":2,"totalTokens":20}`,
	} {
		body := `{"turns":[{"turnNumber":1,"endedAt":"2026-12-07T10:00:00Z","totalTokens":30,"costUsdTicks":10000000000,"modelUsage":{` + models + `}}]}`
		var state historyDecodeState
		rows, err := decodeHistory("grok", []byte(body), false, &state)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		byModel := map[string]historyDatum{}
		var costRows int
		var cost float64
		for _, r := range rows {
			if r.CostUSD != nil {
				cost += *r.CostUSD
			}
			if r.Counts.Total == nil {
				costRows++
				if r.Counts.Input != nil || r.Counts.Output != nil {
					t.Errorf("%s: the cost row carries tokens: %+v", name, r.Counts)
				}
				continue
			}
			byModel[r.Model] = r
			if r.CostUSD != nil {
				t.Errorf("%s: model %q claims cost %v", name, r.Model, *r.CostUSD)
			}
		}
		a, b := byModel[historyGrokModel("grok-a")], byModel[historyGrokModel("grok-b")]
		if a.Counts.Total == nil || *a.Counts.Total != 10 || a.Counts.Input == nil || *a.Counts.Input != 4 || a.Counts.Output == nil || *a.Counts.Output != 6 {
			t.Errorf("%s: grok-a lost its tokens: %+v", name, a.Counts)
		}
		if b.Counts.Total == nil || *b.Counts.Total != 20 || b.Counts.CacheRead == nil || *b.Counts.CacheRead != 3 || b.Counts.Reasoning == nil || *b.Counts.Reasoning != 2 {
			t.Errorf("%s: grok-b lost its tokens: %+v", name, b.Counts)
		}
		if costRows != 1 || math.Abs(cost-1) > 1e-9 {
			t.Errorf("%s: %d cost rows totalling %v, want one totalling $1", name, costRows, cost)
		}
	}
}

// Review 1582-2: costUsdTicks is optional metadata. Tokei reads a quoted integer like an integer;
// anything else leaves the cost unpriced, and tokens are kept in every case.
func TestGrokOptionalCostNeverDropsTokens(t *testing.T) {
	for _, tc := range []struct {
		name, ticks string
		want        *float64
	}{
		{"integer", `10000000000`, usd(1)},
		{"quoted integer", `"10000000000"`, usd(1)},
		{"quoted with spaces", `" 10000000000 "`, usd(1)},
		{"fraction", `1.5`, nil},
		{"words", `"lots"`, nil},
		{"object", `{"a":1}`, nil},
		{"bool", `true`, nil},
		{"null", `null`, nil},
	} {
		for _, place := range []string{"turn", "model"} {
			turn, model := `"costUsdTicks":`+tc.ticks+`,`, ``
			if place == "model" {
				turn, model = ``, `,"costUsdTicks":`+tc.ticks
			}
			body := `{"turns":[{"turnNumber":1,"endedAt":"2026-12-07T10:00:00Z","totalTokens":100,` + turn + `"primaryModelId":"grok-a","modelUsage":{"grok-a":{"totalTokens":100` + model + `}}}]}`
			var state historyDecodeState
			rows, err := decodeHistory("grok", []byte(body), false, &state)
			if err != nil || len(rows) != 1 || rows[0].Counts.Total == nil || *rows[0].Counts.Total != 100 {
				t.Fatalf("%s/%s: rows %+v err %v, want the 100-token row", tc.name, place, rows, err)
			}
			got := rows[0].CostUSD
			if (got == nil) != (tc.want == nil) || (got != nil && math.Abs(*got-*tc.want) > 1e-9) {
				t.Errorf("%s/%s: cost = %v, want %v", tc.name, place, got, tc.want)
			}
		}
	}
}

func TestGrokQuotedCostRefreshKeepsTokenRows(t *testing.T) {
	a := historyTestAccess(t)
	cache, root := t.TempDir(), t.TempDir()
	fixtureFile(t, filepath.Join(root, "project/s1/summary.json"), `{"info":{},"created_at":"2026-10-23T09:00:00Z","num_messages":1}`)
	fixtureFile(t, filepath.Join(root, "project/s1/usage.json"), `{"turns":[{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","totalTokens":100,"costUsdTicks":"10000000000","primaryModelId":"grok-a","modelUsage":{"grok-a":{"totalTokens":100}}}]}`)
	r := RefreshHistory(context.Background(), "grok", root, cache, a, testNow)
	if len(r.Rows) != 1 || r.Rows[0].RecordedCostUSD == nil || math.Abs(*r.Rows[0].RecordedCostUSD-1) > 1e-9 {
		t.Fatalf("rows = %+v, want one row recording $1", r.Rows)
	}
}

// Review 1666-1: the cost-only row survives RefreshHistory, so the turn's recorded cost is not lost, and the models'
// own tokens stay in their rows.
func TestGrokConflictingCostSurvivesRefreshHistory(t *testing.T) {
	a := historyTestAccess(t)
	cache, root := t.TempDir(), t.TempDir()
	fixtureFile(t, filepath.Join(root, "project/s1/summary.json"), `{"info":{},"created_at":"2026-10-23T09:00:00Z","num_messages":1}`)
	fixtureFile(t, filepath.Join(root, "project/s1/usage.json"), `{"turns":[{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","totalTokens":30,"costUsdTicks":10000000000,"modelUsage":{"grok-a":{"totalTokens":10,"costUsdTicks":1},"grok-b":{"totalTokens":20,"costUsdTicks":2}}}]}`)
	r := RefreshHistory(context.Background(), "grok", root, cache, a, testNow)
	var cost float64
	var tokens int64
	for _, row := range r.Rows {
		if row.RecordedCostUSD != nil {
			cost += *row.RecordedCostUSD
		}
		if row.Total != nil {
			tokens += *row.Total
		}
	}
	if math.Abs(cost-1) > 1e-9 || tokens != 30 || len(r.Rows) != 3 {
		t.Fatalf("rows = %+v, want 3 rows, $1 and 30 tokens", r.Rows)
	}
}

// MP-07: a cache populated by decoder version 4 (the model rows folded into one unknown row) is re-read once after
// the upgrade even though its source file has not changed.
func TestGrokDecoderV4CacheIsReadAgainAfterTheUpgrade(t *testing.T) {
	a := historyTestAccess(t)
	cache, root := t.TempDir(), t.TempDir()
	fixtureFile(t, filepath.Join(root, "project/s1/summary.json"), `{"info":{},"created_at":"2026-10-23T09:00:00Z","num_messages":1}`)
	fixtureFile(t, filepath.Join(root, "project/s1/usage.json"), `{"turns":[{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","totalTokens":30,"costUsdTicks":10000000000,"modelUsage":{"grok-a":{"totalTokens":10,"costUsdTicks":1},"grok-b":{"totalTokens":20,"costUsdTicks":2}}}]}`)
	RefreshHistory(context.Background(), "grok", root, cache, a, testNow)
	// Rewrite the cache as version 4 wrote it: one row of the whole turn on an unknown model, and the decoder mark 4.
	path := historyPath(cache, "grok", a)
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	entries := doc["entries"].(map[string]any)
	keep := ""
	for id := range entries {
		if keep == "" {
			keep = id
		} else {
			delete(entries, id)
		}
	}
	entry := entries[keep].(map[string]any)
	entry["model"] = historyGrokModel("unknown")
	entry["totalTokens"] = 30
	delete(entry, "inputTokens")
	doc["grokDecoder"] = 4
	b, _ = json.Marshal(doc)
	if err := os.WriteFile(path, b, 0600); err != nil {
		t.Fatal(err)
	}
	r := RefreshHistory(context.Background(), "grok", root, cache, a, testNow.Add(5*time.Minute))
	models := map[string]int64{}
	for _, row := range r.Rows {
		if row.Total != nil {
			models[row.Model] = *row.Total
		}
	}
	if models[historyGrokModel("grok-a")] != 10 || models[historyGrokModel("grok-b")] != 20 {
		t.Fatalf("the v4 cache kept its old attribution: %+v", r.Rows)
	}
}
