// SPDX-License-Identifier: MIT
package surfaces

import (
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

func credits(balance float64, unit, currency string) *rows.CreditsInput {
	return &rows.CreditsInput{Balance: &balance, Unit: unit, Currency: currency, ObservedAt: in(-time.Minute)}
}

// #3278: the facts the native client put together itself before the engine finished the card, in its words. A reserve and
// a count are details: they give no headline, no main number and no word to the Deck, the menu, the Glance or the tile.
func TestTheHoverCardKeepsReservesAndCountsAsDetails(t *testing.T) {
	type line struct {
		id, name, value, detail rows.Text
		left                    float64
		detailOnly              bool
	}
	weekly := line{same("weekly"), text("周额", "Week"), same("60%"), text("3天后", "in 3d"), 0.6, false}
	count := func(value rows.Text, left float64) line {
		return line{same("monthly"), same("MCP"), value, text("9天后", "in 9d"), left, true}
	}
	reserve := func(value, expiry rows.Text) *wire.SurfaceReserve {
		return &wire.SurfaceReserve{Name: text("储备", "Reserve"), Value: value, Expiry: expiry}
	}
	unknown := &rows.QuotaAvailabilityNotice{Priority: 2, Heading: text("暂不清楚哪些订阅可用", "Quota availability is unknown")}
	noReading, available := text("还没有额度读数", "No quota reading"), text("现在有额度可用", "Quota available")
	spare := &wire.SurfaceReserve{Name: text("可重置", "Spare resets"), Value: text("1 次", "1×"), Expiry: text("12月16日到期", "exp. Dec 16")}
	for _, c := range []struct {
		name string
		sub  sub
		// The hover card.
		reserve    *wire.SurfaceReserve
		lines      []line
		main       string
		conclusion rows.Text
		// The Deck, the menu, the Glance and the tile.
		notice *rows.QuotaAvailabilityNotice
		usable bool
		menu   string
		number string
		tile   wire.SurfaceTile
		spare  *wire.SurfaceReserve
	}{
		{name: "credits only", sub: sub{tool: "codex", credits: credits(12.5, "credits", "")},
			reserve: reserve(text("点数 13", "Credits 13"), rows.Text{}), conclusion: noReading, notice: unknown, usable: true, number: "—", tile: wire.SurfaceTileNothing},
		{name: "resets only", sub: sub{tool: "codex", reserve: 1, lapses: in(30 * hour)},
			reserve: reserve(text("1 次", "1"), text("1天6时后到期", "expires in 1d 6h")), conclusion: noReading, notice: unknown, number: "—", tile: wire.SurfaceTileNothing, spare: spare},
		{name: "both", sub: sub{tool: "codex", reserve: 1, lapses: in(30 * hour), credits: credits(12.5, "credits", "")},
			reserve:    reserve(text("额外重置 1 · 点数 13", "Banked resets 1 · Credits 13"), text("1天6时后到期", "expires in 1d 6h")),
			conclusion: noReading, notice: unknown, usable: true, number: "—", tile: wire.SurfaceTileNothing, spare: spare},
		{name: "MCP only", sub: plan("zai", mcp(40, 9*day)), lines: []line{count(same("40%"), 0.4)},
			conclusion: noReading, notice: unknown, number: "—", tile: wire.SurfaceTileNothing},
		{name: "MCP only, used up", sub: plan("zai", mcp(0, 9*day)), lines: []line{count(text("用完", "used"), 0)},
			conclusion: noReading, notice: unknown, number: "—", tile: wire.SurfaceTileNothing},
		{name: "MCP beside plan windows", sub: plan("zai", mcp(0, 9*day), week(60, 3*day)), lines: []line{weekly, count(text("用完", "used"), 0)},
			main: "weekly", conclusion: available, usable: true, menu: "60%", number: "60", tile: wire.SurfaceTileNormal},
	} {
		t.Run(c.name, func(t *testing.T) {
			p := project(c.sub)
			s, account := at(p, now), p.Rows[0].Accounts[0]
			tile, glance := s.Widget.Rows[0], s.Glance.Rows[0]
			card := tile.Card
			role := func(id string) string {
				i := slices.IndexFunc(account.Windows, func(w rows.Window) bool { return w.ID == id })
				if i < 0 {
					return ""
				}
				return string(account.Windows[i].Role)
			}
			if !reflect.DeepEqual(card.HoverReserve, c.reserve) {
				t.Errorf("card reserve %+v, want %+v", card.HoverReserve, c.reserve)
			}
			var lines []line
			for _, w := range card.Windows {
				lines = append(lines, line{same(role(w.WindowID)), w.Hover.Name, w.Hover.Value, w.Hover.Detail, *w.RemainingFraction, w.DetailOnly})
			}
			if !slices.Equal(lines, c.lines) {
				t.Errorf("card lines %+v, want %+v", lines, c.lines)
			}
			if role(card.MainWindowID) != c.main || card.Conclusion != c.conclusion || (card.LegendQuota != rows.Text{}) != (c.main != "") {
				t.Errorf("card speaks of %q: %+v, legend %+v", card.MainWindowID, card.Conclusion, card.LegendQuota)
			}
			deck := account.QuotaDisplay[0]
			if deck.Headline != nil || !reflect.DeepEqual(deck.AvailabilityNotice, c.notice) || role(deck.LimitingWindowID) != c.main ||
				deck.ReadingUsable != c.usable || deck.Available != (c.main != "") {
				t.Errorf("Deck headline %+v, notice %+v, limit %q, usable %v", deck.Headline, deck.AvailabilityNotice, deck.LimitingWindowID, deck.ReadingUsable)
			}
			name, reason := p.Rows[0].Name, p.Rows[0].Reason.Text
			if want := joined(" · ", text(name.ZH, name.EN), same(c.menu), reason); card.MenuLine != want {
				t.Errorf("menu %+v, want %+v", card.MenuLine, want)
			}
			if glance.Value != same(c.number) {
				t.Errorf("Glance number %+v, want %q", glance.Value, c.number)
			}
			if tile.Tile != c.tile || tile.Value != same(c.number) {
				t.Errorf("widget tile %q with %+v", tile.Tile, tile.Value)
			}
			if one := s.Glance.Single; one != nil && (len(one.Windows) != 1 || one.Windows[0].DetailOnly) {
				t.Errorf("the Glance lists %+v", one.Windows)
			}
			if !reflect.DeepEqual(card.Reserve, c.spare) {
				t.Errorf("spare resets %+v, want %+v", card.Reserve, c.spare)
			}
			for _, words := range append(glanceTexts(s.Glance), glanceTexts(withoutCardDetails(s.Widget))...) {
				if strings.Contains(words.EN, "MCP") || strings.Contains(words.EN, "Credits") {
					t.Errorf("a detail is named outside the card: %+v", words)
				}
			}
		})
	}
}

// The amounts and notes of the reserve line are the ones the native client wrote (M5CreditsDisplayFormat, cardAdditionalRows).
func TestReserveLineAmountsAndNotes(t *testing.T) {
	weekly := []rows.WindowInput{week(60, 3*day)}
	for _, c := range []struct {
		name          string
		sub           sub
		value, expiry rows.Text
	}{
		{"nothing left", sub{credits: credits(0, "credits", "")}, text("点数 0", "Credits 0"), rows.Text{}},
		{"less than one credit", sub{credits: credits(0.4, "credits", "")}, text("点数 <1", "Credits <1"), rows.Text{}},
		{"thousands", sub{credits: credits(19613.5, "credits", "")}, text("点数 19,614", "Credits 19,614"), rows.Text{}},
		{"money", sub{credits: credits(1234.5, "money", "USD")}, text("余额 $1,234.50", "Balance $1,234.50"), rows.Text{}},
		{"money rounds as it is read", sub{credits: credits(1.005, "money", "USD")}, text("余额 $1.01", "Balance $1.01"), rows.Text{}},
		{"money without a currency", sub{credits: credits(12.5, "money", "")}, text("余额 12.5", "Balance 12.5"), text("未说明币种", "Currency not reported")},
		{"whole money without a currency", sub{credits: credits(1200, "money", "")}, text("余额 1,200", "Balance 1,200"), text("未说明币种", "Currency not reported")},
		{"an unknown unit", sub{credits: credits(43.2, "tokens", "")}, same("43"), rows.Text{}},
		{"a partial list", sub{reserve: 2}, text("2 次", "2"), text("只含已给出的部分 · 明细没有列全", "Reported subset · Details truncated")},
		{"a kept reading", sub{age: 2 * hour, credits: credits(12.5, "credits", "")}, text("点数 13", "Credits 13"), text("上次读数", "Last known reading")},
	} {
		c.sub.tool, c.sub.windows = "codex", weekly
		got := at(project(c.sub), now).Widget.Rows[0].Card.HoverReserve
		if want := (wire.SurfaceReserve{Name: text("储备", "Reserve"), Value: c.value, Expiry: c.expiry}); got == nil || *got != want {
			t.Errorf("%s: %+v, want %+v", c.name, got, want)
		}
	}
	for name, s := range map[string]sub{
		"a failed read":       {tool: "codex", windows: weekly, age: 2 * hour, failed: "network", credits: credits(12.5, "credits", "")},
		"past its own end":    {tool: "codex", windows: weekly, credits: &rows.CreditsInput{Balance: ptr(12.5), Unit: "credits", ObservedAt: in(-time.Minute), KeepUntil: in(-time.Second)}},
		"pay as you go":       wallet,
		"neither is reported": {tool: "codex", windows: weekly},
	} {
		if got := at(project(s), now).Widget.Rows[0].Card.HoverReserve; got != nil {
			t.Errorf("%s: %+v", name, got)
		}
	}
	// A preview moves the quotas to a later instant; the reserve is still what is held now.
	s := sub{tool: "codex", windows: weekly, reserve: 1, lapses: in(30 * hour)}
	later := at(project(s), now, func(q *Input) { q.Params.At = in(2 * hour) }).Widget.Rows[0].Card.HoverReserve
	if later == nil || later.Expiry != text("1天6时后到期", "expires in 1d 6h") {
		t.Errorf("previewed reserve %+v", later)
	}
}

// A count past its reset is full again on a preview, and a kept count without a stated reset is not listed.
func TestCountOnAPreviewAndWithoutAReset(t *testing.T) {
	card := func(s sub, ahead time.Duration) *wire.SurfaceCard {
		return at(project(s), now, func(q *Input) {
			if ahead > 0 {
				q.Params.At = in(ahead)
			}
		}).Widget.Rows[0].Card
	}
	back := card(plan("zai", week(60, 3*day), mcp(0, hour)), 2*hour)
	if len(back.Windows) != 2 || back.Windows[1].Hover.Value != same("100%") || back.Windows[1].Hover.Detail != (rows.Text{}) {
		t.Errorf("previewed count %+v", back.Windows)
	}
	kept := card(sub{tool: "zai", age: 2 * hour, windows: []rows.WindowInput{week(60, 3*day), noReset(mcp(40, day))}}, 0)
	if len(kept.Windows) != 1 || kept.Windows[0].DetailOnly {
		t.Errorf("kept count without a reset %+v", kept.Windows)
	}
}
