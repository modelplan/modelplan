package speed

import (
	"math"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/tokenacct"
)

// timedStub prices input at $1 per million, doubled at or after 12:00 UTC on the fixture day.
type timedStub struct{}

func (timedStub) Request(_, _, _ string, b tokenacct.Buckets) (float64, bool) {
	return float64(b.Input) / 1e6, true
}
func (timedStub) Aggregate(_, _ string, b tokenacct.Buckets) (float64, bool, bool) {
	return float64(b.Input) / 1e6, true, false
}
func (timedStub) TimeSensitive(_, model string) bool { return model == "m" }
func (s timedStub) RequestAt(_, _, _ string, at time.Time, b tokenacct.Buckets) (float64, bool) {
	usd, _ := s.Request("", "", "", b)
	if at.Hour() >= 12 {
		usd *= 2
	}
	return usd, true
}

// A row from before slots were kept, or with usage the slots do not hold, prices that rest by the day; the slots price at
// their own time; the hourly row of the same hours holds the slots again and is cut by them, so nothing is priced twice.
func TestCostsSlotsAndRestPriceOnceEach(t *testing.T) {
	utc(t)
	now := time.Date(2026, 12, 3, 14, 0, 0, 0, time.UTC)
	i := func(n int64) *int64 { return &n }
	noon := time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)
	row := PerfRow{Day: "2026-12-03", Source: "opencode", Model: "m", ObservedRequests: 3, TokenKinds: TokenKinds{InputTokens: i(3_000_000), CacheReadTokens: i(0), CacheWriteTokens: i(0)},
		Slots: []CostSlot{{At: noon.Unix(), Input: 1_000_000}}}
	hour := Hourly{Hour: localHour(noon.Add(time.Minute)), Source: "opencode", Model: "m", ObservedRequests: 2, TokenKinds: TokenKinds{InputTokens: i(1_500_000), CacheReadTokens: i(0), CacheWriteTokens: i(0)}}
	v := PerfView{OK: true, Now: now, Ledger: PerfLedger{SchemaVersion: 1, Since: now.AddDate(0, 0, -5), Rows: []PerfRow{row}, Hourly: []Hourly{hour}}}
	var usd float64
	var priced, unpriced int64
	for _, r := range v.Costs(timedStub{}) {
		if r.HourOnly {
			// The slot's 1M at the noon price (2) and, of the hour's 1.5M, the 0.5M left at the plain rate.
			if math.Abs(r.USD-2.5) > 1e-9 || r.PricedTokens != 1_500_000 {
				t.Fatalf("hourly rest = %+v", r)
			}
			continue
		}
		usd += r.USD
		priced += r.PricedTokens
		unpriced += r.UnpricedTokens
	}
	// 1M at the noon (doubled) price = 2, the other 2M of the day by the day = 2.
	if math.Abs(usd-4) > 1e-9 || priced != 3_000_000 || unpriced != 0 {
		t.Fatalf("usd %v priced %d unpriced %d", usd, priced, unpriced)
	}
}
