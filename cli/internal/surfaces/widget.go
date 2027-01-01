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

// The widget (#3272). One row is one tile at every size: its state, its words and its numbers. A client chooses no word and
// derives no state; it only knows which of these lines a size has room for. The words are those of
// desktop/tests/shared/states/widget.json (#2088).

// widgetRows are the tiles in their order. A subscription has a tile while there is something of it to show (D942, D943):
// one that waits for consent and a tool that was never read have none.
// The second result is the members with individual cells, in the order the strip speaks them.
func (b *builder) widgetRows(list []member) ([]wire.SurfaceRow, []member) {
	shown := slices.DeleteFunc(slices.Clone(list), func(m member) bool { return m.reading })
	if len(shown) == 0 {
		if i := slices.IndexFunc(list, func(m member) bool { return m.reading }); i >= 0 {
			return []wire.SurfaceRow{b.widgetRow(list[i], rows.Text{})}, nil
		}
		return []wire.SurfaceRow{b.noTile()}, nil
	}
	ahead := b
	if at := b.in.Params.At; at != nil && at.After(b.in.Now) {
		later := *b
		later.in.Now, later.next = *at, nil // what is written for a fixed instant does not change with the clock
		ahead = &later
	}
	drawn := make([]*builder, len(shown))
	for i, m := range shown {
		drawn[i] = b
		// An old reading, a wallet and an account without a quota have nothing that a later instant changes.
		if ahead != b && m.quotas() && !m.old() {
			drawn[i], shown[i] = ahead, ahead.previewed(m, b.in.Now)
		}
	}
	words := twinWords(shown, b.in.Params.Aliases)
	out := []wire.SurfaceRow{}
	cells := shown[:front(shown, MaxSlots)]
	for i, m := range cells {
		out = append(out, drawn[i].widgetRow(m, words[m.id]))
	}
	if len(out) < len(shown) {
		out = append(out, b.widgetRest(shown[len(out):]))
	}
	return out, cells
}

// noTile stands where no subscription has a tile: "+ Add", or "—" while every one that could be shown is hidden.
func (b *builder) noTile() wire.SurfaceRow {
	row := addRow(rows.Text{}, rows.Text{}, text("接入", "Add"))
	if b.hidden {
		row = addRow(rows.Text{}, rows.Text{}, text("已隐藏", "Hidden"))
		row.Value = same("—")
		row.Spoken = text("订阅已全部隐藏；在订阅管理里恢复显示", "All subscriptions are hidden; restore one in Subscriptions")
	}
	row.Tile = wire.SurfaceTileAdd
	return row
}

// previewed is the member as the Deck's tape draws it at the later instant b counts from: a limit that has started again
// is full, one that a trusted forecast runs out falls to nothing at that pace, and any other stays as it is. now is the
// instant the reading and its forecast were taken from.
func (b *builder) previewed(m member, now time.Time) member {
	m.account.Windows, m.Windows = slices.Clone(m.account.Windows), slices.Clone(m.Windows)
	plan := m.plan()
	for _, w := range plan {
		d, left := m.display(w), *w.RemainingPercent
		switch {
		case w.ResetsAt != nil && !w.ResetsAt.After(b.in.Now):
			left, w.ResetsAt, w.Full = 100, nil, false
			d.State, d.RunsOutAt = rows.QuotaStateNormal, nil
		case d.State == rows.QuotaStateRunsOut && d.RunsOutAt != nil && d.RunsOutAt.After(b.in.Now):
			left *= d.RunsOutAt.Sub(b.in.Now).Seconds() / d.RunsOutAt.Sub(now).Seconds()
		case d.State == rows.QuotaStateRunsOut && d.RunsOutAt != nil:
			left, d.State, d.RunsOutAt = 0, rows.QuotaStateUsedUp, nil
		}
		w.RemainingPercent = &left
	}
	if len(plan) == 0 {
		return m // a one-time grant alone: no pace is known
	}
	first := slices.MinFunc(plan, func(x, y *rows.Window) int { return b.stopsFirst(m, x, y) })
	m.LimitingWindowID, m.State = first.ID, m.display(first).State
	if first.Full {
		m.State = rows.QuotaStateNormal
	}
	running := m.runningUntil
	m.window, m.short, m.long, m.blocker, m.returnsAt, m.forecast, m.runsOutAt, m.peak = nil, nil, nil, nil, nil, nil, nil, false
	m = b.facts(m)
	m.runningUntil = running // the lamp is about now
	return m
}

