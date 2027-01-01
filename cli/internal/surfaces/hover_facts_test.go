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
	noReading, unsure := text("还没有额度读数", "No quota reading"), text("暂时无法估算", "Can't tell yet if it will last")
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
		menu   rows.Text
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
			main: "weekly", conclusion: unsure, usable: true, menu: text("剩余 60%", "Remaining 60%"), number: "60", tile: wire.SurfaceTileNormal},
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
			if want := joined(" · ", text(name.ZH, name.EN), c.menu, reason); card.MenuLine != want {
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

// #3278: what the native card said of a kept, failed or unfinished reading, and of the money of a pay-as-you-go account,
// now comes finished from the engine. Each row is a fact of that card.
func TestTheHoverCardKeepsTheFactsOfTheNativeCard(t *testing.T) {
	models := []rows.WindowInput{model("Flash", 80), model("Pro", 20)}
	none := rows.Text{}
	ref := "0000000000000001"
	paid := func(today, week float64) func(*Input) {
		return func(q *Input) {
			q.SpentToday, q.SpentSevenDays = map[string]float64{ref: today}, map[string]float64{ref: week}
		}
	}
	unsure, balance := text("暂时无法估算", "Can't tell yet if it will last"), text("$18.46 钱包余额", "$18.46 Wallet balance")
	key := sub{tool: "deepseek", key: true}
	for _, c := range []struct {
		name              string
		sub               sub
		change            func(*rows.Row, *rows.Account)
		ask               func(*Input)
		state             string
		conclusion, basis rows.Text
		guidance, held    rows.Text
		main              bool
		lines             []string
	}{
		{name: "kept models say when they were read", sub: sub{tool: "antigravity", age: 30 * time.Minute, windows: models},
			state: "stale", conclusion: text("Pro上次剩 20%", "Pro was 20%"), basis: text("30 分钟前读到", "read 30 min ago"), held: lastKnownReading, lines: []string{"Pro 20%", "Flash 80%"}},
		{name: "a kept model's own time comes before the account's", sub: sub{tool: "antigravity", age: 30 * time.Minute, windows: models},
			change: func(_ *rows.Row, a *rows.Account) {
				a.Windows[0].Source = ptr(rows.WindowSourceRuntime)
				a.Windows[0].ObservedAt = in(-50 * time.Minute)
			},
			state: "stale", conclusion: text("Pro上次剩 20%", "Pro was 20%"), basis: text("50 分钟前读到", "read 50 min ago"), held: lastKnownReading, lines: []string{"Pro 20%", "Flash 80%"}},
		{name: "kept models after a failure stay in their named rows", sub: sub{tool: "antigravity", age: 2 * hour, failed: "network", windows: models},
			state: "errorLastGood", conclusion: text("Pro上次剩 20%", "Pro was 20%"), basis: text("连不上服务 · 上次成功 08:30", "Can't reach the service · last ok 08:30"),
			guidance: text("请检查网络，会自动重试", "Check the connection; it retries on its own"), held: lastKnownReading, lines: []string{"Pro 20%", "Flash 80%"}},
		{name: "models of a sign-in that ended stay listed", sub: sub{tool: "antigravity", age: 2 * hour, failed: "login_expired", windows: models},
			state: "errorLastGood", conclusion: text("? 登录过期 · 上次成功 08:30", "? Sign-in expired · last ok 08:30"),
			guidance: text("重新登录 Antigravity 后再读", "Sign in to Antigravity again"), held: lastKnownReading, lines: []string{"Pro 20%", "Flash 80%"}},
		{name: "an expired reading still gives its recent age", sub: sub{tool: "codex", age: 5 * time.Minute, windows: []rows.WindowInput{five(30, -hour)}},
			state: "error", conclusion: text("还没有额度读数", "No quota reading"), basis: text("没有返回额度时段 · 5 分钟前读到", "No usage windows were reported · read 5 min ago"),
			guidance: text("等下一次读取", "Wait for the next reading")},
		{name: "a reading without windows says when it was and what comes next", sub: sub{tool: "codex", age: 6 * hour, windows: []rows.WindowInput{five(30, -hour)}},
			state: "error", conclusion: text("还没有额度读数", "No quota reading"), basis: text("没有返回额度时段 · 上次成功 04:30", "No usage windows were reported · last ok 04:30"),
			guidance: text("等下一次读取", "Wait for the next reading")},
		{name: "a good read without a value says its age", sub: plan("codex", week(60, 3*day)),
			change: func(_ *rows.Row, a *rows.Account) {
				a.ValueState, a.ObservedAt = rows.ValueStateNone, in(-5*time.Minute)
				a.QuotaDisplay = []rows.QuotaDisplay{{State: rows.QuotaStateNone}}
			},
			ask:   func(q *Input) { q.Params.Seen = &[]string{ref} },
			state: "error", conclusion: text("还没有额度读数", "No quota reading"), basis: text("5 分钟前读到", "read 5 min ago")},
		{name: "a good read without a time says so", sub: plan("codex", week(60, 3*day)),
			change: func(_ *rows.Row, a *rows.Account) {
				a.ValueState, a.ObservedAt = rows.ValueStateNone, nil
				a.QuotaDisplay = []rows.QuotaDisplay{{State: rows.QuotaStateNone}}
			},
			ask:   func(q *Input) { q.Params.Seen = &[]string{ref} },
			state: "error", conclusion: text("还没有额度读数", "No quota reading"), basis: text("还没读取", "Not read yet")},
		{name: "a first read is reading", sub: plan("codex", week(60, 3*day)),
			change: func(r *rows.Row, a *rows.Account) {
				r.State, a.ValueState, a.ObservedAt = rows.StatePending, rows.ValueStateNone, nil
				a.QuotaDisplay = []rows.QuotaDisplay{{State: rows.QuotaStateNone}}
			},
			ask:   func(q *Input) { q.Params.Seen = &[]string{ref} },
			state: "loading", conclusion: text("正在读取…", "Reading…")},
		{name: "a day's quota", sub: plan("codex", window("daily", day, 60, hour)), state: "ok", conclusion: unsure,
			basis: text("1时后恢复 · 11:30", "resets in 1h · 11:30"), main: true, lines: []string{"Daily 60%"}},
		{name: "a current balance", sub: wallet, state: "ok", conclusion: balance, basis: text("按量付费 · 没有重置", "Pay as you go · No reset")},
		{name: "a kept balance the verdict still counts", sub: wallet,
			change: func(_ *rows.Row, a *rows.Account) {
				a.ValueState, a.Credits.ObservedAt = rows.ValueStateRetained, in(-5*time.Minute)
			},
			state: "ok", conclusion: balance, basis: text("5 分钟前读到", "read 5 min ago"), held: lastKnownReading},
		{name: "a balance past its freshness", sub: wallet,
			change: func(_ *rows.Row, a *rows.Account) { a.FreshUntil = in(-time.Second) },
			state:  "ok", conclusion: balance, basis: text("1 分钟前读到", "read 1 min ago"), held: lastKnownReading},
		{name: "a balance after a lost connection says its age, not the failure's", sub: sub{tool: "deepseek", age: 20 * time.Minute, failed: "network", balance: ptr(18.46), keepUntil: in(day)},
			state: "errorLastGood", conclusion: balance, basis: text("20 分钟前读到", "read 20 min ago"), held: lastKnownReading},
		{name: "small spend", sub: key, ask: paid(0.004, 0.004), state: "ok", conclusion: text("今天 <$0.01", "Today <$0.01"),
			basis: text("7天 <$0.01 · 按量付费，没有额度", "7 days <$0.01 · pay as you go")},
		{name: "whole spend", sub: key, ask: paid(3, 21), state: "ok", conclusion: text("今天 ≈$3.00", "Today ≈$3.00"),
			basis: text("7天 ≈$21 · 按量付费，没有额度", "7 days ≈$21 · pay as you go")},
		{name: "spend with cents", sub: key, ask: paid(3.4, 21.5), state: "ok", conclusion: text("今天 ≈$3.40", "Today ≈$3.40"),
			basis: text("7天 ≈$21.50 · 按量付费，没有额度", "7 days ≈$21.50 · pay as you go")},
		{name: "compact spend", sub: key, ask: paid(3.4, 1200), state: "ok", conclusion: text("今天 ≈$3.40", "Today ≈$3.40"),
			basis: text("7天 ≈$1.2k · 按量付费，没有额度", "7 days ≈$1.2k · pay as you go")},
	} {
		t.Run(c.name, func(t *testing.T) {
			subs := []sub{c.sub}
			if c.sub.key {
				subs = append(subs, wallet) // a tool without any reading has no place of its own (D76)
			}
			p := project(subs...)
			if c.change != nil {
				c.change(&p.Rows[0], &p.Rows[0].Accounts[0])
			}
			var asks []func(*Input)
			if c.ask != nil {
				asks = append(asks, c.ask)
			}
			card := at(p, now, asks...).Widget.Rows[0].Card
			if card == nil {
				t.Fatal("no card")
			}
			if card.ReadingState != c.state || card.Conclusion != c.conclusion || card.Basis != c.basis || card.Guidance != c.guidance || card.HeldNote != c.held {
				t.Errorf("%s %+v / %+v / step %+v / held %+v", card.ReadingState, card.Conclusion, card.Basis, card.Guidance, card.HeldNote)
			}
			if (card.MainWindowID != "") != c.main || (card.LegendQuota != none) != c.main {
				t.Errorf("large bar %q, legend %+v", card.MainWindowID, card.LegendQuota)
			}
			var lines []string
			for _, w := range card.Windows {
				lines = append(lines, w.Hover.Name.EN+" "+w.Hover.Value.EN)
			}
			if !slices.Equal(lines, c.lines) {
				t.Errorf("lines %q, want %q", lines, c.lines)
			}
		})
	}
}

func TestHoverHeaderUsesTheReadingClock(t *testing.T) {
	for _, tc := range []struct {
		age  time.Duration
		want rows.Text
	}{
		{time.Second, text("刚刚更新", "Updated just now")},
		{2 * time.Minute, text("2 分钟前更新", "Updated 2 min ago")},
		{2 * hour, text("2 小时前更新", "Updated 2 h ago")},
		{3 * day, text("3 天前更新", "Updated 3 d ago")},
		{31 * day, text("超过 30 天前更新", "Updated over 30 days ago")},
	} {
		if got := (&builder{in: Input{Now: now}}).hoverHeaderAge(in(-tc.age)); got != tc.want {
			t.Errorf("%v: %+v, want %+v", tc.age, got, tc.want)
		}
	}
	p := project(plan("codex", week(60, 3*day)))
	a := &p.Rows[0].Accounts[0]
	a.ObservedAt, a.Windows[0].Source = nil, nil
	if c := at(p, now).Widget.Rows[0].Card; c.HeaderAge != text("读数时间未知", "Reading time unknown") || len(c.Windows) != 0 {
		t.Errorf("unknown reading time: %+v", c)
	}
	a.ValueState, a.QuotaDisplay = rows.ValueStateNone, []rows.QuotaDisplay{{State: rows.QuotaStateNone}}
	if c := at(p, now).Widget.Rows[0].Card; c.HeaderAge != text("还没读取", "Not read yet") {
		t.Errorf("never read: %+v", c)
	}
}

// A credit balance that was kept is marked as old on the card and beside the balance, also while the verdict still counts
// the reading of the quota beside it.
func TestAKeptCreditBalanceIsMarkedAsOld(t *testing.T) {
	kept := func(change func(*rows.Row, *rows.Account)) *wire.SurfaceCard {
		p := project(sub{tool: "codex", age: 5 * time.Minute, windows: []rows.WindowInput{week(60, 3*day)}, credits: credits(12.5, "credits", "")})
		change(&p.Rows[0], &p.Rows[0].Accounts[0])
		return at(p, now).Widget.Rows[0].Card
	}
	for name, c := range map[string]struct {
		change func(*rows.Row, *rows.Account)
		mark   rows.Text
	}{
		"current":                    {func(*rows.Row, *rows.Account) {}, rows.Text{}},
		"kept":                       {func(_ *rows.Row, a *rows.Account) { a.ValueState = rows.ValueStateRetained }, lastKnownReading},
		"the row is old":             {func(r *rows.Row, _ *rows.Account) { r.State = rows.StateStale }, lastKnownReading},
		"the row passed its end":     {func(r *rows.Row, _ *rows.Account) { r.ExpiresAt = in(-time.Second) }, lastKnownReading},
		"the account passed its end": {func(_ *rows.Row, a *rows.Account) { a.FreshUntil = in(0) }, lastKnownReading},
		"the account has not yet":    {func(_ *rows.Row, a *rows.Account) { a.FreshUntil = in(time.Second) }, rows.Text{}},
		"both the row and the quota": {func(r *rows.Row, a *rows.Account) { r.State, a.ValueState = rows.StateStale, rows.ValueStateRetained }, lastKnownReading},
	} {
		card := kept(c.change)
		if card.HeldNote != c.mark || card.HoverReserve == nil || card.HoverReserve.Expiry != c.mark {
			t.Errorf("%s: mark %+v, reserve %+v, want %+v", name, card.HeldNote, card.HoverReserve, c.mark)
		}
	}
}

// card-cannot-tell (#4257) is said of every plan window without a forecast, and its headline may wrap.
func TestTheHoverCardCannotTellWithoutAForecast(t *testing.T) {
	for name, w := range map[string]rows.WindowInput{
		"week": week(34, hour), "five hours": five(34, hour), "day": window("daily", day, 34, hour), "month": month(34, hour),
	} {
		card := at(project(plan("codex", w)), now).Widget.Rows[0].Card
		if card.Conclusion != text("暂时无法估算", "Can't tell yet if it will last") || !card.WrapBasis || card.MainWindowID == "" {
			t.Errorf("%s: %+v, wrap %v, large bar %q", name, card.Conclusion, card.WrapBasis, card.MainWindowID)
		}
	}
}

// A kept balance gives one reading time: its age within the hour, then when it was read.
func TestTheHoverCardGivesAKeptBalanceOneReadingTime(t *testing.T) {
	for _, c := range []struct {
		age  time.Duration
		want rows.Text
	}{
		{25 * time.Minute, text("25 分钟前读到", "read 25 min ago")},
		{80 * time.Minute, text("上次读数 09:10", "Last read 09:10")},
		{day, text("上次读数 昨天", "Last read yesterday")},
		{3 * day, text("上次读数 12/12", "Last read 12/12")},
	} {
		for _, failed := range []string{"", string(rows.CodeNetwork)} {
			s := sub{tool: "deepseek", age: c.age, failed: failed, balance: ptr(18.46), keepUntil: in(day)}
			card := at(project(s), now).Widget.Rows[0].Card
			// A current balance within the hour has no held reading to date.
			if card.HeldNote != (rows.Text{}) && card.Basis != c.want {
				t.Errorf("%v, failed %q: %+v, want %+v", c.age, failed, card.Basis, c.want)
			}
			if card.HeldNote == (rows.Text{}) && (failed != "" || c.age > time.Hour) {
				t.Errorf("%v, failed %q: the balance is not marked as kept", c.age, failed)
			}
		}
	}
}

func TestMenuCountsTheExactWindowInBothModes(t *testing.T) {
	p := project(plan("codex", week(42.5, day)))
	c := provedAt(p, now, func(q *Input) {
		q.Params.Aliases = []wire.SurfaceAlias{{MemberID: "0000000000000001", Alias: "Work · 19%"}}
	}).Widget.Rows[0].Card
	for _, pair := range []struct{ line, want rows.Text }{
		{c.MenuLine, text("Work · 19% · 剩余 43%", "Work · 19% · Remaining 43%")},
		{c.UsedMenuLine, text("Work · 19% · 已用 58%", "Work · 19% · Used 58%")},
		{c.HeldMenuLine, text("Work · 19% · 上次读数 · 剩余 43%", "Work · 19% · Last reading · Remaining 43%")},
		{c.HeldUsedMenuLine, text("Work · 19% · 上次读数 · 已用 58%", "Work · 19% · Last reading · Used 58%")},
	} {
		if !strings.HasPrefix(pair.line.EN, pair.want.EN) || !strings.HasPrefix(pair.line.ZH, pair.want.ZH) {
			t.Errorf("got %+v, want prefix %+v", pair.line, pair.want)
		}
	}
}

func TestHoverSavedKeyWaitsForPermission(t *testing.T) {
	scene := sceneNamed(t, "saved_key_waits")
	for _, row := range scene.Surfaces.Widget.Rows {
		if row.RowID != "opencodego" {
			continue
		}
		card := row.Card
		if card == nil || len(card.Windows) != 0 || card.ActionLabel != (rows.Text{}) ||
			card.Cause != text("保存的密钥需要授权", "Saved key needs permission") ||
			card.Guidance != text("可能有以前保存的密钥。授权读取 API 密钥后才会显示额度。", "An older saved key may be here. Allow API key reading to show the quota.") ||
			card.LastOK != text("上次成功 12/12", "last ok 12/12") ||
			card.MenuLine != joined(" · ", card.Name, card.Cause, card.Guidance) {
			t.Fatalf("saved key waiting for permission: %+v", card)
		}
		return
	}
	t.Fatal("missing OpenCode Go card")
}

func TestHoverSavedReadBelongsOnlyToTheFailedSubscription(t *testing.T) {
	const id = "0000000000000001"
	p := project(sub{tool: "codex", before: true, failed: "login_expired"})
	a := &p.Rows[0].Accounts[0]
	a.ObservedAt = nil
	for _, tc := range []struct {
		member string
		age    time.Duration
		seen   bool
		want   bool
	}{
		{id, hour, true, true}, {"another", hour, true, false}, {id, -hour, true, false}, {id, hour, false, false},
	} {
		c := provedAt(p, now, func(q *Input) {
			if tc.seen {
				q.Params.Seen = &[]string{id}
			}
			q.Params.LastReads = []wire.SurfaceLastRead{{MemberID: tc.member, At: now.Add(-tc.age)}}
		}).Widget.Rows[0].Card
		if (c.LastOK != (rows.Text{})) != tc.want || len(c.Windows) != 0 || (tc.want && (!strings.Contains(c.Conclusion.EN, c.LastOK.EN) || !strings.Contains(c.Conclusion.ZH, c.LastOK.ZH))) {
			t.Errorf("%+v: %+v", tc, c)
		}
	}
}

func TestCooldownKeepsTheInstructionWithoutPromisingAnotherRetry(t *testing.T) {
	for _, tc := range []struct {
		code string
		want rows.Text
	}{
		{"network", text("请检查网络", "Check the connection")},
		{"timeout", text("不用处理", "No action needed")},
		{"rpc_error", text("一直失败就重新打开这个工具", "Reopen the tool if it keeps failing")},
	} {
		card := at(project(sub{tool: "codex", failed: tc.code, age: 2 * hour, windows: []rows.WindowInput{week(34, day)}}), now).Widget.Rows[0].Card
		if card.CooldownGuidance == nil || *card.CooldownGuidance != tc.want || card.Guidance == tc.want {
			t.Errorf("%s: ordinary %+v, cooldown %+v, want %+v", tc.code, card.Guidance, card.CooldownGuidance, tc.want)
		}
	}
	custom := text("自定义", "Custom")
	if cooldownGuidance(rows.Failure{Code: rows.CodeClosed, NextStep: &custom}) != nil {
		t.Fatal("a tool-specific instruction must survive a cooldown")
	}
}
