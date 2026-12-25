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
	widget := wire.Surface{State: state, Title: text("额度条", "Widget"), Sentence: b.tucked(list, expired), Note: updates, Days: []wire.SurfaceDay{}}
	widget.Rows = b.view(list, MaxSlots, b.widgetRow, b.widgetRest)
	widget.RestRows = []wire.SurfaceRow{}
	if state == wire.SurfaceConsent {
		glance.Days = []wire.SurfaceDay{} // nothing is read, so there is no strip (consent-first-run)
	}
	// #3050: while the first reads run there is a waiting line and no row or strip.
	if len(list) > 0 && !slices.ContainsFunc(list, func(m member) bool { return m.tool != toolReading }) {
		glance.Rows, glance.Days = []wire.SurfaceRow{}, []wire.SurfaceDay{}
	}
	if len(glance.Rows) > 0 && len(list) > 0 {
		b.shape(&glance, list)
	}
	if len(list) == 0 {
		b.emptyGlance(&glance)
		widget.Rows = []wire.SurfaceRow{addRow(rows.Text{}, rows.Text{}, text("接入", "Add"))}
	}
	return wire.Surfaces{Glance: glance, Widget: widget, NextChangeAt: b.next, At: in.Params.At}
}

// emptyGlance is the link and its words when no subscription is listed (#3050). Readers that are off, and a Mac on which no
// tool was found, say so and draw no strip; any other empty Glance asks for a subscription.
func (b *builder) emptyGlance(glance *wire.Surface) {
	var name, plan, sentence rows.Text
	switch p := b.in.Projection; {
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

// spentAt is "used up" at a previewed instant: the plan's limits that are at 0 % by then, used up now or run out by
// the trusted forecast, and not reset yet. As now, the one that clears last names the return, and one without a known
// reset leaves it unknown.
func (b *builder) spentAt(m member, at time.Time) (blocker *rows.Window, returns *time.Time) {
	for i := range m.account.Windows {
		w := &m.account.Windows[i]
		shown := slices.IndexFunc(m.Windows, func(d rows.QuotaWindowDisplay) bool { return d.ID == w.ID })
		if shown < 0 || w.Full || w.RemainingPercent == nil || !planWindow(*w) {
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
	if spent && !w.Full && b.in.Params.Basis != wire.SurfaceBasisUsed {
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
	case spent:
		detail = b.back(w.ResetsAt)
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
	out.Detail, out.DetailShort = joined(" · ", name, out.Detail), joined(" ", name, metered, brief)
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
	row := b.base(m)
	row.Plan, row.Lane = planLine(m), b.lane(m)
	if m.window != nil {
		row.Label, _ = m.words(*m.window)
	}
	row.Spoken = plus(row.Spoken, opensDeck)
	switch {
	case m.tool == toolReading:
		row.Plan, row.Spoken = text("读取中", "reading"), b.spoken(m)
	case m.State == rows.QuotaStateConsent:
		row.Plan = text("等你同意 · 在完整面板里看要读什么", "waiting for consent · open the Deck to see what is read")
		row.Value, row.Emphasis = text("还没读", "not read yet"), wire.SurfaceEmphasisPlan
	case m.api() && m.balance():
		row.Value, row.Detail = same(money(*m.account.Credits, false)), text("余额", "balance")
	case m.left == nil && m.State == rows.QuotaStateFailed, m.tool == toolUnreadable:
		row.Mark, row.Value = wire.SurfaceMarkQuestion, briefCause(m)
		short, long := b.lastOK(m)
		row.Detail, row.Spoken = short, b.spoken(m)
		if long != (rows.Text{}) {
			row.Spoken = plus(row.Spoken, wordf("。%s", ". %s", long))
		}
		if m.tool == toolUnreadable {
			row.MemberID = "" // the Deck has no place for a subscription without a reading, so there is nothing to open
		} else if m.id != "" {
			row.Spoken = plus(row.Spoken, opensDeck)
		}
	case m.left == nil:
		row.Value, row.Emphasis = same("—"), wire.SurfaceEmphasisNone
	default:
		row.Value, row.Unit, row.Detail = b.reading(m.window)
		row.Bar, row.Short, row.Long = b.bar(m.window), b.cell(m, m.short), b.cell(m, m.long)
		if m.displayUsedUp() {
			row.Detail = b.usedBack(m.returnsAt)
		}
		if row.Unit == (rows.Text{}) {
			row.Emphasis = wire.SurfaceEmphasisDetail
		} else if m.risk() {
			row.Mark = wire.SurfaceMarkWarning
		}
	}
	if m.old() && row.Mark != wire.SurfaceMarkQuestion {
		row.Plan, _ = b.readAt(m)
		row.Emphasis = wire.SurfaceEmphasisNone
	}
	// From five rows there is no plan line: a kept reading says "old" and when it was read, behind the name (D946).
	if b.dense && row.Mark != wire.SurfaceMarkQuestion {
		if at := b.keptAt(m); at != nil {
			row.Plan = wordf("旧 %s", "old %s", b.clock(*at))
		}
	}
	row.Tooltip = b.tooltip(m, row)
	return row
}

var opensDeck = text("，按回车打开完整面板并选中", ", Return opens the Deck on it")

// tooltip is what a Glance row has no room for: the full sentence of the state table behind its short form, else whose row
// it is, with the time of its reading.
func (b *builder) tooltip(m member, row wire.SurfaceRow) *rows.Text {
	var out rows.Text
	_, read := b.lastOK(m)
	switch {
	case m.tool == toolReading:
		return nil
	case m.State == rows.QuotaStateConsent:
		out = row.Plan
	case m.State == rows.QuotaStateFailed, m.keptAfterFailure(), m.tool == toolUnreadable:
		out = joined(" · ", fullCause(m), read)
	case m.api() && m.balance():
		out = text("钱包余额", "Wallet balance")
		if m.old() {
			out = joined(" · ", out, read)
		}
	case m.overage() && !m.old():
		out = row.Detail
	case m.ReadingUsable && m.returnsAt != nil && !m.old():
		out = joined(" · ", b.returns(&m), read)
	default:
		out = joined(" · ", m.name, read)
	}
	if b.rulesMissing(m) {
		out = joined(" · ", out, peakUnavailable)
	}
	return &out
}

// lastOK is the last good read: today its time, else its date, and in the long form both. Empty when it is not known.
func (b *builder) lastOK(m member) (short, long rows.Text) {
	at := m.readTime()
	if at == nil || at.After(b.in.Now) {
		return rows.Text{}, rows.Text{}
	}
	local := at.In(b.in.Zone)
	day, when := same(local.Format("15:04")), same(local.Format("15:04"))
	if b.daysSince(*at) > 0 {
		day, when = same(local.Format("1/2")), same(local.Format("1/2 15:04"))
	}
	return wordf("上次成功 %s", "last ok %s", day), wordf("上次成功 %s", "last ok %s", when)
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
		reserve := wordf("储备 %s", "res. %s", same(strconv.Itoa(*cards.Count)))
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

func cause(m member) rows.Text {
	if failure := m.account.LastFailure; failure != nil {
		return rows.Describe(failure.Code).Text
	}
	return m.row.Reason.Text
}

// failure is the code behind a row that cannot be read now, with the engine's full sentence.
func failure(m member) (rows.Code, rows.Text) {
	if last := m.account.LastFailure; last != nil {
		return last.Code, rows.Describe(last.Code).Text
	}
	return m.row.Reason.Code, m.row.Reason.Text
}

// causeWords are the words of the Glance state table for a failure; false for one that it does not name.
func causeWords(code rows.Code) (rows.Text, bool) {
	switch code {
	case rows.CodeLoginExpired, rows.CodeHTTP401:
		return text("登录过期", "Sign-in expired"), true
	case rows.CodeHTTP403:
		return text("没有读取权限", "No permission to read"), true
	case rows.CodeKeychainUnset, rows.CodeKeychainDenied, rows.CodeKeychainCanceled, rows.CodeKeychainNotFound,
		rows.CodeKeychainUnavailable, rows.CodeKeychainConfirmationNeeded:
		return text("需要钥匙串访问权限", "Keychain access needed"), true
	case rows.CodeNetwork, rows.CodeTimeout:
		return text("连不上服务", "Can't reach the service"), true
	}
	return rows.Text{}, false
}

// briefCause fits the cells of a row. A failure without words of its own there has its sentence in the tooltip.
func briefCause(m member) rows.Text {
	code, _ := failure(m)
	if words, known := causeWords(code); known {
		return words
	}
	return text("读不到", "Can't read")
}

func fullCause(m member) rows.Text {
	code, sentence := failure(m)
	if words, known := causeWords(code); known {
		return words
	}
	return sentence
}

// widgetRow is one tile. It has no room for words: the caption says which number it is, in the words of
// desktop/tests/shared/states/widget.json (#2088).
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
		caption(text("待同意", "Allow?"))
		row.Value, row.Emphasis, row.MarkDimmed = same("—"), wire.SurfaceEmphasisNone, true
	case m.State == rows.QuotaStateFailed || m.tool == toolUnreadable:
		// D26 7.3: a failed tile is the inverted "?" alone, without the kept number. One without a reading is a tool's, and
		// the widget has no subscription behind it.
		if m.tool == toolUnreadable {
			row.MemberID = ""
		}
		row.Mark, row.MarkDimmed = wire.SurfaceMarkQuestion, true
		return row
	case m.api() && m.balance():
		caption(text("余额", "Balance")) // a real Credits.Balance only
		row.Value = same(money(*m.account.Credits, true))
	case m.left == nil:
		row.Value, row.Emphasis = same("—"), wire.SurfaceEmphasisNone
	case spent:
		short := widgetWords(*blocker)
		row.Label, row.LabelLong = text("恢复", "back"), wordf("%s 恢复", "%s back", short)
		row.Value, row.Unit = b.compact(returns)
		row.Bar, row.MarkDimmed = b.bar(m.window), true
	default:
		short := widgetWords(*m.window)
		row.Label, row.LabelLong = short, short // the bar says "left" (#2088)
		if b.in.Params.Basis == wire.SurfaceBasisUsed {
			row.Label = wordf("%s已用", "%s used", short)
		}
		if at := m.window.ResetsAt; at != nil && at.After(b.in.Now) {
			value, unit := b.whole(*at)
			row.LabelLong = plus(short, same(" "), value, unit)
		}
		row.Value, row.Unit = b.number(m.window)
		// Paid use goes on past the included quota; the client writes when that quota comes back (#2850).
		if at := m.window.ResetsAt; m.overage() && at != nil && at.After(b.instant()) {
			value, unit := b.compact(at)
			row.Detail = plus(value, unit)
		}
		row.Bar = b.bar(m.window)
		if m.risk() {
			row.Mark = wire.SurfaceMarkInverted
		}
	}
	if row.Bar != nil && m.second != nil {
		n := lit(*m.second.RemainingPercent)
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

// remark is the one thing worth saying beside a name: what cannot be read, what runs out early, what is used up.
func (m member) remark() rows.Text {
	switch {
	case m.State == rows.QuotaStateFailed, m.tool == toolUnreadable:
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
		if m.State == rows.QuotaStateFailed || m.tool == toolUnreadable {
			mark = same(" ?")
		}
		names, said = append(names, plus(m.name, mark)), append(said, plus(m.name, m.remark()))
	}
	count := same(strconv.Itoa(len(list)))
	others := joinTexts(said, "、", ", ")
	return wire.SurfaceRow{Kind: wire.SurfaceRowRest, Name: wordf("另外 %s 个", "%s more", count), Plan: joinTexts(names, "、", ", "), Tooltip: &others,
		Mark: wire.SurfaceMarkNone, Emphasis: wire.SurfaceEmphasisNone,
		Spoken: wordf("另外 %s 个：%s，按回车打开完整面板", "%s more: %s, Return opens the Deck", count, joinTexts(said, "、", ", "))}
}

func (b *builder) widgetRest(list []member) wire.SurfaceRow {
	lowest, risk := behind(list)
	value, unit := lowestText(lowest)
	row := wire.SurfaceRow{Kind: wire.SurfaceRowRest, Name: text("其余", "more"), Label: text("其余", "more"), LabelLong: text("其余", "more"),
		Value: same("+" + strconv.Itoa(len(list))), Detail: plus(text("最低 ", "low "), value, unit), Mark: wire.SurfaceMarkNone, Emphasis: wire.SurfaceEmphasisValue}
	if risk {
		row.Mark = wire.SurfaceMarkInverted
	}
	row.Spoken = plus(restSpoken(list), text("，打开完整面板看它们", ", opens the Deck"))
	return row
}

func restSpoken(list []member) rows.Text {
	lowest, risk := behind(list)
	count := same(strconv.Itoa(len(list)))
	out := wordf("其余 %s 个", "%s more", count)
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
	case m.left == nil && m.AvailabilityNotice != nil && m.AvailabilityNotice.ShowWithAvailable:
		// The engine withdrew a reading that is out of date (#2708).
		return plus(out, text("，读数已过期", ", reading is out of date"), running)
	case m.left == nil:
		return plus(out, text("，还没有读数", ", no reading yet"), running)
	default:
		_, window := m.words(*m.window)
		until := m.window.ResetsAt
		switch {
		case m.displayUsedUp():
			_, blocker := m.words(*m.blocker)
			out = plus(out, wordf("，%s额度用完，%s", ", %s quota used up, %s", blocker, b.back(m.returnsAt)))
		case m.overage():
			out = plus(out, wordf("，%s额度用完，超额按量，%s", ", %s quota used up, pay as you go now, %s", window, b.back(until)))
		default:
			value, unit := b.number(m.window)
			pattern := [2]string{"，%s额度剩 %s", ", %s quota %s left"}
			if b.in.Params.Basis == wire.SurfaceBasisUsed {
				pattern = [2]string{"，%s额度已用 %s", ", %s quota %s used"}
			}
			out = plus(out, wordf(pattern[0], pattern[1], window, plus(value, unit)))
			switch {
			case m.risk() && m.forecast != m.window:
				_, forecast := m.words(*m.forecast)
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
// something used up, then the expiry notice, then whether the readings last (calm), then nothing usable. A fact each time,
// never advice (D757). Its words are the Glance state table's (#3050). A sentence about one subscription says which one.
func (b *builder) conclusion(list []member, state wire.SurfaceState, expired, updates rows.Text) (sentence, note rows.Text, subject *wire.SurfaceSubject) {
	about := func(m *member, mark wire.SurfaceMark, rest, note rows.Text) (rows.Text, rows.Text, *wire.SurfaceSubject) {
		return plus(m.name, rest), note, &wire.SurfaceSubject{MemberID: m.id, Name: m.name, Rest: rest, Mark: mark, Spoken: plus(m.name, opensDeck)}
	}
	within := func(at *time.Time) bool {
		if at == nil || !at.After(b.in.Now) {
			return false
		}
		b.wake(at.Add(-b.reach()))
		return at.Sub(b.in.Now) <= b.reach()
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
	long := func(m *member, w *rows.Window) rows.Text { _, words := m.words(*w); return words }
	told, news := b.nextAnnouncement(list)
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
		return about(runOut, wire.SurfaceMarkWarning, wordf(" %s额约 %s 用完", " %s runs out ~%s", long(runOut, runOut.forecast), b.when(*runOut.runsOutAt, true)), paceBasis)
	case back != nil:
		return about(back, wire.SurfaceMarkNone, b.backAt(back), rows.Text{})
	case expired != (rows.Text{}):
		return expired, updates, nil
	case told != nil:
		return about(told, wire.SurfaceMarkNone, wordf(" 官宣 %s 重置", " announced reset %s", b.announcedTime(news)), text("（待确认）", "(unconfirmed)"))
	case spent && !room && len(metered) > 0:
		return plus(text("额度都用完了 · 按量可用：", "Quotas used up · pay-as-you-go: "), joinNames(metered, "、", ", ")), earliest(), nil
	case slices.ContainsFunc(list, member.keptAfterFailure) && !slices.ContainsFunc(list, func(m member) bool {
		return m.State != rows.QuotaStateFailed && m.State != rows.QuotaStateConsent && !m.keptAfterFailure()
	}):
		// #2592: a kept reading after a failed read is no calm state either, also beside one that waits for consent and
		// is read by nobody. Failed readings alone fall through below.
		return text("现在都读不到", "Nothing can be read now"), rows.Text{}, nil
	case room || len(metered) > 0 || slices.ContainsFunc(list, func(m member) bool { return m.countOnly }):
		sentence, note = b.calm(list)
		return sentence, note, nil
	case state == wire.SurfaceLoading:
		return readingLine, readingNote, nil
	case state == wire.SurfaceEmpty:
		return text("还没有订阅", "No subscriptions yet"), text("在订阅管理里接入一家", "Add one in Subscriptions"), nil
	case state == wire.SurfaceConsent:
		waiting := len(slices.DeleteFunc(slices.Clone(list), func(m member) bool { return m.State != rows.QuotaStateConsent }))
		english := "%s sign-ins found; we ask first"
		if waiting == 1 {
			english = "%s sign-in found; we ask first"
		}
		return wordf("找到 %s 个订阅的登录，读之前先逐个问你", english, same(strconv.Itoa(waiting))), rows.Text{}, nil
	case state == wire.SurfaceUnreadable:
		// One line (all-failed-kept): each row says its cause, or has it in its tooltip.
		return text("现在都读不到", "Nothing can be read now"), rows.Text{}, nil
	case farBack != nil:
		return about(farBack, wire.SurfaceMarkNone, b.backAt(farBack), rows.Text{})
	case !slices.ContainsFunc(list, func(m member) bool { return !m.spentForGood() }):
		return text("现在都用不了 · 恢复时间未知", "Nothing available · return unknown"), rows.Text{}, nil
	case !slices.ContainsFunc(list, member.current):
		sentence, note = b.calm(list)
		return sentence, note, nil
	}
	return text("现在都用不了", "Nothing usable right now"), rows.Text{}, nil
}

var (
	// paceBasis is what a forecast assumes; a client draws it smaller and drops it first.
	paceBasis   = text("（按当前速度）", "(at current pace)")
	readingLine = text("正在读取额度…", "Reading quotas…")
	readingNote = text("读取服务重启时会自动重试", "Retries on its own if the reader restarts")
)

// returns says when a used-up subscription is back.
func (b *builder) returns(m *member) rows.Text {
	return plus(m.name, b.backAt(m))
}

func (b *builder) backAt(m *member) rows.Text {
	return wordf(" %s 恢复", " back %s", b.when(*m.returnsAt, false))
}

// spentForGood: used up, or an empty wallet, with no return that is known.
func (m member) spentForGood() bool {
	if m.api() {
		return !m.Available
	}
	return m.ReadingUsable && m.blocker != nil && m.returnsAt == nil
}

// current: a reading of now, not a kept one, a failed one or one still waited for.
func (m member) current() bool {
	return m.tool == toolNone && m.known() && !m.old() && m.account.ValueState == rows.ValueStateCurrent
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
// for those the engine judged; a wallet, or ZCode's count alone, has no quota of a plan to judge.
func (b *builder) calm(list []member) (sentence, note rows.Text) {
	plans := slices.DeleteFunc(slices.Clone(list), func(m member) bool { return m.api() || m.countOnly })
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
		return wordf("读得到的 %s 个都够用到恢复", "The %s that can be read last", count), paceBasis
	case len(plans) == 1:
		return text("够用到恢复", "Lasts to the reset"), paceBasis
	}
	return text("都够用到恢复", "All last to their reset"), paceBasis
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
		say := m.remark()
		if say == (rows.Text{}) {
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
	sentence, note := readingLine, readingNote
	if state == wire.SurfaceUnreadable {
		sentence, note = text("现在都读不到", "Nothing can be read now"), text("读取服务没有运行", "The reading service is not running")
		row = wire.SurfaceRow{Kind: wire.SurfaceRowSubscription, MarkDimmed: true, Name: sentence, Mark: wire.SurfaceMarkQuestion,
			Emphasis: wire.SurfaceEmphasisValue, Value: note, Spoken: plus(sentence, text("，", ", "), note)}
	}
	glance := wire.Surface{State: state, Title: text("额度 · 全部", "Quota · All"), Range: text("7天", "7d"), Sentence: sentence, Note: note,
		Rows: []wire.SurfaceRow{row}, RestRows: []wire.SurfaceRow{}, Days: []wire.SurfaceDay{}}
	if row.Kind == wire.SurfaceRowReading {
		glance.Rows = []wire.SurfaceRow{} // no rows yet: the waiting line alone (#3050)
	}
	row.Name, row.Value = rows.Text{}, rows.Text{}
	if row.Kind == wire.SurfaceRowReading {
		row.Label, row.LabelLong = rows.Text{}, rows.Text{} // the tile has no caption while it reads
	}
	widget := wire.Surface{State: state, Title: text("额度条", "Widget"), Sentence: rows.Text{}, Rows: []wire.SurfaceRow{row}, RestRows: []wire.SurfaceRow{}, Days: []wire.SurfaceDay{}}
	return wire.Surfaces{Glance: glance, Widget: widget}
}
