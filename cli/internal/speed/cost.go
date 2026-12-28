// SPDX-License-Identifier: MIT
package speed

import (
	"sort"
	"time"

	"github.com/modelplan/modelplan/cli/internal/tokenacct"
)

// Response is one counted response on a response-accounting row (accounting.go).
type Response struct {
	At   time.Time
	Tier string
	tokenacct.Buckets
}

// Pricer prices one source's use of one model (WP-06, D291). Request prices a single
// response; Aggregate prices a sum of responses whose individual input sizes are unknown.
// ok false means unpriced: the tokens count, the estimate does not.
type Pricer interface {
	Request(source, model, tier string, b tokenacct.Buckets) (usd float64, ok bool)
	Aggregate(source, model string, b tokenacct.Buckets) (usd float64, ok, approximate bool)
}

// CostRow is ≈cost for one source and model in one local hour, or one local day when the
// tool's records carry only day totals (Hour ""). Tokens are the five-bucket total.
type CostRow struct {
	Day            string
	Hour           string // local top of the hour, RFC 3339; "" when only the day is known
	Source         string
	Model          string
	Origin         string // "" live | import
	USD            float64
	PricedTokens   int64
	UnpricedTokens int64
	// Approximate: some priced tokens came from day totals of a model that has a
	// long-context price, so the long-context rate could not be applied per request.
	Approximate bool
	// HourOnly: an hour of a tool priced by day totals, from the ledger's hourly rows of the last
	// 48 hours. Its use is already in that day's row, so it feeds hours only.
	HourOnly bool
}

// TimedPricer is a Pricer whose price depends on when the request was made (DeepSeek's peak and
// off-peak hours, D543). A Pricer without it prices every request alike.
type TimedPricer interface {
	RequestAt(source, model, tier string, at time.Time, b tokenacct.Buckets) (usd float64, ok bool)
	// TimeSensitive: the price of this source's use of the model depends on the request's time. Only such use is priced
	// from a row's time slots (CostSlot); the rest is priced by the day, so a long-context rate is never chosen from a
	// slot's sum of requests.
	TimeSensitive(source, model string) bool
}

// ProviderPricer prices a bucket whose requests all name the same verified endpoint.
type ProviderPricer interface {
	AggregateForProvider(source, model, provider string, b tokenacct.Buckets) (usd float64, ok, approximate bool)
}

func requestAt(p Pricer, source, model, tier string, at time.Time, b tokenacct.Buckets) (float64, bool) {
	if t, ok := p.(TimedPricer); ok {
		return t.RequestAt(source, model, tier, at, b)
	}
	return p.Request(source, model, tier, b)
}

func priceCostSlot(p Pricer, source, model, provider string, at time.Time, b tokenacct.Buckets) (float64, bool, bool) {
	if endpoint, ok := p.(ProviderPricer); ok && provider != "" {
		return endpoint.AggregateForProvider(source, model, provider, b)
	}
	usd, ok := requestAt(p, source, model, "", at, b)
	return usd, ok, false
}

