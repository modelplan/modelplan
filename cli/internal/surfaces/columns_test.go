// SPDX-License-Identifier: MIT
package surfaces

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// said writes a cell as "value · detail (short form)" in Chinese and English.
func said(c *wire.SurfaceCell) [2]string {
	if c == nil {
		return [2]string{"none", "none"}
	}
	write := func(of func(rows.Text) string) string {
		return of(c.Value) + of(c.Unit) + " | " + of(c.Detail) + " | " + of(c.DetailShort)
	}
	return [2]string{write(func(t rows.Text) string { return t.ZH }), write(func(t rows.Text) string { return t.EN })}
}

func named(t *testing.T, s wire.Surface, name string) wire.SurfaceRow {
	t.Helper()
	i := slices.IndexFunc(s.Rows, func(r wire.SurfaceRow) bool { return r.Name.EN == name })
	if i < 0 {
		t.Fatalf("no row %q", name)
	}
	return s.Rows[i]
}

func plan(tool string, windows ...rows.WindowInput) sub { return sub{tool: tool, windows: windows} }

// #2967: only monthly quotas. The column is called month, the strip and the sentence look thirty days ahead.
func TestMonthlyOnlyIsAMonthOverThirtyDays(t *testing.T) {
	glance := at(project(plan("cursor", month(40, 20*day)), plan("grok", month(0, 12*day+3*hour))), now).Glance
	if *glance.Columns != (wire.SurfaceColumns{Long: text("月", "Month")}) || glance.Range != text("30天", "30d") || *glance.RangeDays != 30 {
		t.Errorf("columns %+v, range %+v / %d", *glance.Columns, glance.Range, *glance.RangeDays)
	}
	if want := text("Grok Build 12月27日 13:30 恢复", "Grok Build back Dec 27 13:30"); glance.Sentence != want {
		t.Errorf("sentence %+v", glance.Sentence)
	}
	days := [2][]string{}
	for _, d := range glance.Days {
		days[0], days[1] = append(days[0], d.Label.ZH), append(days[1], d.Label.EN)
	}
	if strings.Join(days[0], " ") != "今 12/21 12/28 1/4 1/11" || strings.Join(days[1], " ") != "now Dec 21 Dec 28 Jan 4 Jan 11" {
		t.Errorf("days %v", days)
	}
	cursor, grok := named(t, glance, "Cursor"), named(t, glance, "Grok Build")
	if got := said(cursor.Long); cursor.Short != nil || got != [2]string{"40% | 20天后 | 20天", "40% | in 20d | 20d"} || cursor.Long.Emphasis != wire.SurfaceEmphasisValue {
		t.Errorf("cursor: %v %+v", got, cursor.Long)
	}
	if got := said(grok.Long); got != [2]string{"用完 | 12天3时后恢复 | 13天", "Used | back in 12d 3h | 13d"} || grok.Long.Emphasis != wire.SurfaceEmphasisDetail {
		t.Errorf("grok: %v %+v", got, grok.Long)
	}
	if cursor.Label != text("月", "mo") || !strings.Contains(cursor.Spoken.ZH, "月额度剩 40%") || !strings.Contains(cursor.Spoken.EN, "monthly quota 40% left") {
		t.Errorf("main number: %+v / %+v", cursor.Label, cursor.Spoken)
	}
	quiet := at(project(plan("cursor", month(40, 20*day))), now).Glance.Sentence
	if quiet != text("现在还看不出会不会提前用完", "Too early to tell if it lasts") {
		t.Errorf("quiet: %+v", quiet)
	}
	// One subscription with a week, or a wallet, brings the seven days back.
	for _, other := range []sub{gravity, wallet} {
		if got := at(project(plan("cursor", month(40, 20*day)), other), now).Glance; got.Range != text("7天", "7d") || *got.RangeDays != 7 {
			t.Errorf("beside %s: %+v", other.tool, got.Range)
		}
	}
}

