package digest

import (
	"encoding/json"
	"math"
	"testing"
)

// client-v1.7 (modelplans #781, design A'): ability compares models on the ability index; a step within one model
// reads the published within-model chain. Built from the v1.6 example, whose ability is that chain.
func v17(d map[string]any) {
	d["projectionVersion"] = "client-v1.7"
	for _, m := range d["models"].([]any) {
		for _, e := range m.(map[string]any)["efforts"].([]any) {
			e := e.(map[string]any)
			e["abilityWithinModel"] = e["ability"]
			if e["abilityBasis"] == "abilityWithinModel" {
				e["abilityBasis"] = "abilityIndex"
			}
		}
	}
}

func effortOf(t *testing.T, d *Digest, model, effort string) *Effort {
	t.Helper()
	m := d.Model(model)
	if m == nil || m.Effort(effort) == nil {
		t.Fatalf("%s %s missing", model, effort)
	}
	return m.Effort(effort)
}

func near(t *testing.T, name string, got *float64, want float64) {
	t.Helper()
	if got == nil || math.Abs(*got-want) > 1e-9 {
		t.Fatalf("%s = %v, want %v", name, got, want)
	}
}

func TestFormerScoresStaySeparateFromCurrentEfforts(t *testing.T) {
	old, err := v16Parse(t, v17)
	if err != nil {
		t.Fatal(err)
	}
	if old.Model(v16Pending).FormerScore != nil || old.Publication().FormerScores != nil {
		t.Fatal("old publication gained a score")
	}
	next, err := v16Parse(t, func(d map[string]any) {
		v17(d)
		score := map[string]any{
			"benchmarkVersion": "example-v1", "asOf": "2026-10-15", "recommended": "medium",
			"efforts": []any{
				map[string]any{"effort": "medium", "ability": 42, "cost": 0.5, "time": 12},
				map[string]any{"effort": "high", "ability": 48, "cost": 1, "time": 18},
			},
		}
		d["formerScores"] = map[string]any{v16Pending: score, "astra": score}
	})
	if err != nil {
		t.Fatal(err)
	}
	m := next.Model(v16Pending)
	s := m.FormerScore
	if s == nil || s.BenchmarkVersion != "example-v1" || s.AsOf != "2026-10-15" || s.Recommended != "medium" ||
		len(s.Efforts) != 2 || s.Efforts[0] != (FormerEffort{Effort: "medium", Ability: 42, Cost: 0.5, Time: 12}) {
		t.Fatalf("former score = %+v", s)
	}
	if m.Rec() != nil || m.Recommended != "" || len(m.Efforts) != 0 || next.Model("astra").Recommended != old.Model("astra").Recommended {
		t.Fatal("history changed a current recommendation")
	}
	var published map[string]FormerScore
	if err := json.Unmarshal(next.Publication().FormerScores, &published); err != nil || len(published) != 2 || published[v16Pending].Recommended != "medium" {
		t.Fatalf("published scores = %v, err = %v", published, err)
	}
}

func TestMalformedFormerScoresDropOnlyTheAffectedEntries(t *testing.T) {
	d, err := v16Parse(t, func(d map[string]any) {
		score := map[string]any{
			"benchmarkVersion": "example-v1", "asOf": "2026-10-15", "recommended": "medium",
			"efforts": []any{map[string]any{"effort": "medium", "ability": 42, "cost": 0.5, "time": 12}},
		}
		d["formerScores"] = map[string]any{
			v16Pending: score, "unknown": score, "astra": map[string]any{"asOf": "2026-02-30"},
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(d.Dropped) != 2 || d.Model("astra").FormerScore != nil || d.Model(v16Pending).FormerScore == nil {
		t.Fatalf("dropped = %v", d.Dropped)
	}
	var published map[string]FormerScore
	if err := json.Unmarshal(d.Publication().FormerScores, &published); err != nil || len(published) != 1 || published[v16Pending].Recommended != "medium" {
		t.Fatalf("published scores = %v, err = %v", published, err)
	}
}

func TestGainReadsAbilityBeforeClientV17(t *testing.T) {
	d, err := v16Parse(t, func(d map[string]any) {
		// A chain field below v1.7 is not part of that projection: dropped, never read.
		e := exampleModel(d, "astra")["efforts"].([]any)[4].(map[string]any)
		e["abilityWithinModel"] = 0.0
	})
	if err != nil {
		t.Fatal(err)
	}
	xhigh, max := effortOf(t, d, "astra", "xhigh"), effortOf(t, d, "astra", "max")
	if xhigh.Chained || max.Chained || max.AbilityWithinModel != nil {
		t.Fatal("a v1.6 effort is chained")
	}
	near(t, "v1.6 gain", Gain(xhigh, max), *max.Ability-*xhigh.Ability)
}

func TestGainReadsTheChainFromClientV17(t *testing.T) {
	d, err := v16Parse(t, func(d map[string]any) {
		v17(d)
		efforts := exampleModel(d, "astra")["efforts"].([]any)
		// The cross-model index falls from XHigh to Max while the same-source chain still rises (+1.58).
		efforts[3].(map[string]any)["ability"], efforts[3].(map[string]any)["abilityWithinModel"] = 50.2, 46.0
		efforts[4].(map[string]any)["ability"], efforts[4].(map[string]any)["abilityWithinModel"] = 48.79, 47.58
		// No bridge reaches Low; a malformed chain value is dropped, never the publication.
		efforts[0].(map[string]any)["abilityWithinModel"] = nil
		efforts[1].(map[string]any)["abilityWithinModel"] = "67"
	})
	if err != nil {
		t.Fatal(err)
	}
	low, medium, xhigh, max := effortOf(t, d, "astra", "low"), effortOf(t, d, "astra", "medium"), effortOf(t, d, "astra", "xhigh"), effortOf(t, d, "astra", "max")
	if !max.Chained || *max.Ability > *xhigh.Ability {
		t.Fatal("fixture")
	}
	near(t, "v1.7 gain", Gain(xhigh, max), 1.58)
	if Gain(low, xhigh) != nil || Gain(xhigh, low) != nil {
		t.Fatal("a missing bridge has a gain")
	}
	if medium.AbilityWithinModel != nil || Gain(medium, max) != nil {
		t.Fatal("a malformed chain value was kept")
	}
	if Gain(nil, max) != nil {
		t.Fatal("nil effort")
	}
}
