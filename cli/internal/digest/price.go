// SPDX-License-Identifier: MIT
package digest

// client-v1.6 (D291, WP-06): public API list prices. clientv16.go validates the fields and
// drops a malformed price before this runs; this file turns the screened JSON into typed
// prices for the cost code, and is the only place that names the price fields.
//
// A dropped or absent price is "no public API price": callers count the tokens and show
// no estimate. Nothing here guesses a price. A model whose longContext was dropped by the
// screen loses its whole price here, because pricing a long request at the short rate
// would be a guess.

import (
	"encoding/json"
	"math"
	"strings"
	"time"
)

const (
	// EvaluationPending marks a published model whose efforts are not scored yet (#800).
	EvaluationPending = "pending"
	// priceMinMinor is the first client projection that may carry prices.
	priceMinMinor = 6
)

// Price is one model's public API list price, USD per million tokens. A nil cache rate is
// unknown, never zero.
type Price struct {
	Input      float64
	Output     float64
	CacheRead  *float64
	CacheWrite *float64
	Source     string // litellm | modelsdev | official
	AsOf       string // YYYY-MM-DD
	// LongContext applies to a whole request whose input (uncached + cache read + cache
	// write) exceeds AboveInputTokens. Nil when the model has no long-context price.
	LongContext *LongContextPrice
}

type LongContextPrice struct {
	AboveInputTokens int64
	Input            float64
	Output           float64
	CacheRead        *float64
	CacheWrite       *float64
}

// Price returns the model's public API list price, or nil when none is published.
func (d *Digest) Price(modelID string) *Price {
	if d == nil {
		return nil
	}
	if m := d.Model(modelID); m != nil {
		return m.Price
	}
	return nil
}

// APIPriceMultiplier is the published API per-token price multiple for a speed tier on one
// model (for example Claude fast mode). Nil when the maker publishes none: a subscription
// ratio is never used in its place.
func (d *Digest) APIPriceMultiplier(modelID, harness, tier string) *float64 {
	if d == nil {
		return nil
	}
	for _, t := range d.SpeedTiers(modelID, harness) {
		if t.Tier == tier && t.APIPriceMultiplier != nil {
			v := *t.APIPriceMultiplier
			return &v
		}
	}
	return nil
}

// readPrices fills Model.Price, Model.Evaluation, SpeedTier.APIPriceMultiplier and
// Digest.PriceUnit from the client data. It never fails the publication.
func readPrices(d *Digest, data json.RawMessage) {
	var raw struct {
		ProjectionVersion string `json:"projectionVersion"`
		PriceUnit         any    `json:"priceUnit"`
		Models            []struct {
			ID               string                     `json:"id"`
			Price            json.RawMessage            `json:"price"`
			PricesByProvider map[string]json.RawMessage `json:"pricesByProvider"`
			Evaluation       json.RawMessage            `json:"evaluation"`
		} `json:"models"`
		SpeedTiers []struct {
			APIPriceMultiplier json.RawMessage `json:"apiPriceMultiplier"`
		} `json:"speedTiers"`
	}
	if json.Unmarshal(data, &raw) != nil {
		return
	}
	for i := range raw.Models {
		var evaluation string
		if i < len(d.Models) && d.Models[i].ID == raw.Models[i].ID && json.Unmarshal(raw.Models[i].Evaluation, &evaluation) == nil && evaluation == EvaluationPending {
			d.Models[i].Evaluation = EvaluationPending
		}
	}
	unit, _ := raw.PriceUnit.(string)
	if unit != PriceUnitUSDPer1M || projectionMinor(raw.ProjectionVersion) < priceMinMinor {
		return
	}
	d.PriceUnit = unit
	lcDropped := map[string]bool{}
	for _, f := range d.Dropped {
		if id, ok := strings.CutSuffix(strings.TrimPrefix(f, "models["), "].price.longContext"); ok && strings.HasPrefix(f, "models[") {
			lcDropped[id] = true
		}
	}
	for i := range raw.Models {
		if i < len(d.Models) && d.Models[i].ID == raw.Models[i].ID && len(raw.Models[i].Price) != 0 && !lcDropped[raw.Models[i].ID] {
			d.Models[i].Price = parsePrice(raw.Models[i].Price)
		}
		if i < len(d.Models) && d.Models[i].ID == raw.Models[i].ID && len(raw.Models[i].PricesByProvider) != 0 {
			prices := make(map[string]*Price, len(raw.Models[i].PricesByProvider))
			for provider, rawPrice := range raw.Models[i].PricesByProvider {
				if p := parsePrice(rawPrice); p != nil {
					prices[provider] = p
				}
			}
			d.Models[i].PricesByProvider = prices
		}
	}
	for i := range raw.SpeedTiers {
		if i < len(d.Speed) && len(raw.SpeedTiers[i].APIPriceMultiplier) != 0 {
			var v float64
			if json.Unmarshal(raw.SpeedTiers[i].APIPriceMultiplier, &v) == nil && positive(v) {
				d.Speed[i].APIPriceMultiplier = &v
			}
		}
	}
}

