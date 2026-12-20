// SPDX-License-Identifier: MIT
package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// A04. Invariant: an OpenCode request is priced at the time it was made. A DeepSeek request inside a published
// off-peak window costs the off-peak multiple, and one the publication does not price takes the dated fallback
// tariff, whether it is counted in the day or the hour; no token is priced twice or dropped. The fixture is a real
// OpenCode database read by the observer, so the emitted cockpit cost is what is tested.
func openCodeCostFixture(t *testing.T, model string, requests map[time.Time]int) (speed.PerfView, time.Time) {
	t.Helper()
	old := time.Local
	time.Local = time.UTC
	t.Cleanup(func() { time.Local = old })
	now := time.Date(2026, 12, 3, 14, 0, 0, 0, time.UTC)
	cache, home := t.TempDir(), t.TempDir()
	t.Setenv("XDG_DATA_HOME", filepath.Join(home, "data"))
	if err := os.MkdirAll(filepath.Join(cache, "observed"), 0o700); err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(speed.PerfLedger{SchemaVersion: 1, Since: now.Add(-24 * time.Hour), Rows: []speed.PerfRow{}})
	if err := os.WriteFile(speed.PerfPath(cache), b, 0o600); err != nil {
		t.Fatal(err)
	}
	path := speed.OpenCodeDB(home)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, q := range []string{
		"CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT NOT NULL)",
		"CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL)",
		"INSERT INTO session_v2 VALUES ('ses-a', '/redacted')",
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	n := 0
	for at, input := range requests {
		n++
		data := fmt.Sprintf(`{"id":"msg-%d","time":{"created":%d,"completed":%d},"model":{"id":%q,"providerID":"deepseek"},"content":[],"tokens":{"input":%d,"output":0,"reasoning":0,"cache":{"read":0,"write":0}}}`,
			n, at.UnixMilli(), at.Add(2*time.Second).UnixMilli(), model, input)
		if _, err := db.Exec("INSERT INTO session_message VALUES (?, 'ses-a', 'assistant', ?)", fmt.Sprintf("m%d", n), data); err != nil {
			t.Fatal(err)
		}
	}
	if err := speed.ObserveOpenCode(cache, home, speed.Ingest{}, now); err != nil {
		t.Fatal(err)
	}
	l, ok := speed.LoadPerf(cache)
	if !ok {
		t.Fatal("ledger unreadable")
	}
	return speed.PerfView{Ledger: l, OK: true, Recording: true, Now: now}, now
}

func TestCockpitCostPricesOpenCodeDeepSeekByRequestTime(t *testing.T) {
	models, windows := deepseekPublication()
	peak := time.Date(2026, 12, 3, 7, 0, 0, 0, time.UTC)
	off := time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)
	view, now := openCodeCostFixture(t, "deepseek/deepseek-v4-pro", map[time.Time]int{peak: 1_000_000, off: 1_000_000})
	c := cockpitCost(view, map[string]bool{"opencode": true}, models, nil, now, windows...)
	if c == nil {
		t.Fatal("no cost section")
	}
	want := 1.32 + 1.32/2 // one request at the peak price, one at the published off-peak multiple
	sum := func(bs []wireBucket) (usd float64, priced, unpriced int64) {
		for _, b := range bs {
			usd += b.usd
			priced += b.priced
			unpriced += b.unpriced
		}
		return
	}
	var days, hours []wireBucket
	for _, b := range c.Daily {
		days = append(days, wireBucket{b.EstimatedUsd, b.PricedTokens, b.UnpricedTokens})
	}
	for _, b := range c.Hourly {
		hours = append(hours, wireBucket{b.EstimatedUsd, b.PricedTokens, b.UnpricedTokens})
	}
	for name, bs := range map[string][]wireBucket{"daily": days, "hourly": hours} {
		usd, priced, unpriced := sum(bs)
		if math.Abs(usd-want) > 1e-9 || priced != 2_000_000 || unpriced != 0 {
			t.Fatalf("%s: usd %v priced %d unpriced %d, want %v / 2000000 / 0", name, usd, priced, unpriced, want)
		}
	}
	assertOpenCodeUsageSlotPrice(t, view, models, windows, want)
}