// bindingRemainderCost prices slot evidence that can still be attributed after
// removing retained sessions. Any overlap with an unknown slot stays unpriced.
func bindingRemainderCost(p Pricer, row, retained PerfRow, endpoints map[string]tokenacct.Buckets) Cost {
	var cost Cost
	rest, known := rowBuckets(&row)
	_, providerPricing := p.(ProviderPricer)
	providerPricing = providerPricing && row.Source == "zcode"
	timed, timedPricing := p.(TimedPricer)
	timedPricing = timedPricing && timed.TimeSensitive(row.Source, row.Model)
	if len(row.Slots) > 0 && (providerPricing || timedPricing) {
		used, usedKnown := rowBuckets(&retained)
		groups := map[CostSlot]tokenacct.Buckets{}
		var groupOrder []CostSlot
		for _, slot := range row.Slots {
			key := CostSlot{At: slot.At, Provider: slot.Provider}
			if providerPricing && !timedPricing {
				key.At = 0
			}
			b, seen := groups[key]
			if !seen {
				groupOrder = append(groupOrder, key)
			}
			b.Add(slot.buckets())
			groups[key] = b
		}
		if providerPricing && !timedPricing {
			var proved tokenacct.Buckets
			for _, b := range endpoints {
				proved.Add(b)
			}
			used = subtractBindingBuckets(used, proved)
		}
		timedEvidence := map[CostSlot]tokenacct.Buckets{}
		if timedPricing {
			for _, slot := range retained.Slots {
				key := CostSlot{At: slot.At, Provider: slot.Provider}
				b := timedEvidence[key]
				b.Add(slot.buckets())
				timedEvidence[key] = b
			}
			used = subtractBindingBuckets(used, slotsSum(retained.Slots))
		}
		if usedKnown || retained.ObservedRequests == 0 {
			var pricedSlots tokenacct.Buckets
			for _, key := range groupOrder {
				b := groups[key]
				// A retained token with no slot evidence could have come from any
				// group. Price only the part that must remain in this group.
				b = subtractBindingBuckets(b, used)
				b = subtractBindingBuckets(b, timedEvidence[key])
				if providerPricing && !timedPricing {
					b = subtractBindingBuckets(b, endpoints[key.Provider])
				}
				if b.Sum() == 0 {
					continue
				}
				usd, ok, approximate := priceCostSlot(p, row.Source, row.Model, key.Provider, slotTime(key), b)
				cost.add(usd, b.Sum(), ok)
				cost.approximate = cost.approximate || approximate
				pricedSlots.Add(b)
			}
			if known {
				if _, covers := without(rest, pricedSlots); !covers {
					return Cost{unpricedTokens: rest.Sum()}
				}
			}
			rest, known, _ = leaveSlots(rest, known, nil, pricedSlots)
		}
		if retained.ObservedRequests > 0 && timedPricing {
			// The residual tokens may belong to slots with different prices.
			known = false
		}
	}
	if known && rest.Sum() > 0 {
		usd, ok, approximate := p.Aggregate(row.Source, row.Model, rest)
		cost.add(usd, rest.Sum(), ok)
		cost.approximate = cost.approximate || approximate
	} else {
		cost.add(0, rest.Sum(), false)
	}
	return cost
}

func subtractBindingBuckets(all, used tokenacct.Buckets) tokenacct.Buckets {
	return tokenacct.Buckets{
		Input: max(0, all.Input-used.Input), CacheRead: max(0, all.CacheRead-used.CacheRead),
		CacheWrite: max(0, all.CacheWrite-used.CacheWrite), Output: max(0, all.Output+all.Reasoning-used.Output-used.Reasoning),
	}
}

