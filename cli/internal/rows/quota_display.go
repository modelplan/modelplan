// SPDX-License-Identifier: MIT
package rows

import (
	"cmp"
	"fmt"
	"math"
	"reflect"
	"slices"
	"time"
)

// Q2: the one display object of a quota row (D26 §7.4, D791, D794). Go decides it once; the cell, the card, the row, the
// conclusion line, the lamps and the screen reader draw it. No surface compares ages, resets or forecasts of its own.

// RetainedAvailability (D712): a kept reading that has not failed still counts as usable quota up to this age, inclusive.
const RetainedAvailability = time.Hour

// maxQuotaDisplays bounds the timeline. A longer one ends in a verdict that claims nothing.
const maxQuotaDisplays = 24

// predictsEarlyRunOut: the forecast has enough samples, the reset is known and ahead, and the window runs out before it.
// A null, zero or passed reset is no reset. Freshness is the caller's part of trust.
func predictsEarlyRunOut(w Window, at time.Time) bool {
	f := w.Forecast
	return f != nil && (f.Basis == "recent-rate" || f.Basis == "cycle-average") && f.RunsOutAt != nil &&
		validTime(w.ResetsAt) && w.ResetsAt.After(at) && f.RunsOutAt.After(at) && f.RunsOutAt.Before(*w.ResetsAt)
}

// TrustedRunOutUntil is the lifetime of a forecast-only reminder. The timeline
// can withdraw the trusted run-out before its projected time, for example when
// the reading becomes stale.
func (a Account) TrustedRunOutUntil(windowID string, now time.Time) *time.Time {
	var until *time.Time
	for _, display := range a.QuotaDisplay {
		var runOut *time.Time
		for _, window := range display.Windows {
			if window.ID == windowID && window.State == QuotaStateRunsOut {
				runOut = window.RunsOutAt
				break
			}
		}
		if display.From != nil && display.From.After(now) {
			if until == nil || !display.From.Before(*until) {
				break
			}
			if runOut == nil || !runOut.Equal(*until) {
				return display.From
			}
			continue
		}
		until = runOut
	}
	if until != nil && until.After(now) {
		return until
	}
	return nil
}

// attachQuotaDisplays gives every account its timeline and keeps a tool verdict for consent even when no account is listed.
func attachQuotaDisplays(all []Row, now time.Time) {
	for i := range all {
		row := &all[i]
		if len(row.Accounts) == 0 || waitsForConsent(*row) {
			row.QuotaDisplay = quotaTimeline(*row, Account{ValueState: ValueStateNone}, now)
		}
		for j := range row.Accounts {
			a := &row.Accounts[j]
			a.QuotaDisplay, _ = quotaTimelineHeld(*row, *a, now, nil)
			a.QuotaConclusionPreview = quotaPreview(*a, a.QuotaDisplay[0], now)
		}
	}
}

// quotaTimeline evaluates the Q2 display at the snapshot and every later change by the clock alone.
func quotaTimeline(row Row, a Account, now time.Time) []QuotaDisplay {
	timeline, _ := buildQuotaTimeline(row, a, now, nil)
	return timeline
}

// The account projection adds the optional window statements to the same timeline, including when a hold is active.
func quotaTimelineHeld(row Row, a Account, now time.Time, held *windowHold) ([]QuotaDisplay, []windowHoldChange) {
	timeline, changes := buildQuotaTimeline(row, a, now, held)
	for i := range timeline {
		display := &timeline[i]
		if display.Conclusion == nil {
			continue
		}
		at := now
		if display.From != nil {
			at = *display.From
		}
		for _, c := range claims(a, display.Windows) {
			if c.plan {
				j := slices.IndexFunc(display.Windows, func(w QuotaWindowDisplay) bool { return w.ID == c.ID })
				display.Windows[j].Conclusion = c.statement(a.ValueState == ValueStateCurrent, at)
			}
		}
	}
	return timeline, changes
}