// Match the credits formatter on the card, including a positive fraction below one.
func creditAmount(used float64) string {
	const minimum = 1
	if used > 0 && used < minimum {
		return catalogueText(catalogue.Message{Key: "quota.lessThanOne", Params: map[string]any{"amount": strconv.Itoa(minimum)}}).EN
	}
	if used < 1000 {
		return strconv.FormatFloat(math.Round(used*100)/100, 'f', -1, 64)
	}
	digits := strconv.FormatFloat(math.Round(used), 'f', 0, 64)
	for i := len(digits) - 3; i > 0; i -= 3 {
		digits = digits[:i] + "," + digits[i:]
	}
	return digits
}

// widgetRow is one tile; twin is the word that tells two subscriptions of one provider apart.
func (b *builder) widgetRow(m member, twin rows.Text) wire.SurfaceRow {
	failed := m.State == rows.QuotaStateFailed
	balance := m.api() && m.account.Credits != nil && m.account.Credits.Balance != nil && *m.account.Credits.Balance >= 0
	var credits *float64
	for _, w := range m.account.Windows {
		if w.UsedCredits != nil && m.display(&w) != nil && (w.DisplayUntil == nil || b.in.Now.Before(*w.DisplayUntil)) {
			credits = w.UsedCredits
			break
		}
	}
	unreadable := failed && m.left == nil && credits == nil && !(balance && b.balanceKept(m))
	showBalance := m.api() && (m.balance() || failed && balance)
	var card *wire.SurfaceCard
	var speech *wire.SurfaceSpeech
	if !m.reading {
		card = b.card(m)
		speech = b.speech(m, twin, card, credits)
	}
	row := b.base(m, showBalance && !unreadable, speech)
	row.Plan = twin
	if !m.reading {
		row.Card = card
		row.Refill = m.account.WidgetRefill
		row.Speech = speech
		if twin != (rows.Text{}) {
			row.Spoken = plus(m.name, text("，", ", "), twin, text(strings.TrimPrefix(row.Spoken.ZH, m.name.ZH), strings.TrimPrefix(row.Spoken.EN, m.name.EN)))
		}
	}
	caption := func(t rows.Text) { row.Label, row.LabelLong = t, t }
	old := func(tile wire.SurfaceTile) wire.SurfaceRow {
		caption(text("旧", "old"))
		// D943: the verdict calls a kept reading failed only where the user must act, and old after every other failure.
		row.Tile, row.Emphasis, row.NeedsUser = tile, wire.SurfaceEmphasisNone, m.State == rows.QuotaStateFailed
		if row.NeedsUser {
			row.Mark = wire.SurfaceMarkQuestion
		}
		return row
	}
	// counts gives the row the word for its percentage while the numbers count what is used, on a kept row too.
	counts := func() {
		if b.in.Params.Basis == wire.SurfaceBasisUsed {
			counted := text("已用", "used")
			row.Counted = &counted
		}
	}
	switch {
	case m.reading:
		row.Tile = wire.SurfaceTileReading
		caption(text("读取中", "Reading"))
		return row
	case unreadable:
		row.Tile, row.Mark, row.Emphasis, row.MarkDimmed, row.NeedsUser = wire.SurfaceTileUnreadable, wire.SurfaceMarkQuestion, wire.SurfaceEmphasisNone, true, true
		row.Value = same("—")
		caption(text("读不到", "No data"))
		return row
	}
	row.SpokenPlain = b.spokenPlain(m, speech)
	if twin != (rows.Text{}) {
		plain := *row.SpokenPlain
		*row.SpokenPlain = plus(m.name, text("，", ", "), twin, text(strings.TrimPrefix(plain.ZH, m.name.ZH), strings.TrimPrefix(plain.EN, m.name.EN)))
	}
	if showBalance {
		row.Tile, row.Value = wire.SurfaceTileAmount, same(rows.Money(*m.account.Credits, true))
		row.Detail = text("余额", "Balance") // a real Credits.Balance only; a kept amount keeps the word (#3744)
		if m.old() {
			return old(wire.SurfaceTileKept)
		}
		caption(row.Detail)
		return row
	}
	if m.left == nil && credits != nil {
		amount := creditAmount(*credits)
		row.Tile, row.Value = wire.SurfaceTileAmount, same(amount)
		row.Detail = catalogueText(catalogue.Message{Key: "widget.monthlyUsed"})
		if m.old() {
			return old(wire.SurfaceTileKept)
		}
		caption(row.Detail)
		return row
	}
	if m.left == nil {
		// A pay-as-you-go account without a balance has no number, but no reading is missing, so the sentence without a
		// number is the whole one. A balance the engine withdrew as out of date is missing and says so (#2708, #4159).
		if m.api() && !(m.AvailabilityNotice != nil && m.AvailabilityNotice.ShowWithAvailable) {
			row.Spoken = *row.SpokenPlain
		}
		row.Tile, row.Value, row.Emphasis, row.SpokenPlain = wire.SurfaceTileNothing, same("—"), wire.SurfaceEmphasisNone, nil
		return row
	}
	row.Bar = b.bar(m.window)
	if failed {
		// The kept number, without the time left: nobody knows whether the window has started again since.
		row.Value, row.Unit = b.number(m.window)
		row.Bar.Needle = nil
		counts()
		return old(wire.SurfaceTileKept)
	}
	short := widgetWords(*m.window)
	if m.displayUsedUp() && !m.old() {
		// An old reading keeps its number: only a current one says when the quota is back.
		row.Tile = wire.SurfaceTileUsedUp
		row.Label, row.LabelLong = text("恢复", "back"), wordf("%s 恢复", "%s back", widgetWords(*m.blocker))
		row.Value, row.Unit = b.compact(m.returnsAt)
	} else if m.overage() && !m.old() {
		// Paid use goes on past the included quota: the tile writes when that quota comes back, as a used up one (#2850, #3331).
		row.Tile = wire.SurfaceTilePaidUse
		row.Label, row.LabelLong = text("恢复", "back"), wordf("%s 恢复", "%s back", short)
		row.Value, row.Unit = b.compact(m.window.ResetsAt)
		row.Detail = text("超额", "Overage")
	} else {
		row.Tile, row.Label, row.LabelLong = wire.SurfaceTileNormal, short, short // the bar says "left" (#2088)
		counts()
		row.Value, row.Unit = b.number(m.window)
		if at := m.window.ResetsAt; at != nil && at.After(b.in.Now) {
			value, unit := b.whole(*at)
			row.LabelLong = plus(short, same(" "), value, unit)
			reset := wordf("%s后", "in %s", plus(value, unit))
			row.Reset = &reset
		}
		if m.risk() {
			row.Mark = wire.SurfaceMarkInverted
		}
	}
	if m.old() {
		row.Reset = nil
		return old(wire.SurfaceTileKept)
	}
	return row
}

