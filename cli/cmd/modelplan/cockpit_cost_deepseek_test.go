// SPDX-License-Identifier: MIT
package main

import (
	"math"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/tokenacct"
)

// D543: DeepSeek is priced from the publication (peak list price) and the published off-peak multiplier
// window, by the request's own time.
func deepseekPublication() ([]digest.Model, []digest.MultiplierWindow) {
	f := func(v float64) *float64 { return &v }
	models := []digest.Model{{ID: "deepseek-v4-pro", DeveloperID: "deepseek",
		HarnessIDs: map[string][]string{"opencode": {"deepseek/deepseek-v4-pro"}, "claude": {"deepseek-v4-pro"}},
		Price:      &digest.Price{Input: 1.32, Output: 3.96, CacheRead: f(0.044), Source: "official", AsOf: "2026-12-03"}}}
	return models, []digest.MultiplierWindow{{RuleID: "deepseek-api-base", Provider: "deepseek", Multiplier: f(0.5), Timezone: "UTC",
		StartsAt: "2026-12-03T10:00:00Z", EndsAt: "2026-12-04T01:00:00Z"}}
}

func TestPublicationPricerDeepSeekPeakAndOffPeak(t *testing.T) {
	models, windows := deepseekPublication()
	p := newPublicationPricer(models, nil, windows...)
	b := tokenacct.Buckets{Input: 1e6, CacheRead: 1e6, Output: 1e6}
	peak, ok := p.RequestAt("opencode", "deepseek/deepseek-v4-pro", "", time.Date(2026, 12, 3, 7, 0, 0, 0, time.UTC), b)
	if !ok || math.Abs(peak-(1.32+0.044+3.96)) > 1e-9 {
		t.Fatalf("peak: %v %v", peak, ok)
	}
	off, ok := p.RequestAt("opencode", "deepseek/deepseek-v4-pro", "", time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC), b)
	if !ok || math.Abs(off-peak/2) > 1e-9 {
		t.Fatalf("off-peak: %v %v", off, ok)
	}
	// Cache writes from a Claude Code log bill as cache-miss input.
	w, ok := p.RequestAt("claude", "deepseek-v4-pro", "", time.Date(2026, 12, 3, 7, 0, 0, 0, time.UTC), tokenacct.Buckets{CacheWrite: 1e6})
	if !ok || math.Abs(w-1.32) > 1e-9 {
		t.Fatalf("cache write: %v %v", w, ok)
	}
}

func TestPublicationPricerDeepSeekFallbackTable(t *testing.T) {
	_, windows := deepseekPublication()
	// No published price for the model: the dated table prices it, the window still halves it.
	p := newPublicationPricer([]digest.Model{{ID: "gpt-5.3"}}, nil, windows...)
	b := tokenacct.Buckets{Input: 1e6}
	peak, ok := p.RequestAt("opencode", "deepseek-flash", "", time.Date(2026, 12, 3, 7, 0, 0, 0, time.UTC), b)
	off, ok2 := p.RequestAt("opencode", "deepseek-flash", "", time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC), b)
	if !ok || !ok2 || math.Abs(peak-0.3) > 1e-9 || math.Abs(off-0.15) > 1e-9 {
		t.Fatal(peak, ok, off, ok2)
	}
	if _, ok := p.RequestAt("opencode", "some-unknown", "", time.Now(), b); ok {
		t.Fatal("unknown model priced")
	}
}
