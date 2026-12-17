package digest

import (
	"math"
	"testing"
)

// K1 fixture: the reverse sample of clientv17_test.go. On the chart XHigh (50.2) is above Max (48.79); on the
// same-source chain XHigh 46 -> Max 47.58 rises by 1.58 points, +3% as a whole percent, never -3%.
func k1Digest(t *testing.T, v7 bool, edit func(d map[string]any)) *Digest {
	t.Helper()
	d, err := v16Parse(t, func(d map[string]any) {
		if v7 {
			v17(d)
		}
		efforts := exampleModel(d, "astra")["efforts"].([]any)
		x, mx := efforts[3].(map[string]any), efforts[4].(map[string]any)
		if v7 {
			x["ability"], x["abilityWithinModel"] = 50.2, 46.0
			mx["ability"], mx["abilityWithinModel"] = 48.79, 47.58
		} else {
			x["ability"], mx["ability"] = 46.0, 47.58
		}
		x["cost"], mx["cost"] = 2.0, 5.0
		x["time"], mx["time"] = 120.0, 60.0
		if edit != nil {
			edit(d)
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func isNil(t *testing.T, name string, v *float64) {
	t.Helper()
	if v != nil {
		t.Fatalf("%s = %v, want nil", name, *v)
	}
}

func pct(t *testing.T, c EffortComparison, want int) {
	t.Helper()
	if c.AbilityPercent == nil || *c.AbilityPercent != want {
		t.Fatalf("percent = %v, want %d", c.AbilityPercent, want)
	}
}

func TestCompareEffortsReverseSampleUsesTheChainNotTheChart(t *testing.T) {
	d := k1Digest(t, true, nil)
	c := CompareEfforts(d.Model("astra"), "xhigh", "max")
	near(t, "baseline", c.AbilityBaseline, 46)
	near(t, "target", c.AbilityTarget, 47.58)
	near(t, "delta", c.AbilityDelta, 1.58)
	near(t, "relative", c.AbilityRelative, 1.58/46)
	pct(t, c, 3) // not -3: the chart's 50.2 -> 48.79 is never read
	near(t, "cost", c.CostRatio, 2.5)
	near(t, "cost current", c.CostCurrent, 2)
	near(t, "cost target", c.CostTarget, 5)
	near(t, "speed", c.SpeedRatio, 2)
	near(t, "time current", c.TimeCurrent, 120)
	near(t, "time target", c.TimeTarget, 60)
	// The bar and the number share one pair: the number is the difference of the pair the bar draws.
	near(t, "pair", ptr(*c.AbilityTarget-*c.AbilityBaseline), *c.AbilityDelta)
}

func ptr(v float64) *float64 { return &v }

func TestCompareEffortsReversedKeepsSignAndItsOwnBaseline(t *testing.T) {
	d := k1Digest(t, true, nil)
	c := CompareEfforts(d.Model("astra"), "max", "xhigh")
	near(t, "baseline", c.AbilityBaseline, 47.58)
	near(t, "target", c.AbilityTarget, 46)
	near(t, "delta", c.AbilityDelta, -1.58)
	near(t, "relative", c.AbilityRelative, -1.58/47.58)
	pct(t, c, -3)
	near(t, "cost", c.CostRatio, 0.4)
	near(t, "speed", c.SpeedRatio, 0.5)
}

func TestCompareEffortsSameEffortIsZeroNotMissing(t *testing.T) {
	d := k1Digest(t, true, nil)
	c := CompareEfforts(d.Model("astra"), "xhigh", "XHigh")
	near(t, "delta", c.AbilityDelta, 0)
	near(t, "relative", c.AbilityRelative, 0)
	pct(t, c, 0)
	near(t, "cost", c.CostRatio, 1)
	near(t, "speed", c.SpeedRatio, 1)
}

func TestCompareEffortsBeforeClientV17ReadsAbility(t *testing.T) {
	d := k1Digest(t, false, nil)
	c := CompareEfforts(d.Model("astra"), "xhigh", "max")
	near(t, "baseline", c.AbilityBaseline, 46)
	near(t, "target", c.AbilityTarget, 47.58)
	near(t, "delta", c.AbilityDelta, 1.58)
	pct(t, c, 3)
}

func TestCompareEffortsMissingBridgeEmptiesOnlyAbility(t *testing.T) {
	d := k1Digest(t, true, func(d map[string]any) {
		efforts := exampleModel(d, "astra")["efforts"].([]any)
		efforts[4].(map[string]any)["abilityWithinModel"] = nil
	})
	c := CompareEfforts(d.Model("astra"), "xhigh", "max")
	isNil(t, "baseline", c.AbilityBaseline)
	isNil(t, "target", c.AbilityTarget)
	isNil(t, "delta", c.AbilityDelta)
	isNil(t, "relative", c.AbilityRelative)
	if c.AbilityPercent != nil {
		t.Fatal("percent without a bridge")
	}
	near(t, "cost", c.CostRatio, 2.5)
	near(t, "speed", c.SpeedRatio, 2)
}

func TestCompareEffortsWrongModelOrEffortIsEmpty(t *testing.T) {
	d := k1Digest(t, true, func(d map[string]any) {
		for _, m := range d["models"].([]any) {
			if m := m.(map[string]any); m["id"] != "astra" && len(m["efforts"].([]any)) > 0 {
				m["efforts"].([]any)[0].(map[string]any)["effort"] = "only-elsewhere"
				m["efforts"].([]any)[0].(map[string]any)["label"] = "Only Elsewhere"
				return
			}
		}
	})
	astra := d.Model("astra")
	empty := EffortComparison{}
	for name, c := range map[string]EffortComparison{
		"nil model":      CompareEfforts(nil, "xhigh", "max"),
		"other model's":  CompareEfforts(astra, "xhigh", "only-elsewhere"),
		"unknown target": CompareEfforts(astra, "xhigh", "nope"),
		"unknown source": CompareEfforts(astra, "nope", "max"),
		"blank ids":      CompareEfforts(astra, "", ""),
	} {
		if c != empty {
			t.Fatalf("%s: %+v, want empty", name, c)
		}
	}
}

func TestCompareEffortsZeroDenominatorsGiveNoRatio(t *testing.T) {
	d := k1Digest(t, true, func(d map[string]any) {
		efforts := exampleModel(d, "astra")["efforts"].([]any)
		x := efforts[3].(map[string]any)
		x["abilityWithinModel"], x["cost"] = 0.0, 0.0
	})
	c := CompareEfforts(d.Model("astra"), "xhigh", "max")
	near(t, "delta", c.AbilityDelta, 47.58) // the step is still known
	isNil(t, "relative", c.AbilityRelative)
	if c.AbilityPercent != nil {
		t.Fatal("percent of a zero baseline")
	}
	isNil(t, "cost ratio", c.CostRatio)
	near(t, "cost target", c.CostTarget, 5)
	near(t, "speed", c.SpeedRatio, 2)
}

func TestCompareEffortsNonPositiveTimeGivesNoSpeed(t *testing.T) {
	for name, times := range map[string][2]float64{"zero current": {0, 60}, "zero target": {120, 0}, "negative": {-5, 60}, "negative target": {120, -1}} {
		d := k1Digest(t, true, func(d map[string]any) {
			efforts := exampleModel(d, "astra")["efforts"].([]any)
			efforts[3].(map[string]any)["time"], efforts[4].(map[string]any)["time"] = times[0], times[1]
		})
		c := CompareEfforts(d.Model("astra"), "xhigh", "max")
		if c.SpeedRatio != nil {
			t.Fatalf("%s: speed %v", name, *c.SpeedRatio)
		}
		near(t, name+" ability", c.AbilityDelta, 1.58)
		near(t, name+" cost", c.CostRatio, 2.5)
	}
}

func TestCompareEffortsNeverReturnsNonFinite(t *testing.T) {
	m := &Model{Efforts: []Effort{
		{Effort: "a", Ability: ptr(math.Inf(1)), Cost: ptr(math.NaN()), Time: ptr(math.Inf(1))},
		{Effort: "b", Ability: ptr(1), Cost: ptr(1), Time: ptr(1)},
	}}
	c := CompareEfforts(m, "a", "b")
	if c.AbilityDelta != nil || c.CostRatio != nil || c.SpeedRatio != nil || c.CostCurrent != nil || c.TimeCurrent != nil {
		t.Fatalf("%+v", c)
	}
}

func TestCompareEffortsResultDoesNotAliasThePublication(t *testing.T) {
	d := k1Digest(t, true, nil)
	c := CompareEfforts(d.Model("astra"), "xhigh", "max")
	*c.AbilityBaseline, *c.CostCurrent = -1, -1
	if *effortOf(t, d, "astra", "xhigh").AbilityWithinModel != 46 || *effortOf(t, d, "astra", "xhigh").Cost != 2 {
		t.Fatal("comparison aliases the digest")
	}
}
