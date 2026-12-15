// SPDX-License-Identifier: MIT
package speed

import (
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/tokenacct"
)

type f03Pricer struct{}

func (f03Pricer) Request(_, _, _ string, b tokenacct.Buckets) (float64, bool) {
	return float64(b.Sum()) / 1e6, true
}
func (f03Pricer) Aggregate(_, _ string, b tokenacct.Buckets) (float64, bool, bool) {
	return float64(b.Sum()) / 1e6, true, false
}

// b15-audit1212-f03. Invariant: a session or project is "priced" only if every token of its recorded
// total has a price; tokens the day total holds beyond the classified buckets, and days whose kinds
// are unknown, are unpriced, as the day rows' cost already treats them.
func TestF03ZCodeSessionWithUnclassifiedTokensIsNotFullyPriced(t *testing.T) {
	n := func(v int64) *int64 { return &v }
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name string
		days []SessionDay
		want string
	}{
		{"all classified", []SessionDay{{Day: "2026-12-10", Model: "glm-test", ObservedOutputTokens: 50, Kinds: &TokenKinds{TotalTokens: n(150), InputTokens: n(100), CacheReadTokens: n(0), CacheWriteTokens: n(0)}}}, CostPriced},
		{"recorded total beyond the classified kinds", []SessionDay{{Day: "2026-12-10", Model: "glm-test", ObservedOutputTokens: 50, Kinds: &TokenKinds{TotalTokens: n(500), InputTokens: n(100), CacheReadTokens: n(0), CacheWriteTokens: n(0)}}}, CostPartial},
		{"a day with unknown kinds and no output", []SessionDay{
			{Day: "2026-12-10", Model: "glm-test", ObservedOutputTokens: 50, Kinds: &TokenKinds{InputTokens: n(100), CacheReadTokens: n(0), CacheWriteTokens: n(0)}},
			{Day: "2026-12-10", Model: "glm-other", Kinds: &TokenKinds{TotalTokens: n(400)}},
		}, CostPartial},
	} {
		t.Run(tc.name, func(t *testing.T) {
			v := PerfView{Now: now}
			s := PerfSession{Key: "s", Source: "zcode", Days: tc.days}
			if got := v.sessionCost(s, "2026-12-01", f03Pricer{}); got.State != tc.want {
				t.Fatalf("state %q, want %q (%+v)", got.State, tc.want, got)
			}
		})
	}
}