// widgetRest is the last tile from nine subscriptions on.
func (b *builder) widgetRest(list []member) wire.SurfaceRow {
	lowest, risk := behind(list)
	value, unit := lowestText(lowest)
	row := wire.SurfaceRow{Kind: wire.SurfaceRowRest, Tile: wire.SurfaceTileRest, Name: text("其余", "more"), Label: text("其余", "more"), LabelLong: text("其余", "more"),
		Value: same("+" + strconv.Itoa(len(list))), Detail: plus(text("最少剩 ", "least left "), value, unit), Mark: wire.SurfaceMarkNone, Emphasis: wire.SurfaceEmphasisValue}
	if risk {
		row.Mark = wire.SurfaceMarkInverted
	}
	action := text("，打开完整面板看它们", ", opens the Deck")
	row.Spoken = plus(restSpoken(len(list), lowest, risk), action)
	plain := plus(restSpoken(len(list), nil, risk), action)
	row.SpokenPlain = &plain
	return row
}

// spokenPlain is the spoken text without the number of the tile, for a widget that hides percentages.
func (b *builder) spokenPlain(m member, speech *wire.SurfaceSpeech) *rows.Text {
	quiet := *b
	quiet.plain = true
	said := quiet.spoken(m, false, speech)
	b.next = quiet.next
	return &said
}