// Costs prices the usage view over the last 30 local days. Response-accounting rows are
// priced per response; other rows by their day totals. Usage without a price stays in
// UnpricedTokens. Nothing is stored.
func (v PerfView) Costs(p Pricer) []CostRow {
	if !v.OK || p == nil {
		return []CostRow{}
	}
	v = v.accounted()
	from, today := windowFrom(v.Now, 30), day(v.Now)
	type key struct {
		day, hour, source, model, origin string
		hourOnly                         bool
	}
	sums := map[key]*CostRow{}
	add := func(k key, usd float64, tokens int64, priced, approximate bool) {
		if tokens <= 0 {
			return
		}
		r := sums[k]
		if r == nil {
			r = &CostRow{Day: k.day, Hour: k.hour, Source: k.source, Model: k.model, Origin: k.origin, HourOnly: k.hourOnly}
			sums[k] = r
		}
		if priced {
			r.USD += usd
			r.PricedTokens = sat(r.PricedTokens, tokens)
			r.Approximate = r.Approximate || approximate
		} else {
			r.UnpricedTokens = sat(r.UnpricedTokens, tokens)
		}
	}
	addAggregate := func(k key, b tokenacct.Buckets, reported *int64, known bool) {
		classified := b.Sum()
		total := classified
		if reported != nil {
			total = max(total, *reported)
		}
		if !known {
			add(k, 0, total, false, false)
			return
		}
		usd, ok, approximate := p.Aggregate(k.source, k.model, b)
		add(k, usd, classified, ok, approximate)
		add(k, 0, total-classified, false, false)
	}
	type slotHour struct{ source, model, hour string }
	type slotPrice struct {
		usd                 float64
		tokens              int64
		priced, approximate bool
	}
	type hourSlots struct {
		explicit, legacy tokenacct.Buckets
		legacyPrices     []slotPrice
	}
	slotHours := map[slotHour]*hourSlots{}
	savedHours := map[[2]string][]Hourly{}
	for _, h := range v.Ledger.Hourly {
		k := [2]string{h.Source, h.Model}
		savedHours[k] = append(savedHours[k], h)
	}
	hourCutoff := v.Now.Add(-costHours)
	perResponse := map[string]bool{} // sources whose hours come from their responses
	_, endpointPricing := p.(ProviderPricer)
	timedPricer, timedPricing := p.(TimedPricer)
	for _, r := range v.Ledger.UsageRows {
		perResponse[r.Source] = true
	}
	for i := range v.Ledger.Rows {
		r := &v.Ledger.Rows[i]
		if r.Day < from || r.Day > today {
			continue
		}
		if len(r.Responses) != 0 {
			for _, q := range r.Responses {
				if q.At.After(v.Now) {
					continue
				}
				usd, ok := requestAt(p, r.Source, r.Model, q.Tier, q.At, q.Buckets)
				add(key{r.Day, localHour(q.At), r.Source, r.Model, r.Origin, false}, usd, q.Buckets.Sum(), ok, false)
			}
			continue
		}
		b, known := rowBuckets(r)
		if len(r.Slots) != 0 && (endpointPricing && r.Source == "zcode" || timedPricing && timedPricer.TimeSensitive(r.Source, r.Model)) {
			// Apply endpoint prices or time rules only to usage whose slots retained that evidence.
			sum := slotsSum(r.Slots)
			for _, s := range r.Slots {
				at, sb := slotTime(s), s.buckets()
				usd, ok, approximate := priceCostSlot(p, r.Source, r.Model, s.Provider, at, sb)
				add(key{r.Day, "", r.Source, r.Model, r.Origin, false}, usd, sb.Sum(), ok, approximate)
				if r.Origin == OriginImport {
					continue
				}
				hour := s.Hour
				if hour == "" {
					if perResponse[r.Source] || !at.Add(slotSeconds*time.Second).After(hourCutoff) {
						continue
					}
					hour = legacySlotHour(at, savedHours[[2]string{r.Source, r.Model}])
				}
				hs, err := time.Parse(time.RFC3339, hour)
				if err != nil || !hs.After(hourCutoff) || hs.After(v.Now) {
					continue
				}
				h := slotHour{r.Source, r.Model, hour}
				x := slotHours[h]
				if x == nil {
					x = &hourSlots{}
					slotHours[h] = x
				}
				buckets := &x.explicit
				if s.Hour == "" {
					buckets = &x.legacy
					x.legacyPrices = append(x.legacyPrices, slotPrice{usd, sb.Sum(), ok, approximate})
				} else {
					add(key{day(hs), hour, r.Source, r.Model, "", true}, usd, sb.Sum(), ok, approximate)
				}
				buckets.Add(sb)
			}
			b, known, reported := leaveSlots(b, known, r.TotalTokens, sum)
			addAggregate(key{r.Day, "", r.Source, r.Model, r.Origin, false}, b, reported, known)
			continue
		}
		addAggregate(key{r.Day, "", r.Source, r.Model, r.Origin, false}, b, r.TotalTokens, known)
	}
	for _, h := range v.costHourly() {
		at, err := time.Parse(time.RFC3339, h.Hour)
		if err != nil || perResponse[h.Source] || h.Model == "" {
			continue
		}
		row := PerfRow{TokenKinds: h.TokenKinds, ObservedOutputTokens: h.ObservedOutputTokens}
		b, known := rowBuckets(&row)
		reported := h.TotalTokens
		k := key{day(at), h.Hour, h.Source, h.Model, "", true}
		hk := slotHour{h.Source, h.Model, h.Hour}
		if slots := slotHours[hk]; slots != nil {
			if slots.explicit.Sum() > 0 {
				b, known, reported = leaveSlots(b, known, reported, slots.explicit)
			}
			// Replace part of the aggregate only if the saved hour can give up every
			// legacy token after accounting for slots that recorded their hour.
			if _, covered := without(b, slots.legacy); known && covered && len(slots.legacyPrices) != 0 {
				for _, p := range slots.legacyPrices {
					add(k, p.usd, p.tokens, p.priced, p.approximate)
				}
				b, known, reported = leaveSlots(b, known, reported, slots.legacy)
				slots.legacy, slots.legacyPrices = tokenacct.Buckets{}, nil
			}
		}
		addAggregate(k, b, reported, known)
	}
	out := make([]CostRow, 0, len(sums))
	for _, r := range sums {
		out = append(out, *r)
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.Day != b.Day {
			return a.Day < b.Day
		}
		if a.Hour != b.Hour {
			return a.Hour < b.Hour
		}
		if a.Source != b.Source {
			return a.Source < b.Source
		}
		if a.Model != b.Model {
			return a.Model < b.Model
		}
		if a.Origin != b.Origin {
			return a.Origin < b.Origin
		}
		return !a.HourOnly && b.HourOnly
	})
	return out
}

