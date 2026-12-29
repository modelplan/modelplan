// SPDX-License-Identifier: MIT
package surfaces

import (
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// hover uses the tile's member, including its preview instant and its own failure.
// The card's large bar always counts what is left, even when the tile counts usage.
func (b *builder) hover(m member, c *wire.SurfaceCard) {
	w := m.window
	if m.blocker != nil && !m.old() {
		w = m.blocker
	} else if m.risk() {
		w = m.forecast
	}
	if w != nil {
		c.MainWindowID = w.ID
	}
	var amount rows.Text
	if w != nil {
		amount = same(strconv.Itoa(int(math.Round(*w.RemainingPercent))) + "%")
	}
	if c.Cause != (rows.Text{}) {
		c.Conclusion = joined(" · ", c.Cause, c.LastOK)
		if failure(m).Class == rows.ClassUserMustAct {
			c.Conclusion = plus(same("? "), c.Conclusion)
		}
		c.Basis = c.NextStep
		if strings.HasPrefix(c.Basis.EN, c.Cause.EN+" · ") && strings.HasPrefix(c.Basis.ZH, c.Cause.ZH+" · ") {
			c.Basis = text(strings.TrimPrefix(c.Basis.ZH, c.Cause.ZH+" · "), strings.TrimPrefix(c.Basis.EN, c.Cause.EN+" · "))
		}
		c.MenuLine = joined(" · ", m.name, amount, c.Cause, c.Basis)
		return
	}
	c.MenuLine = joined(" · ", m.name, amount, m.row.Reason.Text)
	switch {
	case c.Balance != (rows.Text{}):
		c.Conclusion = wordf("%s 钱包余额", "%s Wallet balance", c.Balance)
		c.Basis = text("按量付费 · 没有重置", "Pay as you go · No reset")
		if m.old() {
			c.Basis, _ = b.readAt(m)
		}
	case m.api():
		c.Conclusion = text("按量付费，没有额度", "pay as you go")
		if today := b.spend(m, b.in.SpentToday); today != (rows.Text{}) {
			c.Conclusion = wordf("今天 %s", "Today %s", today)
		}
		if week := b.spend(m, b.in.SpentSevenDays); week != (rows.Text{}) {
			c.Basis = wordf("7天 %s", "7 days %s", week)
		}
	case m.headline() != nil:
		said := m.headline()
		c.MainWindowID, c.Conclusion = said.WindowID, said.Text
		subject := m.headlined(said).window
		if m.old() {
			c.Basis = b.hoverAge(m)
		} else if subject != nil && said.State == rows.QuotaStateUsedUp {
			b.hoverReturn(c, subject.ResetsAt)
		} else if subject != nil {
			c.Basis = b.hoverReset(subject.ResetsAt)
		}
	case w == nil:
		c.Conclusion = text("还没有额度读数", "No quota reading")
		c.Basis = m.row.Reason.Text
	case m.old():
		c.Conclusion = wordf("%s上次剩 %s", "%s was %s", hoverName(m, w), amount)
		c.Basis = b.hoverAge(m)
	case m.blocker != nil:
		c.Conclusion = wordf("%s已用完", "%s used up", hoverName(m, w))
		b.hoverReturn(c, m.returnsAt)
	case m.risk() && w.ResetsAt != nil:
		gap := rows.EarlyGap(w.ResetsAt.Sub(*m.runsOutAt))
		c.Conclusion = wordf("! %s预计早用完约 %s", "! %s out ~%s early", hoverName(m, w), gap)
		c.Basis = wordf("%s后恢复", "Back in %s", b.hoverDuration(w.ResetsAt))
	case m.overage():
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

func (b *builder) hoverAge(m member) rows.Text {
	short, long := b.readAt(m)
	if at := m.readTime(); at != nil && b.in.Now.Sub(*at) < time.Hour {
		return long
	}
	return short
}

func (b *builder) hoverDuration(at *time.Time) rows.Text {
	span := b.span(at)
	if at.Sub(b.in.Now) <= 59*time.Minute {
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
