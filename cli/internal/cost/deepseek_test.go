// SPDX-License-Identifier: MIT

package cost

import (
	"math"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/tokenacct"
)

func TestOffPeakMultiplierUsesPublishedWindows(t *testing.T) {
	half := 0.5
	ws := []digest.MultiplierWindow{
		{RuleID: "deepseek-api-peak-early", Multiplier: &half, StartsAt: "2026-12-03T01:00:00Z", EndsAt: "2026-12-03T04:00:00Z"},
		{RuleID: DeepSeekOffPeakRule, Multiplier: &half, StartsAt: "2026-12-03T04:00:00Z", EndsAt: "2026-12-03T06:00:00Z"},
		{RuleID: DeepSeekOffPeakRule, Multiplier: &half, Status: "CANCELLED", StartsAt: "2026-12-03T10:00:00Z", EndsAt: "2026-12-04T00:00:00Z"},
	}
	at := func(s string) time.Time { v, _ := time.Parse(time.RFC3339, s); return v }
	if m, ok := OffPeakMultiplier(ws, at("2026-12-03T05:00:00Z")); !ok || m != 0.5 {
		t.Fatalf("inside: %v %v", m, ok)
	}
	for _, s := range []string{"2026-12-03T06:00:00Z", "2026-12-03T02:00:00Z", "2026-12-03T11:00:00Z", "2026-11-01T05:00:00Z"} {
		if _, ok := OffPeakMultiplier(ws, at(s)); ok {
			t.Fatal("outside or cancelled window counted", s)
		}
	}
}

func TestDeepSeekFallbackPriceAndNames(t *testing.T) {
	for _, n := range []string{"deepseek-flash", "deepseek-v4-flash", "deepseek/deepseek-v4.1-flash-1017", "deepseek-chat", "DeepSeek-Reasoner", "deepseek-v4-flash-vision-exp"} {
		p := DeepSeekFallbackPrice(n)
		if p == nil || p.CacheRead == nil || *p.CacheRead != 0.006 || p.Input != 0.3 || p.Output != 1.2 {
			t.Fatalf("%s: %+v", n, p)
		}
	}
	if p := DeepSeekFallbackPrice("deepseek-v4-pro-0813"); p == nil || p.Input != 1.32 || p.Output != 3.96 || *p.CacheRead != 0.044 {
		t.Fatalf("pro: %+v", p)
	}
	for _, n := range []string{"gpt-5", "deepseek-coder-v2", ""} {
		if DeepSeekFallbackPrice(n) != nil {
			t.Fatal("not a priced DeepSeek name:", n)
		}
	}
	// 1M cache hit + 1M miss + 1M output at peak = 0.006+0.3+1.2; cache writes bill as miss.
	p := DeepSeekFallbackPrice("deepseek-flash")
	usd, ok := Request(p, tokenacct.Buckets{Input: 1e6, CacheRead: 1e6, Output: 1e6}, 1)
	if !ok || math.Abs(usd-1.506) > 1e-9 {
		t.Fatal(usd, ok)
	}
	usd, ok = Request(p, tokenacct.Buckets{CacheWrite: 1e6}, 0.5)
	if !ok || math.Abs(usd-0.15) > 1e-9 {
		t.Fatal(usd, ok)
	}
	if q := WithDeepSeekCacheWrite(&digest.Price{Input: 2}); q.CacheWrite == nil || *q.CacheWrite != 2 {
		t.Fatal("write rate not defaulted")
	}
}