func TestCockpitCostPricesOpenCodeDeepSeekFallbackTariffByRequestTime(t *testing.T) {
	_, windows := deepseekPublication()
	f := func(v float64) *float64 { return &v }
	// The publication prices another model only: DeepSeek falls back to the dated tariff, and its off-peak hours still halve it.
	models := []digest.Model{{ID: "gpt-5.3", Price: &digest.Price{Input: 1, Output: 1, CacheRead: f(0.1), CacheWrite: f(1), Source: "litellm", AsOf: "2026-12-01"}}}
	peak := time.Date(2026, 12, 3, 7, 0, 0, 0, time.UTC)
	off := time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)
	view, now := openCodeCostFixture(t, "deepseek-flash", map[time.Time]int{peak: 1_000_000, off: 1_000_000})
	c := cockpitCost(view, map[string]bool{"opencode": true}, models, nil, now, windows...)
	if c == nil || len(c.Daily) != 1 {
		t.Fatalf("cost = %+v", c)
	}
	d := c.Daily[0]
	if math.Abs(d.EstimatedUsd-(0.3+0.15)) > 1e-9 || d.PricedTokens != 2_000_000 || d.UnpricedTokens != 0 {
		t.Fatalf("daily = %+v, want 0.45 USD with every token priced", d)
	}
	assertOpenCodeUsageSlotPrice(t, view, models, windows, 0.3+0.15)
}

func assertOpenCodeUsageSlotPrice(t *testing.T, view speed.PerfView, models []digest.Model, windows []digest.MultiplierWindow, want float64) {
	t.Helper()
	if len(view.Ledger.Sessions) != 1 || len(view.Ledger.Sessions[0].Days) != 1 || len(view.Ledger.Sessions[0].Days[0].Slots) != 2 {
		t.Fatalf("expected the observer to retain peak and off-peak buckets: %+v", view.Ledger.Sessions)
	}
	const ref = "opencode-account"
	view.Ledger.Sessions[0].SubscriptionRef = ref
	for _, kind := range []string{"recorded slots", "legacy whole source row"} {
		t.Run(kind, func(t *testing.T) {
			if kind == "legacy whole source row" {
				view.Ledger.Sessions[0].Days[0].Slots = nil
			}
			usage := cockpitUsage(view, map[string]bool{"opencode": true}, map[string][]wire.CockpitAccount{ref: nil}, false, models, nil, windows...)
			if usage.Today.Bindings == nil || len(*usage.Today.Bindings) != 1 {
				t.Fatalf("expected the retained subscription binding: %+v", usage.Today)
			}
			binding := (*usage.Today.Bindings)[0]
			if binding.SubscriptionRef == nil || *binding.SubscriptionRef != ref || binding.CostUsd == nil ||
				math.Abs(*binding.CostUsd-want) > 1e-9 || binding.PricedTokens != 2_000_000 {
				t.Fatalf("binding = %+v, want %v USD and 2000000 priced tokens", binding, want)
			}
		})
	}
	// An older session cannot borrow another session's source-level time slots.
	view.Ledger.Rows[0].ObservedRequests++
	usage := cockpitUsage(view, map[string]bool{"opencode": true}, map[string][]wire.CockpitAccount{ref: nil}, false, models, nil, windows...)
	for _, binding := range *usage.Today.Bindings {
		if binding.SubscriptionRef != nil && (binding.CostUsd != nil || binding.PricedTokens != 0) {
			t.Fatalf("ambiguous source slots supplied a subscription price: %+v", binding)
		}
	}
}

type wireBucket struct {
	usd              float64
	priced, unpriced int64
}