func positive(v float64) bool { return v > 0 && !math.IsInf(v, 0) && !math.IsNaN(v) }

// rate is an optional per-type price: absent is unknown (nil, ok); null or a negative,
// non-finite or non-numeric value is invalid.
func rate(fields map[string]json.RawMessage, key string) (*float64, bool) {
	b, present := fields[key]
	if !present {
		return nil, true
	}
	var v *float64
	if json.Unmarshal(b, &v) != nil || v == nil || *v < 0 || math.IsInf(*v, 0) || math.IsNaN(*v) {
		return nil, false
	}
	return v, true
}

func required(fields map[string]json.RawMessage, key string) (float64, bool) {
	v, ok := rate(fields, key)
	if !ok || v == nil || !positive(*v) {
		return 0, false
	}
	return *v, true
}

func parsePrice(b json.RawMessage) *Price {
	var fields map[string]json.RawMessage
	if json.Unmarshal(b, &fields) != nil || fields == nil {
		return nil
	}
	var p Price
	var ok, okRead, okWrite bool
	if p.Input, ok = required(fields, "input"); !ok {
		return nil
	}
	if p.Output, ok = required(fields, "output"); !ok {
		return nil
	}
	p.CacheRead, okRead = rate(fields, "cacheRead")
	p.CacheWrite, okWrite = rate(fields, "cacheWrite")
	if !okRead || !okWrite {
		return nil
	}
	if json.Unmarshal(fields["source"], &p.Source) != nil || p.Source == "" {
		return nil
	}
	if json.Unmarshal(fields["asOf"], &p.AsOf) != nil {
		return nil
	}
	if _, err := time.Parse("2006-01-02", p.AsOf); err != nil {
		return nil
	}
	if lc, present := fields["longContext"]; present {
		if p.LongContext = parseLongContext(lc); p.LongContext == nil {
			// Pricing a long request at the short rate would be a guess.
			return nil
		}
	}
	return &p
}

func parseLongContext(b json.RawMessage) *LongContextPrice {
	var fields map[string]json.RawMessage
	if json.Unmarshal(b, &fields) != nil || fields == nil {
		return nil
	}
	var p LongContextPrice
	var above float64
	if json.Unmarshal(fields["aboveInputTokens"], &above) != nil || above < 1 || above != math.Trunc(above) || above > math.MaxInt64/2 {
		return nil
	}
	p.AboveInputTokens = int64(above)
	var ok, okRead, okWrite bool
	if p.Input, ok = required(fields, "input"); !ok {
		return nil
	}
	if p.Output, ok = required(fields, "output"); !ok {
		return nil
	}
	p.CacheRead, okRead = rate(fields, "cacheRead")
	p.CacheWrite, okWrite = rate(fields, "cacheWrite")
	if !okRead || !okWrite {
		return nil
	}
	return &p
}
