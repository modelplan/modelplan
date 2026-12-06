// SPDX-License-Identifier: MIT

package cost

import (
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/digest"
)

// DeepSeek bills peak and off-peak per token (D543). The publication carries the peak list price on the
// model (data.models[].price) and the off-peak discount as a multiplier window (data.multipliers[], rule
// deepseek-api-base, 0.5, UTC). A request inside a published off-peak window costs price x multiplier; a
// request outside every published window is priced at peak. The publication only lists windows a short
// time ahead, so an older request is priced at peak until the server publishes history windows.

// DeepSeekOffPeakRule is the multiplier rule that marks DeepSeek's off-peak hours.
const DeepSeekOffPeakRule = "deepseek-api-base"

// DeepSeekDeveloper is the publication's developer id for DeepSeek models.
const DeepSeekDeveloper = "deepseek"

// OffPeakMultiplier returns the published off-peak multiplier when at falls inside one of its windows.
func OffPeakMultiplier(windows []digest.MultiplierWindow, at time.Time) (float64, bool) {
	for _, w := range windows {
		if w.RuleID != DeepSeekOffPeakRule || w.Multiplier == nil || !(*w.Multiplier > 0) || strings.EqualFold(w.Status, "CANCELLED") {
			continue
		}
		from, err1 := time.Parse(time.RFC3339, w.StartsAt)
		to, err2 := time.Parse(time.RFC3339, w.EndsAt)
		if err1 != nil || err2 != nil || at.Before(from) || !at.Before(to) {
			continue
		}
		return *w.Multiplier, true
	}
	return 0, false
}

// deepseekFallback is used only while the publication carries no price for the model.
// Source: https://api-docs.deepseek.com/quick_start/pricing, read 2026-12-03, USD per 1M tokens at PEAK
// (cache hit / cache miss / output). TODO: remove once data.models[].price is published for DeepSeek.
var deepseekFallback = map[string][3]float64{
	"flash": {0.006, 0.3, 1.2},
	"pro":   {0.044, 1.32, 3.96},
}

// DeepSeekFallbackPrice names a DeepSeek model the way the vendor does (deepseek-flash, deepseek-v4-pro, the
// legacy deepseek-v4-flash, deepseek-v4.1-flash[-1017], deepseek-chat, deepseek-reasoner, with or without a
// "deepseek/" prefix) and returns its dated peak price; nil for anything else.
func DeepSeekFallbackPrice(model string) *digest.Price {
	m := strings.ToLower(strings.TrimSpace(model))
	m = strings.TrimPrefix(m, "deepseek/")
	var tier string
	switch {
	case m == "deepseek-chat", m == "deepseek-reasoner", m == "deepseek-flash", strings.HasPrefix(m, "deepseek-v4-flash"), strings.HasPrefix(m, "deepseek-v4.1-flash"):
		tier = "flash"
	case m == "deepseek-v4-pro", strings.HasPrefix(m, "deepseek-v4-pro-"):
		tier = "pro"
	default:
		return nil
	}
	p := deepseekFallback[tier]
	read, miss := p[0], p[1]
	return &digest.Price{Input: p[1], Output: p[2], CacheRead: &read, CacheWrite: &miss, Source: "official", AsOf: "2026-12-03"}
}

// WithDeepSeekCacheWrite: DeepSeek charges no separate cache-write rate; tokens written to the cache are
// ordinary cache-miss input, so a price without a write rate gets the input rate.
func WithDeepSeekCacheWrite(p *digest.Price) *digest.Price {
	if p == nil || p.CacheWrite != nil {
		return p
	}
	c := *p
	in := p.Input
	c.CacheWrite = &in
	return &c
}
