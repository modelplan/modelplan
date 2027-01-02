// SPDX-License-Identifier: MIT
package surfaces

import (
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/catalogue"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

const (
	// MaxSlots (D880): eight subscriptions at most; from the ninth on the last slot is "+N".
	MaxSlots = 8
	// denseFrom: from five subscriptions on a Glance row has one line, and its small text is the time its quota is back.
	denseFrom = 5
	// horizon is the Glance's range, whatever the Deck shows (D887); monthHorizon while every plan has monthly quotas only.
	horizon      = 7 * 24 * time.Hour
	monthHorizon = 30 * 24 * time.Hour
)

type builder struct {
	in   Input
	next *time.Time
	// monthly: every listed plan has monthly quotas only. dense: five subscriptions or more.
	monthly, dense bool
	// mixed: weeks and months stand in the second column, so a month says that it is one.
	mixed bool
	// hidden: a subscription with a reading is left out because the user hid it.
	hidden, withoutReading bool
	// plain leaves the main number out of the spoken text.
	plain bool
	// Expiry pictures can stay on screen indefinitely, so they use absolute read times.
	fixedReadTimes bool
	// Preview builders keep the clock of the original query.
	live *builder
}

// readingClock dates observations and schedules their next age change on the live query.
func (b *builder) readingClock() *builder {
	if b.live != nil {
		return b.live
	}
	return b
}

// reach is how far ahead the strip and the sentence look.
func (b *builder) reach() time.Duration {
	if b.monthly {
		return monthHorizon
	}
	return horizon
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
	return build(in, false)
}

// BuildQuery also prepares the Glance for an answer that outlives its readings.
func BuildQuery(in Input) wire.Surfaces {
	return build(in, in.Params.At == nil)
}

func build(in Input, withExpiries bool) wire.Surfaces {
	b := &builder{in: in}
	list := b.members()
	b.dense = len(list) >= denseFrom
	state := stateOf(list)
	expired, updates := expiredNotice(list)
	sentence, note, subject := b.conclusion(list, state, expired, updates)
	glance := wire.Surface{State: state, Title: text("额度 · 全部", "Quota · All"), Range: text("7天", "7d"), Sentence: sentence, Note: note,
		NoteDrops: note == paceBasis, Subject: subject}
	if b.monthly {
		glance.Range = text("30天", "30d")
	}
	days := int(b.reach() / (24 * time.Hour))
	glance.Days, glance.RangeDays = b.days(), &days
	slots := min(max(in.Params.GlanceSlots, 4), MaxSlots)
	glance.Columns = b.columns(list[:front(list, slots)])
	glance.Rows = b.view(list, slots, b.glanceRow, b.glanceRest)
	glance.RestRows = []wire.SurfaceRow{} // no page turning (D925): the last row names the others and opens the Deck
	// The first run's waiting rows are the Glance's alone: the widget has no tile for a tool without permission (D943).
	tiles := slices.DeleteFunc(slices.Clone(list), func(m member) bool { return m.waiting })
	widget := wire.Surface{State: stateOf(tiles), Title: text("额度条", "Quota Bar"), Note: updates, Days: []wire.SurfaceDay{}}
	widget.Unread = b.unread()
	var cells []member
	widget.Rows, widget.RestRows, cells = b.widgetRows(tiles)
	widget.Sentence = tucked(cells, widget.Rows, widget.Unread)
	if state == wire.SurfaceConsent {
		glance.Days = []wire.SurfaceDay{} // nothing is read, so there is no strip (consent-first-run)
	}
	// #3050: while the first reads run there is a waiting line and no row or strip.
	if len(list) > 0 && !slices.ContainsFunc(list, func(m member) bool { return !m.reading }) {
		glance.Rows, glance.Days = []wire.SurfaceRow{}, []wire.SurfaceDay{}
	}
	if len(glance.Rows) > 0 && len(list) > 0 {
		b.shape(&glance, list)
	}
	if len(list) == 0 {
		b.emptyGlance(&glance)
	}
	out := wire.Surfaces{Glance: glance, Widget: widget, NextChangeAt: b.next, At: in.Params.At}
	if withExpiries && len(glance.Rows) > 0 {
		out.GlanceExpiries = b.glanceExpiries(glance, list, front(list, slots))
	}
	return out
}

// emptyGlance is the link and its words when no subscription is listed (#3050). Readers that are off, and a Mac on which no
// tool was found, say so and draw no strip; any other empty Glance asks for a subscription.
func (b *builder) emptyGlance(glance *wire.Surface) {
	var name, plan, sentence rows.Text
	switch p := b.in.Projection; {
	case b.hidden || b.withoutReading:
		glance.Sentence = text("没有额度可以显示", "No quota to show")
		glance.Note = rows.Text{}
		name = text("订阅管理", "Subscriptions")
		if b.hidden {
			glance.Note = text("有订阅已隐藏，到订阅管理里查看", "Some are hidden. Check Subscriptions")
			if !b.withoutReading {
				glance.Sentence = text("订阅已全部隐藏", "All subscriptions are hidden")
				glance.Note = text("在订阅管理里恢复显示", "Restore one in Subscriptions")
			}
			name = glance.Note
		}
		row := addRow(name, rows.Text{}, rows.Text{})
		row.Kind = wire.SurfaceRowSubscriptions
		row.Spoken = plus(glance.Sentence, text("。", ". "), name)
		glance.Rows = []wire.SurfaceRow{row}
		glance.Days, glance.RangeDays, glance.Columns = []wire.SurfaceDay{}, nil, nil
		return
	case p.RowsSummary.State == rows.SummaryStateReadersOff:
		name, plan = text("去设置里打开", "Turn on in Settings"), text("工具读取已关闭", "Tool readers are off")
		sentence = text("没有读取任何数据", "Nothing is being read")
	case p.RowsSummary.State != rows.SummaryStatePending && !slices.ContainsFunc(p.Rows, func(r rows.Row) bool {
		return r.Kind == rows.KindTool && r.Reason.Code != rows.CodeToolNotFound
	}):
		name, plan = text("接入一个工具", "Add a tool"), text("这台 Mac 上没有找到能读的工具", "No tool that can be read was found on this Mac")
	default:
		glance.Rows = []wire.SurfaceRow{addRow(text("接入订阅", "Add a subscription"), text("在设置 › 订阅 里加", "Settings › Subscriptions"), rows.Text{})}
		return
	}
	row := addRow(name, plan, rows.Text{})
	row.Spoken = joinTexts([]rows.Text{name, plan}, "。", ". ")
	glance.Rows, glance.Sentence, glance.Note, glance.Days = []wire.SurfaceRow{row}, sentence, rows.Text{}, []wire.SurfaceDay{}
}

func stateOf(list []member) wire.SurfaceState {
	has := func(f func(member) bool) bool { return slices.ContainsFunc(list, f) }
	switch {
	case has(member.known), has(member.hasExpiredNotice):
		return wire.SurfaceReady
	case has(func(m member) bool { return m.reading }):
		return wire.SurfaceLoading
	case has(func(m member) bool { return m.waiting }):
		return wire.SurfaceConsent
	case len(list) > 0:
		return wire.SurfaceUnreadable
	}
	return wire.SurfaceEmpty
}

// front is how many members have a row of their own. When they do not all fit, the last slot stands for the others.
func front(list []member, slots int) int {
	if len(list) <= slots {
		return len(list)
	}
	return slots - 1
}

func (b *builder) view(list []member, slots int, draw func(member) wire.SurfaceRow, more func([]member) wire.SurfaceRow) []wire.SurfaceRow {
	out, own := []wire.SurfaceRow{}, front(list, slots)
	for _, m := range list[:own] {
		out = append(out, draw(m))
	}
	if own < len(list) {
		out = append(out, more(list[own:]))
	}
	return out
}

func (b *builder) base(m member, showBalance bool, speech *wire.SurfaceSpeech) wire.SurfaceRow {
	row := wire.SurfaceRow{Kind: wire.SurfaceRowSubscription, MemberID: m.id, RowID: m.row.ID, VendorKey: m.row.VendorKey, Name: m.name,
		Mark: wire.SurfaceMarkNone, Emphasis: wire.SurfaceEmphasisValue, RunningUntil: m.runningUntil, Peak: m.peak, Spoken: b.spoken(m, showBalance, speech)}
	if m.reading {
		row.Kind, row.MarkDimmed, row.Emphasis = wire.SurfaceRowReading, true, wire.SurfaceEmphasisNone
	} else {
		reason := m.reason()
		row.Reason = &reason
	}
	if m.State == rows.QuotaStateFailed && failure(m).Code == rows.CodeKeyRemovalUnfinished {
		row.RunningUntil = nil
	}
	return row
}

// number is the percentage of the chosen basis. A window at its limit that may run over reads 0 %, never "used up" (D507).
func (b *builder) number(w *rows.Window) (value, unit rows.Text) {
	return same(strconv.Itoa(int(math.Floor(b.amount(*w.RemainingPercent) + 0.5)))), same("%")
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

// bar lights what is left and its needle stands at the time left, whatever the numbers count: a used share beside the
// time left would compare unlike things (#2971).
func (b *builder) bar(w *rows.Window) *wire.SurfaceBar {
	out := &wire.SurfaceBar{Lit: lit(*w.RemainingPercent)}
	if at, length := w.ResetsAt, w.DurationSeconds; at != nil && at.After(b.in.Now) && length != nil && *length > 0 {
		share := math.Round(min(float64(b.minutesLeft(*at)*60)/float64(*length), 1)*1e4) / 1e4
		out.Needle = &share
	}
	return out
}

// reading is one window in words: its number or "used up", and what happens to it next.
func (b *builder) reading(w *rows.Window) (value, unit, detail rows.Text) {
	spent := *w.RemainingPercent <= 0
	if spent && !w.Full {
		return text("用完", "Used"), rows.Text{}, b.usedBack(w.ResetsAt)
	}
	value, unit = b.number(w)
	switch {
	case w.OneTime:
		detail = b.expires(w.ExpiresAt)
	case spent && w.Full:
		// The full sentence of paid use; a column cell writes the shorter one.
		until := unknownTime
		if at := w.ResetsAt; at != nil && at.After(b.in.Now) {
			until = wordf("%s后恢复", "resets in %s", b.span(at))
		}
		detail = wordf("超额按量 · %s", "Overage · %s", until)
	default:
		detail = b.after(w.ResetsAt)
	}
	return value, unit, detail
}

// quotas: the Glance row shows quota numbers, not a wallet, a word or a wait for consent.
func (m member) quotas() bool {
	return m.left != nil && m.State != rows.QuotaStateConsent && !(m.api() && m.balance())
}

// titled: a column title can name this window: the plan's five hours, its week or its month.
func titled(w rows.Window) bool {
	if !planWindow(w) {
		return false
	}
	if shortWindow(w) {
		return w.DurationSeconds == nil && w.Role == rows.RoleSession || w.DurationSeconds != nil && *w.DurationSeconds == 18_000
	}
	return w.Role == rows.RoleWeekly || monthlyQuota(w)
}

// columns are the two column titles, read from the rows that are drawn (#2607): 周, 月 or 周 / 月 over the second one. A
// title stands only over a window it names; any other window says its own name in its small text.
func (b *builder) columns(list []member) *wire.SurfaceColumns {
	out := &wire.SurfaceColumns{}
	weeks, months := false, false
	for _, m := range list {
		if !m.quotas() {
			continue
		}
		if m.short != nil && titled(*m.short) {
			out.Short = text("5时", "5h")
		}
		if m.long != nil && titled(*m.long) {
			months = months || monthlyQuota(*m.long)
			weeks = weeks || !monthlyQuota(*m.long)
		}
	}
	b.mixed = weeks && months
	switch {
	case b.mixed:
		out.Long = text("周 / 月", "Week / Month")
	case months:
		out.Long = text("月", "Month")
	case weeks:
		out.Long = text("周", "Week")
	}
	return out
}

// cell is one column of a Glance row.
func (b *builder) cell(m member, w *rows.Window) *wire.SurfaceCell {
	if w == nil {
		return nil
	}
	out := &wire.SurfaceCell{Mark: wire.SurfaceMarkNone, Emphasis: wire.SurfaceEmphasisNone, Bar: b.bar(w)}
	out.Value, out.Unit, out.Detail = b.reading(w)
	shown, main, spent := m.display(w), w == m.window, *w.RemainingPercent <= 0
	if shown.State == rows.QuotaStateRunsOut {
		out.Mark = wire.SurfaceMarkWarning
	}
	if main && !m.old() {
		out.Emphasis = wire.SurfaceEmphasisValue
		if out.Unit == (rows.Text{}) {
			out.Emphasis = wire.SurfaceEmphasisDetail
		}
	}
	name := rows.Text{}
	if !titled(*w) || b.mixed && monthlyQuota(*w) {
		name, _ = windowWords(*w)
	}
	until, wait, brief, metered := w.ResetsAt, unknownTime, same("?"), rows.Text{}
	if w.OneTime {
		until = w.ExpiresAt
	}
	if until != nil && until.After(b.in.Now) {
		value, unit := b.whole(*until)
		brief = plus(value, unit)
		wait = wordf("%s后", "in %s", brief)
		if w.OneTime {
			wait = wordf("%s后到期", "expires in %s", brief)
		}
	}
	over, ahead := w.Full && spent, until != nil && until.After(b.in.Now)
	if over {
		metered = text("超额", "Overage")
	}
	// From five rows a kept window carries no time (#3050): the row says when it was read.
	if b.dense && (!main && !spent || m.old() || shown.State == rows.QuotaStateStale) {
		out.Detail, out.DetailShort = name, name
		return out
	}
	switch {
	case over:
		left := unknownTime
		if ahead && b.dense {
			left = brief
		} else if ahead {
			left = b.span(until)
		}
		if ahead {
			left = wordf("%s后", "%s", left)
		}
		out.Detail = wordf("超额 · %s", "Overage · %s", left)
	case b.dense && out.Unit == (rows.Text{}) && !w.OneTime: // a spent grant never returns
		out.Detail = unknownReturn
		if ahead {
			out.Detail = wordf("%s后恢复", "back in %s", brief)
		}
	case b.dense:
		out.Detail = wait
	}
	out.DetailShort = joined(" ", name, metered, brief)
	if spent && !w.Full && !w.OneTime && !ahead {
		// Keep the window name when there is only room for the missing-value mark (CR-4412b).
		out.DetailShort = joined(" ", name, same("—"))
		if name != (rows.Text{}) {
			out.Detail = briefUnknownReturn
		} else if b.dense {
			out.DetailShort = briefUnknownReturn
		}
	}
	out.Detail = joined(" · ", name, out.Detail)
	if w.OneTime {
		out.DetailShort = wait
	}
	return out
}

func (m member) overage() bool { return m.window != nil && m.window.Full && *m.left <= 0 }

func (m member) balance() bool {
	return m.known() && m.account.Credits != nil && m.account.Credits.Balance != nil
}

func (b *builder) glanceRow(m member) wire.SurfaceRow {
	shown := b.counted(m)
	row := b.base(shown, m.balance(), nil)
	row.Plan, row.Lane = planLine(m), b.lane(m)
	if m.window != nil {
		row.Label, _ = m.words(*m.window)
	}
	if by, ok := b.announcedWait(m); ok {
		// The cell and the lane have no room for the condition, so the speech opens with it (#4668).
		rest := rows.Text{ZH: strings.TrimPrefix(row.Spoken.ZH, m.name.ZH), EN: strings.TrimPrefix(row.Spoken.EN, m.name.EN)}
		row.Spoken = plus(announcedByLine(m.name, by), rest)
	}
	row.Spoken = plus(row.Spoken, b.keptSaid(m), opensDeck)
	var spend rows.Text
	if m.left == nil && !m.balance() {
		spend = b.spend(m, b.in.SpentToday)
	}
	switch {
	case m.reading:
		row.Plan = text("读取中", "reading")
	case m.waiting:
		row.Plan = catalogueText(catalogue.Message{Key: "glance.waitingForConsent"})
		row.Value, row.Emphasis = text("还没读", "not read yet"), wire.SurfaceEmphasisPlan
	case m.api() && m.balance():
		row.Value, row.Detail = same(rows.Money(*m.account.Credits, false)), text("余额", "balance")
	case spend != (rows.Text{}):
		row.Value, row.Detail = spend, todayText
		row.Spoken = plus(m.name, wordf("，按量付费，今天 %s", ", pay as you go, today %s", row.Value), opensDeck)
	case m.left == nil && m.State == rows.QuotaStateFailed:
		row.Mark, row.Value = wire.SurfaceMarkQuestion, cause(m)
		short, long := b.lastOK(m)
		row.Detail = short
		if long != (rows.Text{}) {
			row.Spoken = plus(b.spoken(m, false, nil), wordf("。%s", ". %s", long), opensDeck)
		}
	case m.left == nil:
		row.Value, row.Emphasis = same("—"), wire.SurfaceEmphasisNone
	default:
		row.Value, row.Unit, row.Detail = b.reading(shown.window)
		row.Bar, row.Short, row.Long = b.bar(shown.window), b.cell(shown, shown.short), b.cell(shown, shown.long)
		if m.displayUsedUp() {
			row.Detail = b.usedBack(shown.returnsAt)
		}
		if row.Unit == (rows.Text{}) {
			row.Emphasis = wire.SurfaceEmphasisDetail
		} else if m.risk() {
			row.Mark = wire.SurfaceMarkWarning
		}
	}
	if m.State == rows.QuotaStateFailed && m.left != nil {
		_, read := b.lastOK(m)
		row.Spoken = plus(m.name, wordf("，%s", ", %s", joined(" · ", cause(m), read)), opensDeck)
		row.Mark, row.Plan, row.Emphasis = wire.SurfaceMarkQuestion, cause(m), wire.SurfaceEmphasisNone
	} else if m.old() && row.Mark != wire.SurfaceMarkQuestion {
		row.Plan, _ = b.readAt(m)
		if at := m.readTime(); m.keptAfterFailure() && at != nil && b.daysSince(*at) > 0 {
			// failed-reading-earlier-day: the date fits beside the reset, the tooltip keeps the clock.
			row.Plan = catalogueText(catalogue.Message{Key: "glance.failedReadingDate", Params: map[string]any{"date": b.timeOrDate(*at).EN}})
		}
		row.Emphasis = wire.SurfaceEmphasisNone
	}
	// From five rows there is no plan line: a kept reading says "old" and when it was read, behind the name (D946). With two
	// to four rows a wholly kept row says its age on the plan line above, and one kept window beside a current reading takes
	// that line with the same words (#4297). An earlier day is its date alone and the tooltip keeps its time (#3320). Kept
	// numbers behind "?" keep that time too (D943); a "?" row without numbers has none.
	if at, window := b.keptAt(m); at != nil && (window != nil || b.dense && (row.Mark != wire.SurfaceMarkQuestion || m.left != nil)) {
		row.Plan = wordf("旧 %s", "old %s", b.timeOrDate(*at))
		row.PlanIsAge = true
	}
	row.Tooltip = b.tooltip(m, row)
	if m.State == rows.QuotaStateFailed {
		last := failure(m)
		if last.Code == rows.CodeKeyRemovalUnfinished && last.NextStep != nil {
			row.Recovery = last.NextStep
			tooltip := joined(" · ", *row.Tooltip, *last.NextStep)
			row.Tooltip = &tooltip
			short, read := b.lastOK(m)
			row.Detail = short
			if at := m.readTime(); at != nil && short != (rows.Text{}) {
				row.Detail = b.timeOrDate(*at)
			}
			failureWords := joined(" · ", cause(m), *last.NextStep, read)
			row.Spoken = plus(m.name, spokenText(
				catalogue.Message{Key: "glance.removalSpeech", Params: map[string]any{"failure": failureWords.EN}},
				catalogue.Message{Key: "glance.removalSpeech", Params: map[string]any{"failure": failureWords.ZH}},
			), opensDeck)
			for _, cell := range []*wire.SurfaceCell{row.Short, row.Long} {
				if cell != nil {
					cell.Mark, cell.Emphasis = wire.SurfaceMarkNone, wire.SurfaceEmphasisNone
				}
			}
		}
	}
	return row
}

var opensDeck = text("，按回车打开完整面板并选中", ", Return opens the Deck on it")

// tooltip is what a Glance row has no room for: the full sentence of the state table behind its short form, else whose row
// it is, with the time of its reading.
func (b *builder) tooltip(m member, row wire.SurfaceRow) *rows.Text {
	var out rows.Text
	_, read := b.lastOK(m)
	by, announced := b.announcedWait(m)
	switch {
	case m.reading:
		return nil
	case m.waiting:
		out = row.Plan
	case m.State == rows.QuotaStateFailed, m.keptAfterFailure():
		out = joined(" · ", cause(m), read)
	case m.api() && m.balance():
		out = text("钱包余额", "Wallet balance")
		if m.old() {
			out = joined(" · ", out, read)
		}
	case m.api() && row.Detail == todayText:
		out = text("今天 · 按量付费，没有额度", "today · pay as you go, no quota")
	case m.overage() && !m.old() && !announced:
		out = row.Detail
	case m.displayUsedUp() && m.returnsAt == nil:
		// A cell can have room for "—" alone (CR-4412b), so the whole sentence is here for any number of rows. An old
		// reading's age is left out of it: read says when that was.
		out = joined(" · ", plus(m.name, b.usedUpSaid(m), runningWords(m)), read)
	case m.ReadingUsable && m.returnsAt != nil && !m.old():
		back := b.returns(&m)
		if announced {
			back = announcedByLine(m.name, by)
		}
		out = joined(" · ", back, read)
	default:
		out = joined(" · ", m.name, read)
	}
	if row.PlanIsAge {
		at, window := b.keptAt(m)
		if latest := m.readTime(); window != nil && latest != nil && !at.Equal(*latest) {
			_, name := m.words(*window)
			if window.Role == rows.RoleWeekly {
				name = text("周", "week")
			}
			kept := wordf("%s额度上次读到 %s", "%s last read %s", name, b.readStamp(*at))
			out = joined(" · ", out, kept)
		}
	}
	if b.rulesMissing(m) {
		out = joined(" · ", out, peakUnavailable)
	}
	return &out
}

// announcedByLine is the line of a used-up subscription that waits for an announced reset, with its condition, as the
// hover and the speech say it.
func announcedByLine(name, by rows.Text) rows.Text {
	said := localized(catalogue.Message{Key: "glance.announcedBy", Params: map[string]any{"time": by.ZH}},
		catalogue.Message{Key: "glance.announcedBy", Params: map[string]any{"time": by.EN}})
	return plus(name, same(" "), said)
}

// lastOK is the last good read: today its time, else its date, and in the long form both. Empty when it is not known.
func (b *builder) lastOK(m member) (short, long rows.Text) {
	b = b.readingClock()
	at := m.readTime()
	if at == nil || at.After(b.in.Now) {
		return rows.Text{}, rows.Text{}
	}
	return wordf("上次成功 %s", "last ok %s", b.timeOrDate(*at)), wordf("上次成功 %s", "last ok %s", b.readStamp(*at))
}

// timeOrDate is a past instant where there is room for one of the two: today its time, else its date.
func (b *builder) timeOrDate(at time.Time) rows.Text {
	layout := "15:04"
	if b.daysSince(at) > 0 {
		layout = "1/2"
	}
	return same(at.In(b.in.Zone).Format(layout))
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
	plan := planName(m)
	if cards := m.account.ResetCards; cards != nil && cards.Count != nil && *cards.Count > 0 {
		reserve := wordf("可重置 %s", "res. %s", same(strconv.Itoa(*cards.Count)))
		if plan == (rows.Text{}) {
			return reserve
		}
		return plus(plan, same(" · "), reserve)
	}
	return plan
}

// planName is empty for an unknown plan and for one that only says the name again ("Kimi Code / Kimi Code").
func planName(m member) rows.Text {
	if name := m.account.Plan.Name; name != nil && !strings.EqualFold(strings.TrimSpace(name.ZH), strings.TrimSpace(m.name.ZH)) ||
		name != nil && !strings.EqualFold(strings.TrimSpace(name.EN), strings.TrimSpace(m.name.EN)) {
		return text(name.ZH, name.EN)
	}
	return rows.Text{}
}

func (m member) reason() rows.Text {
	if m.State == rows.QuotaStateFailed || m.keptAfterFailure() {
		return cause(m)
	}
	return m.row.Reason.Text
}

// failure is what the last read of a subscription ended with, in the engine's words for its tool (rows/causes.go): the
// account's own failure, else the row's reason and step.
func failure(m member) rows.Failure {
	// A row that needs the Keychain waits for the user whatever its account's last read said, like its class.
	if last := m.account.LastFailure; m.row.State != rows.StateNeedsKeychain && last != nil && last.Text != nil {
		return *last
	}
	said := rows.Failure{Code: m.row.Reason.Code, Class: rows.Describe(m.row.Reason.Code).Class, Text: &m.row.Reason.Text}
	if m.row.NextStep != nil {
		said.NextStep = &m.row.NextStep.Text
	}
	return said
}

// cause is why a subscription has no current reading.
func cause(m member) rows.Text { return *failure(m).Text }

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

// remark is the one thing worth saying beside a name: what cannot be read, what runs out early, what is used up.
func (m member) remark() rows.Text {
	switch {
	case m.State == rows.QuotaStateFailed:
		return text(" 读不到", " unreadable")
	case m.risk():
		return text(" 会提前用完", " runs out early")
	case m.known() && m.blocker != nil:
		return text(" 已用完", " used up")
	}
	return rows.Text{}
}

// glanceRest is the last Glance row from nine subscriptions on (#2607): it names the others, those used up first, then
// those that run out early, and opens the Deck. A failed or old reading ranks nothing.
func (b *builder) glanceRest(list []member) wire.SurfaceRow {
	rank := func(m member) int {
		if m.old() {
			return 2
		}
		switch m.State {
		case rows.QuotaStateUsedUp:
			return 0
		case rows.QuotaStateRunsOut:
			return 1
		}
		return 2
	}
	list = slices.Clone(list)
	slices.SortStableFunc(list, func(x, y member) int { return rank(x) - rank(y) })
	names, said := []rows.Text{}, []rows.Text{}
	for _, m := range list {
		mark := []rows.Text{text(" 用完", " used"), same(" !"), {}}[rank(m)]
		if m.State == rows.QuotaStateFailed {
			mark = same(" ?")
		}
		remark := m.remark()
		if m.old() && m.State != rows.QuotaStateFailed {
			remark = rows.Text{}
		}
		names, said = append(names, plus(m.name, mark)), append(said, plus(m.name, remark))
	}
	count := same(strconv.Itoa(len(list)))
	others := joinTexts(said, "、", ", ")
	return wire.SurfaceRow{Kind: wire.SurfaceRowRest, Name: wordf("另外 %s 个", "%s more", count), Plan: joinTexts(names, "、", ", "), Tooltip: &others,
		Mark: wire.SurfaceMarkNone, Emphasis: wire.SurfaceEmphasisNone,
		Spoken: wordf("另外 %s 个：%s，按回车打开完整面板", "%s more: %s, Return opens the Deck", count, joinTexts(said, "、", ", "))}
}

func restSpoken(count int, lowest *member, risk bool) rows.Text {
	out := wordf("其余 %s 个", "%s more", same(strconv.Itoa(count)))
	if lowest != nil {
		value, unit := lowestText(lowest)
		if lowest.displayUsedUp() {
			out = plus(out, wordf("，其中 %s 已用完", ", lowest %s used up", lowest.name))
		} else {
			out = plus(out, wordf("，%s 剩得最少：%s", ", %s has the least left: %s", lowest.name, plus(value, unit)))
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

func runningWords(m member) rows.Text {
	if m.runningUntil == nil {
		return rows.Text{}
	}
	return text("，运行中", ", running")
}

// spokenText formats each message with the speech fields in its own language.
func spokenText(en, zh catalogue.Message) rows.Text {
	english, _ := en.Text("en")
	chinese, _ := zh.Text("zh-CN")
	return text(chinese, english)
}

func spokenSentence(sentence rows.Text) rows.Text {
	return spokenText(
		catalogue.Message{Key: "widget.spokenLastRead", Params: map[string]any{"lastRead": sentence.EN}},
		catalogue.Message{Key: "widget.spokenLastRead", Params: map[string]any{"lastRead": sentence.ZH}},
	)
}

// spoken is the whole row as one sentence for VoiceOver (prototype rowSay); without the main number when b is plain.
func (b *builder) spoken(m member, showBalance bool, speech *wire.SurfaceSpeech) rows.Text {
	running, out := runningWords(m), m.name
	switch {
	case m.reading:
		return plus(out, text("，读取中", ", reading"))
	case m.waiting:
		return plus(out, text("，等你同意，还没读任何数据", ", waiting for consent, nothing read yet"))
	case m.headline() != nil:
		out = plus(out, wordf("，%s", ", %s", m.headline().Text), running)
	case speech != nil && !m.api() && m.left == nil && speech.Value != (rows.Text{}):
		if b.plain {
			out = plus(out, same(" "), speech.State)
		} else {
			out = plus(out, same(" "), speech.Value)
			if m.keptAfterFailure() || m.State == rows.QuotaStateFailed {
				out = plus(out, spokenSentence(speech.State))
			}
		}
		if speech.NextStep != (rows.Text{}) {
			out = plus(out, spokenSentence(speech.NextStep))
		}
	case m.State == rows.QuotaStateFailed && m.left == nil && !m.api():
		if speech != nil && speech.NextStep != (rows.Text{}) {
			// Keep the widget's remedy beside the unreadable state and still name the failure.
			step := text(strings.TrimSuffix(speech.NextStep.ZH, "。"), strings.TrimSuffix(speech.NextStep.EN, "."))
			failure := cause(m)
			return plus(out, spokenText(
				catalogue.Message{Key: "widget.spokenFailure", Params: map[string]any{"cause": failure.EN, "state": speech.State.EN, "step": step.EN}},
				catalogue.Message{Key: "widget.spokenFailure", Params: map[string]any{"cause": failure.ZH, "state": speech.State.ZH, "step": step.ZH}},
			))
		}
		return plus(out, wordf("，读不到额度。%s", ", quota can't be read. %s", cause(m)))
	case m.api() && b.plain:
		out = plus(out, text("，按量付费", ", pay as you go"), running)
	case m.api() && showBalance:
		out = plus(out, wordf("，按量付费，余额 %s", ", pay as you go, balance %s", same(rows.Money(*m.account.Credits, false))), running)
	case m.left == nil && m.AvailabilityNotice != nil && m.AvailabilityNotice.ShowWithAvailable:
		// The engine withdrew a reading that is out of date (#2708).
		return plus(out, text("，读数已过期", ", reading is out of date"), running)
	case m.left == nil:
		return plus(out, text("，还没有读数", ", no reading yet"), running)
	default:
		_, window := m.words(*m.window)
		until := m.window.ResetsAt
		switch {
		case m.displayUsedUp() && b.plain:
			_, blocker := m.words(*m.blocker)
			out = plus(out, wordf("，%s额度用完", ", %s quota used up", blocker))
		case m.displayUsedUp():
			out = plus(out, b.usedUpSaid(m))
		case m.overage():
			out = plus(out, wordf("，%s额度用完，超额按量，%s", ", %s quota used up, pay as you go now, %s", window, b.back(until)))
		default:
			said := b.quotaSaid(window, m.window)
			if b.plain {
				said = wordf("%s额度", "%s quota", window)
			}
			out = plus(out, wordf("，%s", ", %s", said))
			switch {
			case speech != nil && m.risk():
				out = plus(out, spokenText(
					catalogue.Message{Key: "widget.spokenForecast", Params: map[string]any{"timing": speech.Timing.EN}},
					catalogue.Message{Key: "widget.spokenForecast", Params: map[string]any{"timing": speech.Timing.ZH}},
				))
			case m.risk() && m.forecast != m.window:
				_, forecast := m.words(*m.forecast)
				out = plus(out, wordf("，按当前速度，%s额度约 %s后用完", ", at this pace %s runs out in %s", forecast, b.span(m.runsOutAt)))
			case m.risk():
				out = plus(out, wordf("，按当前速度约 %s后用完", ", at this pace runs out in %s", b.span(m.runsOutAt)))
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
		if speech != nil {
			return plus(out, spokenSentence(speech.LastRead))
		}
		_, long := b.readAt(m)
		out = plus(out, wordf("。%s", ". %s", long))
	}
	return out
}

// usedUpSaid is what follows the name of a used-up subscription: the quota that stops it and when that one is back.
func (b *builder) usedUpSaid(m member) rows.Text {
	_, blocker := m.words(*m.blocker)
	return wordf("，%s额度用完，%s", ", %s quota used up, %s", blocker, b.back(m.returnsAt))
}

// quotaSaid is one quota and its figure as a row says them.
func (b *builder) quotaSaid(name rows.Text, w *rows.Window) rows.Text {
	value, unit := b.number(w)
	switch {
	case *w.RemainingPercent <= 0 && !w.Full:
		return wordf("%s额度用完", "%s quota used up", name)
	case b.in.Params.Basis == wire.SurfaceBasisUsed:
		return wordf("%s额度已用 %s", "%s quota %s used", name, plus(value, unit))
	}
	return wordf("%s额度剩 %s", "%s quota %s left", name, plus(value, unit))
}

// keptSaid names the kept window that a row draws beside a current one (#4297): its figure and when it was read. A row
// that is wholly current or wholly kept has none.
func (b *builder) keptSaid(m member) rows.Text {
	at, window := b.keptAt(m)
	if window == nil {
		return rows.Text{}
	}
	_, name := m.words(*window)
	return wordf("。%s，上次成功 %s", ". %s, last read %s", b.quotaSaid(name, window), b.readStamp(*at))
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
// something used up, then the expiry notice, then whether the readings last (calm), then the remaining verdict. A fact each time,
// never advice (D757). Its words are the Glance state table's (#3050). A sentence about one subscription says which one.
func (b *builder) conclusion(list []member, state wire.SurfaceState, expired, updates rows.Text) (sentence, note rows.Text, subject *wire.SurfaceSubject) {
	about := func(m *member, mark wire.SurfaceMark, rest, note rows.Text) (rows.Text, rows.Text, *wire.SurfaceSubject) {
		return plus(m.name, rest), note, &wire.SurfaceSubject{MemberID: m.id, Name: m.name, Rest: rest, Mark: mark, Spoken: plus(m.name, opensDeck)}
	}
	ifCovered := text("（如果包含你的账号）", "(if it covers your account)")
	announcedRest := func(by rows.Text) rows.Text { return wordf(" 官方预告 %s 前重置", " announced reset by %s", by) }
	// returning says when a used-up subscription is back. An announced reset that counts for it takes the place of the
	// regular return (#4668); the line then says the state of the quota, so it names no event that news would retire.
	returning := func(m *member) (rows.Text, rows.Text, *wire.SurfaceSubject) {
		if by, ok := b.announcedWait(*m); ok {
			return about(m, wire.SurfaceMarkNone, announcedRest(by), ifCovered)
		}
		return about(m, wire.SurfaceMarkNone, b.backAt(m), rows.Text{})
	}
	within := func(at *time.Time) bool {
		if at == nil || !at.After(b.in.Now) {
			return false
		}
		b.wake(at.Add(-b.reach()))
		return at.Sub(b.in.Now) <= b.reach()
	}
	var runOut, back, farBack *member
	var backAt, farBackAt *time.Time
	for i := range list {
		m := &list[i]
		if m.risk() && within(m.runsOutAt) && (runOut == nil || m.runsOutAt.Before(*runOut.runsOutAt)) {
			runOut = m
		}
		if !m.ReadingUsable || m.returnsAt == nil {
			continue
		}
		at, _ := b.usedUpReturn(*m)
		if within(at) && (back == nil || at.Before(*backAt)) {
			back, backAt = m, at
		}
		if farBack == nil || at.Before(*farBackAt) {
			farBack, farBackAt = m, at
		}
	}
	long := func(m *member, w *rows.Window) rows.Text { _, words := m.words(*w); return words }
	// A used-up subscription with a known return is said by that return: news of a reset is only its mark (#4668).
	told, news := b.nextAnnouncement(slices.DeleteFunc(slices.Clone(list), func(m member) bool {
		return m.blocker != nil && m.returnsAt != nil
	}))
	// Keep the usual subject priority. A nearer conditional reset belongs
	// to the same subscription as the projected run-out or return.
	first := runOut
	if first == nil {
		first = back
	}
	var priority *member
	var due *time.Time
	var dueBy *rows.ResetEvent
	for i := range list {
		m := &list[i]
		if first != nil && first != m {
			continue
		}
		if at, by := b.tightDeadline(m); by != nil && (dueBy == nil || at.Before(*due)) {
			priority, due, dueBy = m, at, by
		}
	}
	// #4668: a projected run-out stays a warning beside an announced reset of the same window, and names both.
	var announced *time.Time
	var announcedBy *rows.ResetEvent
	if runOut != nil {
		announced, announcedBy = b.reset(*runOut, runOut.forecast)
	}
	reset, confirmed := b.confirmedReset(list)
	metered := slices.DeleteFunc(slices.Clone(list), func(m member) bool { return !m.api() || !m.Available })
	room := slices.ContainsFunc(list, func(m member) bool { return !m.api() && m.Available })
	spent := slices.ContainsFunc(list, func(m member) bool { return m.ReadingUsable && m.blocker != nil })
	earliest := func() rows.Text {
		if farBack == nil {
			return rows.Text{}
		}
		return wordf("最早恢复的是 %s：%s", "%s is back first, in %s", farBack.name, text(b.after(farBackAt).ZH, b.span(farBackAt).EN))
	}
	switch {
	case announcedBy != nil:
		// No ResetEventID: the warning is the quota's own, and stays when the news of the announcement retires.
		gap := earlyBy(runOut.forecast.ResetsAt.Sub(*runOut.runsOutAt))
		by := b.latestTime(*announced, announcedBy)
		rest := localized(catalogue.Message{Key: "glance.runOutEarly", Params: map[string]any{"gap": gap.ZH}},
			catalogue.Message{Key: "glance.runOutEarly", Params: map[string]any{"gap": gap.EN}})
		note = localized(catalogue.Message{Key: "glance.announcedBy", Params: map[string]any{"time": by.ZH}},
			catalogue.Message{Key: "glance.announcedBy", Params: map[string]any{"time": by.EN}})
		return about(runOut, wire.SurfaceMarkWarning, rest, note)
	case dueBy != nil && priority.blocker != nil && priority.returnsAt != nil:
		return returning(priority)
	case dueBy != nil:
		sentence, note, subject = about(priority, wire.SurfaceMarkNone, announcedRest(b.latestTime(*due, dueBy)), ifCovered)
		subject.ResetEventID = &dueBy.ID
		return sentence, note, subject
	case runOut != nil:
		sentence, note, subject = about(runOut, wire.SurfaceMarkWarning, wordf(" %s约 %s 用完", " %s runs out ~%s", forecastQuota(long(runOut, runOut.forecast)), b.glanceTime(*runOut.runsOutAt, true)), rows.Text{})
		return plus(paceLead, sentence), note, subject
	case back != nil:
		return returning(back)
	case expired != (rows.Text{}):
		return expired, updates, nil
	case told != nil:
		sentence, note, subject = about(told, wire.SurfaceMarkNone, wordf(" 官方公告 %s 重置", " announced reset %s", b.announcedTime(news)), text("（待确认）", "(unconfirmed)"))
		subject.ResetEventID = &news.id
		return sentence, note, subject
	case reset != nil:
		return about(reset, wire.SurfaceMarkNone, plus(same(" "), confirmed), rows.Text{})
	case spent && !room && len(metered) > 0:
		return plus(text("额度都用完了 · 按量可用：", "Quotas used up · pay-as-you-go: "), joinNames(metered, "、", ", ")), earliest(), nil
	case slices.ContainsFunc(list, member.keptAfterFailure) && !slices.ContainsFunc(list, func(m member) bool {
		return m.State != rows.QuotaStateFailed && !m.keptAfterFailure()
	}):
		// #2592: a kept reading after a failed read is no calm state either. Failed readings alone fall through below.
		return text("现在都读不到", "Nothing can be read now"), rows.Text{}, nil
	case len(list) == 1 && list[0].headline() != nil:
		return list[0].headline().Text, rows.Text{}, nil
	case room || len(metered) > 0 || slices.ContainsFunc(list, func(m member) bool { return m.countOnly }) ||
		slices.ContainsFunc(list, member.headlineRoom):
		sentence, note = b.calm(list)
		return sentence, note, nil
	case state == wire.SurfaceLoading:
		return readingLine, readingNote, nil
	case state == wire.SurfaceEmpty:
		return text("还没有订阅", "No subscriptions yet"), text("在订阅管理里接入一个", "Add one in Subscriptions"), nil
	case state == wire.SurfaceConsent:
		waiting := len(slices.DeleteFunc(slices.Clone(list), func(m member) bool { return !m.waiting }))
		english := "%s sign-ins found; we ask first"
		if waiting == 1 {
			english = "%s sign-in found; we ask first"
		}
		return wordf("找到 %s 个订阅的登录，读之前先逐个问你", english, same(strconv.Itoa(waiting))), rows.Text{}, nil
	case state == wire.SurfaceUnreadable:
		// One line (all-failed-kept): each row says its cause, or has it in its tooltip.
		return text("现在都读不到", "Nothing can be read now"), rows.Text{}, nil
	case farBack != nil:
		return returning(farBack)
	case !slices.ContainsFunc(list, func(m member) bool { return !m.spentForGood() }):
		return text("现在都用不了 · 恢复时间未知", "Nothing available · return unknown"), rows.Text{}, nil
	case !slices.ContainsFunc(list, member.current):
		sentence, note = b.calm(list)
		return sentence, note, nil
	case !slices.ContainsFunc(list, member.spentForGood) && slices.ContainsFunc(list, member.currentUsageOnly):
		return catalogueText(catalogue.Message{Key: "quota.noLimit"}), rows.Text{}, nil
	}
	return text("现在都用不了", "Nothing usable right now"), rows.Text{}, nil
}

var (
	// paceBasis is what a forecast assumes; a client draws it smaller and drops it first.
	paceBasis = text("（按当前速度）", "(at current pace)")
	// paceLead opens a run-out sentence with what it assumes (#3192); a client drops it first too.
	paceLead    = text("按当前速度，", "At this pace, ")
	readingLine = text("正在读取额度…", "Reading quotas…")
	readingNote = text("ModelPlan 会自动重试", "ModelPlan retries on its own")
)

// earlyBy is how long before its reset a window runs out: ~2d, ~18h or ~20m, rounded as rows.EarlyGap.
func earlyBy(gap time.Duration) rows.Text {
	minutes, hours := max(1, int(math.Round(gap.Minutes()))), int(math.Round(gap.Hours()))
	switch {
	case minutes < 60:
		return message(catalogue.Message{Key: "glance.earlyMinutes", Params: map[string]any{"count": strconv.Itoa(minutes)}})
	case hours < 24:
		return message(catalogue.Message{Key: "glance.earlyHours", Params: map[string]any{"count": strconv.Itoa(hours)}})
	}
	return message(catalogue.Message{Key: "glance.earlyDays", Params: map[string]any{"count": strconv.Itoa(int(math.Round(gap.Hours() / 24)))}})
}

// returns says when a used-up subscription is back.
func (b *builder) returns(m *member) rows.Text {
	return plus(m.name, b.backAt(m))
}

func (b *builder) backAt(m *member) rows.Text {
	return wordf(" %s 恢复", " back %s", b.glanceTime(*m.returnsAt, false))
}

// spentForGood: used up, or an empty wallet, with no return that is known.
func (m member) spentForGood() bool {
	if m.api() {
		return m.ReadingUsable && m.balance() && *m.account.Credits.Balance == 0
	}
	return m.ReadingUsable && m.blocker != nil && m.returnsAt == nil
}

// current: a reading of now, not a kept one, a failed one or one still waited for.
func (m member) current() bool {
	return !m.reading && m.known() && !m.old() && m.account.ValueState == rows.ValueStateCurrent
}

// Only the windows in the current verdict count. A saved amount may outlive its display period.
func (m member) currentUsageOnly() bool {
	return m.current() && !m.api() && m.AvailabilityNotice == nil && len(m.Windows) == 1 &&
		slices.ContainsFunc(m.account.Windows, func(w rows.Window) bool {
			return w.UsedCredits != nil && m.display(&w) != nil
		})
}

// lasts: the engine judged every quota of the plan to last to its reset. No judgement is no evidence.
func (m member) lasts() bool {
	plan := m.plan()
	return len(plan) > 0 && !slices.ContainsFunc(plan, func(w *rows.Window) bool {
		return m.display(w).State == rows.QuotaStateStale || w.Forecast == nil ||
			!slices.Contains([]string{"on_track", "surplus", "full"}, w.Forecast.Pace)
	})
}

// limited: a quota of the plan is known to be used up, or to run out early.
func (m member) limited() bool {
	return m.risk() || slices.ContainsFunc(m.plan(), func(w *rows.Window) bool { return *w.RemainingPercent <= 0 })
}

// calm is the line when nothing runs out and nothing is on its way back within the range. It says that quotas last only
// for those the engine judged. A wallet, an uncapped amount or ZCode's count alone has no quota of a plan to judge.
func (b *builder) calm(list []member) (sentence, note rows.Text) {
	plans := slices.DeleteFunc(slices.Clone(list), func(m member) bool { return m.api() || m.countOnly || m.currentUsageOnly() })
	current := slices.DeleteFunc(slices.Clone(plans), func(m member) bool { return !m.current() })
	quiet := text("7天内没有已知变化", "No known changes in the next 7 days")
	if b.monthly {
		quiet = text("30天内没有已知变化", "No known changes in the next 30 days")
	}
	switch {
	case len(plans) == 0:
		return quiet, rows.Text{}
	case len(current) == 0:
		return text("没有当前读数", "No current reading"), rows.Text{}
	case slices.ContainsFunc(current, member.limited):
		// Past the range: nothing to announce yet, and no "all last" over it.
		return quiet, rows.Text{}
	case slices.ContainsFunc(current, func(m member) bool { return !m.lasts() }):
		return text("现在还看不出会不会提前用完", "Too early to tell if it lasts"), rows.Text{}
	case len(current) < len(plans):
		count := same(strconv.Itoa(len(current)))
		return wordf("读得到的 %s 个都够用到下次重置", "The %s that can be read last", count), paceBasis
	case len(plans) == 1:
		return text("够用到下次重置", "Lasts to the reset"), paceBasis
	}
	return text("都够用到下次重置", "All last to their reset"), paceBasis
}

// tucked follows the widget state with the unread count and marks in cell order.
// The first len(cells) tiles are the individual cells, in the same order.
func tucked(cells []member, tiles []wire.SurfaceRow, open int) rows.Text {
	out := rows.Text{}
	add := func(said rows.Text) {
		if out != (rows.Text{}) {
			out = plus(out, text("；", "; "))
		}
		out = plus(out, said)
	}
	if open > 0 {
		add(wordf("%s 条未读", "%s unread", same(strconv.Itoa(open))))
	}
	for i, m := range cells {
		say := stripMark(tiles[i])
		if say == (rows.Text{}) {
			continue
		}
		// The strip uses the short name from the table. Keep aliases and numbered names intact.
		name := m.name
		if name == same("Claude Code") && m.row.Name == (rows.Name{EN: name.EN, ZH: name.ZH}) {
			name = same("Claude")
		}
		add(plus(name, say))
	}
	return out
}

// stripMark is what the strip's mark beside a tile says; a tile without a mark says nothing. The widget paints its marks
// by the same rule, so an old reading or paid use is not spoken.
func stripMark(tile wire.SurfaceRow) rows.Text {
	switch {
	case tile.Tile == wire.SurfaceTileUsedUp:
		return text(" 已用完", " used up")
	case tile.NeedsUser && (tile.Tile == wire.SurfaceTileUnreadable || tile.Tile == wire.SurfaceTileKept):
		return text(" 读不到", " unreadable")
	case tile.Tile == wire.SurfaceTileNormal && tile.Mark == wire.SurfaceMarkInverted:
		return text(" 会提前用完", " runs out early")
	}
	return rows.Text{}
}

// Only visible subscriptions' open records contribute to the strip and its next change.
func (b *builder) unread() (open int) {
	for _, record := range b.in.Unread {
		if record.ExpiresAt.After(b.in.Now) && !slices.Contains(b.in.Params.Hidden, record.SubscriptionRef) {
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
	sentence, note := readingLine, readingNote
	if state == wire.SurfaceUnreadable {
		sentence, note = text("现在都读不到", "Nothing can be read right now"), text("后台读取没有运行，重开 ModelPlan 试试", "Reading is not running; reopen ModelPlan")
		row = wire.SurfaceRow{Kind: wire.SurfaceRowSubscription, MarkDimmed: true, Name: sentence, Mark: wire.SurfaceMarkQuestion,
			Emphasis: wire.SurfaceEmphasisValue, Value: note, Spoken: plus(sentence, text("，", ", "), note)}
	}
	glance := wire.Surface{State: state, Title: text("额度 · 全部", "Quota · All"), Range: text("7天", "7d"), Sentence: sentence, Note: note,
		Rows: []wire.SurfaceRow{row}, RestRows: []wire.SurfaceRow{}, Days: []wire.SurfaceDay{}}
	if row.Kind == wire.SurfaceRowReading {
		glance.Rows = []wire.SurfaceRow{} // no rows yet: the waiting line alone (#3050)
	}
	row.Name, row.Value, row.Tile = rows.Text{}, same("—"), wire.SurfaceTileUnreadable
	row.Label, row.Emphasis = text("读不到", "No data"), wire.SurfaceEmphasisNone
	if row.Kind == wire.SurfaceRowReading {
		row.Value, row.Label, row.Tile = rows.Text{}, text("读取中", "Reading"), wire.SurfaceTileReading
	}
	row.LabelLong = row.Label
	widget := wire.Surface{State: state, Title: text("额度条", "Quota Bar"), Sentence: rows.Text{}, Rows: []wire.SurfaceRow{row}, RestRows: []wire.SurfaceRow{}, Days: []wire.SurfaceDay{}}
	return wire.Surfaces{Glance: glance, Widget: widget}
}