// #2967: a week and a month share the second column, and the one that blocks first is written.
func TestWeekAndMonthShareTheSecondColumn(t *testing.T) {
	noReset := month(0, day)
	noReset.ResetsAt = nil
	for _, c := range []struct {
		name        string
		week, month rows.WindowInput
		zh, en      string // the second cell of the subscription with both, beside one with a week
		isMonth     bool
	}{
		{"the month has less left", week(60, 3*day), month(20, 9*day+hour), "20% | 月 · 9天1时后 | 月 10天", "20% | mo · in 9d 1h | mo 10d", true},
		{"the week has less left", week(20, 3*day), month(60, 9*day), "20% | 3天后 | 3天", "20% | in 3d | 3d", false},
		{"the month runs out first", week(20, 3*day), runsOut(month(60, 9*day), day), "60% | 月 · 9天后 | 月 9天", "60% | mo · in 9d | mo 9d", true},
		{"the week is used up", week(0, 3*day), month(5, 9*day), "用完 | 3天后恢复 | 3天", "Used | back in 3d | 3d", false},
		{"both used up, the later return decides", week(0, 3*day), month(0, 9*day), "用完 | 月 · 9天后恢复 | 月 9天", "Used | mo · back in 9d | mo 9d", true},
		{"an unknown return is the latest", week(0, 3*day), noReset, "用完 | 月 · 未知 | 月 —", "Used | mo · unknown | mo —", true},
	} {
		glance := at(project(plan("kimi", five(90, 2*hour), c.week, c.month), gravity), now).Glance
		row := named(t, glance, "Kimi Code")
		if got := said(row.Long); got != [2]string{c.zh, c.en} {
			t.Errorf("%s: %q, want %q / %q", c.name, got, c.zh, c.en)
		}
		if got := said(row.Short); got != [2]string{"90% | 2时后 | 2时", "90% | in 2h | 2h"} || row.Short.Emphasis != wire.SurfaceEmphasisNone {
			t.Errorf("%s: short %q %v", c.name, got, row.Short.Emphasis)
		}
		title, label := text("周", "Week"), text("周", "7d")
		if c.isMonth {
			title, label = text("周 / 月", "Week / Month"), text("月", "mo")
		}
		if glance.Columns.Short != text("5时", "5h") || glance.Columns.Long != title || row.Label != label || row.Value != row.Long.Value {
			t.Errorf("%s: columns %+v, main number %+v %+v", c.name, *glance.Columns, row.Label, row.Value)
		}
	}
}

// A held main number (P2-52) never hides the month that blocks first from the column it shares with the week.
func TestHeldWeekGivesTheColumnToTheMonthThatBlocks(t *testing.T) {
	build := func(left float64) rows.Projection { return project(plan("kimi", week(60, 3*day), month(left, 9*day))) }
	var holds rows.QuotaWindowHolds
	first, refreshed := build(80), build(0)
	holds.Apply(&first, "consent", 1, now)
	refresh := now.Add(2 * time.Minute)
	holds.Apply(&refreshed, "consent", 1, refresh)
	if verdict := refreshed.Rows[0].Accounts[0].QuotaDisplay[0]; !strings.HasPrefix(verdict.LimitingWindowID, "weekly") {
		t.Fatalf("expected a held week: %+v", verdict)
	}
	s := at(refreshed, refresh)
	if row := s.Glance.Rows[0]; row.Value != text("用完", "Used") || row.Long.Value != row.Value || row.Label != text("月", "mo") {
		t.Errorf("row %+v, cell %+v", row, row.Long)
	}
	if tile := s.Widget.Rows[0]; tile.LabelLong != text("月 恢复", "mo back") {
		t.Errorf("tile %+v", tile.LabelLong)
	}
}