func buildQuotaTimeline(row Row, a Account, now time.Time, held *windowHold) ([]QuotaDisplay, []windowHoldChange) {
	instants := []time.Time{}
	add := func(at *time.Time, after time.Duration) {
		if at != nil && at.Add(after).After(now) {
			instants = append(instants, at.Add(after).UTC())
		}
	}
	if read := balanceReadAt(a); read != nil {
		year, month, day := read.In(now.Location()).Date()
		midnight := time.Date(year, month, day+1, 0, 0, 0, 0, now.Location())
		add(&midnight, 0) // the balance's read time takes its day from here on
	}
	add(a.ObservedAt, StaleHintAfter)
	add(a.ObservedAt, RetainedAvailability+time.Millisecond)
	add(a.FreshUntil, 0)
	if a.Credits != nil {
		add(a.Credits.DisplayUntil, 0)
	}
	for _, w := range a.Windows {
		add(w.ObservedAt, StaleHintAfter)
		add(w.ValidUntil, 0)
		add(w.DisplayUntil, 0)
		add(w.ResetsAt, 0)
		if w.Forecast != nil {
			add(w.Forecast.RunsOutAt, 0)
		}
	}
	slices.SortFunc(instants, time.Time.Compare)
	var changes []windowHoldChange
	evaluate := func(at time.Time) QuotaDisplay {
		out := decideQuotaHeld(row, a, at, held)
		if out.State != QuotaStateConsent {
			out.Balance = quotaBalance(a, at, now.Location())
		}
		if held != nil {
			if len(changes) == 0 || changes[len(changes)-1].hold != *held {
				changes = append(changes, windowHoldChange{at: at, hold: *held})
			}
			if held.id != "" {
				for _, deadline := range [...]time.Time{held.since.Add(quotaHoldDuration).UTC(), held.resetsAt.UTC()} {
					if !deadline.After(at) {
						continue
					}
					if i, exists := slices.BinarySearchFunc(instants, deadline, time.Time.Compare); !exists {
						instants = slices.Insert(instants, i, deadline)
					}
				}
			}
		}
		return out
	}
	timeline := []QuotaDisplay{evaluate(now)}
	for len(instants) > 0 {
		at := instants[0]
		instants = instants[1:]
		next, last := evaluate(at), timeline[len(timeline)-1]
		last.From = nil
		if reflect.DeepEqual(next, last) {
			continue
		}
		if len(timeline) == maxQuotaDisplays-1 {
			next = QuotaDisplay{State: QuotaStateStale, Order: next.Order, AvailabilityNotice: quotaUnknownNotice(), Cells: make([]QuotaCell, 2), Windows: []QuotaWindowDisplay{}}
		}
		next.From = &at
		timeline = append(timeline, next)
		if len(timeline) == maxQuotaDisplays {
			break
		}
	}
	return timeline, changes
}

func waitsForConsent(row Row) bool {
	return row.State == StateNeedsConsent || row.Consent == ConsentDenied || row.Consent == ConsentUnset || row.Reason.Code == CodeConsentChanged
}

func readFailed(row Row, a Account) bool {
	return row.State == StateFailed || row.State == StateNeedsKeychain || row.State == StateNeedsAction ||
		a.LastFailure != nil && a.LastFailure.Code != CodeOK
}

// failureClass is the class of the account's own failure, else of the row's. A row that needs the Keychain waits for the
// user whatever its account's last read said (#2592).
func failureClass(row Row, a Account) Class {
	if row.State != StateNeedsKeychain && a.LastFailure != nil && a.LastFailure.Code != CodeOK {
		return Describe(a.LastFailure.Code).Class
	}
	return Describe(row.Reason.Code).Class
}

// judged is one window at one instant. horizon is when it stops the user: now at 0 %, its trusted run-out, or never.
type judged struct {
	Window
	shown    bool
	state    QuotaState
	horizon  float64
	planWide bool
}

// usable: it has a value and is a limit that stops the user. A full window may run over (D507), so it never limits.
func (w judged) usable() bool { return w.shown && !w.Full }

func tighter(a, b judged) int {
	left := func(w judged) float64 {
		if !w.shown {
			return math.Inf(1)
		}
		return *w.RemainingPercent
	}
	return cmp.Or(cmp.Compare(a.horizon, b.horizon), cmp.Compare(left(a), left(b)))
}

// limits: a stops the user before b does. Of two used-up windows it is the one that comes back last, because the
// subscription is usable again only then (D26 8 names that return); an unknown reset is later than any known one.
func limits(a, b judged) bool {
	if order := tighter(a, b); order != 0 {
		return order < 0
	}
	if *a.RemainingPercent <= 0 && b.ResetsAt != nil && (a.ResetsAt == nil || !a.ResetsAt.Equal(*b.ResetsAt)) {
		return a.ResetsAt == nil || a.ResetsAt.After(*b.ResetsAt)
	}
	return a.state == QuotaStateUsedUp && b.state != a.state
}

