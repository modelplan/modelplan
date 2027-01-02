// SPDX-License-Identifier: MIT
package surfaces

import (
	"fmt"
	"math"
	"math/big"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/catalogue"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// hover uses the tile's member, including its preview instant and its own failure.
// The card's large bar always counts what is left, even when the tile counts usage.
func (b *builder) hover(m member, c *wire.SurfaceCard) {
	live := b.readingClock()
	c.KeptReason = c.Reason
	c.HoverReserve = b.hoverReserve(m)
	c.ReadingState = "ok"
	switch {
	case c.Cause != (rows.Text{}) && m.account.ValueState == rows.ValueStateRetained && m.account.ObservedAt != nil:
		c.ReadingState = "errorLastGood"
		c.KeptReason = live.keptReason(*m.account.ObservedAt, c.Cause)
	case c.Cause != (rows.Text{}) || m.waiting:
		c.ReadingState = "error"
	case m.old():
		c.ReadingState = "stale"
	case !m.api() && m.State == rows.QuotaStateNone && m.account.ValueState != rows.ValueStateCurrent:
		c.ReadingState = "error"
	}
	c.Dimmed = m.old() || c.ReadingState == "errorLastGood"
	if c.Dimmed || b.lastKnown(m) {
		c.HeldNote = lastKnownReading
	}
	c.DimmedHeadline = c.Dimmed && c.Balance != (rows.Text{})
	c.HeldMenuLine = joined(" · ", m.name, message(catalogue.Message{Key: "hover.lastReading"}))
	c.HeldUsedMenuLine = c.HeldMenuLine
	c.Plan = planName(m)
	if m.api() {
		c.Plan = message(catalogue.Message{Key: "hover.api"})
	}
	if m.runningUntil != nil && !m.old() && b.in.Params.At == nil {
		c.StateLabel = text("运行中", "running")
	}
	if m.row.State == rows.StatePending && !m.waiting {
		c.ReadingState, c.Conclusion, c.HoverReserve = "loading", message(catalogue.Message{Key: "hover.reading"}), nil
		c.HeaderAge = c.Conclusion
		if m.row.NextStep != nil {
			c.Guidance = m.row.NextStep.Text
		}
		c.MenuLine = joined(" · ", m.name, c.Reason)
		c.UsedMenuLine = c.MenuLine
		return
	}
	w := m.window
	if m.blocker != nil && !m.old() {
		w = m.blocker
	} else if m.risk() {
		w = m.forecast
	} else if w != nil && !m.old() {
		// A paid window has no hard stop. The card still names its
		// overage when no other limit will stop the subscription first.
		for _, candidate := range m.plan() {
			if candidate.Full && *candidate.RemainingPercent <= 0 {
				w = candidate
				break
			}
		}
	}
	if w != nil {
		c.MainWindowID = w.ID
	} else if said := m.headline(); said != nil {
		w = m.headlined(said).window
		c.MainWindowID = said.WindowID
	}
	// The sentence of a kept model or pool names its row, which the large bar would hide.
	keptModel := m.old() && m.headline() != nil
	if keptModel {
		c.MainWindowID = ""
	}
	if !c.Dimmed && c.ReadingState == "ok" {
		c.HeaderAge = live.hoverHeaderAge(live.hoverReadAt(m, w))
	}
	var amount, remaining, used rows.Text
	if w != nil {
		amount = same(strconv.Itoa(int(math.Round(*w.RemainingPercent))) + "%")
		remaining = localized(
			catalogue.Message{Key: "hover.remaining", Params: map[string]any{"value": amount.ZH}},
			catalogue.Message{Key: "hover.remaining", Params: map[string]any{"value": amount.EN}},
		)
		value := same(strconv.Itoa(int(math.Round(100-*w.RemainingPercent))) + "%")
		used = localized(
			catalogue.Message{Key: "hover.used", Params: map[string]any{"value": value.ZH}},
			catalogue.Message{Key: "hover.used", Params: map[string]any{"value": value.EN}},
		)
		c.HeldMenuLine = joined(" · ", c.HeldMenuLine, remaining)
		c.HeldUsedMenuLine = joined(" · ", c.HeldUsedMenuLine, used)
		overage := w.Full && *w.RemainingPercent <= 0 && !m.old()
		if !keptModel && !overage {
			c.LegendQuota = localized(
				catalogue.Message{Key: "hover.quotaLeft", Params: map[string]any{"value": amount.ZH}},
				catalogue.Message{Key: "hover.quotaLeft", Params: map[string]any{"value": amount.EN}},
			)
			if !m.old() && (m.blocker == nil || m.returnsAt != nil) &&
				w.ResetsAt != nil && w.ResetsAt.After(b.in.Now) && w.DurationSeconds != nil && *w.DurationSeconds > 0 {
				share := min(1, float64(b.minutesLeft(*w.ResetsAt)*60)/float64(*w.DurationSeconds))
				left := same(strconv.Itoa(int(math.Round(share*100))) + "%")
				c.LegendTime = localized(
					catalogue.Message{Key: "hover.timeLeft", Params: map[string]any{"value": left.ZH}},
					catalogue.Message{Key: "hover.timeLeft", Params: map[string]any{"value": left.EN}},
				)
			}
		}
	}
	if c.Cause != (rows.Text{}) && c.Balance != (rows.Text{}) && failure(m).Code == rows.CodeNetwork {
		c.Conclusion = localized(
			catalogue.Message{Key: "hover.wallet", Params: map[string]any{"value": c.Balance.ZH}},
			catalogue.Message{Key: "hover.wallet", Params: map[string]any{"value": c.Balance.EN}},
		)
		c.Basis = live.hoverAge(m, w)
		if c.HeldNote != (rows.Text{}) {
			c.Basis = live.walletAge(m, w)
		}
		c.MenuLine = joined(" · ", m.name, c.Balance, c.Cause, stepBeside(failure(m), c.Cause))
		c.UsedMenuLine = c.MenuLine
		return
	}
	if c.Cause != (rows.Text{}) {
		c.LastOK = live.hoverLastOK(m, w)
		c.WrapBasis = true
		c.Conclusion = joined(" · ", c.Cause, c.LastOK)
		last := failure(m)
		step := stepBeside(last, c.Cause)
		c.Guidance = step
		c.CooldownGuidance = cooldownGuidance(last)
		if m.row.State == rows.StateNeedsKeychain && m.row.ID == "claude" {
			c.ActionLabel = message(catalogue.Message{Key: "hover.allowReading"})
		} else if last.Class != rows.ClassNotApplicable && m.row.State != rows.StateNeedsKeychain &&
			(w != nil || last.Class != rows.ClassUserMustAct || last.Code == rows.CodeLoginExpired) {
			c.ActionLabel = message(catalogue.Message{Key: "hover.readAgain"})
		}
		if last.Class == rows.ClassUserMustAct || last.Class == rows.ClassNotApplicable {
			c.Conclusion = plus(same("? "), c.Conclusion)
		} else if w != nil {
			c.Basis = c.Conclusion
			c.Conclusion = localized(
				catalogue.Message{Key: "hover.kept", Params: map[string]any{"name": hoverName(m, w).ZH, "share": amount.ZH}},
				catalogue.Message{Key: "hover.kept", Params: map[string]any{"name": hoverName(m, w).EN, "share": amount.EN}},
			)
			if keptModel {
				c.Conclusion = m.headline().Text
			}
		}

		c.MenuLine = joined(" · ", m.name, remaining, c.Balance, c.Cause, step)
		c.UsedMenuLine = joined(" · ", m.name, used, c.Balance, c.Cause, step)
		return
	}
	c.MenuLine = joined(" · ", m.name, remaining, c.Reason)
	c.UsedMenuLine = joined(" · ", m.name, used, c.Reason)
	switch {
	case m.waiting:
		c.Conclusion = message(catalogue.Message{Key: "hover.waiting"})
		c.Basis = message(catalogue.Message{Key: "hover.consentHint"})
		if m.row.NextStep != nil {
			c.Guidance = m.row.NextStep.Text
		}
	case c.Balance != (rows.Text{}):
		c.MenuLine = joined(" · ", m.name, c.Balance, c.Reason)
		c.UsedMenuLine = c.MenuLine
		c.WalletMenu = walletMenu(m, c.Balance)
		c.Conclusion = localized(
			catalogue.Message{Key: "hover.wallet", Params: map[string]any{"value": c.Balance.ZH}},
			catalogue.Message{Key: "hover.wallet", Params: map[string]any{"value": c.Balance.EN}},
		)
		c.Basis = message(catalogue.Message{Key: "hover.walletBasis"})
		if c.HeldNote != (rows.Text{}) {
			c.Basis = live.walletAge(m, w)
		}
	case m.api():
		c.Conclusion = message(catalogue.Message{Key: "hover.payAsYouGo"})
		today := hoverSpend(m, b.in.SpentToday, true)
		week := hoverSpend(m, b.in.SpentSevenDays, false)
		c.Today, c.SevenDays = today, week
		if today != (rows.Text{}) {
			c.Conclusion = localized(
				catalogue.Message{Key: "hover.today", Params: map[string]any{"value": today.ZH}},
				catalogue.Message{Key: "hover.today", Params: map[string]any{"value": today.EN}},
			)
		}
		if week != (rows.Text{}) {
			c.Basis = localized(
				catalogue.Message{Key: "hover.weekSpend", Params: map[string]any{"value": week.ZH}},
				catalogue.Message{Key: "hover.weekSpend", Params: map[string]any{"value": week.EN}},
			)
		}
		// Spend alone is no reading of the account, so the header dates nothing (#4318).
		spent := week != (rows.Text{}) || today != (rows.Text{})
		if spent && m.account.ValueState == rows.ValueStateNone && m.account.Credits == nil {
			c.HeaderAge = rows.Text{}
		}
		if c.Conclusion != message(catalogue.Message{Key: "hover.payAsYouGo"}) {
			c.Basis = joined(" · ", c.Basis, message(catalogue.Message{Key: "hover.payAsYouGo"}))
		}
	case m.headline() != nil:
		said := m.headline()
		c.Conclusion = said.Text
		if keptModel {
			c.Basis = live.hoverAge(m, w)
		} else if w != nil && said.State == rows.QuotaStateUsedUp {
			b.hoverReturn(c, w.ResetsAt)
		} else if w != nil {
			c.Basis = b.hoverReset(w.ResetsAt)
		}
	case w == nil && (m.old() || m.withheld):
		c.Conclusion = message(catalogue.Message{Key: "hover.lastReading"})
		c.Basis = live.hoverAge(m, w)
	case w == nil:
		c.Conclusion = message(catalogue.Message{Key: "hover.noReading"})
		c.Basis = c.Reason
		if last := failure(m); c.ReadingState == "error" && last.Code == rows.CodeOK {
			// A successful read without a usable quota says when it was, not that it succeeded.
			c.Basis = message(catalogue.Message{Key: "hover.notReadYet"})
			c.HeaderAge = c.Basis
			if at := live.hoverReadAt(m, w); at != nil {
				c.Basis = live.hoverAge(m, w)
			}
		} else if c.ReadingState == "error" {
			c.LastOK, c.WrapBasis = live.hoverLastOK(m, w), true
			c.Basis = joined(" · ", c.Reason, c.LastOK)
			if at := live.hoverReadAt(m, w); at != nil && live.in.Now.Sub(*at) < time.Hour {
				c.Basis = joined(" · ", c.Reason, live.hoverAge(m, w))
			}
			c.Guidance = stepBeside(last, c.Reason)
			c.CooldownGuidance = cooldownGuidance(last)
			if last.Class != rows.ClassUserMustAct && last.Class != rows.ClassNotApplicable {
				c.ActionLabel = message(catalogue.Message{Key: "hover.readAgain"})
			}
		} else if slices.ContainsFunc(m.counts(), func(w *rows.Window) bool { return w.MCPRemaining != nil }) ||
			slices.ContainsFunc(m.account.Windows, func(w rows.Window) bool { return w.UsedCredits != nil }) {
			// A call count or an uncapped amount alone is dated: "Reading available" would deny the line above it (#3278).
			c.Basis = live.hoverHeaderAge(nil)
			if live.hoverReadAt(m, w) != nil {
				c.Basis = live.hoverAge(m, w)
			}
		}
	case m.old():
		c.Conclusion = localized(
			catalogue.Message{Key: "hover.kept", Params: map[string]any{"name": hoverName(m, w).ZH, "share": amount.ZH}},
			catalogue.Message{Key: "hover.kept", Params: map[string]any{"name": hoverName(m, w).EN, "share": amount.EN}},
		)
		c.Basis = live.hoverAge(m, w)
	case m.blocker != nil:
		value := hoverName(m, w)
		c.Conclusion = localized(
			catalogue.Message{Key: "hover.exhausted", Params: map[string]any{"value": value.ZH}},
			catalogue.Message{Key: "hover.exhausted", Params: map[string]any{"value": value.EN}},
		)
		b.hoverReturn(c, m.returnsAt)
	case m.risk() && w.ResetsAt == nil:
		value := b.hoverDuration(m.runsOutAt)
		c.Conclusion = localized(
			catalogue.Message{Key: "hover.forecast", Params: map[string]any{"value": value.ZH}},
			catalogue.Message{Key: "hover.forecast", Params: map[string]any{"value": value.EN}},
		)
	case m.risk() && w.ResetsAt != nil:
		gap := rows.EarlyGap(w.ResetsAt.Sub(*m.runsOutAt))
		c.Conclusion = localized(
			catalogue.Message{Key: "hover.early", Params: map[string]any{"name": hoverName(m, w).ZH, "time": gap.ZH}},
			catalogue.Message{Key: "hover.early", Params: map[string]any{"name": hoverName(m, w).EN, "time": gap.EN}},
		)
		value := b.hoverDuration(w.ResetsAt)
		c.Basis = localized(
			catalogue.Message{Key: "hover.back", Params: map[string]any{"value": value.ZH}},
			catalogue.Message{Key: "hover.back", Params: map[string]any{"value": value.EN}},
		)
	case w.Full && *w.RemainingPercent <= 0:
		c.Conclusion = text("超额按量", "Overage")
		if w.ResetsAt != nil && w.ResetsAt.After(b.in.Now) {
			value := b.hoverDuration(w.ResetsAt)
			c.Conclusion = localized(
				catalogue.Message{Key: "hover.overageReset", Params: map[string]any{"value": value.ZH}},
				catalogue.Message{Key: "hover.overageReset", Params: map[string]any{"value": value.EN}},
			)
		}
	case m.lasts():
		value := hoverName(m, w)
		c.Conclusion = localized(
			catalogue.Message{Key: "hover.lasts", Params: map[string]any{"value": value.ZH}},
			catalogue.Message{Key: "hover.lasts", Params: map[string]any{"value": value.EN}},
		)
		c.Basis = b.hoverReset(w.ResetsAt)
	default:
		// card-cannot-tell (#4257): no forecast claims neither way, and the headline may take two lines.
		c.Conclusion = message(catalogue.Message{Key: "hover.cannotTell"})
		c.Basis, c.WrapBasis = b.hoverReset(w.ResetsAt), true
	}
}

// The same wallet can be shown alone or measured against its starting balance.
// The host knows the user's choice and admits the corresponding ring.
func walletMenu(m member, balance rows.Text) *wire.SurfaceWalletMenu {
	credits := *m.account.Credits
	if credits.Baseline == nil || *credits.Baseline <= 0 || m.row.State != rows.StateFresh ||
		m.account.ValueState != rows.ValueStateCurrent {
		return nil
	}
	percent := int(math.Round(min(1, *credits.Balance / *credits.Baseline) * 100))
	credits.Balance = credits.Baseline
	amount := rows.Money(credits, false)
	remaining := message(catalogue.Message{Key: "wallet.startingBalance", Params: map[string]any{
		"balance": balance.EN, "percent": strconv.Itoa(percent) + "%", "amount": amount,
	}})
	used := message(catalogue.Message{Key: "wallet.startingBalanceUsed", Params: map[string]any{
		"balance": balance.EN, "percent": strconv.Itoa(100-percent) + "%", "amount": amount,
	}})
	reason := m.reason()
	if m.row.Reason.Code == rows.CodeUsageNotReported {
		reason = rows.Text{}
	}
	return &wire.SurfaceWalletMenu{
		StartingBalance: amount, Percent: percent,
		Remaining: joined(" · ", m.name, remaining, reason),
		Used:      joined(" · ", m.name, used, reason),
	}
}

// The approved hover headings and countdowns have their own column widths. A heading is the short form of the plain period
// alone: a second allowance over it keeps its own name.
func hoverWindowName(m member, w *rows.Window, name rows.Text) rows.Text {
	if planWindow(*w) && !furtherWindow(m, *w) {
		switch w.Role {
		case rows.RoleWeekly:
			name = message(catalogue.Message{Key: "hover.week"})
		case rows.RoleSession:
			name = text("5时额", "5h")
		case rows.RoleMonthly:
			name = message(catalogue.Message{Key: "hover.month"})
		case rows.RoleDaily:
			name = message(catalogue.Message{Key: "hover.daily"})
		}
	}
	return name
}

func (b *builder) hoverWindow(m member, w *rows.Window, window *wire.SurfaceWindow) {
	line := &wire.SurfaceHoverLine{Name: hoverWindowName(m, w, window.Name), Value: plus(window.Value, window.Unit)}
	window.Hover = line
	if m.old() {
		age := b.readingClock().hoverAge(m, w)
		line.Age = &age
	}
	if mcpCount(*w) && w.MCPRemaining != nil {
		line.Value = same(strconv.FormatInt(*w.MCPRemaining, 10))
	} else if *w.RemainingPercent <= 0 && !w.Full && window.Unit == (rows.Text{}) {
		line.Value = message(catalogue.Message{Key: "hover.consumed"})
	}
	if w.OneTime && w.ExpiresAt != nil && w.ExpiresAt.After(b.in.Now) {
		value := b.hoverDuration(w.ExpiresAt)
		line.Detail = localized(
			catalogue.Message{Key: "hover.expires", Params: map[string]any{"value": value.ZH}},
			catalogue.Message{Key: "hover.expires", Params: map[string]any{"value": value.EN}},
		)
	} else if w.Full && *w.RemainingPercent <= 0 {
		line.Detail = text("超额按量", "Overage")
		if w.ResetsAt != nil && w.ResetsAt.After(b.in.Now) {
			value := b.hoverDuration(w.ResetsAt)
			line.Detail = localized(
				catalogue.Message{Key: "hover.overageReset", Params: map[string]any{"value": value.ZH}},
				catalogue.Message{Key: "hover.overageReset", Params: map[string]any{"value": value.EN}},
			)
		}
	} else if w.ResetsAt != nil && w.ResetsAt.After(b.in.Now) {
		value := b.hoverDuration(w.ResetsAt)
		line.Detail = localized(
			catalogue.Message{Key: "hover.resetIn", Params: map[string]any{"value": value.ZH}},
			catalogue.Message{Key: "hover.resetIn", Params: map[string]any{"value": value.EN}},
		)
	}
}

// hoverReserve is the card's one reserve line: the banked resets and the credits of a plan, whichever were read, then the
// first expiry and what limits the figures. It counts from now, also on a card that previews a later instant.
func (b *builder) hoverReserve(m member) *wire.SurfaceReserve {
	b = b.readingClock()
	a, row := m.account, m.row
	switch {
	case m.api(), m.State == rows.QuotaStateFailed, m.keptAfterFailure(),
		row.Consent != rows.ConsentAllowed && row.Consent != rows.ConsentImplicit && row.Consent != rows.ConsentNotRequired,
		a.ValueState != rows.ValueStateCurrent && a.ValueState != rows.ValueStateRetained:
		return nil
	}
	resets := a.ResetCards
	if resets != nil && (resets.State == rows.ResetCardUnknown || resets.Count == nil && resets.EarliestExpiresAt == nil) {
		resets = nil
	}
	credits := a.Credits
	if credits != nil && (credits.Balance == nil || *credits.Balance < 0 || credits.DisplayUntil != nil && !credits.DisplayUntil.After(b.in.Now)) {
		credits = nil
	}
	if resets == nil && credits == nil {
		return nil
	}
	out := &wire.SurfaceReserve{Name: text("储备", "Reserve")}
	parts, notes := []rows.Text{}, []rows.Text{}
	note := func(t rows.Text) {
		if !slices.Contains(notes, t) {
			notes = append(notes, t)
		}
	}
	last := b.lastKnown(m)
	if resets != nil {
		count := same("--")
		if resets.Count != nil {
			count = same(strconv.Itoa(*resets.Count))
		}
		switch {
		case credits != nil:
			parts = append(parts, localized(
				catalogue.Message{Key: "hover.banked", Params: map[string]any{"value": count.ZH}},
				catalogue.Message{Key: "hover.banked", Params: map[string]any{"value": count.EN}},
			))
		case resets.Count != nil:
			parts = append(parts, localized(
				catalogue.Message{Key: "hover.resetCount", Params: map[string]any{"value": count.ZH}},
				catalogue.Message{Key: "hover.resetCount", Params: map[string]any{"value": count.EN}},
			))
		default:
			parts = append(parts, count)
		}
		if expires := resets.EarliestExpiresAt; expires != nil && expires.After(b.in.Now) {
			value := b.hoverDuration(expires)
			note(localized(
				catalogue.Message{Key: "hover.reserveExpiry", Params: map[string]any{"value": value.ZH}},
				catalogue.Message{Key: "hover.reserveExpiry", Params: map[string]any{"value": value.EN}},
			))
		} else if expires != nil {
			note(message(catalogue.Message{Key: "hover.expired"}))
		}
		if resets.State == rows.ResetCardPartial {
			note(message(catalogue.Message{Key: "hover.subset"}))
		}
		if resets.Truncated {
			note(message(catalogue.Message{Key: "hover.truncated"}))
		}
		if last {
			note(lastKnownReading)
		}
	}
	if credits != nil {
		if credits.DisplayUntil != nil {
			b.wake(*credits.DisplayUntil)
		}
		switch {
		case credits.Unit == "money" && credits.Currency != "":
			value := same(rows.MoneySign(credits.Currency) + grouped(*credits.Balance, 2))
			parts = append(parts, localized(
				catalogue.Message{Key: "hover.balance", Params: map[string]any{"value": value.ZH}},
				catalogue.Message{Key: "hover.balance", Params: map[string]any{"value": value.EN}},
			))
		case credits.Unit == "money":
			amount := grouped(*credits.Balance, 2)
			amount = strings.TrimSuffix(strings.TrimRight(amount, "0"), ".")
			value := same(amount)
			parts = append(parts, localized(
				catalogue.Message{Key: "hover.balance", Params: map[string]any{"value": value.ZH}},
				catalogue.Message{Key: "hover.balance", Params: map[string]any{"value": value.EN}},
			))
			note(message(catalogue.Message{Key: "hover.currencyUnknown"}))
		case credits.Unit == "credits":
			value := same(wholeCredits(*credits.Balance))
			parts = append(parts, localized(
				catalogue.Message{Key: "hover.credits", Params: map[string]any{"value": value.ZH}},
				catalogue.Message{Key: "hover.credits", Params: map[string]any{"value": value.EN}},
			))
		default: // an unknown unit is not called credits
			parts = append(parts, same(wholeCredits(*credits.Balance)))
		}
		if last {
			note(lastKnownReading)
		}
	}
	out.Value, out.Expiry = joined(" · ", parts...), joined(" · ", notes...)
	return out
}

// lastKnown: the figures of this account are from before, even while the quota's verdict still counts them: the reading was
// kept, or the row or the account passed its own end. A balance is then never shown as the current one.
func (b *builder) lastKnown(m member) bool {
	b = b.readingClock()
	a, row := m.account, m.row
	if a.ValueState != rows.ValueStateCurrent && a.ValueState != rows.ValueStateRetained {
		return false
	}
	last := a.ValueState == rows.ValueStateRetained || row.State != rows.StateFresh
	for _, until := range []*time.Time{row.ExpiresAt, a.FreshUntil} {
		if until != nil {
			b.wake(*until)
			last = last || !until.After(b.in.Now)
		}
	}
	return last
}

// The scheduled reply supplies the retry promise. Keep the instruction beside it.
func cooldownGuidance(last rows.Failure) *rows.Text {
	if !last.UsesSharedStep() {
		return nil
	}
	var step rows.Text
	switch last.Code {
	case rows.CodeNetwork:
		step = message(catalogue.Message{Key: "hover.checkConnection"})
	case rows.CodeKeychainTemporarilyUnavailable, rows.CodeTimeout, rows.CodeHTTP429, rows.CodeHTTP5xx:
		step = message(catalogue.Message{Key: "hover.noAction"})
	case rows.CodeRPCError, rows.CodeClosed:
		step = message(catalogue.Message{Key: "hover.reopenTool"})
	default:
		return nil
	}
	return &step
}

// stepBeside is the step of a failure without the cause that stands beside it.
func stepBeside(last rows.Failure, cause rows.Text) rows.Text {
	if last.NextStep == nil {
		return rows.Text{}
	}
	step := *last.NextStep
	if strings.HasPrefix(step.EN, cause.EN+" · ") && strings.HasPrefix(step.ZH, cause.ZH+" · ") {
		step = text(strings.TrimPrefix(step.ZH, cause.ZH+" · "), strings.TrimPrefix(step.EN, cause.EN+" · "))
	}
	return step
}

// hoverSpend is an estimate at list price from local history, which a kept balance reading does not make old. Today has
// its cents; the week has them only when there are any.
func hoverSpend(m member, amounts map[string]float64, today bool) rows.Text {
	if m.account.SubscriptionRef == nil {
		return rows.Text{}
	}
	const cent = 0.01
	usd, ok := amounts[*m.account.SubscriptionRef]
	switch {
	case !ok || usd < 0 || math.IsInf(usd, 0) || math.IsNaN(usd):
		return rows.Text{}
	case usd > 0 && usd < cent:
		return message(catalogue.Message{Key: "hover.lessThan", Params: map[string]any{"amount": strconv.FormatFloat(cent, 'f', 2, 64)}})
	case !today && usd >= 999.5:
		// The seven-day estimate uses the Usage page's compact thousands and millions.
		if usd >= 999500 {
			return message(catalogue.Message{Key: "hover.millions", Params: map[string]any{"amount": strconv.FormatFloat(usd/1e6, 'g', 2, 64)}})
		}
		digits := 2
		if usd >= 100000 {
			digits = 3
		}
		return message(catalogue.Message{Key: "hover.thousands", Params: map[string]any{"amount": strconv.FormatFloat(usd/1000, 'g', digits, 64)}})
	case !today && usd == math.Trunc(usd):
		return message(catalogue.Message{Key: "hover.price", Params: map[string]any{"amount": strconv.FormatFloat(usd, 'f', 0, 64)}})
	}
	return message(catalogue.Message{Key: "hover.price", Params: map[string]any{"amount": strconv.FormatFloat(usd, 'f', 2, 64)}})
}

var lastKnownReading = message(catalogue.Message{Key: "hover.lastKnownReading"})

// wholeCredits writes no fraction of a credit, and never calls a rest of one nothing.
func wholeCredits(v float64) string {
	if v > 0 && v < 1 {
		return "<1"
	}
	return grouped(v, 0)
}

// grouped writes an amount with thousands separators, rounded half up as it is read and not as it is stored.
func grouped(v float64, decimals int) string {
	exact, _ := new(big.Rat).SetString(strconv.FormatFloat(v, 'f', -1, 64))
	out := exact.FloatString(decimals)
	whole := strings.IndexByte(out, '.')
	if whole < 0 {
		whole = len(out)
	}
	for i := whole - 3; i > 0; i -= 3 {
		out = out[:i] + "," + out[i:]
	}
	return out
}

// A kept cause is worded alongside the age of its own last reading. Wake
// at the next change of unit or count even if the percentage does not move.
func (b *builder) keptReason(at time.Time, cause rows.Text) rows.Text {
	age := max(0, b.in.Now.Sub(at))
	unit, label := time.Minute, message(catalogue.Message{Key: "hover.minute"})
	if age >= 48*time.Hour {
		unit, label = 24*time.Hour, text("天", "d")
	} else if age >= time.Hour {
		unit, label = time.Hour, message(catalogue.Message{Key: "hover.hour"})
	}
	b.wake(at.Add((age/unit + 1) * unit))
	when := message(catalogue.Message{Key: "hover.underMinute"})
	if age >= time.Minute {
		when = localized(
			catalogue.Message{Key: "hover.elapsed", Params: map[string]any{"count": same(strconv.Itoa(int(age / unit))).ZH, "unit": label.ZH}},
			catalogue.Message{Key: "hover.elapsed", Params: map[string]any{"count": same(strconv.Itoa(int(age / unit))).EN, "unit": label.EN}},
		)
	}
	return localized(
		catalogue.Message{Key: "hover.cause", Params: map[string]any{"age": when.ZH, "reason": cause.ZH}},
		catalogue.Message{Key: "hover.cause", Params: map[string]any{"age": when.EN, "reason": cause.EN}},
	)
}

// The compact card keeps its D504 and D514 lines. The forecast is already
// admitted by the quota verdict. Full windows may run over.
func (b *builder) secondLine(m member, w *rows.Window) *wire.SurfaceSecondLine {
	if m.old() || m.display(w).State == rows.QuotaStateStale {
		return nil
	}
	if *w.RemainingPercent <= 0 {
		if w.Full {
			return nil
		}
		return &wire.SurfaceSecondLine{Kind: "usedUp", Text: message(catalogue.Message{Key: "hover.usedUp"})}
	}
	if d := m.display(w); d.State == rows.QuotaStateRunsOut && d.RunsOutAt != nil && d.RunsOutAt.After(b.in.Now) {
		n := b.minutesLeft(*d.RunsOutAt)
		duration := fmt.Sprintf("%dm", n)
		if n >= 1440 {
			duration = fmt.Sprintf("%dd%dh", n/1440, n%1440/60)
		} else if n >= 60 {
			duration = fmt.Sprintf("%dh%02d", n/60, n%60)
		}
		value := same(duration)
		return &wire.SurfaceSecondLine{Kind: "estimate", Text: localized(
			catalogue.Message{Key: "hover.estimate", Params: map[string]any{"value": value.ZH}},
			catalogue.Message{Key: "hover.estimate", Params: map[string]any{"value": value.EN}},
		)}
	}
	if (w.Role == rows.RoleWeekly || w.Role == rows.RoleMonthly) && *w.RemainingPercent >= 25 && w.ResetsAt != nil && w.ResetsAt.After(b.in.Now) {
		b.wake(w.ResetsAt.Add(-12 * time.Hour))
		if w.ResetsAt.Sub(b.in.Now) <= 12*time.Hour {
			return &wire.SurfaceSecondLine{Kind: "plenty", Text: message(catalogue.Message{Key: "hover.plenty"})}
		}
	}
	return nil
}

func (b *builder) hoverClock(at time.Time) rows.Text {
	if b.daysSince(at) == 1 {
		return text("昨天", "yesterday")
	}
	return b.timeOrDate(at)
}

// The header's age, including the next instant when its word or count changes (DOCK-3.8-50).
func (b *builder) hoverHeaderAge(at *time.Time) rows.Text {
	if at == nil || at.Before(time.Unix(1577836800, 0)) || at.After(b.in.Now) {
		return message(catalogue.Message{Key: "hover.timeUnknown"})
	}
	age := b.in.Now.Sub(*at)
	if age > 30*24*time.Hour {
		return message(catalogue.Message{Key: "hover.overMonth"})
	}
	unit := time.Minute
	if age >= 48*time.Hour {
		unit = 24 * time.Hour
	} else if age >= time.Hour {
		unit = time.Hour
	}
	b.wake(at.Add((age/unit + 1) * unit))
	if age < time.Minute {
		return message(catalogue.Message{Key: "hover.justNow"})
	}
	count := strconv.Itoa(int(age / unit))
	switch unit {
	case 24 * time.Hour:
		return message(catalogue.Message{Key: "hover.updatedDays", Params: map[string]any{"count": count}})
	case time.Hour:
		return message(catalogue.Message{Key: "hover.updatedHours", Params: map[string]any{"count": count}})
	default:
		return message(catalogue.Message{Key: "hover.updatedMinutes", Params: map[string]any{"count": count}})
	}
}

// A legacy account without window sources has only the account's own reading time.
func (b *builder) hoverReadAt(m member, w *rows.Window) *time.Time {
	at := m.account.ObservedAt
	if c := m.account.Credits; m.api() && c != nil && c.Unit == "money" && c.ObservedAt != nil {
		at = c.ObservedAt
	} else if !m.api() && w != nil && w.ObservedAt != nil && slices.ContainsFunc(m.account.Windows, func(w rows.Window) bool {
		return w.Source != nil
	}) {
		at = w.ObservedAt
	}
	if at == nil || at.After(b.in.Now) {
		return nil
	}
	return at
}

// hoverLastOK dates the last good reading beside a cause.
func (b *builder) hoverLastOK(m member, w *rows.Window) rows.Text {
	at := b.hoverReadAt(m, w)
	// The saved date can explain a failed read, never admit a figure or date another account.
	if at == nil && w == nil && m.account.SubscriptionRef != nil && *m.account.SubscriptionRef == m.id &&
		(m.row.Consent == rows.ConsentAllowed || m.row.Consent == rows.ConsentImplicit || m.row.Consent == rows.ConsentNotRequired) &&
		m.account.LastFailure != nil &&
		b.in.Params.Seen != nil && slices.Contains(*b.in.Params.Seen, m.id) {
		for _, read := range b.in.Params.LastReads {
			if read.MemberID == m.id && !read.At.After(b.in.Now) {
				at = &read.At
				break
			}
		}
	}
	if at == nil {
		return rows.Text{}
	}
	value := b.hoverClock(*at)
	return localized(
		catalogue.Message{Key: "hover.lastOk", Params: map[string]any{"value": value.ZH}},
		catalogue.Message{Key: "hover.lastOk", Params: map[string]any{"value": value.EN}},
	)
}

// hoverAge is the age of the figure alone; a failure has its own sentence. A wallet's mark already says "last".
func (b *builder) hoverAge(m member, w *rows.Window) rows.Text {
	at := b.hoverReadAt(m, w)
	if at == nil {
		if m.api() {
			return rows.Text{}
		}
		return message(catalogue.Message{Key: "hover.unknownReadTime"})
	}
	if b.in.Now.Sub(*at) < time.Hour {
		return b.minutesAgo(*at)
	}
	clock := b.hoverClock(*at)
	if m.api() {
		return clock
	}
	return localized(
		catalogue.Message{Key: "hover.lastAt", Params: map[string]any{"value": clock.ZH}},
		catalogue.Message{Key: "hover.lastAt", Params: map[string]any{"value": clock.EN}},
	)
}

// minutesAgo is the age of a reading taken within the hour.
func (b *builder) minutesAgo(at time.Time) rows.Text {
	minutes := int(b.in.Now.Sub(at) / time.Minute)
	b.wake(at.Add(time.Duration(minutes+1) * time.Minute))
	value := strconv.Itoa(max(1, minutes))
	return message(catalogue.Message{Key: "hover.readMinutes", Params: map[string]any{"value": value}})
}

// A kept balance gives one reading time: how long ago within the hour, then when it was read.
func (b *builder) walletAge(m member, w *rows.Window) rows.Text {
	at := b.hoverReadAt(m, w)
	switch {
	case at == nil:
		return lastKnownReading
	case b.in.Now.Sub(*at) < time.Hour:
		return b.hoverAge(m, w)
	}
	value := b.hoverClock(*at)
	return localized(
		catalogue.Message{Key: "hover.walletAge", Params: map[string]any{"value": value.ZH}},
		catalogue.Message{Key: "hover.walletAge", Params: map[string]any{"value": value.EN}},
	)
}

func (b *builder) hoverDuration(at *time.Time) rows.Text {
	span := b.span(at)
	if b.minutesLeft(*at) >= 1440 {
		if i := strings.Index(span.EN, "h "); i >= 0 {
			span.EN = span.EN[:i+1]
		}
		if i := strings.Index(span.ZH, "时"); i >= 0 {
			span.ZH = span.ZH[:i+len("时")]
		}
	} else if b.minutesLeft(*at) < 60 {
		span.ZH = strings.TrimSuffix(span.ZH, "分") + " 分钟"
	}
	return span
}

func (b *builder) hoverReturn(c *wire.SurfaceCard, at *time.Time) {
	if at == nil || !at.After(b.in.Now) {
		c.Basis = message(catalogue.Message{Key: "hover.resetUnknown"})
		return
	}
	value := b.hoverDuration(at)
	c.Conclusion = plus(c.Conclusion, localized(
		catalogue.Message{Key: "hover.returnIn", Params: map[string]any{"value": value.ZH}},
		catalogue.Message{Key: "hover.returnIn", Params: map[string]any{"value": value.EN}},
	))
}

func (b *builder) hoverReset(at *time.Time) rows.Text {
	if at == nil || !at.After(b.in.Now) {
		return rows.Text{}
	}
	clock := b.when(*at, false)
	if at.Sub(b.in.Now) >= 7*24*time.Hour {
		local := at.In(b.in.Zone)
		clock = text(local.Format("1/2 15:04"), local.Format("Jan 2 15:04"))
	} else if b.daysSince(*at) != 0 {
		local := at.In(b.in.Zone)
		clock = text(strings.TrimPrefix(weekdaysZH[local.Weekday()], "周")+" "+local.Format("15:04"), local.Format("Mon 15:04"))
	}
	return localized(
		catalogue.Message{Key: "hover.resetAt", Params: map[string]any{"duration": b.hoverDuration(at).ZH, "time": clock.ZH}},
		catalogue.Message{Key: "hover.resetAt", Params: map[string]any{"duration": b.hoverDuration(at).EN, "time": clock.EN}},
	)
}

// furtherWindow: one of several plan quotas over one period, which its own name tells apart ("Weekly 2", Kiro's "Agent").
func furtherWindow(m member, w rows.Window) bool {
	return planWindow(w) && !rows.PeriodNamed(w) && m.windowName(w) == w.Label
}

func hoverName(m member, w *rows.Window) rows.Text {
	if furtherWindow(m, *w) {
		return text(w.Label.ZH+" ", w.Label.EN)
	}
	switch w.Role {
	case rows.RoleWeekly:
		return message(catalogue.Message{Key: "hover.weekly"})
	case rows.RoleSession:
		return message(catalogue.Message{Key: "hover.sessionName"})
	case rows.RoleMonthly:
		return message(catalogue.Message{Key: "hover.monthly"})
	case rows.RoleDaily:
		return message(catalogue.Message{Key: "hover.dailyName"})
	}
	return m.windowName(*w)
}

// oldMonthly is the month's amount of credits with its own reading time, once the verdict holds that window as old,
// whatever the week of the same account says (#4697). It is a line below the quotas, also where the card has none of
// them. A card that is old as a whole keeps the amount in its headline, which it greys and dates by the account's
// reading: only an amount read with it, not one read before it. The account's own verdict is asked, as provable leaves
// an old window out of the member.
func (b *builder) oldMonthly(m member, c *wire.SurfaceCard) *wire.SurfaceOldAmount {
	headline := len(c.Windows) == 0 && !strings.HasPrefix(c.Conclusion.EN, "? ")
	if c.ReadingState == "loading" || c.ReadingState == "error" {
		return nil
	}
	live := b.readingClock()
	verdict := live.verdict(m.account.QuotaDisplay)
	for _, w := range m.account.Windows {
		if w.Role != rows.RoleMonthly || w.LimitKey != "credits" || w.RemainingPercent != nil || w.UsedCredits == nil {
			continue
		}
		end := w.DisplayUntil
		if end == nil {
			end = w.ResetsAt
		}
		old := slices.ContainsFunc(verdict.Windows, func(d rows.QuotaWindowDisplay) bool { return d.ID == w.ID && kept(&d) })
		before := w.ObservedAt != nil && m.account.ObservedAt != nil && w.ObservedAt.Before(*m.account.ObservedAt)
		if !old || end != nil && !end.After(b.in.Now) || headline && c.Dimmed && !before {
			return nil
		}
		read := message(catalogue.Message{Key: "hover.unknownReadTime"})
		if at := w.ObservedAt; at != nil && live.in.Now.Sub(*at) < time.Hour {
			read = live.minutesAgo(*at)
		} else if at != nil {
			clock := live.hoverClock(*at)
			read = localized(
				catalogue.Message{Key: "hover.walletAge", Params: map[string]any{"value": clock.ZH}},
				catalogue.Message{Key: "hover.walletAge", Params: map[string]any{"value": clock.EN}},
			)
		}
		amount := creditAmount(*w.UsedCredits)
		return &wire.SurfaceOldAmount{Read: read, Text: monthlyWas(amount, read)}
	}
	return nil
}

// monthlyWas is the sentence of an old month's amount; English counts one credit in the singular.
func monthlyWas(amount string, read rows.Text) rows.Text {
	if amount == "1" {
		return localized(
			catalogue.Message{Key: "hover.monthlyWasOne", Params: map[string]any{"amount": amount, "read": read.ZH}},
			catalogue.Message{Key: "hover.monthlyWasOne", Params: map[string]any{"amount": amount, "read": read.EN}},
		)
	}
	return localized(
		catalogue.Message{Key: "hover.monthlyWas", Params: map[string]any{"amount": amount, "read": read.ZH}},
		catalogue.Message{Key: "hover.monthlyWas", Params: map[string]any{"amount": amount, "read": read.EN}},
	)
}