// #2967: ZCode's MCP count is never the main number, never in a column and never stops the subscription.
func TestMCPCountBesideAWeekIsNeverTheMainNumber(t *testing.T) {
	noMCP := func(t *testing.T, s wire.Surfaces) {
		t.Helper()
		for _, row := range everyRow(s) {
			for _, words := range []rows.Text{row.Label, row.LabelLong, row.Spoken, s.Glance.Sentence, s.Widget.Sentence} {
				if strings.Contains(words.ZH+words.EN, "MCP") {
					t.Errorf("MCP is named: %+v", words)
				}
			}
		}
	}
	for _, count := range []rows.WindowInput{mcp(5, 9*day), mcp(0, 9*day), runsOut(mcp(50, 9*day), hour)} {
		p := project(plan("zai", five(80, 3*hour), week(40, 3*day), count))
		if id := p.Rows[0].Accounts[0].QuotaDisplay[0].LimitingWindowID; !strings.Contains(id, "weekly") {
			t.Fatalf("the engine's verdict should name the weekly quota here, got %q", id)
		}
		s := at(p, now)
		noMCP(t, s)
		row, tile := s.Glance.Rows[0], s.Widget.Rows[0]
		if row.Value != same("40") || row.Label != text("周", "7d") || row.Mark != wire.SurfaceMarkNone || said(row.Long) != [2]string{"40% | 3天后 | 3天", "40% | in 3d | 3d"} ||
			row.Long.Emphasis != wire.SurfaceEmphasisValue || row.Short.Value != same("80") || s.Glance.Columns.Long != text("周", "Week") {
			t.Errorf("row %+v, long %+v, columns %+v", row, row.Long, *s.Glance.Columns)
		}
		if tile.Value != same("40") || tile.Label != text("周", "wk") || tile.Mark != wire.SurfaceMarkNone {
			t.Errorf("tile %+v", tile)
		}
		if drawn(row.Lane) != "+ | 72" || s.Glance.Sentence != text("现在还看不出会不会提前用完", "Too early to tell if it lasts") || s.Widget.Sentence != (rows.Text{}) {
			t.Errorf("lane %q, sentence %+v, strip %+v", drawn(row.Lane), s.Glance.Sentence, s.Widget.Sentence)
		}
	}
	// A used-up week still stops it, whatever is left of the count.
	for _, left := range []float64{40, 0} {
		s := at(project(plan("zai", week(0, 3*day), mcp(left, 9*day))), now)
		if s.Glance.Sentence != text("ZCode / GLM 周五 10:30 恢复", "ZCode / GLM back Fri 10:30") || s.Glance.Rows[0].Value != text("用完", "Used") {
			t.Errorf("count at %v%%: %+v", left, s.Glance.Sentence)
		}
	}
	// Beside a month the count gives neither its name nor its number to the column.
	if s := at(project(plan("zai", month(40, 20*day), mcp(5, 9*day))), now); s.Glance.Rows[0].Long.Value != same("40") || s.Glance.Columns.Long != text("月", "Month") || *s.Glance.RangeDays != 30 {
		t.Errorf("month beside the count: %+v", s.Glance.Rows[0].Long)
	}
	// A count alone says nothing about the plan: no number, and neither usable nor used up.
	for _, left := range []float64{40, 0} {
		s := at(project(plan("zai", mcp(left, 9*day))), now)
		noMCP(t, s)
		if row := s.Glance.Rows[0]; row.Value != same("—") || row.Short != nil || row.Long != nil || *s.Glance.Columns != (wire.SurfaceColumns{}) ||
			s.Glance.Sentence != text("7天内没有已知变化", "No known changes in the next 7 days") {
			t.Errorf("count alone at %v%%: %+v, %+v", left, row, s.Glance.Sentence)
		}
	}
}

// withoutCardDetails is the widget without the lines of its hover cards that are details alone (#3278).
func withoutCardDetails(s wire.Surface) wire.Surface {
	s.Rows, s.RestRows = slices.Clone(s.Rows), slices.Clone(s.RestRows)
	for _, list := range [][]wire.SurfaceRow{s.Rows, s.RestRows} {
		for i, row := range list {
			if row.Card == nil {
				continue
			}
			card := *row.Card
			card.HoverReserve = nil
			card.Windows = slices.DeleteFunc(slices.Clone(card.Windows), func(w wire.SurfaceWindow) bool { return w.DetailOnly })
			list[i].Card = &card
		}
	}
	return s
}

// #3028: the MCP calls left stand on a subscription's own Deck page. The Glance and the widget write none, with one
// subscription or several, also beside windows with nothing read.
func TestMCPCallsLeftAreOnNeitherSurface(t *testing.T) {
	calls, count := int64(3), mcp(30, 9*day)
	count.MCPRemaining = &calls
	unread := func(w rows.WindowInput) rows.WindowInput { w.RemainingPercent = nil; return w }
	for name, windows := range map[string][]rows.WindowInput{
		"with token readings":           {five(80, 3*hour), week(40, 3*day), count},
		"token windows without a value": {unread(five(80, 3*hour)), unread(week(40, 3*day)), count},
		"the count alone":               {count},
	} {
		zai := plan("zai", windows...)
		others := []sub{plan("codex", week(60, 3*day)), plan("claude", week(60, 3*day)), plan("cursor", month(60, 20*day)), plan("grok", month(60, 20*day))}
		for _, subs := range [][]sub{{zai}, {zai, others[0]}, append([]sub{zai}, others...)} {
			p := project(subs...)
			if !slices.ContainsFunc(p.Rows, func(r rows.Row) bool {
				return slices.ContainsFunc(r.Accounts[0].Windows, func(w rows.Window) bool { return w.MCPRemaining != nil })
			}) {
				t.Fatalf("%s: the projection should carry the calls left", name)
			}
			s := at(p, now)
			for _, words := range append(glanceTexts(s.Glance), glanceTexts(withoutCardDetails(s.Widget))...) {
				for _, said := range []string{"MCP", "3 left", "剩 3 次"} {
					if strings.Contains(words.ZH+words.EN, said) {
						t.Errorf("%s, %d subscriptions: %+v", name, len(subs), words)
					}
				}
			}
		}
	}
}

