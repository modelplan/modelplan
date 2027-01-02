// SPDX-License-Identifier: MIT
package rows

import (
	"cmp"
	"math"
	"reflect"
	"slices"
	"time"
)

// One conclusion per subscription over all its windows (#4253). The engine decides it; a surface writes its words and
// draws it, and neither subtracts, adds nor classifies.

// maxQuotaPreviews bounds the statements about later moments. A longer list ends in one that claims nothing.
const maxQuotaPreviews = 16

// spanInDays: a run-out this much before the reset, or more, is told in days; a shorter one in hours.
const spanInDays = 36 * time.Hour

// claim is one window with a shown value, as judged at one instant.
type claim struct {
	Window
	state     QuotaState
	runsOutAt *time.Time
	spent     bool
	plan      bool
}

// long: the subscription's weekly or monthly quota.
func (c claim) long() bool { return c.plan && (c.Role == RoleWeekly || c.Role == RoleMonthly) }

// claims joins the shown windows of a verdict with their values. A one-time grant and ZCode's MCP count are no quota of
// the subscription.
func claims(a Account, shown []QuotaWindowDisplay) []claim {
	var out []claim
	for _, w := range a.Windows {
		i := slices.IndexFunc(shown, func(s QuotaWindowDisplay) bool { return s.ID == w.ID })
		if i < 0 || w.RemainingPercent == nil || w.OneTime || w.Role == RoleMonthly && w.LimitKey == "mcp" {
			continue
		}
		out = append(out, claim{Window: w, state: shown[i].State, runsOutAt: shown[i].RunsOutAt,
			spent: *w.RemainingPercent <= 0, plan: PlanWide(w)})
	}
	return out
}

// LongQuota is the subscription's weekly quota, else its monthly one, as the verdict of now shows it: the window the
// used figures of a cycle and of a day are counted on (#4253). Only a current reading can supply the cycle total.
func (a Account) LongQuota(now time.Time) (Window, bool) {
	if a.ValueState != ValueStateCurrent {
		return Window{}, false
	}
	var shown []QuotaWindowDisplay
	for i, display := range a.QuotaDisplay {
		if i == 0 || display.From != nil && !display.From.After(now) {
			shown = display.Windows
		}
	}
	var long []claim
	for _, c := range claims(a, shown) {
		if c.long() && c.state != QuotaStateFailed && c.state != QuotaStateStale && (c.ResetsAt == nil || c.ResetsAt.After(now)) {
			long = append(long, c)
		}
	}
	if len(long) == 0 {
		return Window{}, false
	}
	return slices.MinFunc(long, longFirst).Window, true
}

// A withdrawn plan value is unknown until reset. A renewed week or month stays unknown until the next reading.
func unjudgedPlanQuota(a Account, at time.Time) bool {
	return slices.ContainsFunc(a.Windows, func(w Window) bool {
		gone := w.expiredValue || w.RemainingPercent != nil && w.DisplayUntil != nil && !at.Before(*w.DisplayUntil)
		if !gone || !PlanWide(w) {
			return false
		}
		return w.ResetsAt == nil || w.ResetsAt.After(at) || w.Role == RoleWeekly || w.Role == RoleMonthly && w.LimitKey != "mcp"
	})
}

// returnsLast is the used-up window that is back last. An unknown reset is later than any known one.
func returnsLast(spent []claim) *QuotaConclusion {
	last := spent[0]
	for _, c := range spent[1:] {
		if last.ResetsAt != nil && (c.ResetsAt == nil || c.ResetsAt.After(*last.ResetsAt)) {
			last = c
		}
	}
	return &QuotaConclusion{WindowID: last.ID, ReturnsAt: last.ResetsAt}
}

// ForecastJustReset is the cycle-average forecast's minimum evidence rule, measured at the reading.
func ForecastJustReset(elapsedFraction, usedPercent float64) bool {
	return elapsedFraction >= 0 && elapsedFraction < 0.1 && usedPercent < 50
}

