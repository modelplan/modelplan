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
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// hover uses the tile's member, including its preview instant and its own failure.
// The card's large bar always counts what is left, even when the tile counts usage.
func (b *builder) hover(m member, c *wire.SurfaceCard) {
	c.KeptReason = c.Reason
	c.HoverReserve = b.hoverReserve(m)
	c.ReadingState = "ok"
	switch {
	case c.Cause != (rows.Text{}) && m.account.ValueState == rows.ValueStateRetained && m.account.ObservedAt != nil:
		c.ReadingState = "errorLastGood"
		c.KeptReason = b.keptReason(*m.account.ObservedAt, c.Cause)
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
	c.HeldMenuLine = joined(" · ", m.name, text("上次读数", "Last reading"))
	c.HeldUsedMenuLine = c.HeldMenuLine
	c.Plan = planName(m)
	if m.api() {
		c.Plan = same("API")
	}
	if m.runningUntil != nil && !m.old() && b.in.Params.At == nil {
		c.StateLabel = text("运行中", "running")
	}
	if m.row.State == rows.StatePending && !m.waiting {
		c.ReadingState, c.Conclusion, c.HoverReserve = "loading", text("正在读取…", "Reading…"), nil
		c.HeaderAge = c.Conclusion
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
		c.HeaderAge = b.hoverHeaderAge(b.hoverReadAt(m, w))
	}
	var amount, remaining, used rows.Text
	if w != nil {
		amount = same(strconv.Itoa(int(math.Round(*w.RemainingPercent))) + "%")
		remaining = wordf("剩余 %s", "Remaining %s", amount)
		used = wordf("已用 %s", "Used %s", same(strconv.Itoa(int(math.Round(100-*w.RemainingPercent)))+"%"))
		c.HeldMenuLine = joined(" · ", c.HeldMenuLine, remaining)
		c.HeldUsedMenuLine = joined(" · ", c.HeldUsedMenuLine, used)
		overage := w.Full && *w.RemainingPercent <= 0 && !m.old()
		if !keptModel && !overage {
			c.LegendQuota = wordf("额度剩 %s", "quota left %s", amount)
			if !m.old() && (m.blocker == nil || m.returnsAt != nil) &&
				w.ResetsAt != nil && w.ResetsAt.After(b.in.Now) && w.DurationSeconds != nil && *w.DurationSeconds > 0 {
				share := min(1, float64(b.minutesLeft(*w.ResetsAt)*60)/float64(*w.DurationSeconds))
				left := same(strconv.Itoa(int(math.Round(share*100))) + "%")
				c.LegendTime = wordf("本周期时间剩 %s", "time left %s", left)
			}
		}
	}
	if c.Cause != (rows.Text{}) && c.Balance != (rows.Text{}) && failure(m).Code == rows.CodeNetwork {
		c.Conclusion = wordf("%s 钱包余额", "%s Wallet balance", c.Balance)
		c.Basis = b.hoverAge(m, w)
		if c.HeldNote != (rows.Text{}) {
			c.Basis = b.walletAge(m, w)
		}
		c.MenuLine = joined(" · ", m.name, c.Balance, c.Cause)
		c.UsedMenuLine = c.MenuLine
		return
	}
	if c.Cause != (rows.Text{}) {
		c.LastOK = b.hoverLastOK(m, w)
		c.WrapBasis = true
		c.Conclusion = joined(" · ", c.Cause, c.LastOK)
		last := failure(m)
		step := stepBeside(last, c.Cause)
		c.Guidance = step
		if m.row.State == rows.StateNeedsKeychain && m.row.ID == "claude" {
			c.ActionLabel = text("允许读取", "Allow reading")
		} else if last.Class != rows.ClassNotApplicable && m.row.State != rows.StateNeedsKeychain &&
			(w != nil || last.Class != rows.ClassUserMustAct || last.Code == rows.CodeLoginExpired) {
			c.ActionLabel = text("重新读取", "Read again")
		}
		if last.Class == rows.ClassUserMustAct || last.Class == rows.ClassNotApplicable {
			c.Conclusion = plus(same("? "), c.Conclusion)
		} else if w != nil {
			c.Basis = c.Conclusion
			c.Conclusion = wordf("%s上次剩 %s", "%s was %s", hoverName(m, w), amount)
			if keptModel {
				c.Conclusion = m.headline().Text
			}
		}

		c.MenuLine = joined(" · ", m.name, remaining, c.Cause, step)
		c.UsedMenuLine = joined(" · ", m.name, used, c.Cause, step)
		return
	}
	c.MenuLine = joined(" · ", m.name, remaining, c.Reason)
	c.UsedMenuLine = joined(" · ", m.name, used, c.Reason)
	switch {
	case m.waiting:
		c.Conclusion = text("等你同意", "Waiting for consent")
		c.Basis = text("点这一格，看要读什么", "Click to see what would be read")
		if m.row.NextStep != nil {
			c.Guidance = m.row.NextStep.Text
		}
	case c.Balance != (rows.Text{}):
		c.Conclusion = wordf("%s 钱包余额", "%s Wallet balance", c.Balance)
		c.Basis = text("按量付费 · 没有重置", "Pay as you go · No reset")
		if c.HeldNote != (rows.Text{}) {
			c.Basis = b.walletAge(m, w)
		}
	case m.api():
		c.Conclusion = text("按量付费，没有额度", "pay as you go")
		if today := hoverSpend(m, b.in.SpentToday, true); today != (rows.Text{}) {
			c.Conclusion = wordf("今天 %s", "Today %s", today)
		}
		week := hoverSpend(m, b.in.SpentSevenDays, false)
		if week != (rows.Text{}) {
			c.Basis = wordf("7天 %s", "7 days %s", week)
		}
		// Spend alone is no reading of the account, so the header dates nothing (#4318).
		spent := week != (rows.Text{}) || hoverSpend(m, b.in.SpentToday, true) != (rows.Text{})
		if spent && m.account.ValueState == rows.ValueStateNone && m.account.Credits == nil {
			c.HeaderAge = rows.Text{}
		}
		if c.Conclusion != text("按量付费，没有额度", "pay as you go") {
			c.Basis = joined(" · ", c.Basis, text("按量付费，没有额度", "pay as you go"))
		}
	case m.headline() != nil:
		said := m.headline()
		c.Conclusion = said.Text
		if keptModel {
			c.Basis = b.hoverAge(m, w)
		} else if w != nil && said.State == rows.QuotaStateUsedUp {
			b.hoverReturn(c, w.ResetsAt)
		} else if w != nil {
			c.Basis = b.hoverReset(w.ResetsAt)
		}
	case w == nil && (m.old() || m.withheld):
		c.Conclusion = text("上次读数", "Last reading")
		c.Basis = b.hoverAge(m, w)
	case w == nil:
		c.Conclusion = text("还没有额度读数", "No quota reading")
		c.Basis = c.Reason
		if last := failure(m); c.ReadingState == "error" && last.Code == rows.CodeOK {
			// A successful read without a usable quota says when it was, not that it succeeded.
			c.Basis = text("还没读取", "Not read yet")
			c.HeaderAge = c.Basis
			if at := b.hoverReadAt(m, w); at != nil {
				c.Basis = b.hoverAge(m, w)
			}
		} else if c.ReadingState == "error" {
			c.LastOK, c.WrapBasis = b.hoverLastOK(m, w), true
			c.Basis = joined(" · ", c.Reason, c.LastOK)
			if at := b.hoverReadAt(m, w); at != nil && b.in.Now.Sub(*at) < time.Hour {
				c.Basis = joined(" · ", c.Reason, b.hoverAge(m, w))
			}
			c.Guidance = stepBeside(last, c.Reason)
			if last.Class != rows.ClassUserMustAct && last.Class != rows.ClassNotApplicable {
				c.ActionLabel = text("重新读取", "Read again")
			}
		} else if slices.ContainsFunc(m.counts(), func(w *rows.Window) bool { return w.MCPRemaining != nil }) {
			// A call count alone is dated: "Reading available" would deny the line above it (#3278).
			c.Basis = b.hoverHeaderAge(nil)
			if b.hoverReadAt(m, w) != nil {
				c.Basis = b.hoverAge(m, w)
			}
		}
	case m.old():
		c.Conclusion = wordf("%s上次剩 %s", "%s was %s", hoverName(m, w), amount)
		c.Basis = b.hoverAge(m, w)
	case m.blocker != nil:
		c.Conclusion = wordf("%s已用完", "%s used up", hoverName(m, w))
		b.hoverReturn(c, m.returnsAt)
	case m.risk() && w.ResetsAt == nil:
		c.Conclusion = wordf("预计 %s 后用完", "Est. out in %s", b.hoverDuration(m.runsOutAt))
	case m.risk() && w.ResetsAt != nil:
		gap := rows.EarlyGap(w.ResetsAt.Sub(*m.runsOutAt))
		c.Conclusion = wordf("! %s预计早用完约 %s", "! %s out ~%s early", hoverName(m, w), gap)
		c.Basis = wordf("%s后恢复", "Back in %s", b.hoverDuration(w.ResetsAt))
	case w.Full && *w.RemainingPercent <= 0:
		c.Conclusion = text("超额按量", "Overage")
		if w.ResetsAt != nil && w.ResetsAt.After(b.in.Now) {
			c.Conclusion = wordf("超额按量 · %s后恢复", "Overage · resets in %s", b.hoverDuration(w.ResetsAt))
		}
	case m.lasts():
		c.Conclusion = wordf("%s够用到下次重置", "%s lasts to its reset", hoverName(m, w))
		c.Basis = b.hoverReset(w.ResetsAt)
	default:
		// card-cannot-tell (#4257): no forecast claims neither way, and the headline may take two lines.
		c.Conclusion = text("暂时无法估算", "Can't tell yet if it will last")
		c.Basis, c.WrapBasis = b.hoverReset(w.ResetsAt), true
	}
}

// The approved hover headings and countdowns have their own column widths. A heading is the short form of the plain period
// alone: a second allowance over it keeps its own name.
func (b *builder) hoverWindow(m member, w *rows.Window, window *wire.SurfaceWindow) {
	line := &wire.SurfaceHoverLine{Name: window.Name, Value: plus(window.Value, window.Unit)}
	window.Hover = line
	if m.old() {
		age := b.hoverAge(m, w)
		line.Age = &age
	}
	if planWindow(*w) && !furtherWindow(m, *w) {
		switch w.Role {
		case rows.RoleWeekly:
			line.Name = text("周额", "Week")
		case rows.RoleSession:
			line.Name = text("5时额", "5h")
		case rows.RoleMonthly:
			line.Name = text("月额", "Month")
		case rows.RoleDaily:
			line.Name = text("日额", "Daily")
		}
	}
	if mcpCount(*w) && w.MCPRemaining != nil {
		line.Value = same(strconv.FormatInt(*w.MCPRemaining, 10))
	} else if *w.RemainingPercent <= 0 && !w.Full && window.Unit == (rows.Text{}) {
		line.Value = text("用完", "used")
	}
	if w.OneTime && w.ExpiresAt != nil && w.ExpiresAt.After(b.in.Now) {
		line.Detail = wordf("%s后到期", "Expires in %s", b.hoverDuration(w.ExpiresAt))
	} else if w.Full && *w.RemainingPercent <= 0 {
		line.Detail = text("超额按量", "Overage")
		if w.ResetsAt != nil && w.ResetsAt.After(b.in.Now) {
			line.Detail = wordf("超额按量 · %s后恢复", "Overage · resets in %s", b.hoverDuration(w.ResetsAt))
		}
	} else if w.ResetsAt != nil && w.ResetsAt.After(b.in.Now) {
		line.Detail = wordf("%s后", "in %s", b.hoverDuration(w.ResetsAt))
	}
}

// hoverReserve is the card's one reserve line: the banked resets and the credits of a plan, whichever were read, then the
// first expiry and what limits the figures. It counts from now, also on a card that previews a later instant.
func (b *builder) hoverReserve(m member) *wire.SurfaceReserve {
	if b.live != nil {
		b = b.live
	}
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
			parts = append(parts, wordf("额外重置 %s", "Banked resets %s", count))
		case resets.Count != nil:
			parts = append(parts, wordf("%s 次", "%s", count))
		default:
			parts = append(parts, count)
		}
		if expires := resets.EarliestExpiresAt; expires != nil && expires.After(b.in.Now) {
			note(wordf("%s后到期", "expires in %s", b.hoverDuration(expires)))
		} else if expires != nil {
			note(text("已到期", "expired"))
		}
		if resets.State == rows.ResetCardPartial {
			note(text("只含已给出的部分", "Reported subset"))
		}
		if resets.Truncated {
			note(text("明细没有列全", "Details truncated"))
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
			parts = append(parts, wordf("余额 %s", "Balance %s", same(rows.MoneySign(credits.Currency)+grouped(*credits.Balance, 2))))
		case credits.Unit == "money":
			amount := grouped(*credits.Balance, 2)
			amount = strings.TrimSuffix(strings.TrimRight(amount, "0"), ".")
			parts = append(parts, wordf("余额 %s", "Balance %s", same(amount)))
			note(text("未说明币种", "Currency not reported"))
		case credits.Unit == "credits":
			parts = append(parts, wordf("点数 %s", "Credits %s", same(wholeCredits(*credits.Balance))))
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
	if b.live != nil {
		b = b.live
	}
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
	usd, ok := amounts[*m.account.SubscriptionRef]
	switch {
	case !ok || usd < 0 || math.IsInf(usd, 0) || math.IsNaN(usd):
		return rows.Text{}
	case usd > 0 && usd < 0.01:
		return same("<$0.01")
	case !today && usd >= 999.5:
		// The seven-day estimate uses the Usage page's compact thousands and millions.
		if usd >= 999500 {
			return same("≈$" + strconv.FormatFloat(usd/1e6, 'g', 2, 64) + "M")
		}
		digits := 2
		if usd >= 100000 {
			digits = 3
		}
		return same("≈$" + strconv.FormatFloat(usd/1000, 'g', digits, 64) + "k")
	case !today && usd == math.Trunc(usd):
		return same("≈$" + strconv.FormatFloat(usd, 'f', 0, 64))
	}
	return same("≈$" + strconv.FormatFloat(usd, 'f', 2, 64))
}

var lastKnownReading = text("上次读数", "Last known reading")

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
	unit, label := time.Minute, text("分钟", "m")
	if age >= 48*time.Hour {
		unit, label = 24*time.Hour, text("天", "d")
	} else if age >= time.Hour {
		unit, label = time.Hour, text("小时", "h")
	}
	b.wake(at.Add((age/unit + 1) * unit))
	when := text("不到 1 分钟前", "under a minute ago")
	if age >= time.Minute {
		when = wordf("%s %s前", "%s%s ago", same(strconv.Itoa(int(age/unit))), label)
	}
	return wordf("上次成功读取：%s · 原因：%s", "Last good reading %s · cause: %s", when, cause)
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
		return &wire.SurfaceSecondLine{Kind: "usedUp", Text: text("已用完", "used up")}
	}
	if d := m.display(w); d.State == rows.QuotaStateRunsOut && d.RunsOutAt != nil && d.RunsOutAt.After(b.in.Now) {
		n := b.minutesLeft(*d.RunsOutAt)
		duration := fmt.Sprintf("%dm", n)
		if n >= 1440 {
			duration = fmt.Sprintf("%dd%dh", n/1440, n%1440/60)
		} else if n >= 60 {
			duration = fmt.Sprintf("%dh%02d", n/60, n%60)
		}
		return &wire.SurfaceSecondLine{Kind: "estimate", Text: wordf("预计 %s 后用完", "est. out in %s", same(duration))}
	}
	if (w.Role == rows.RoleWeekly || w.Role == rows.RoleMonthly) && *w.RemainingPercent >= 25 && w.ResetsAt != nil && w.ResetsAt.After(b.in.Now) {
		b.wake(w.ResetsAt.Add(-12 * time.Hour))
		if w.ResetsAt.Sub(b.in.Now) <= 12*time.Hour {
			return &wire.SurfaceSecondLine{Kind: "plenty", Text: text("临近重置，余量充足", "Resets soon · plenty left")}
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
		return text("读数时间未知", "Reading time unknown")
	}
	age := b.in.Now.Sub(*at)
	if age > 30*24*time.Hour {
		return text("超过 30 天前更新", "Updated over 30 days ago")
	}
	unit, zh, en := time.Minute, "%s 分钟前更新", "Updated %s min ago"
	if age >= 48*time.Hour {
		unit, zh, en = 24*time.Hour, "%s 天前更新", "Updated %s d ago"
	} else if age >= time.Hour {
		unit, zh, en = time.Hour, "%s 小时前更新", "Updated %s h ago"
	}
	b.wake(at.Add((age/unit + 1) * unit))
	if age < time.Minute {
		return text("刚刚更新", "Updated just now")
	}
	return wordf(zh, en, same(strconv.Itoa(int(age/unit))))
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
	return wordf("上次成功 %s", "last ok %s", b.hoverClock(*at))
}