func TestWidgetWithOnlyAnMCPCount(t *testing.T) {
	widget := at(project(plan("zai", mcp(5, 9*day))), now).Widget
	tile := widget.Rows[0]
	if tile.Tile != wire.SurfaceTileNothing || tile.Value != same("—") || tile.Label != (rows.Text{}) ||
		tile.Spoken != text("ZCode / GLM，还没有读数", "ZCode / GLM, no reading yet") || widget.Sentence != (rows.Text{}) {
		t.Errorf("count alone: tile %+v, sentence %+v", tile, widget.Sentence)
	}
}

func TestFailedSignInWithOnlyAnMCPCountIsNotCalm(t *testing.T) {
	count := plan("zai", mcp(5, 9*day))
	count.failed = "login_expired"
	s := at(project(count), now)
	if s.Glance.Sentence != text("现在都读不到", "Nothing can be read now") {
		t.Errorf("Glance = %+v", s.Glance.Sentence)
	}
	for _, row := range []wire.SurfaceRow{s.Glance.Rows[0], s.Widget.Rows[0]} {
		if row.Mark != wire.SurfaceMarkQuestion || !strings.Contains(row.Spoken.EN, "Sign-in expired") {
			t.Errorf("missing question or cause: %+v", row)
		}
	}
}

func TestExpiredMCPCountAloneWarnsInGlance(t *testing.T) {
	count := plan("zai", mcp(40, 9*day))
	count.age = hour + time.Minute
	s := at(project(count), now)
	want := text("读数已过期", "Readings are out of date")
	if s.Glance.Sentence != want {
		t.Errorf("Glance = %+v, want %+v", s.Glance.Sentence, want)
	}
	if detail := text("下次成功读取后更新", "Updates after the next successful read."); s.Widget.Note != detail {
		t.Errorf("widget note = %+v, want %+v", s.Widget.Note, detail)
	}
	if s.Widget.Sentence != (rows.Text{}) {
		t.Errorf("unmarked strip spoke %+v", s.Widget.Sentence)
	}
}

// #2967: from five subscriptions the small text is the time the white number is back, in one unit rounded up.
func TestFiveRowsSayWhenTheMainNumberIsBack(t *testing.T) {
	subs := []sub{codexOK, claudeOK, gravity, kimiMonth, plan("grok", month(0, 12*day+3*hour))}
	glance := at(project(subs...), now).Glance
	for _, c := range []struct {
		name        string
		short, long [2]string
	}{
		{"Codex", [2]string{"82% |  | ", "82% |  | "}, [2]string{"64% | 5天后 | 5天", "64% | in 5d | 5d"}},
		{"Claude Code", [2]string{"62% | 3时后 | 3时", "62% | in 3h | 3h"}, [2]string{"71% |  | ", "71% |  | "}},
		{"Kimi Code", [2]string{"90% |  | ", "90% |  | "}, [2]string{"20% | 月 · 10天后 | 月 10天", "20% | mo · in 10d | mo 10d"}},
		{"Grok Build", [2]string{"none", "none"}, [2]string{"用完 | 月 · 13天后恢复 | 月 13天", "Used | mo · back in 13d | mo 13d"}},
	} {
		row := named(t, glance, c.name)
		if short, long := said(row.Short), said(row.Long); short != c.short || long != c.long {
			t.Errorf("%s: %q / %q, want %q / %q", c.name, short, long, c.short, c.long)
		}
	}
	// Four subscriptions have a line for the whole time.
	if row := named(t, at(project(subs[:4]...), now).Glance, "Codex"); said(row.Long)[0] != "64% | 4天3时后 | 5天" || said(row.Short)[0] != "82% | 3时后 | 3时" {
		t.Errorf("four: %q %q", said(row.Short), said(row.Long))
	}
	// Billed beyond the plan is said with its return; a window no title names says its own name.
	full := month(0, 9*day)
	full.Forecast = &rows.WindowForecast{Pace: "full"}
	daily := window("daily", day, 30, 5*hour)
	glance = at(project(codexOK, claudeOK, gravity, plan("cursor", full), plan("gemini", daily)), now).Glance
	if got := said(named(t, glance, "Cursor").Long); got != [2]string{"0% | 月 · 超额 · 9天后 | 月 超额 9天", "0% | mo · Overage · 9d | mo Overage 9d"} {
		t.Errorf("overage: %q", got)
	}
	if got := said(named(t, glance, "Gemini CLI").Short); got != [2]string{"30% | 24时 · 5时后 | 24时 5时", "30% | 24h · in 5h | 24h 5h"} {
		t.Errorf("daily: %q", got)
	}
	glance = at(project(codexOK, claudeOK, gravity, kimiMonth, plan("gemini", window("daily", day, 0, 5*hour))), now).Glance
	if got := said(named(t, glance, "Gemini CLI").Short); got != [2]string{"用完 | 24时 · 5时后恢复 | 24时 5时", "Used | 24h · back in 5h | 24h 5h"} {
		t.Errorf("used-up daily: %q", got)
	}
}

