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
	if c.Dimmed {
		c.HeldNote = lastKnownReading
	}
	c.DimmedHeadline = c.Dimmed && c.Balance != (rows.Text{})
	c.HeldMenuLine = joined(" · ", m.name, text("上次读数", "Last reading"))
	c.Plan = planName(m)
	if m.api() {
		c.Plan = same("API")
	}
	if m.runningUntil != nil && !m.old() && b.in.Params.At == nil {
		c.StateLabel = text("运行中", "running")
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
	var amount rows.Text
	if w != nil {
		amount = same(strconv.Itoa(int(math.Round(*w.RemainingPercent))) + "%")
		c.HeldMenuLine = joined(" · ", c.HeldMenuLine, amount)
		keptModel := m.old() && m.headline() != nil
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
		c.Basis = joined(" · ", c.HeldNote, b.hoverAge(m))
		c.MenuLine = joined(" · ", m.name, c.Balance, c.Cause)
		return
	}
	if c.Cause != (rows.Text{}) {
		if w != nil && w.ObservedAt != nil && !w.ObservedAt.After(b.in.Now) {
			c.LastOK = wordf("上次成功 %s", "last ok %s", b.hoverClock(*w.ObservedAt))
		}
		c.WrapBasis = true
		c.Conclusion = joined(" · ", c.Cause, c.LastOK)
		last := failure(m)
		step := rows.Text{}
		if last.NextStep != nil {
			step = *last.NextStep
		}
		if strings.HasPrefix(step.EN, c.Cause.EN+" · ") && strings.HasPrefix(step.ZH, c.Cause.ZH+" · ") {
			step = text(strings.TrimPrefix(step.ZH, c.Cause.ZH+" · "), strings.TrimPrefix(step.EN, c.Cause.EN+" · "))
		}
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
		}

		c.MenuLine = joined(" · ", m.name, amount, c.Cause, step)
		return
	}
	c.MenuLine = joined(" · ", m.name, amount, c.Reason)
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
		if m.old() {
			c.Basis = joined(" · ", c.HeldNote, b.hoverAge(m))
		}
	case m.api():
		c.Conclusion = text("按量付费，没有额度", "pay as you go")
		if today := b.spend(m, b.in.SpentToday); today != (rows.Text{}) {
			c.Conclusion = wordf("今天 %s", "Today %s", today)
		}
		if week := b.spend(m, b.in.SpentSevenDays); week != (rows.Text{}) {
			c.Basis = wordf("7天 %s", "7 days %s", week)
		}
		if c.Conclusion != text("按量付费，没有额度", "pay as you go") {
			c.Basis = joined(" · ", c.Basis, text("按量付费，没有额度", "pay as you go"))
		}
	case m.headline() != nil:
		said := m.headline()
		c.MainWindowID, c.Conclusion = said.WindowID, said.Text
		if m.old() {
			c.MainWindowID = ""
		} else if w != nil && said.State == rows.QuotaStateUsedUp {
			b.hoverReturn(c, w.ResetsAt)
		} else if w != nil {
			c.Basis = b.hoverReset(w.ResetsAt)
		}
	case w == nil && m.old():
		c.Conclusion = text("上次读数", "Last reading")
		c.Basis = b.hoverAge(m)
	case w == nil:
		c.Conclusion = text("还没有额度读数", "No quota reading")
		c.Basis = c.Reason
	case m.old():
		c.Conclusion = wordf("%s上次剩 %s", "%s was %s", hoverName(m, w), amount)
		c.Basis = b.hoverAge(m)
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
		c.Conclusion = text("现在有额度可用", "Quota available")
		c.Basis = b.hoverReset(w.ResetsAt)
	}
}

// The approved hover headings and countdowns have their own column widths.
func (b *builder) hoverWindow(w *rows.Window, window *wire.SurfaceWindow) {
	line := &wire.SurfaceHoverLine{Name: window.Name, Value: plus(window.Value, window.Unit)}
	window.Hover = line
	if planWindow(*w) {
		switch w.Role {
		case rows.RoleWeekly:
			line.Name = text("周额", "Week")
		case rows.RoleSession:
			line.Name = text("5时额", "5h")
		case rows.RoleMonthly:
			line.Name = text("月额", "Month")
		case rows.RoleDaily:
			line.Name = text("日额", "Day")
		}
	}
	if *w.RemainingPercent <= 0 && !w.Full && window.Unit == (rows.Text{}) {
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
	last := a.ValueState == rows.ValueStateRetained || row.State != rows.StateFresh
	for _, until := range []*time.Time{row.ExpiresAt, a.FreshUntil} {
		if until != nil {
			b.wake(*until)
			last = last || !until.After(b.in.Now)
		}
	}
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

func (b *builder) hoverAge(m member) rows.Text {
	at := m.readTime()
	if at != nil && b.in.Now.Sub(*at) >= time.Hour {
		clock := b.hoverClock(*at)
		if m.api() {
			return clock
		}
		return wordf("上次 %s", "last %s", clock)
	}
	_, long := b.readAt(m)
	return long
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

func hoverName(m member, w *rows.Window) rows.Text {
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