// rowBuckets are a timing row's token kinds as accounting buckets. Output there includes
// reasoning; both are billed as output, so the split does not change a price. known is false
// when the row lacks a kind, so a price would have to guess its share; the known kinds are
// still filled so the tokens count.
func rowBuckets(r *PerfRow) (tokenacct.Buckets, bool) {
	b := tokenacct.Buckets{Output: max(0, r.ObservedOutputTokens)}
	known := true
	for _, k := range []struct {
		n  *int64
		to *int64
	}{{r.InputTokens, &b.Input}, {r.CacheReadTokens, &b.CacheRead}, {r.CacheWriteTokens, &b.CacheWrite}} {
		if k.n == nil {
			known = false
		} else {
			*k.to = max(0, *k.n)
		}
	}
	if !known {
		return b, false
	}
	if r.ReasoningTokens != nil && *r.ReasoningTokens > 0 && *r.ReasoningTokens <= b.Output {
		b.Output, b.Reasoning = b.Output-*r.ReasoningTokens, *r.ReasoningTokens
	}
	b.Total = b.Sum()
	return b, true
}

func sat(a, b int64) int64 {
	if b > 0 && a > 1<<63-1-b {
		return 1<<63 - 1
	}
	return a + b
}

// claudeTier reads Claude Code's message.usage.speed (ccusage claude/src/lib.rs).
// storedTier is the tier as an accounting record keeps it: standard is written out, so a record
// without a tier can only be one written before tiers were recorded.
func storedTier(t string) string {
	if t == "" {
		return "standard"
	}
	return t
}

// responseTier is a stored tier as the pricer takes it ("" standard). A record without one is
// unknown: its tokens count, but no price applies, since a fast response must never be priced
// at the standard rate.
func responseTier(t string) string {
	switch t {
	case "standard":
		return ""
	case "":
		return "unknown"
	}
	return t
}

func claudeTier(speed string) string {
	switch speed {
	case "", "standard":
		return ""
	case "fast":
		return "fast"
	}
	return "unknown"
}

// CodexFast recognises both spellings of Fast in recorded service tiers.
func CodexFast(tier string) bool {
	return tier == "fast" || tier == "priority"
}

// An unrecognised tier is unknown, never assumed standard.
func codexTier(v string) string {
	switch {
	case v == "default" || v == "standard":
		return ""
	case CodexFast(v):
		return "fast"
	case v == "ultrafast" || v == "flex":
		return v
	}
	return "unknown"
}

// leaveSlots is what a row (or hour) holds beyond the slots already priced: the buckets, whether they are known, and the
// recorded total. Tokens whose kinds are not known are all unpriced, but the slots' own are not counted twice.
func leaveSlots(b tokenacct.Buckets, known bool, reported *int64, sum tokenacct.Buckets) (tokenacct.Buckets, bool, *int64) {
	if reported != nil {
		x := max(*reported-sum.Sum(), 0)
		reported = &x
	}
	if !known {
		// Only the unpriced total matters: the known kinds less the slots, or the recorded total less them.
		rest := tokenacct.Buckets{Output: max(b.Sum()-sum.Sum(), 0)}
		return rest, false, reported
	}
	rest, ok := without(b, sum)
	if !ok {
		return tokenacct.Buckets{}, true, nil // the row holds less than its slots: they are all it has
	}
	return rest, true, reported
}