// #2967: from nine subscriptions the last row names the others, those used up first, then those that run out early.
func TestNineSubscriptionsEndInARowOfNames(t *testing.T) {
	failed := gemini
	failed.failed = "login_expired" // the user must act: a read that fails by itself keeps its last reading (D943)
	all := []sub{codexOK, zcodeRisk, gravity, claudeOK, wallet, minimax, kimi, failed, cursorLow, plan("grok", month(0, 12*day)), plan("kiro", month(70, 12*day))}
	order := func(in *Input) {
		for _, m := range (&builder{in: Input{Projection: in.Projection, Now: now, Zone: time.UTC}}).members() {
			if !slices.Contains([]string{"Gemini CLI", "Cursor", "Grok Build", "Kiro"}, m.name.EN) {
				in.Params.Order = append(in.Params.Order, m.id)
			}
		}
	}
	s := at(project(all...), now, order)
	last := s.Glance.Rows[len(s.Glance.Rows)-1]
	if len(s.Glance.Rows) != 8 || len(s.Glance.RestRows) != 0 || last.Kind != wire.SurfaceRowRest || last.Name != text("另外 4 个", "4 more") {
		t.Fatalf("%d rows, last %+v", len(s.Glance.Rows), last)
	}
	if zh, en := strings.Split(last.Plan.ZH, "、"), strings.Split(last.Plan.EN, ", "); len(zh) != 4 || zh[0] != "Grok Build 用完" || zh[1] != "Cursor !" || en[0] != "Grok Build used" || en[1] != "Cursor !" ||
		!slices.Contains(zh, "Gemini CLI ?") || !slices.Contains(en, "Kiro") {
		t.Errorf("names %+v", last.Plan)
	}
	if !strings.HasPrefix(last.Spoken.ZH, "另外 4 个：Grok Build 已用完、Cursor 会提前用完、") || !strings.HasSuffix(last.Spoken.ZH, "，按回车打开完整面板") ||
		!strings.HasPrefix(last.Spoken.EN, "4 more: Grok Build used up, Cursor runs out early, ") || !strings.HasSuffix(last.Spoken.EN, ", Return opens the Deck") {
		t.Errorf("spoken %+v", last.Spoken)
	}
	if last.Value != (rows.Text{}) || last.Bar != nil || last.Mark != wire.SurfaceMarkNone || last.Short != nil || last.Long != nil {
		t.Errorf("the row of names shows a number: %+v", last)
	}
	// Weeks and months of the drawn rows alone give the column its title.
	if s.Glance.Columns.Long != text("周", "Week") {
		t.Errorf("title %+v", s.Glance.Columns.Long)
	}
}

// #2592 beside #2967: a month, or an MCP count, kept through a timeout is no calm state of the thirty or seven days.
func TestAKeptMonthAfterATimeoutIsNotCalledCalm(t *testing.T) {
	for _, s := range []sub{
		plan("cursor", month(40, 20*day)),
		plan("zai", mcp(40, 9*day)),
		plan("zai", week(60, 3*day), mcp(0, 9*day)),
	} {
		s.failed, s.age = string(rows.CodeTimeout), 11*time.Minute
		glance := at(project(s), now).Glance
		if glance.Sentence != text("现在都读不到", "Nothing can be read now") {
			t.Errorf("%s: %+v", s.tool, glance.Sentence)
		}
		if long := glance.Rows[0].Long; long != nil && (long.Emphasis != wire.SurfaceEmphasisNone || glance.Rows[0].Plan.EN != "Can't read · last 10:19") {
			t.Errorf("%s: a kept cell looks current: %+v, %+v", s.tool, long, glance.Rows[0].Plan)
		}
	}
}
