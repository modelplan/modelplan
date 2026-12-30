package digest

import (
	"encoding/json"
	"math"
	"reflect"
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

func earlierScore(effort any) map[string]any {
	return map[string]any{"version": "example-v1", "asOf": "2026-10-15", "ability": 42, "effort": effort}
}

func parseEarlier(t *testing.T, scores any) *Digest {
	t.Helper()
	d, err := v16Parse(t, func(d map[string]any) {
		v17(d)
		if scores != nil {
			d["earlierScores"] = scores
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	return d
}

// publishedEarlier is the public feed's map, nil when the feed carries none.
func publishedEarlier(t *testing.T, d *Digest) map[string]EarlierScore {
	t.Helper()
	raw := d.Publication().EarlierScores
	if raw == nil {
		return nil
	}
	var scores map[string]EarlierScore
	if err := json.Unmarshal(raw, &scores); err != nil {
		t.Fatal(err)
	}
	return scores
}

func TestEarlierScoreIsReadWithAndWithoutItsEffort(t *testing.T) {
	absent := parseEarlier(t, nil)
	if absent.Model(v16Pending).EarlierScore != nil || absent.Publication().EarlierScores != nil || len(absent.Dropped) != 0 {
		t.Fatalf("a publication without the key gained a score: dropped %v", absent.Dropped)
	}
	medium := "medium"
	for _, effort := range []*string{&medium, nil} {
		want := EarlierScore{Version: "example-v1", AsOf: "2026-10-15", Ability: 42, Effort: effort}
		d := parseEarlier(t, map[string]any{v16Pending: earlierScore(effort)})
		if s := d.Model(v16Pending).EarlierScore; s == nil || !reflect.DeepEqual(*s, want) || len(d.Dropped) != 0 {
			t.Fatalf("earlier score = %+v, dropped %v", s, d.Dropped)
		}
		if got := publishedEarlier(t, d); len(got) != 1 || !reflect.DeepEqual(got[v16Pending], want) {
			t.Fatalf("published = %+v", got)
		}
	}
}

// Ranks, stars, defaults, comparisons and advice all read the parsed digest. With the record taken out of
// it again, it is the digest of a publication that never had one.
func TestEarlierScoreChangesNothingElseInTheDigest(t *testing.T) {
	score := earlierScore("medium")
	score["ability"] = 999
	absent := parseEarlier(t, nil)
	d := parseEarlier(t, map[string]any{v16Pending: score, "astra": score})
	if m := d.Model(v16Pending); m.Rec() != nil || m.Recommended != "" || m.Default || len(m.Efforts) != 0 {
		t.Fatalf("pending model gained a current verdict: %+v", m)
	}
	for _, id := range []string{v16Pending, "astra"} {
		d.Model(id).EarlierScore = nil
	}
	d.publication.EarlierScores = nil
	if !reflect.DeepEqual(d, absent) {
		t.Fatal("the earlier score changed something besides itself")
	}
}

func TestMalformedEarlierScoreIsDroppedAlone(t *testing.T) {
	without := func(key string) map[string]any {
		s := earlierScore("medium")
		delete(s, key)
		return s
	}
	with := func(key string, value any) map[string]any {
		s := earlierScore("medium")
		s[key] = value
		return s
	}
	for name, bad := range map[string]any{
		"wrong day": with("asOf", "2026-02-30"), "not a day": with("asOf", "2026-10-15T00:00:00Z"),
		"extra field": with("cost", 1), "no version": without("version"), "no day": without("asOf"),
		"no ability": without("ability"), "no effort key": without("effort"), "empty version": with("version", ""),
		"null ability": with("ability", nil), "text ability": with("ability", "42"), "empty effort": with("effort", ""),
		"number effort": with("effort", 3), "null day": with("asOf", nil), "not an object": 42, "null": nil,
		"former shape": map[string]any{"benchmarkVersion": "example-v1", "asOf": "2026-10-15", "recommended": "medium",
			"efforts": []any{}},
	} {
		d := parseEarlier(t, map[string]any{v16Pending: earlierScore(nil), "astra": earlierScore("high"), "opus": bad})
		if !reflect.DeepEqual(d.Dropped, []string{"earlierScores[opus]"}) || d.Model("opus").EarlierScore != nil ||
			d.Model("astra").EarlierScore == nil || d.Model(v16Pending).EarlierScore == nil {
			t.Fatalf("%s: dropped %v", name, d.Dropped)
		}
		if got := publishedEarlier(t, d); len(got) != 2 || got["astra"].Ability != 42 || got[v16Pending].Ability != 42 {
			t.Fatalf("%s: published %+v", name, got)
		}
	}
	d := parseEarlier(t, map[string]any{"unknown": earlierScore("medium")})
	if !reflect.DeepEqual(d.Dropped, []string{"earlierScores[unknown]"}) || d.Publication().EarlierScores != nil {
		t.Fatalf("unknown model: dropped %v, published %s", d.Dropped, d.Publication().EarlierScores)
	}
	d = parseEarlier(t, []any{})
	if !reflect.DeepEqual(d.Dropped, []string{"earlierScores"}) || d.Publication().EarlierScores != nil {
		t.Fatalf("not a map: dropped %v", d.Dropped)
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

// The line fields are optional: a value of the wrong shape stays unknown for that model, never guessed.
func TestLineageIsReadWhenPublishedAndLeftUnknownOtherwise(t *testing.T) {
	d, err := v16Parse(t, func(d map[string]any) {
		v17(d)
		for _, m := range d["models"].([]any) {
			m := m.(map[string]any)
			switch m["id"] {
			case "astra":
				m["lineageId"], m["lineageStatus"], m["defaultSelected"] = "example:line", "older", false
			case v16Pending:
				m["lineageId"], m["lineageStatus"], m["defaultSelected"] = 7, "newest", "yes"
			}
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	if m := d.Model("astra"); m.LineageID != "example:line" || m.LineageStatus != "older" || m.DefaultSelected == nil || *m.DefaultSelected {
		t.Fatalf("published line = %q %q %v", m.LineageID, m.LineageStatus, m.DefaultSelected)
	}
	if m := d.Model(v16Pending); m.LineageID != "" || m.LineageStatus != "" || m.DefaultSelected != nil {
		t.Fatalf("a wrong-shaped line was read: %q %q %v", m.LineageID, m.LineageStatus, m.DefaultSelected)
	}
}