// PlanWide: the window limits the whole plan, not one model or pool.
func PlanWide(w Window) bool {
	return (w.ModelScope == nil || len(w.ModelScope.Models) == 0) && w.PoolKey == "main" && !separatePool(w)
}

func decideQuota(row Row, a Account, at time.Time) QuotaDisplay {
	return decideQuotaHeld(row, a, at, nil)
}

func decideQuotaHeld(row Row, a Account, at time.Time, held *windowHold) QuotaDisplay {
	consent, failed := waitsForConsent(row), readFailed(row, a)
	// #2592: a reading kept for this subscription through a timed-out read also counts as usable for its first hour. Any
	// vendor and route can reach that. The row must be only stale: one that needs the Keychain or an action has a different failure.
	retainedTimeout := row.State == StateStale && a.SubscriptionRef != nil &&
		a.ValueState == ValueStateRetained && a.LastFailure != nil && a.LastFailure.Code == CodeTimeout
	failed = failed && !retainedTimeout
	// D943: with nothing for the user to do, a kept reading stays as an old one after any other failure too. That one does
	// not count as usable (D712).
	keptOld := failed && !consent && a.ValueState == ValueStateRetained && failureClass(row, a) != ClassUserMustAct
	old := func(observed *time.Time) bool { return observed != nil && !at.Before(observed.Add(StaleHintAfter)) }
	// Freshness is the account's own: a row reads stale as soon as any one of its accounts does. A row in any other state
	// (retired, off) shows no current value, and after a failed read only a kept one.
	admitted := a.ValueState == ValueStateRetained || !failed && (row.State == StateFresh || row.State == StateStale)
	fresh := row.Reason.Code != CodeEstimated && a.ValueState == ValueStateCurrent &&
		(a.FreshUntil == nil || at.Before(*a.FreshUntil)) && !old(a.ObservedAt)
	// A retained value is never a forecast source. It only gets the old-value presentation at the age boundary.
	recentRetained := !retainedTimeout && row.Reason.Code != CodeEstimated && a.ValueState == ValueStateRetained &&
		a.ObservedAt != nil && !at.Before(*a.ObservedAt) && !old(a.ObservedAt)
	out := QuotaDisplay{Cells: make([]QuotaCell, 2), Windows: []QuotaWindowDisplay{}}

	windows := make([]judged, 0, len(a.Windows))
	creditsShown := false
	for _, w := range a.Windows {
		j := judged{Window: w, horizon: math.Inf(1), planWide: PlanWide(w) && !(w.Role == RoleMonthly && w.LimitKey == "mcp")}
		j.shown = !consent && admitted && w.hasValue() && (w.DisplayUntil == nil || at.Before(*w.DisplayUntil))
		if j.shown {
			if w.RemainingPercent != nil && *w.RemainingPercent <= 0 {
				j.horizon = 0
			}
			switch {
			case keptOld:
				j.state = QuotaStateStale
			case failed:
				j.state = QuotaStateFailed
			case recentRetained && !old(w.ObservedAt):
				j.state = QuotaStateNormal
			case !fresh || !w.Current || w.ValidUntil == nil || !at.Before(*w.ValidUntil) || old(w.ObservedAt):
				j.state = QuotaStateStale
			case w.UsedCredits != nil:
				j.state = QuotaStateNormal
			case *w.RemainingPercent <= 0 && !w.Full:
				j.state = QuotaStateUsedUp
			case !w.Full && predictsEarlyRunOut(w, at):
				j.state, j.horizon = QuotaStateRunsOut, float64(w.Forecast.RunsOutAt.UnixMilli())
			default:
				j.state = QuotaStateNormal
			}
			shown := QuotaWindowDisplay{ID: w.ID, State: j.state}
			if j.state == QuotaStateRunsOut {
				shown.RunsOutAt = w.Forecast.RunsOutAt
			}
			out.Windows = append(out.Windows, shown)
		}
		// Usage without a cap belongs on the card, outside allowance comparisons.
		if w.UsedCredits == nil {
			windows = append(windows, j)
		} else {
			creditsShown = creditsShown || j.shown
		}
	}

	// The limiting window, and what is left of the plan. A hard limit at 0 % wins over any overage.
	var limiting *judged
	expiredPlan := a.expiredQuotaReading
	plan, room, strength := 0, true, 100.0
	horizon := math.Inf(1)
	for i := range windows {
		w := &windows[i]
		if !w.planWide && !(w.Role == RoleMonthly && w.LimitKey == "mcp") {
			continue
		}
		if !w.shown {
			expiredPlan = expiredPlan || w.DisplayUntil != nil && !at.Before(*w.DisplayUntil) &&
				w.RemainingPercent != nil
			continue
		}
		if !w.planWide {
			continue
		}
		plan++
		if w.Full {
			out.PayAsYouGo = out.PayAsYouGo || *w.RemainingPercent <= 0
			continue
		}
		room = room && *w.RemainingPercent > 0
		strength = min(strength, *w.RemainingPercent)
		if w.state == QuotaStateRunsOut {
			horizon = min(horizon, w.horizon)
		}
		if limiting == nil || limits(*w, *limiting) {
			limiting = w
		}
	}
	if limiting != nil {
		out.LimitingWindowID = limiting.ID
	}
	if held != nil {
		// The hold controls the displayed window. Availability, risk and
		// cell placement still use the underlying readings.
		out.LimitingWindowID = held.selectWindow(at, windows, limiting)
	}
	fillQuotaCells(&out, windows)

	credits := !consent && a.Credits != nil && a.Credits.Balance != nil && (a.Credits.DisplayUntil == nil || at.Before(*a.Credits.DisplayUntil))
	api := a.Kind == AccountKindAPI
	if api {
		plan, room = 0, false
		if credits {
			plan, room = 1, *a.Credits.Balance > 0
		}
		out.PayAsYouGo = room
	}
	switch {
	case consent:
		out.State = QuotaStateConsent
	case keptOld && (len(out.Windows) != 0 || credits):
		out.State = QuotaStateStale
	case failed && !keptOld && (a.ValueState != ValueStateNone || a.keepsPlace):
		out.State = QuotaStateFailed // "?"; a failed read without a value and without a place has nothing to show
	case a.ValueState == ValueStateNone || len(out.Windows) == 0 && !credits:
		out.State = QuotaStateNone
	case !fresh && !recentRetained:
		out.State = QuotaStateStale
	case api && credits && !room:
		out.State = QuotaStateUsedUp
	case limiting != nil:
		out.State = limiting.state
	default:
		out.State = QuotaStateNormal
	}
	if out.State == QuotaStateNone {
		out.Cells = make([]QuotaCell, 2) // nothing left to draw, as when a new snapshot drops the windows
		out.TightestWindowID = ""
	}
	countOnly := !api && plan == 0 && slices.ContainsFunc(windows, func(w judged) bool {
		return w.shown && w.Role == RoleMonthly && w.LimitKey == "mcp"
	})
	out.ReadingUsable = !consent && !failed && out.State != QuotaStateNone && (fresh ||
		a.ObservedAt != nil && !at.Before(*a.ObservedAt) && at.Sub(*a.ObservedAt) <= RetainedAvailability)
	out.Available = out.ReadingUsable && plan > 0 && room
	if api {
		expiredPlan = a.expiredQuotaReading || a.Credits != nil && a.Credits.DisplayUntil != nil && !at.Before(*a.Credits.DisplayUntil)
	}
	expired := plan == 0 && expiredPlan ||
		(plan > 0 || countOnly) && out.State == QuotaStateStale && !out.ReadingUsable && a.ObservedAt != nil && at.Sub(*a.ObservedAt) > RetainedAvailability
	out.AvailabilityNotice = quotaAvailabilityNotice(out, expired && !failed)
	usageOnly := creditsShown && plan == 0 && !countOnly && !api
	if usageOnly && !expiredPlan {
		out.AvailabilityNotice = nil
	}
	if countOnly || usageOnly {
		out.ReadingUsable = false
	}
	out.Headline = quotaHeadline(windows, a.ValueState == ValueStateCurrent, at)
	// An unreadable subscription has no conclusion; its reason says why.
	if !consent && !failed && !api && !usageOnly && out.State != QuotaStateNone {
		out.Conclusion = conclude(claims(a, out.Windows), a.ValueState == ValueStateCurrent, unjudgedPlanQuota(a, at), at)
	}
	out.Order = quotaOrder(out.PayAsYouGo, api, horizon, strength)
	return out
}

