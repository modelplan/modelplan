package digest

import "math"

// EffortComparison is what moving from the current effort of one model to a target effort buys, computed once in
// Go so a client only displays it (arch K1). Every field is nullable: a value that cannot be stated honestly is
// nil, never zero. The bar and the number share one pair: the bar draws AbilityBaseline against AbilityTarget and
// the number is AbilityDelta / AbilityPercent of that same pair, so they cannot disagree in direction.
type EffortComparison struct {
	// AbilityBaseline and AbilityTarget are on the same-source scale Gain reads (the within-model chain from
	// client-v1.7, Ability before). Not the cross-model index, which may fall where the chain rises.
	AbilityBaseline *float64
	AbilityTarget   *float64
	// AbilityDelta is Gain: target minus baseline, in points.
	AbilityDelta *float64
	// AbilityRelative is AbilityDelta / AbilityBaseline; nil when the baseline is not positive.
	AbilityRelative *float64
	// AbilityRatio is AbilityTarget / AbilityBaseline on the same within-model scale.
	AbilityRatio *float64
	// AbilityPercent is AbilityRelative as a whole percent, rounded half away from zero.
	AbilityPercent *int
	// CostCurrent and CostTarget are the published costs; CostRatio is target / current, nil when current is not positive.
	CostCurrent *float64
	CostTarget  *float64
	CostRatio   *float64
	// TimeCurrent and TimeTarget are the published times; SpeedRatio is current time / target time (above 1 is
	// faster), nil unless both times are positive.
	TimeCurrent *float64
	TimeTarget  *float64
	SpeedRatio  *float64
}

// CompareEfforts compares two efforts of the same verified model. An unknown model or effort ID (including an
// effort that belongs to another model) yields the empty comparison. A missing bridge empties only the ability
// fields; cost and speed stand on their own published values.
func CompareEfforts(m *Model, currentID, targetID string) EffortComparison {
	var c EffortComparison
	if m == nil {
		return c
	}
	from, to := m.Effort(currentID), m.Effort(targetID)
	if from == nil || to == nil {
		return c
	}
	chained := from.Chained || to.Chained
	if delta := Gain(from, to); finite(delta) {
		a, b := from.Ability, to.Ability
		if chained {
			a, b = from.AbilityWithinModel, to.AbilityWithinModel
		}
		c.AbilityBaseline, c.AbilityTarget, c.AbilityDelta = clone(a), clone(b), delta
		if *a > 0 {
			rel := *delta / *a
			pct := int(math.Round(rel * 100))
			c.AbilityRelative, c.AbilityPercent = &rel, &pct
			ratio := *b / *a
			if finite(&ratio) {
				c.AbilityRatio = &ratio
			}
		}
	}
	c.CostCurrent, c.CostTarget = finiteOrNil(from.Cost), finiteOrNil(to.Cost)
	if c.CostCurrent != nil && c.CostTarget != nil && *c.CostCurrent > 0 {
		r := *c.CostTarget / *c.CostCurrent
		c.CostRatio = &r
	}
	c.TimeCurrent, c.TimeTarget = finiteOrNil(from.Time), finiteOrNil(to.Time)
	if c.TimeCurrent != nil && c.TimeTarget != nil && *c.TimeCurrent > 0 && *c.TimeTarget > 0 {
		r := *c.TimeCurrent / *c.TimeTarget
		c.SpeedRatio = &r
	}
	return c
}

func finite(v *float64) bool { return v != nil && !math.IsNaN(*v) && !math.IsInf(*v, 0) }

func finiteOrNil(v *float64) *float64 {
	if !finite(v) {
		return nil
	}
	return clone(v)
}

func clone(v *float64) *float64 {
	if v == nil {
		return nil
	}
	c := *v
	return &c
}