func cannotTell() *QuotaConclusion {
	return &QuotaConclusion{State: QuotaConclusionCannotTell, Reason: QuotaTooFewReadings}
}

// statement is shared by the plan window, the subscription and its preview.
func (c claim) statement(current bool, at time.Time) *QuotaConclusion {
	out := &QuotaConclusion{WindowID: c.ID, ReturnsAt: c.ResetsAt}
	switch {
	case c.spent:
		out.State, out.PayAsYouGo = QuotaConclusionUsedUp, c.Full
	case c.state == QuotaStateRunsOut:
		out.State, out.RunsOutAt = QuotaConclusionRunsOut, c.runsOutAt
		out.Span = quotaSpan(c.ResetsAt.Sub(*c.runsOutAt))
	case current && c.state == QuotaStateNormal && lastsToReset(c.Window, at):
		out.State = QuotaConclusionLasts
	case current && c.state == QuotaStateNormal && c.justReset(at):
		return &QuotaConclusion{State: QuotaConclusionCannotTell, Reason: QuotaJustReset, WindowID: c.ID}
	default:
		return cannotTell()
	}
	return out
}

func (c claim) justReset(at time.Time) bool {
	if c.Forecast != nil || c.ResetMode == ResetModeRolling || c.DurationSeconds == nil || *c.DurationSeconds <= 0 ||
		c.ObservedAt == nil || !validTime(c.ResetsAt) || !c.ResetsAt.After(at) {
		return false
	}
	length := time.Duration(*c.DurationSeconds) * time.Second
	elapsed := length - c.ResetsAt.Sub(*c.ObservedAt)
	return ForecastJustReset(float64(elapsed)/float64(length), 100-*c.RemainingPercent)
}

// conclude is the first statement that applies: used up, model quotas used up, runs out early, cannot tell, lasts.
// current says that the reading is one of now; unjudged that some quota of the plan has no value to judge.
func conclude(all []claim, current, unjudged bool, at time.Time) *QuotaConclusion {
	if len(all) == 0 {
		return nil
	}
	pick := func(keep func(claim) bool) []claim {
		return slices.DeleteFunc(slices.Clone(all), func(c claim) bool { return !keep(c) })
	}
	said := func(state QuotaConclusionState, out *QuotaConclusion) *QuotaConclusion {
		out.State = state
		return out
	}
	hasPlan := slices.ContainsFunc(all, func(c claim) bool { return c.plan })

	if spent := pick(func(c claim) bool { return c.plan && c.spent && !c.Full }); len(spent) > 0 {
		return said(QuotaConclusionUsedUp, returnsLast(spent))
	}
	allPoolsSpent := !hasPlan && !slices.ContainsFunc(all, func(c claim) bool { return !c.spent })
	if allPoolsSpent && unjudged {
		return cannotTell()
	}
	if spent := pick(func(c claim) bool { return c.spent && !c.Full }); allPoolsSpent && len(spent) == len(all) {
		return said(QuotaConclusionUsedUp, returnsLast(spent))
	}
	// What is left to say of a used-up window of the plan, or of pools without one, is an overage: further use is billed.
	if spent := pick(func(c claim) bool { return c.spent && (c.plan || allPoolsSpent && c.Full) }); len(spent) > 0 {
		out := said(QuotaConclusionUsedUp, returnsLast(spent))
		out.PayAsYouGo = true
		return out
	}
	if spent := pick(func(c claim) bool { return c.spent && c.ModelScope != nil && len(c.ModelScope.Models) > 0 }); len(spent) > 0 {
		models := make(map[string]bool)
		for _, c := range spent {
			for _, model := range c.ModelScope.Models {
				models[model] = true
			}
		}
		out := said(QuotaConclusionModelUsedUp, returnsLast(spent))
		if !models["unknown"] {
			out.ModelCount = len(models)
		}
		out.PayAsYouGo = !slices.ContainsFunc(spent, func(c claim) bool { return !c.Full })
		return out
	}

	var first *claim
	for i := range all {
		c := &all[i]
		if c.state == QuotaStateRunsOut && (first == nil || c.runsOutAt.Before(*first.runsOutAt)) {
			first = c
		}
	}
	if first != nil {
		return first.statement(current, at)
	}

	// Without a plan-wide limit, judge the remaining pools. A spent pool cannot speak for the others.
	base := pick(func(c claim) bool { return c.plan == hasPlan && !c.spent })
	if limits := slices.DeleteFunc(slices.Clone(base), func(c claim) bool { return c.Full }); len(limits) > 0 {
		base = limits
	}
	if unjudged || !current {
		return cannotTell()
	}
	var reset *QuotaConclusion
	for _, c := range base {
		said := c.statement(current, at)
		if said.Reason == QuotaTooFewReadings {
			return said
		}
		if said.Reason == QuotaJustReset && reset == nil {
			reset = said
		}
	}
	if reset != nil {
		return reset
	}
	named := slices.MinFunc(base, longFirst)
	return named.statement(current, at)
}