func quotaUnknownNotice() *QuotaAvailabilityNotice {
	return &QuotaAvailabilityNotice{Priority: 2, Heading: Text{EN: "Quota availability is unknown", ZH: "暂不清楚哪些订阅可用"}}
}

func quotaAvailabilityNotice(d QuotaDisplay, expired bool) *QuotaAvailabilityNotice {
	switch {
	case d.Available || d.State == QuotaStateConsent:
		return nil
	case d.State == QuotaStateUsedUp:
		return &QuotaAvailabilityNotice{Priority: 1, Heading: Text{EN: "Nothing available right now", ZH: "现在没有能用的订阅"}}
	case expired:
		return &QuotaAvailabilityNotice{Priority: 3, ShowWithAvailable: true, Heading: Text{EN: "Readings are out of date", ZH: "读数已过期"},
			Detail: &Text{EN: "Updates after the next successful read.", ZH: "下次成功读取后更新"}}
	default:
		return quotaUnknownNotice()
	}
}

// quotaOrder: paid per use last, API accounts last among those, then the latest run-out first and the most left first.
func quotaOrder(metered, api bool, horizon, strength float64) string {
	const ceiling = int64(9_999_999_999_999)
	digit := map[bool]int{true: 1}
	late := int64(0) // never runs out
	if !math.IsInf(horizon, 1) {
		late = max(0, ceiling-int64(horizon))
	}
	return fmt.Sprintf("%d%d%013d%06.2f", digit[metered], digit[api], late, 100-strength)
}