// hoverAge is the age of the figure alone; a failure has its own sentence. A wallet's mark already says "last".
func (b *builder) hoverAge(m member, w *rows.Window) rows.Text {
	at := b.hoverReadAt(m, w)
	if at == nil {
		if m.api() {
			return rows.Text{}
		}
		return text("读取时间未知", "read time unknown")
	}
	age := b.in.Now.Sub(*at)
	if age < time.Hour {
		minutes := int(age / time.Minute)
		b.wake(at.Add(time.Duration(minutes+1) * time.Minute))
		return wordf("%s 分钟前读到", "read %s min ago", same(strconv.Itoa(max(1, minutes))))
	}
	clock := b.hoverClock(*at)
	if m.api() {
		return clock
	}
	return wordf("上次 %s", "last %s", clock)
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
	return wordf("上次读数 %s", "Last read %s", b.hoverClock(*at))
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
		c.Basis = text("恢复时间未知", "Reset time unknown")
		return
	}
	c.Conclusion = plus(c.Conclusion, wordf("，%s后恢复", ", back in %s", b.hoverDuration(at)))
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
	return wordf("%s后恢复 · %s", "resets in %s · %s", b.hoverDuration(at), clock)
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
		return text("周额度", "Weekly")
	case rows.RoleSession:
		return text("5时额", "5-hour")
	case rows.RoleMonthly:
		return text("月额度", "Monthly")
	case rows.RoleDaily:
		return text("日额度", "Daily")
	}
	return m.windowName(*w)
}