// longFirst orders windows by what a subscription is known by: the weekly quota, then the monthly one, then any other;
// of two of the same length the one with less left.
func longFirst(a, b claim) int {
	rank := func(c claim) int {
		switch c.Role {
		case RoleWeekly:
			return 0
		case RoleMonthly:
			return 1
		}
		return 2
	}
	return cmp.Or(rank(a)-rank(b), cmp.Compare(*a.RemainingPercent, *b.RemainingPercent))
}

// quotaSpan counts in the unit the span is told in, at least one hour.
func quotaSpan(gap time.Duration) *QuotaSpan {
	if gap >= spanInDays {
		return &QuotaSpan{Count: int(math.Round(gap.Hours() / 24)), Unit: QuotaSpanDays}
	}
	longest := int(spanInDays.Hours()) - 1
	return &QuotaSpan{Count: max(1, min(longest, int(math.Round(gap.Hours())))), Unit: QuotaSpanHours}
}

// quotaPreview is what holds at a later preview moment if nothing new is read, projected from this reading as the window
// forecasts are: it does not age. A window is new after its reset and nothing is forecast past one; a quota that runs
// out early is used up from then on. Each entry differs from the one before it, the first one from the present statement.
func quotaPreview(a Account, present QuotaDisplay, now time.Time) []QuotaConclusionAt {
	if present.Conclusion == nil {
		return nil
	}
	judged, unjudged := claims(a, present.Windows), unjudgedPlanQuota(a, now)
	pools := !slices.ContainsFunc(judged, func(c claim) bool { return c.plan })
	var instants []time.Time
	for _, c := range judged {
		for _, at := range []*time.Time{c.runsOutAt, c.ResetsAt} {
			if at != nil && at.After(now) {
				instants = append(instants, at.UTC())
			}
		}
	}
	slices.SortFunc(instants, time.Time.Compare)
	var out []QuotaConclusionAt
	last := *present.Conclusion
	for _, at := range slices.CompactFunc(instants, time.Time.Equal) {
		var left []claim
		renewed := false
		for _, c := range judged {
			if c.ResetsAt != nil && !c.ResetsAt.After(at) {
				unjudged = unjudged || c.long()
				renewed = renewed || c.long() || pools
				continue
			}
			if c.runsOutAt != nil && !c.runsOutAt.After(at) {
				c.spent, c.state, c.runsOutAt = true, QuotaStateUsedUp, nil
			}
			left = append(left, c)
		}
		next := conclude(left, a.ValueState == ValueStateCurrent, unjudged, at)
		// A renewed week or month, or a renewed pool where there is no plan, has no reading yet: nothing says it lasts.
		if next == nil || renewed && next.State == QuotaConclusionLasts {
			next = cannotTell()
		}
		if reflect.DeepEqual(*next, last) {
			continue
		}
		if len(out) == maxQuotaPreviews-1 {
			return append(out, QuotaConclusionAt{From: at, Conclusion: *cannotTell()})
		}
		last = *next
		out = append(out, QuotaConclusionAt{From: at, Conclusion: last})
	}
	return out
}
