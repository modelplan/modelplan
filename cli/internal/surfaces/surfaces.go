// SPDX-License-Identifier: MIT
package surfaces

import (
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

const (
	// MaxSlots (D880): eight subscriptions at most; from the ninth on the last slot is "+N".
	MaxSlots = 8
	// horizon is the Glance's fixed range.
	horizon = 7 * 24 * time.Hour
)

type builder struct {
	in   Input
	next *time.Time
}

// wake records an instant at which something drawn changes by the clock alone.
func (b *builder) wake(at time.Time) {
	if at.After(b.in.Now) && (b.next == nil || at.Before(*b.next)) {
		at = at.UTC()
		b.next = &at
	}
}

// Build writes both surfaces. It shows every subscription whatever the Deck has selected (D886).
func Build(in Input) wire.Surfaces {
	b := &builder{in: in}
	list := b.members()
	state := stateOf(list)
	expired, updates := expiredNotice(list)
	sentence, note := b.conclusion(list, state, expired, updates)
	glance := wire.Surface{State: state, Title: text("额度 · 全部", "Quota · All"), Range: text("7天", "7d"), Sentence: sentence, Note: note}
	glance.Days = b.days()
	glance.Rows, glance.RestRows = b.views(list, min(max(in.Params.GlanceSlots, 4), MaxSlots), b.glanceRow, b.glanceRest)
	widget := wire.Surface{State: state, Title: text("额度条", "Widget"), Sentence: b.tucked(list, expired), Note: updates, Days: []wire.SurfaceDay{}}
	widget.Rows, _ = b.views(list, MaxSlots, b.widgetRow, b.widgetRest)
	widget.RestRows = []wire.SurfaceRow{} // the widget's "+N" opens the Glance at the rest
	if len(list) == 0 {
		glance.Rows = []wire.SurfaceRow{addRow(text("接入订阅", "Add a subscription"), text("在设置 › 订阅 里加", "Settings › Subscriptions"), rows.Text{})}
		widget.Rows = []wire.SurfaceRow{addRow(rows.Text{}, rows.Text{}, text("接入", "add"))}
	}
	return wire.Surfaces{Glance: glance, Widget: widget, NextChangeAt: b.next, At: in.Params.At}
}

func stateOf(list []member) wire.SurfaceState {
	has := func(f func(member) bool) bool { return slices.ContainsFunc(list, f) }
	consent := func(m member) bool { return m.State == rows.QuotaStateConsent }
	switch {
	case has(member.known), has(member.hasExpiredNotice):
		return wire.SurfaceReady
	case has(func(m member) bool { return m.tool == toolReading }):
		return wire.SurfaceLoading
	case has(consent):
		return wire.SurfaceConsent
	case len(list) > 0:
		return wire.SurfaceUnreadable
	}
	return wire.SurfaceEmpty
}

// views lays the members out in the slots there are. The rest view is the last members behind a "+N" that leads back, so
// both views fill every slot. Between 15 and more members the ones in the middle are in neither; "+N" still counts them.
func (b *builder) views(list []member, slots int, draw func(member) wire.SurfaceRow, more func([]member, bool) wire.SurfaceRow) (front, rest []wire.SurfaceRow) {
	drawAll := func(members []member) []wire.SurfaceRow {
		out := []wire.SurfaceRow{}
		for _, m := range members {
			out = append(out, draw(m))
		}
		return out
	}
	if len(list) <= slots {
		return drawAll(list), []wire.SurfaceRow{}
	}
	hidden := len(list) - (slots - 1)
	front = append(drawAll(list[:slots-1]), more(list[slots-1:], false))
	return front, append([]wire.SurfaceRow{more(list[:hidden], true)}, drawAll(list[hidden:])...)
}

func (b *builder) base(m member) wire.SurfaceRow {
	row := wire.SurfaceRow{Kind: wire.SurfaceRowSubscription, MemberID: m.id, RowID: m.row.ID, VendorKey: m.row.VendorKey, Name: m.name,
		Mark: wire.SurfaceMarkNone, Emphasis: wire.SurfaceEmphasisValue, RunningUntil: m.runningUntil, Peak: m.peak, Spoken: b.spoken(m)}
	if m.tool == toolReading {
		row.Kind, row.MarkDimmed, row.Emphasis = wire.SurfaceRowReading, true, wire.SurfaceEmphasisNone
	}
	return row
}

// instant is what the widget's return times count from: now, or the later instant the Deck's time strip previews (#2850).
func (b *builder) instant() time.Time {
	if at := b.in.Params.At; at != nil && at.After(b.in.Now) {
		return *at
	}
	return b.in.Now
}

// spentAt is "used up" at a previewed instant: the plan-wide limits that are at 0 % by then, used up now or run out by
// the trusted forecast, and not reset yet. As now, the one that clears last names the return, and one without a known
// reset leaves it unknown.
func (b *builder) spentAt(m member, at time.Time) (blocker *rows.Window, returns *time.Time) {
	for i := range m.account.Windows {
		w := &m.account.Windows[i]
		shown := slices.IndexFunc(m.Windows, func(d rows.QuotaWindowDisplay) bool { return d.ID == w.ID })
		if shown < 0 || w.Full || w.RemainingPercent == nil || !rows.PlanWide(*w) {
			continue
		}
		d := m.Windows[shown]
		ranOut := d.State == rows.QuotaStateRunsOut && d.RunsOutAt != nil && !d.RunsOutAt.After(at)
		if *w.RemainingPercent > 0 && !ranOut {
			continue
		}
		reset := w.ResetsAt
		if reset != nil && !reset.After(b.in.Now) {
			reset = nil
		}
		if reset != nil && !reset.After(at) {
			continue // back by then
		}
		if blocker == nil || returns != nil && (reset == nil || reset.After(*returns)) {
			blocker, returns = w, reset
		}
	}
	return blocker, returns
}

// number is the percentage of the chosen basis. A window at its limit that may run over reads 0 %, never "used up" (D507).
func (b *builder) number(m member) (value, unit rows.Text) {
	return same(strconv.Itoa(int(math.Floor(b.amount(*m.left) + 0.5)))), same("%")
}

func (b *builder) amount(left float64) float64 {
	if b.in.Params.Basis == wire.SurfaceBasisUsed {
		return 100 - left
	}
	return left
}

func lit(percent float64) int {
	return min(max(int(math.Ceil(percent/100*12-1e-9)), 0), 12)
}

func (b *builder) bar(m member) *wire.SurfaceBar {
	out := &wire.SurfaceBar{Lit: lit(b.amount(*m.left))}
	if at, length := m.window.ResetsAt, m.window.DurationSeconds; at != nil && at.After(b.in.Now) && length != nil && *length > 0 {
		share := math.Round(min(float64(b.minutesLeft(*at)*60)/float64(*length), 1)*1e4) / 1e4
		out.Needle = &share
	}
	return out
}

func (m member) overage() bool { return m.window != nil && m.window.Full && *m.left <= 0 }

func (m member) balance() bool {
	return m.known() && m.account.Credits != nil && m.account.Credits.Balance != nil
}

func (b *builder) glanceRow(m member) wire.SurfaceRow {
	row := b.base(m)
	row.Plan, row.Lane = planLine(m), b.lane(m)
	if m.window != nil {
		row.Label, _ = windowWords(*m.window)
	}
	row.Spoken = plus(row.Spoken, text("，按回车打开完整面板并选中", ", Return opens the Deck on it"))
	switch {
	case m.tool == toolReading:
		row.Plan, row.Spoken = text("读取中", "reading"), b.spoken(m)
	case m.State == rows.QuotaStateConsent:
		row.Plan = text("等你同意 · 在完整面板里看要读什么", "waiting for consent · open the Deck to see what is read")
		row.Value, row.Emphasis = text("还没读", "not read yet"), wire.SurfaceEmphasisPlan
	case m.api() && m.balance():
		row.Value, row.Detail = same(money(*m.account.Credits, false)), text("余额", "Balance")
	case m.left == nil && m.State == rows.QuotaStateFailed, m.tool == toolUnreadable:
		row.Mark, row.Value = wire.SurfaceMarkQuestion, cause(m)
		if m.tool != toolNone {
			row.Spoken = b.spoken(m)
		}
	case m.left == nil:
		row.Value, row.Emphasis = same("—"), wire.SurfaceEmphasisNone
	case m.displayUsedUp() && b.in.Params.Basis != wire.SurfaceBasisUsed:
		row.Value, row.Bar = text("用完", "Used"), b.bar(m)
		row.Detail, row.Emphasis = b.back(m.returnsAt), wire.SurfaceEmphasisDetail
	default:
		row.Value, row.Unit = b.number(m)
		row.Bar, row.Detail = b.bar(m), b.after(m.window.ResetsAt)
		if m.window.OneTime {
			row.Detail = b.expires(m.window.ExpiresAt)
		}
		if m.displayUsedUp() {
			row.Detail = b.back(m.returnsAt)
		}
		if m.overage() {
			row.Detail = wordf("超额按量 · %s", "Overage · %s", b.back(m.window.ResetsAt))
		}
		if m.risk() {
			row.Mark = wire.SurfaceMarkWarning
		}
	}
	if m.old() && row.Mark != wire.SurfaceMarkQuestion {
		row.Plan, _ = b.readAt(m)
		row.Emphasis = wire.SurfaceEmphasisNone
	}
	return row
}

// keptAfterFailure: the verdict keeps the reading as old although the last read failed (#2592).
func (m member) keptAfterFailure() bool {
	return m.State == rows.QuotaStateStale && m.account.LastFailure != nil && m.account.LastFailure.Code != rows.CodeOK
}

// old: the number is a kept one, from before a failure or from too long ago.
func (m member) old() bool {
	return m.State == rows.QuotaStateStale || m.State == rows.QuotaStateFailed || m.windowState == rows.QuotaStateStale
}

func planLine(m member) rows.Text {
	if m.api() {
		return text("按量付费", "Pay as you go")
	}
	plan := rows.Text{}
	// An unknown plan, or one that only says the name again ("Kimi Code / Kimi Code"), leaves the second line empty.
	if name := m.account.Plan.Name; name != nil && !strings.EqualFold(strings.TrimSpace(name.ZH), strings.TrimSpace(m.name.ZH)) ||
		name != nil && !strings.EqualFold(strings.TrimSpace(name.EN), strings.TrimSpace(m.name.EN)) {
		plan = text(name.ZH, name.EN)
	}
	if cards := m.account.ResetCards; cards != nil && cards.Count != nil && *cards.Count > 0 {
		reserve := wordf("储备 %s", "res. %s", same(strconv.Itoa(*cards.Count)))
		if plan == (rows.Text{}) {
			return reserve
		}
		return plus(plan, same(" · "), reserve)
	}
	return plan
}

func cause(m member) rows.Text {
	if failure := m.account.LastFailure; failure != nil {
		return rows.Describe(failure.Code).Text
	}
	return m.row.Reason.Text
}

// widgetRow is one tile. It has no room for words: the caption says which number it is.
func (b *builder) widgetRow(m member) wire.SurfaceRow {
	row := b.base(m)
	caption := func(t rows.Text) { row.Label, row.LabelLong = t, t }
	blocker, returns, spent := m.blocker, m.returnsAt, m.displayUsedUp()
	if at := b.instant(); at.After(b.in.Now) {
		blocker, returns = b.spentAt(m, at)
		spent = blocker != nil
	}
	switch {
	case m.tool == toolReading:
		// No caption: the tile says nothing but the dimmed mark; VoiceOver still says "reading".
	case m.State == rows.QuotaStateConsent:
		caption(text("待同意", "ask"))
		row.Value, row.Emphasis, row.MarkDimmed = same("—"), wire.SurfaceEmphasisNone, true
	case m.State == rows.QuotaStateFailed || m.tool == toolUnreadable:
		// D26 7.3: a failed tile is the inverted "?" alone, without the kept number.
		row.Mark, row.MarkDimmed = wire.SurfaceMarkQuestion, true
		return row
	case m.api() && m.balance():
		caption(text("余额", "left")) // a real Credits.Balance only; the widget never writes "balance"
		row.Value = same(money(*m.account.Credits, true))
	case m.left == nil:
		row.Value, row.Emphasis = same("—"), wire.SurfaceEmphasisNone
	case spent:
		short := widgetWords(*blocker)
		row.Label, row.LabelLong = text("恢复", "back"), wordf("%s 恢复", "%s back", short)
		row.Value, row.Unit = b.compact(returns)
		row.Bar, row.MarkDimmed = b.bar(m), true
	default:
		short := widgetWords(*m.window)
		row.Label, row.LabelLong = wordf("%s余", "%s", short), short
		if b.in.Params.Basis == wire.SurfaceBasisUsed {
			row.Label = wordf("%s已用", "%s used", short)
		}
		if at := m.window.ResetsAt; at != nil && at.After(b.in.Now) {
			value, unit := b.whole(*at)
			row.LabelLong = plus(short, same(" "), value, unit)
		}
		row.Value, row.Unit = b.number(m)
		// Paid use goes on past the included quota; the client writes when that quota comes back (#2850).
		if at := m.window.ResetsAt; m.overage() && at != nil && at.After(b.instant()) {
			value, unit := b.compact(at)
			row.Detail = plus(value, unit)
		}
		row.Bar = b.bar(m)
		if m.risk() {
			row.Mark = wire.SurfaceMarkInverted
		}
	}
	if row.Bar != nil && m.second != nil {
		n := lit(b.amount(*m.second.RemainingPercent))
		row.SecondBar = &n
	}
	if m.old() {
		caption(text("旧", "old"))
		row.Emphasis = wire.SurfaceEmphasisNone
	}
	return row
}

// behind summarises the members a "+N" stands for: the lowest remaining share of them and whether any is at risk. A
// wallet has no share; a waiting or failed one no number.
func behind(list []member) (lowest *member, risk bool) {
	for i := range list {
		m := &list[i]
		risk = risk || m.risk()
		if m.known() && !m.api() && m.left != nil && (lowest == nil || *m.left < *lowest.left) {
			lowest = m
		}
	}
	return lowest, risk
}

func lowestText(m *member) (value, unit rows.Text) {
	switch {
	case m == nil:
		return same("—"), rows.Text{}
	case m.displayUsedUp():
		return text("用完", "Used"), rows.Text{}
	}
	return same(strconv.Itoa(int(math.Floor(*m.left + 0.5)))), same("%")
}

func (b *builder) glanceRest(list []member, back bool) wire.SurfaceRow {
	lowest, risk := behind(list)
	row := wire.SurfaceRow{Kind: wire.SurfaceRowRest, Name: same("+" + strconv.Itoa(len(list))), Mark: wire.SurfaceMarkNone, Emphasis: wire.SurfaceEmphasisValue}
	names, label := list, text("其余", "more")
	if back {
		row.Kind, label = wire.SurfaceRowFront, text("前面", "before")
	}
	if len(names) > 2 {
		row.Plan = plus(joinNames(names[:2], "、", ", "), text(" 等", " …"))
	} else {
		row.Plan = joinNames(names, "、", ", ")
	}
	row.LabelLong, row.Label = label, text("最低", "lowest")
	row.Value, row.Unit = lowestText(lowest)
	if lowest != nil {
		row.Detail = lowest.name
	}
	if risk {
		row.Mark = wire.SurfaceMarkWarning
	}
	row.Spoken = plus(b.restSpoken(list, back), text("，按回车在这里换到它们", ", Return shows them here"))
	return row
}

func (b *builder) widgetRest(list []member, _ bool) wire.SurfaceRow {
	lowest, risk := behind(list)
	value, unit := lowestText(lowest)
	row := wire.SurfaceRow{Kind: wire.SurfaceRowRest, Name: text("其余", "more"), Label: text("其余", "more"), LabelLong: text("其余", "more"),
		Value: same("+" + strconv.Itoa(len(list))), Detail: plus(text("最低 ", "low "), value, unit), Mark: wire.SurfaceMarkNone, Emphasis: wire.SurfaceEmphasisValue}
	if risk {
		row.Mark = wire.SurfaceMarkInverted
	}
	row.Spoken = plus(b.restSpoken(list, false), text("，打开速览看它们", ", opens the Glance at them"))
	return row
}

func (b *builder) restSpoken(list []member, back bool) rows.Text {
	lowest, risk := behind(list)
	count := same(strconv.Itoa(len(list)))
	out := wordf("其余 %s 个", "%s more", count)
	if back {
		out = wordf("前面 %s 个", "%s before these", count)
	}
	if lowest != nil {
		value, unit := lowestText(lowest)
		if lowest.displayUsedUp() {
			out = plus(out, wordf("，最低 %s 已用完", ", lowest %s used up", lowest.name))
		} else {
			out = plus(out, wordf("，最低 %s 剩 %s", ", lowest %s %s left", lowest.name, plus(value, unit)))
		}
	}
	if risk {
		out = plus(out, text("，有的会提前用完", ", some run out early"))
	}
	return out
}

func addRow(name, plan, label rows.Text) wire.SurfaceRow {
	return wire.SurfaceRow{Kind: wire.SurfaceRowAdd, Name: name, Plan: plan, Label: label, LabelLong: label, Value: same("+"),
		Mark: wire.SurfaceMarkNone, Emphasis: wire.SurfaceEmphasisValue, Spoken: text("接入订阅", "Add a subscription")}
}

// spoken is the whole row as one sentence for VoiceOver (prototype rowSay).
func (b *builder) spoken(m member) rows.Text {
	running := rows.Text{}
	if m.runningUntil != nil {
		running = text("，运行中", ", running")
	}
	out := m.name
	switch {
	case m.tool == toolReading:
		return plus(out, text("，读取中", ", reading"))
	case m.State == rows.QuotaStateConsent:
		return plus(out, text("，等你同意，还没读任何数据", ", waiting for consent, nothing read yet"))
	case m.tool == toolUnreadable, m.State == rows.QuotaStateFailed && m.left == nil && !m.api():
		return plus(out, wordf("，读不到额度。%s", ", quota can't be read. %s", cause(m)))
	case m.api() && m.account.Credits != nil && m.account.Credits.Balance != nil:
		out = plus(out, wordf("，按量付费，余额 %s", ", pay as you go, balance %s", same(money(*m.account.Credits, false))), running)
	case m.left == nil:
		return plus(out, text("，还没有读数", ", no reading yet"), running)
	default:
		_, window := windowWords(*m.window)
		until := m.window.ResetsAt
		switch {
		case m.displayUsedUp():
			_, blocker := windowWords(*m.blocker)
			out = plus(out, wordf("，%s额度用完，%s", ", %s quota used up, %s", blocker, b.back(m.returnsAt)))
		case m.overage():
			out = plus(out, wordf("，%s额度用完，超额按量，%s", ", %s quota used up, pay as you go now, %s", window, b.back(until)))
		default:
			value, unit := b.number(m)
			pattern := [2]string{"，%s额度剩 %s", ", %s quota %s left"}
			if b.in.Params.Basis == wire.SurfaceBasisUsed {
				pattern = [2]string{"，%s额度已用 %s", ", %s quota %s used"}
			}
			out = plus(out, wordf(pattern[0], pattern[1], window, plus(value, unit)))
			switch {
			case m.risk() && m.forecast != m.window:
				_, forecast := windowWords(*m.forecast)
				out = plus(out, wordf("，%s额度预计 %s后用完", ", %s quota runs out in %s", forecast, b.span(m.runsOutAt)))
			case m.risk():
				out = plus(out, wordf("，预计 %s后用完", ", runs out in %s", b.span(m.runsOutAt)))
			case m.window.OneTime:
				out = plus(out, wordf("，%s", ", %s", b.expires(m.window.ExpiresAt)))
			case until != nil && until.After(b.in.Now):
				out = plus(out, wordf("，%s后重置", ", resets in %s", b.span(until)))
			default:
				out = plus(out, text("，重置时间未知", ", reset time unknown"))
			}
		}
		out = plus(out, running)
	}
	if m.old() {
		_, long := b.readAt(m)
		out = plus(out, wordf("。%s", ". %s", long))
	}
	return out
}

// expiredNotice is what both forms say about readings that are out of date, as the Deck does even while others are
// usable; empty when no listed subscription carries the engine's notice. It is the one availability notice they draw.
// The heading is the engine's while no other listed reading is usable; beside a usable one it names the subscriptions,
// so one old reading never sounds like all of them.
func expiredNotice(list []member) (heading, detail rows.Text) {
	old := slices.DeleteFunc(slices.Clone(list), func(m member) bool { return !m.hasExpiredNotice() })
	if len(old) == 0 {
		return rows.Text{}, rows.Text{}
	}
	notice := old[0].AvailabilityNotice
	heading = notice.Heading
	if slices.ContainsFunc(list, func(m member) bool { return m.ReadingUsable && !m.hasExpiredNotice() }) {
		english := "%s reading is out of date"
		if len(old) > 1 {
			english = "%s readings are out of date"
		}
		heading = wordf("%s 读数已过期", english, joinNames(old, "、", ", "))
	}
	if notice.Detail != nil {
		detail = *notice.Detail
	}
	return heading, detail
}

// conclusion is the one sentence (D26 8): the earliest projected run-out in the range, then the earliest return of
// something used up, then the expiry notice, then no known change, then nothing usable. A fact each time, never advice
// (D757).
func (b *builder) conclusion(list []member, state wire.SurfaceState, expired, updates rows.Text) (sentence, note rows.Text) {
	within := func(at *time.Time) bool {
		if at == nil || !at.After(b.in.Now) {
			return false
		}
		b.wake(at.Add(-horizon))
		return at.Sub(b.in.Now) <= horizon
	}
	var runOut, back, farBack *member
	for i := range list {
		m := &list[i]
		if m.risk() && within(m.runsOutAt) && (runOut == nil || m.runsOutAt.Before(*runOut.runsOutAt)) {
			runOut = m
		}
		if !m.ReadingUsable || m.returnsAt == nil {
			continue
		}
		if within(m.returnsAt) && (back == nil || m.returnsAt.Before(*back.returnsAt)) {
			back = m
		}
		if farBack == nil || m.returnsAt.Before(*farBack.returnsAt) {
			farBack = m
		}
	}
	long := func(w *rows.Window) rows.Text { _, words := windowWords(*w); return words }
	waiting := slices.IndexFunc(list, func(m member) bool { return m.State == rows.QuotaStateConsent })
	metered := slices.DeleteFunc(slices.Clone(list), func(m member) bool { return !m.api() || !m.Available })
	room := slices.ContainsFunc(list, func(m member) bool { return !m.api() && m.Available })
	spent := slices.ContainsFunc(list, func(m member) bool { return m.ReadingUsable && m.blocker != nil })
	earliest := func() rows.Text {
		if farBack == nil {
			return rows.Text{}
		}
		return wordf("最早 %s %s", "first back: %s in %s", farBack.name, text(b.back(farBack.returnsAt).ZH, b.span(farBack.returnsAt).EN))
	}
	switch {
	case runOut != nil:
		return wordf("%s %s额约 %s后用完", "%s %s runs out in %s", runOut.name, long(runOut.forecast), b.span(runOut.runsOutAt)), text("按当前速度估算", "Estimate at the current pace")
	case back != nil:
		return wordf("%s %s额 %s", "%s %s %s", back.name, long(back.blocker), b.back(back.returnsAt)), rows.Text{}
	case expired != (rows.Text{}):
		return expired, updates
	case spent && !room && len(metered) > 0:
		return plus(text("额度都用完了 · 按量可用：", "Quotas used up · pay-as-you-go: "), joinNames(metered, "、", ", ")), earliest()
	case slices.ContainsFunc(list, member.keptAfterFailure) && !slices.ContainsFunc(list, func(m member) bool {
		return m.State != rows.QuotaStateFailed && m.State != rows.QuotaStateConsent && !m.keptAfterFailure()
	}):
		// #2592: a kept reading after a failed read is no calm state either, also beside one that waits for consent and
		// is read by nobody. Failed readings alone fall through below.
		return text("现在都读不到", "Nothing can be read right now"), text("点它那一行看原因", "click its row for the reason")
	case room || len(metered) > 0:
		return text("7天内没有已知变化", "No known changes in the next 7 days"), rows.Text{}
	case state == wire.SurfaceLoading:
		return text("正在读取", "Still reading"), rows.Text{}
	case state == wire.SurfaceEmpty:
		return text("还没有订阅", "No subscriptions yet"), text("在订阅管理里接入一家", "Add one in Subscriptions")
	case state == wire.SurfaceConsent:
		return wordf("还没读 · %s 等你同意", "Nothing read yet · %s waits for consent", list[waiting].name), text("点它那一行看要读什么", "click its row to see what is read")
	case state == wire.SurfaceUnreadable:
		return text("现在都读不到", "Nothing can be read right now"), text("点它那一行看原因", "click its row for the reason")
	}
	if sentence = text("现在都用不了", "Nothing usable right now"); farBack != nil {
		sentence = plus(sentence, same(" · "), earliest())
	}
	return sentence, rows.Text{}
}

// tucked is the strip the widget leaves at the edge, read as one line in the Glance's order: what its marks show (D26 14),
// then the expiry notice, then the unread records.
func (b *builder) tucked(list []member, expired rows.Text) rows.Text {
	out := rows.Text{}
	add := func(said rows.Text) {
		if out != (rows.Text{}) {
			out = plus(out, text("；", "; "))
		}
		out = plus(out, said)
	}
	for _, m := range list {
		say := rows.Text{}
		switch {
		case m.State == rows.QuotaStateFailed, m.tool == toolUnreadable:
			say = text(" 读不到", " unreadable")
		case m.risk():
			say = text(" 会提前用完", " runs out early")
		case m.known() && m.blocker != nil:
			say = text(" 已用完", " used up")
		default:
			continue
		}
		add(plus(m.name, say))
	}
	if expired != (rows.Text{}) {
		add(expired)
	}
	if open := b.unread(); open > 0 {
		n, plural := same(strconv.Itoa(open)), "s"
		if open == 1 {
			plural = ""
		}
		add(wordf("有 %s 条未读记录", "%s unread record"+plural, n))
	}
	return out
}

// unread counts the ledger's records still open at Now; the sentence changes when the first one expires.
func (b *builder) unread() (open int) {
	for _, record := range b.in.Unread {
		if record.ExpiresAt.After(b.in.Now) {
			open++
			b.wake(record.ExpiresAt)
		}
	}
	return open
}

// Offline is what a client draws while the engine has not answered yet, or does not run. The generator embeds both.
func Offline(state wire.SurfaceState) wire.Surfaces {
	row := wire.SurfaceRow{Kind: wire.SurfaceRowReading, MarkDimmed: true, Name: text("正在读取", "Still reading"), Label: text("读取中", "reading"), LabelLong: text("读取中", "reading"),
		Mark: wire.SurfaceMarkNone, Emphasis: wire.SurfaceEmphasisNone, Spoken: text("正在读取额度", "Still reading the quotas")}
	sentence, note := text("正在读取", "Still reading"), rows.Text{}
	if state == wire.SurfaceUnreadable {
		sentence, note = text("现在都读不到", "Nothing can be read right now"), text("读取服务没有运行", "The reading service is not running")
		row = wire.SurfaceRow{Kind: wire.SurfaceRowSubscription, MarkDimmed: true, Name: sentence, Mark: wire.SurfaceMarkQuestion,
			Emphasis: wire.SurfaceEmphasisValue, Value: note, Spoken: plus(sentence, text("，", ", "), note)}
	}
	glance := wire.Surface{State: state, Title: text("额度 · 全部", "Quota · All"), Range: text("7天", "7d"), Sentence: sentence, Note: note,
		Rows: []wire.SurfaceRow{row}, RestRows: []wire.SurfaceRow{}, Days: []wire.SurfaceDay{}}
	row.Name, row.Value = rows.Text{}, rows.Text{}
	if row.Kind == wire.SurfaceRowReading {
		row.Label, row.LabelLong = rows.Text{}, rows.Text{} // the tile has no caption while it reads
	}
	widget := wire.Surface{State: state, Title: text("额度条", "Widget"), Sentence: rows.Text{}, Rows: []wire.SurfaceRow{row}, RestRows: []wire.SurfaceRow{}, Days: []wire.SurfaceDay{}}
	return wire.Surfaces{Glance: glance, Widget: widget}
}