// fillQuotaCells (D794): the short cell takes session, daily and any other window of at most a day; the long cell the
// rest. A scoped window with quota left may replace a strictly looser plan-wide window. An exhausted
// specialty remains in the window details so it cannot hide the plan reading or its warning.
func fillQuotaCells(out *QuotaDisplay, windows []judged) {
	compare := func(a, b judged) int {
		if a.usable() != b.usable() {
			if a.usable() {
				return -1
			}
			return 1
		}
		if a.usable() && limits(a, b) {
			return -1
		}
		return tighter(a, b)
	}
	short := func(w judged) bool {
		return w.Role == RoleSession || w.Role == RoleDaily ||
			w.Role == RoleOther && w.DurationSeconds != nil && *w.DurationSeconds <= 86_400
	}
	// The plan's own reading of a column: the five hours or the week, then the month, then the one that stops the user first.
	// Without a value there is nothing to name, and the column keeps the narrower scope.
	own := func(cell int) string {
		var monthly, first *judged
		for i := range windows {
			w := &windows[i]
			if !w.planWide || !w.shown {
				continue
			}
			if cell == 0 && w.Role == RoleSession || cell == 1 && w.Role == RoleWeekly {
				return w.ID
			}
			if cell == 1 && w.Role == RoleMonthly && monthly == nil {
				monthly = w
			}
			if short(*w) == (cell == 0) && (first == nil || compare(*w, *first) < 0) {
				first = w
			}
		}
		if monthly != nil {
			return monthly.ID
		}
		if first != nil {
			return first.ID
		}
		return ""
	}
	var tightest *judged
	for cell := range out.Cells {
		var primary, scoped *judged
		for i := range windows {
			w := &windows[i]
			if short(*w) != (cell == 0) {
				continue
			}
			if w.planWide && (primary == nil || compare(*w, *primary) < 0) {
				primary = w
			}
			if !w.planWide && !(w.Role == RoleMonthly && w.LimitKey == "mcp") && !separatePool(w.Window) && !w.OneTime && w.usable() && *w.RemainingPercent > 0 &&
				(scoped == nil || compare(*w, *scoped) < 0) {
				scoped = w
			}
		}
		if primary == nil {
			continue
		}
		chosen := primary
		if scoped != nil && compare(*scoped, *primary) < 0 {
			chosen = scoped
		}
		out.Cells[cell] = QuotaCell{WindowID: chosen.ID, Scoped: !chosen.planWide}
		if chosen != primary {
			out.Cells[cell].PlanWindowID = own(cell)
		}
		if chosen.usable() && (tightest == nil || tighter(*chosen, *tightest) < 0) {
			tightest = chosen
		}
	}
	if tightest != nil {
		out.TightestWindowID = tightest.ID
	}
}
