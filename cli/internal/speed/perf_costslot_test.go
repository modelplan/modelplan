package speed

import (
	"encoding/json"
	"math"
	"os"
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

type bindingEndpointPricer struct{ timedStub }

func (bindingEndpointPricer) TimeSensitive(_, _ string) bool { return false }

func (bindingEndpointPricer) Aggregate(_, _ string, _ tokenacct.Buckets) (float64, bool, bool) {
	return 0, false, false
}

func (bindingEndpointPricer) AggregateForProvider(_, _, provider string, b tokenacct.Buckets) (float64, bool, bool) {
	if provider == "zai" {
		return float64(b.Input) / 1e6, true, false
	}
	return 3 * float64(b.Input) / 1e6, true, false
}

func TestUsageBindingRemainderRetainsSlotPrices(t *testing.T) {
	utc(t)
	now := time.Date(2026, 12, 3, 14, 0, 0, 0, time.UTC)
	slotTime := now.Add(-time.Hour).Unix()
	for _, tc := range []struct {
		source string
		pricer Pricer
		slots  []CostSlot
		kept   []sessionEndpointBucket
		usd    float64
	}{
		{"zcode", bindingEndpointPricer{},
			[]CostSlot{{At: slotTime, Provider: "zai", Input: 1_000_000}, {At: slotTime, Provider: "zhipuai", Input: 2_000_000}},
			[]sessionEndpointBucket{{Provider: "zai", Buckets: tokenacct.Buckets{Input: 1_000_000}}}, 6},
		{"opencode", timedStub{}, []CostSlot{{At: slotTime, Input: 3_000_000}}, nil, 4},
	} {
		t.Run(tc.source, func(t *testing.T) {
			kinds := func(input int64) TokenKinds {
				return TokenKinds{InputTokens: i64(input), CacheReadTokens: i64(0), CacheWriteTokens: i64(0)}
			}
			sessionKinds := kinds(1_000_000)
			view := PerfView{Now: now, OK: true, Ledger: PerfLedger{
				Rows: []PerfRow{{Day: day(now), Source: tc.source, Model: "m", ObservedRequests: 2,
					TokenKinds: kinds(3_000_000), Slots: tc.slots}},
				Sessions: []PerfSession{{Source: tc.source, SubscriptionRef: "account",
					Days: []SessionDay{{Day: day(now), Model: "m", ObservedRequests: 1, Kinds: &sessionKinds, EndpointBuckets: tc.kept}}}},
			}}
			bindings := view.Usage(tc.pricer).Today.Bindings
			if len(bindings) != 2 || bindings[0].SubscriptionRef != "" {
				t.Fatalf("expected a distinct unbound remainder: %+v", bindings)
			}
			cost := bindings[0].Cost
			if cost.USD == nil || *cost.USD != tc.usd || cost.PricedTokens() != 2_000_000 {
				t.Fatalf("remainder pricing = %+v, want %g USD for 2000000 tokens", cost, tc.usd)
			}
		})
	}
}

type opusStub struct{ timedStub }

func (opusStub) TimeSensitive(_, model string) bool { return model == "opus" }

// MP-06. Invariant: a request is charged to one hour of the hourly view. In a zone whose offset is not whole hours a UTC
// half-hour slot can end in a different local hour than the request did, so the slot carries the local hour of its requests.
func TestHourlyCostChargesARequestToOneHourInAFractionalOffsetZone(t *testing.T) {
	old := time.Local
	time.Local = time.FixedZone("NPT", 5*3600+45*60)
	t.Cleanup(func() { time.Local = old })
	claudeHistory(t, true)
	f := newLinkFixture(t)
	// Ends 09:20 UTC = 15:05 local; its UTC slot starts 09:00 UTC = 14:45 local, an hour earlier.
	f.msg("m1", "deepseek", `[]`, t0.Add(20*time.Minute-2*time.Second), 10)
	f.observe(t, 40*time.Minute)
	v := view(t, f.cache, t0.Add(40*time.Minute))
	var tokens int64
	hours := map[string]bool{}
	for _, r := range v.Costs(opusStub{}) {
		if r.HourOnly {
			tokens += r.PricedTokens + r.UnpricedTokens
			hours[r.Hour] = true
		}
	}
	if tokens != 1010 || len(hours) != 1 {
		t.Fatalf("hourly tokens %d over hours %v, want 1010 in one hour", tokens, hours)
	}
}

// A request counted before slots kept their hour still leaves its slot, and a slot without an hour or from another zone
// still counts as covered when a day is rebuilt from the database.
func TestSlotSavedWithoutAnHourIsStillMatched(t *testing.T) {
	utc(t)
	one := func(n int64) *int64 { return &n }
	q := request{TokenKinds: TokenKinds{InputTokens: one(100), CacheReadTokens: one(0), CacheWriteTokens: one(0)}, out: 10, end: t0.Add(time.Minute), slot: true}
	var r PerfRow
	r.addSlot(q)
	now := append([]CostSlot(nil), r.Slots...)
	r.Slots[0].Hour = ""
	saved := append([]CostSlot(nil), r.Slots...)
	if r.subSlot(q); len(r.Slots) != 0 {
		t.Fatalf("the request's slot stays after it was taken out: %+v", r.Slots)
	}
	elsewhere := append([]CostSlot(nil), now...)
	elsewhere[0].Hour = "2026-01-01T00:00:00+09:00"
	for name, old := range map[string][]CostSlot{"no hour": saved, "another zone": elsewhere, "split over two hours": {{At: now[0].At, Input: 40, Output: 4}, {At: now[0].At, Hour: now[0].Hour, Input: 60, Output: 6}}} {
		if !zcodeSlotsCover(now, old) {
			t.Errorf("%s: a rebuilt day that holds the same tokens is refused", name)
		}
	}
	if zcodeSlotsCover(now, []CostSlot{{At: now[0].At, Input: 40}, {At: now[0].At, Hour: now[0].Hour, Input: 61}}) {
		t.Error("a rebuilt day that holds fewer tokens is accepted")
	}
}

// D543: the shared fixture checks the engine's hourly prices and the cockpit's chart order independently.
func TestLegacyCostSlotsUseSavedHours(t *testing.T) {
	raw, err := os.ReadFile("../../../testdata/cost-fixture/independent-cost.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		LegacySlotHours struct {
			Cases []struct {
				Name, Zone, ReadZone string
				Slots                []struct {
					At    time.Time
					Input int64
				}
				Hours []struct {
					RequestAt   time.Time
					Hour        string
					Input       int64
					ExpectedUSD float64
				}
				DailyUSD float64
			}
		}
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	for _, tc := range fixture.LegacySlotHours.Cases {
		t.Run(tc.Name, func(t *testing.T) {
			setZone := func(name string) {
				t.Helper()
				loc, err := time.LoadLocation(name)
				if err != nil {
					t.Fatal(err)
				}
				time.Local = loc
			}
			old := time.Local
			t.Cleanup(func() { time.Local = old })
			setZone(tc.Zone)
			i := func(n int64) *int64 { return &n }
			kinds := func(input int64) TokenKinds {
				return TokenKinds{InputTokens: i(input), CacheReadTokens: i(0), CacheWriteTokens: i(0)}
			}
			row := PerfRow{Day: day(tc.Hours[0].RequestAt), Source: "opencode", Model: "m"}
			var ledger PerfLedger
			var input int64
			for _, h := range tc.Hours {
				q := request{end: h.RequestAt, TokenKinds: kinds(h.Input)}
				q.cfg.model = row.Model
				ledger.addHourly(row.Source, q, h.RequestAt)
				if got := ledger.Hourly[len(ledger.Hourly)-1].Hour; got != h.Hour {
					t.Fatalf("saved hour = %q, want %q", got, h.Hour)
				}
				input += h.Input
			}
			row.TokenKinds = kinds(input)
			for _, slot := range tc.Slots {
				row.Slots = append(row.Slots, CostSlot{At: slot.At.Unix(), Input: slot.Input})
			}
			ledger.Rows = []PerfRow{row}
			if tc.ReadZone != "" {
				setZone(tc.ReadZone)
			}
			v := PerfView{OK: true, Now: tc.Hours[len(tc.Hours)-1].RequestAt.Add(time.Hour), Ledger: ledger}
			var dailyUSD float64
			hourly := map[string]CostRow{}
			for _, r := range v.Costs(timedStub{}) {
				if r.HourOnly {
					hourly[r.Hour] = r
				} else {
					dailyUSD += r.USD
				}
			}
			if len(hourly) != len(tc.Hours) {
				t.Errorf("hourly costs = %+v, want %d saved hours", hourly, len(tc.Hours))
			}
			for _, h := range tc.Hours {
				r := hourly[h.Hour]
				if math.Abs(r.USD-h.ExpectedUSD) > 1e-9 || r.PricedTokens != h.Input || r.UnpricedTokens != 0 {
					t.Errorf("hour %s: got %+v, want $%g for %d tokens", h.Hour, r, h.ExpectedUSD, h.Input)
				}
			}
			if math.Abs(dailyUSD-tc.DailyUSD) > 1e-9 {
				t.Errorf("daily cost $%g, want $%g", dailyUSD, tc.DailyUSD)
			}
		})
	}
}