// balanceKept: a failed read left the last balance, and it may still be shown.
func (b *builder) balanceKept(m member) bool {
	until := m.account.Credits.DisplayUntil
	return (m.account.ValueState == rows.ValueStateCurrent || m.account.ValueState == rows.ValueStateRetained) &&
		(until == nil || until.After(b.in.Now))
}

// Glance shows estimated spend only for the matching pay-as-you-go account.
func (b *builder) spend(m member, amounts map[string]float64) rows.Text {
	usd, ok := b.spent(m, amounts)
	if !ok {
		return rows.Text{}
	}
	return same("$" + strings.TrimSuffix(strconv.FormatFloat(usd, 'f', 2, 64), ".00"))
}

func (b *builder) spent(m member, amounts map[string]float64) (usd float64, ok bool) {
	if !m.api() || m.account.SubscriptionRef == nil || m.old() {
		return 0, false
	}
	usd, ok = amounts[*m.account.SubscriptionRef]
	return usd, ok && usd >= 0 && !math.IsInf(usd, 0)
}

// twinWords tell the subscriptions of one provider apart, by member: the user's own name, else the first word of the plan
// that the others do not have, else its number (state table, "widget-twins"). A provider with one subscription has none.
func twinWords(list []member, aliases []wire.SurfaceAlias) map[string]rows.Text {
	vendor := func(m member) string {
		if m.row.VendorKey != nil && *m.row.VendorKey != "" {
			return *m.row.VendorKey
		}
		return m.row.ID
	}
	plan := func(m member) rows.Text {
		if m.api() {
			return same("API")
		}
		if m.account.Plan.Name == nil {
			return rows.Text{}
		}
		return text(strings.TrimSpace(m.account.Plan.Name.ZH), strings.TrimSpace(m.account.Plan.Name.EN))
	}
	groups := map[string][]member{}
	for _, m := range list {
		groups[vendor(m)] = append(groups[vendor(m)], m)
	}
	out := map[string]rows.Text{}
	for _, twins := range groups {
		if len(twins) < 2 {
			continue
		}
		for i, m := range twins {
			own := func(words func(rows.Text) string) string {
				for _, word := range strings.Fields(words(plan(m))) {
					if !slices.ContainsFunc(twins, func(o member) bool {
						return o.id != m.id && slices.Contains(strings.Fields(words(plan(o))), word)
					}) {
						return word
					}
				}
				return strconv.Itoa(i + 1)
			}
			out[m.id] = text(own(func(t rows.Text) string { return t.ZH }), own(func(t rows.Text) string { return t.EN }))
			for _, alias := range aliases {
				if name := strings.TrimSpace(alias.Alias); alias.MemberID == m.id && name != "" {
					out[m.id] = same(name)
				}
			}
		}
	}
	return out
}

// card keeps the last successful read independently of the availability of the figures.
func (b *builder) card(m member) *wire.SurfaceCard {
	c := &wire.SurfaceCard{Name: m.name, Plan: planLine(m), Windows: []wire.SurfaceWindow{}, Reserve: b.reserve(m)}
	c.LastOK, _ = b.lastOK(m)
	if m.State == rows.QuotaStateFailed || m.keptAfterFailure() {
		last := failure(m)
		c.Cause = *last.Text
		if last.Class == rows.ClassUserMustAct && last.NextStep != nil {
			c.NextStep = *last.NextStep
		}
	}
	if m.api() && (m.balance() || m.State == rows.QuotaStateFailed && m.account.Credits != nil && m.account.Credits.Balance != nil && b.balanceKept(m)) {
		c.Balance = same(rows.Money(*m.account.Credits, false))
	}
	if m.left != nil {
		// Each window is judged by its own verdict: one can be kept while another is current, and the member then reads as
		// old although that other window is not.
		listed := b.listed(m)
		kept := func(w *rows.Window) bool {
			state := m.display(w).State
			return state == rows.QuotaStateStale || state == rows.QuotaStateFailed
		}
		mixed := slices.ContainsFunc(listed, func(w *rows.Window) bool { return !kept(w) })
		for _, w := range listed {
			own := m
			own.State = m.display(w).State
			own.windowState = own.State
			line := b.windowRow(own, w)
			if kept(w) {
				line.Detail, line.Bar.Needle, line.Tooltip = rows.Text{}, nil, nil
				// The account's last read is not this window's while another window is newer.
				if _, read := b.lastOK(m); !mixed && read != (rows.Text{}) {
					line.Tooltip = &read
				}
			}
			c.Windows = append(c.Windows, line)
		}
	}
	for _, peak := range b.peaksOf(m) {
		if peak.Status == "confirmed" && !peak.StartsAt.After(b.in.Now) && peak.EndsAt != nil && peak.EndsAt.After(b.in.Now) {
			c.PeakUntil = peak.EndsAt
			break
		}
	}
	if _, next := b.nextAnnouncement([]member{m}); !next.at.IsZero() {
		when := b.announcedTime(next)
		when.ZH = strings.TrimPrefix(when.ZH, "周")
		c.ResetEvent = wordf("官宣 %s 重置（待确认）", "announced reset %s (unconfirmed)", when)
	} else {
		_, c.ResetEvent = b.confirmedReset([]member{m})
	}
	return c
}

