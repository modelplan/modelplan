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

// The widget (#3272). One row is one tile at every size: its state, its words and its numbers. A client chooses no word and
// derives no state; it only knows which of these lines a size has room for. The words are those of
// desktop/tests/shared/states/widget.json (#2088).

// widgetRows are the tiles in their order. A subscription has a tile while there is something of it to show (D942, D943):
// one that waits for consent and a tool that was never read have none.
func (b *builder) widgetRows(list []member) []wire.SurfaceRow {
	shown := slices.DeleteFunc(slices.Clone(list), func(m member) bool { return m.tool != toolNone || m.State == rows.QuotaStateConsent })
	if len(shown) == 0 {
		if i := slices.IndexFunc(list, func(m member) bool { return m.tool == toolReading }); i >= 0 {
			return []wire.SurfaceRow{b.widgetRow(list[i], rows.Text{})}
		}
		return []wire.SurfaceRow{b.noTile()}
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
	for i, m := range shown[:front(shown, MaxSlots)] {
		out = append(out, drawn[i].widgetRow(m, words[m.id]))
	}
	if len(out) < len(shown) {
		out = append(out, b.widgetRest(shown[len(out):]))
	}
	return out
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

// widgetRow is one tile; twin is the word that tells two subscriptions of one provider apart.
func (b *builder) widgetRow(m member, twin rows.Text) wire.SurfaceRow {
	row := b.base(m)
	row.Plan = twin
	caption := func(t rows.Text) { row.Label, row.LabelLong = t, t }
	old := func(tile wire.SurfaceTile) wire.SurfaceRow {
		caption(text("旧", "old"))
		row.Tile, row.Emphasis, row.NeedsUser = tile, wire.SurfaceEmphasisNone, mustAct(m)
		if row.NeedsUser {
			row.Mark = wire.SurfaceMarkQuestion
		}
		return row
	}
	failed := m.State == rows.QuotaStateFailed
	balance := m.api() && m.account.Credits != nil && m.account.Credits.Balance != nil && *m.account.Credits.Balance >= 0
	switch {
	case m.tool == toolReading:
		row.Tile = wire.SurfaceTileReading
		caption(text("读取中", "Reading"))
		return row
	case failed && m.left == nil && !(balance && b.balanceKept(m)):
		row.Tile, row.Mark, row.Emphasis, row.MarkDimmed, row.NeedsUser = wire.SurfaceTileUnreadable, wire.SurfaceMarkQuestion, wire.SurfaceEmphasisNone, true, mustAct(m)
		row.Value = same("—")
		caption(text("读不到", "No data"))
		return row
	}
	row.SpokenPlain = b.spokenPlain(m)
	if m.api() && (m.balance() || failed && balance) {
		row.Tile, row.Value = wire.SurfaceTileAmount, same(money(*m.account.Credits, true))
		if m.old() {
			return old(wire.SurfaceTileKept)
		}
		caption(text("余额", "Balance")) // a real Credits.Balance only
		return row
	}
	if m.left == nil {
		if usd, ok := b.spentToday(m); ok {
			paid := same(usdText(usd))
			row.Tile, row.Value = wire.SurfaceTileAmount, paid
			caption(text("今天", "today"))
			row.Spoken = plus(m.name, wordf("，按量付费，今天 %s", ", pay as you go, today %s", paid), runningWords(m))
			said := plus(m.name, text("，按量付费", ", pay as you go"), runningWords(m))
			row.SpokenPlain = &said
			return row
		}
		row.Tile, row.Value, row.Emphasis, row.SpokenPlain = wire.SurfaceTileNothing, same("—"), wire.SurfaceEmphasisNone, nil
		return row
	}
	row.Bar = b.bar(m.window)
	if failed {
		// The kept number, without the time left: nobody knows whether the window has started again since.
		row.Value, row.Unit = b.number(m.window)
		row.Bar.Needle = nil
		return old(wire.SurfaceTileKept)
	}
	short := widgetWords(*m.window)
	if m.displayUsedUp() {
		row.Tile = wire.SurfaceTileUsedUp
		row.Label, row.LabelLong = text("恢复", "back"), wordf("%s 恢复", "%s back", widgetWords(*m.blocker))
		row.Value, row.Unit = b.compact(m.returnsAt)
	} else {
		row.Tile, row.Label, row.LabelLong = wire.SurfaceTileNormal, short, short // the bar says "left" (#2088)
		if b.in.Params.Basis == wire.SurfaceBasisUsed {
			row.Label = wordf("%s已用", "%s used", short)
		}
		row.Value, row.Unit = b.number(m.window)
		if at := m.window.ResetsAt; at != nil && at.After(b.in.Now) {
			value, unit := b.whole(*at)
			row.LabelLong = plus(short, same(" "), value, unit)
			reset := wordf("%s后", "in %s", plus(value, unit))
			row.Reset = &reset
			if m.overage() && !m.old() {
				// Paid use goes on past the included quota: the tile writes when that quota comes back (#2850).
				value, unit = b.compact(at)
				reset = wordf("%s后恢复", "in %s", plus(value, unit))
				row.Tile, row.Label, row.Detail = wire.SurfaceTilePaidUse, text("超额", "Overage"), plus(value, unit)
			}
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
		Value: same("+" + strconv.Itoa(len(list))), Detail: plus(text("最低 ", "low "), value, unit), Mark: wire.SurfaceMarkNone, Emphasis: wire.SurfaceEmphasisValue}
	if risk {
		row.Mark = wire.SurfaceMarkInverted
	}
	row.Spoken = plus(restSpoken(list), text("，打开完整面板看它们", ", opens the Deck"))
	return row
}

// spokenPlain is the spoken text without the number of the tile, for a widget that hides percentages.
func (b *builder) spokenPlain(m member) *rows.Text {
	quiet := *b
	quiet.plain = true
	said := quiet.spoken(m)
	b.next = quiet.next
	return &said
}

// balanceKept: a failed read left the last balance, and it may still be shown.
func (b *builder) balanceKept(m member) bool {
	until := m.account.Credits.DisplayUntil
	return (m.account.ValueState == rows.ValueStateCurrent || m.account.ValueState == rows.ValueStateRetained) &&
		(until == nil || until.After(b.in.Now))
}

// spentToday is what a pay-as-you-go account without a balance has used today.
func (b *builder) spentToday(m member) (usd float64, ok bool) {
	if !m.api() || m.account.SubscriptionRef == nil || m.old() {
		return 0, false
	}
	usd, ok = b.in.SpentToday[*m.account.SubscriptionRef]
	return usd, ok && usd >= 0 && !math.IsInf(usd, 0)
}

// usdText is an estimated spend in the words of the cockpit: "≈$3.4", from $100 whole dollars, from $1000 "≈$1.2k".
func usdText(usd float64) string {
	digits := func(v float64, n int) string {
		if out := strconv.FormatFloat(v, 'g', n, 64); !strings.Contains(out, "e") {
			return out
		}
		return strconv.FormatFloat(v, 'f', 0, 64)
	}
	switch thousands := usd / 1000; {
	case usd == 0:
		return "≈$0"
	case usd < 0.01:
		return "<$0.01"
	case usd < 100:
		return "≈$" + digits(usd, 2)
	case usd < 999.5:
		return "≈$" + strconv.FormatFloat(math.Round(usd), 'f', 0, 64)
	case thousands < 100:
		return "≈$" + digits(thousands, 2) + "k"
	case thousands < 999.5:
		return "≈$" + digits(thousands, 3) + "k"
	default:
		return "≈$" + digits(thousands/1000, 2) + "M"
	}
}

// userCauses are the failures with a step only the user can take (D943). A cause that clears by itself, a tool that is not
// open and one with nothing to do are not listed.
var userCauses = []rows.Code{
	rows.CodeConsentRequired, rows.CodeConsentDenied, rows.CodeConsentOutdated,
	rows.CodeKeychainUnset, rows.CodeKeychainDenied, rows.CodeKeychainCanceled, rows.CodeKeychainNotFound, rows.CodeKeychainUnavailable,
	rows.CodeKeychainConfirmationNeeded, rows.CodeLoginExpired, rows.CodeHTTP401, rows.CodeHTTP403, rows.CodeUnsupportedLogin,
	rows.CodeKeyMissing, rows.CodeFileLinked, rows.CodeNotFound, rows.CodeToolNotFound, rows.CodeRuntimeMissing, rows.CodeUpdateRequired,
	rows.CodeOptionRejected, rows.CodeSavedKeyRefused, rows.CodeNotSignedIn, rows.CodeUnsupportedClient,
	"unknown_store_format", "keychain_choice_needed",
}

// mustAct: the user has to do something before this subscription can be read again.
func mustAct(m member) bool {
	codes := []rows.Code{m.row.Reason.Code}
	if m.account.LastFailure != nil {
		codes = append(codes, m.account.LastFailure.Code)
	}
	return slices.ContainsFunc(codes, func(code rows.Code) bool { return needsUser(code, m.row.ID) })
}

func needsUser(code rows.Code, tool string) bool {
	switch {
	case code == rows.CodeRuntimeMissing && tool == "antigravity":
		return false // the app is only not open
	case code == rows.CodeSchemaChanged && tool == "codex":
		return true // an old command-line tool, to be updated
	}
	return slices.Contains(userCauses, code)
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