func (b *builder) speech(m member, tag rows.Text, c *wire.SurfaceCard, credits *float64) *wire.SurfaceSpeech {
	s := &wire.SurfaceSpeech{Name: m.name, Tag: tag, Running: runningWords(m), NextStep: c.NextStep}
	// #3206: without a plan-wide window the reading is the engine's headline, one model's or pool's quota. Its parts are
	// given apart, so that a hidden percentage can be left out here too.
	said := m.headline()
	if said != nil {
		m = m.headlined(said)
	}
	if m.old() {
		_, s.LastRead = b.readAt(m)
		if c.Cause != (rows.Text{}) {
			// The card can shorten an earlier read to its date. VoiceOver also has room for the time.
			_, lastOK := b.lastOK(m)
			s.LastRead = joined(" · ", cantRead, lastOK)
		}
	}
	switch {
	case m.left == nil && !m.api() && credits != nil:
		amount := creditAmount(*credits)
		s.Value = catalogueText(catalogue.Message{Key: "widget.monthlyCredits", Params: map[string]any{"amount": amount}})
		if amount == "1" {
			s.Value = catalogueText(catalogue.Message{Key: "widget.monthlyCredit", Params: map[string]any{"amount": amount}})
		}
		s.State = catalogueText(catalogue.Message{Key: "quota.monthlyCredits"})
		if c.Cause != (rows.Text{}) {
			s.State = c.Cause
		}
	case m.left == nil && c.Cause != (rows.Text{}):
		s.State = text("读不到额度", "quota can't be read")
	case m.api() && said == nil:
		s.State = text("按量付费", "pay as you go")
		if c.Balance != (rows.Text{}) {
			s.Value = wordf("余额 %s", "balance %s", c.Balance)
		}
	case m.left == nil:
		s.State = text("还没有读数", "no reading yet")
	default:
		name := func(w *rows.Window) rows.Text {
			if said != nil {
				return w.Label // a model's or pool's quota goes by its own name
			}
			_, long := m.words(*w)
			return long
		}
		s.Window = name(m.window)
		switch {
		case m.displayUsedUp() && !m.old():
			s.State = text("用完", "used up")
			if !m.window.OneTime { // a spent grant never returns
				s.Window, s.Timing = name(m.blocker), b.back(m.returnsAt)
			}
		case m.overage() && !m.old():
			s.State = text("超额", "Overage")
			s.Timing = b.back(m.window.ResetsAt)
		default:
			value, unit := b.number(m.window)
			s.Value = plus(value, unit)
			s.State = text("剩", "left")
			if b.in.Params.Basis == wire.SurfaceBasisUsed {
				s.State = text("已用", "used")
			}
			if m.risk() && m.forecast != m.window {
				// The held window is shown, but another one runs out.
				s.Timing = wordf("%s额度预计 %s后用完", "%s quota runs out in %s", name(m.forecast), b.span(m.runsOutAt))
			} else if m.risk() {
				s.Timing = wordf("预计 %s后用完", "runs out in %s", b.span(m.runsOutAt))
			} else if !m.old() {
				s.Timing = b.after(m.window.ResetsAt)
				if m.window.ResetsAt != nil && m.window.ResetsAt.After(b.in.Now) {
					s.Timing = wordf("%s后重置", "resets in %s", b.span(m.window.ResetsAt))
				}
				if m.window.OneTime {
					s.Timing = b.expires(m.window.ExpiresAt)
				}
			}
		}
	}
	return s
}
