// SPDX-License-Identifier: MIT
package surfaces

import (
	"encoding/json"
	"os"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// #3050: the engine's words and row data for the Glance, held to desktop/tests/shared/states/glance.json. Every expected
// word is read from the table. The scenes' clock is Tuesday 10:30 in Shanghai.

var (
	friday1530   = 3*day + 5*hour                  // 五 15:30
	thursday1242 = 2*day + 2*hour + 12*time.Minute // 四 12:42
	read0920     = 70 * time.Minute                // 09:20 today
)

// tableFacts are one cell of one row of the table, as the table separates its facts, with its placeholders filled.
func tableFacts(t *testing.T, id, field string, values ...string) []rows.Text {
	t.Helper()
	raw, err := os.ReadFile("../../../desktop/tests/shared/states/glance.json")
	if err != nil {
		t.Fatal(err)
	}
	var table []map[string]any
	if err := json.Unmarshal(raw, &table); err != nil {
		t.Fatal(err)
	}
	i := slices.IndexFunc(table, func(row map[string]any) bool { return row["id"] == id })
	if i < 0 {
		t.Fatalf("the table has no row %q", id)
	}
	cell := func(lang string) []string {
		key := lang
		if field != "" {
			key = field + "_" + lang
		}
		said, ok := table[i][key].(string)
		if !ok {
			t.Fatalf("%s has no %s", id, key)
		}
		return regexp.MustCompile(`\s*[;；]\s*`).Split(strings.NewReplacer(values...).Replace(said), -1)
	}
	zh, en := cell("zh"), cell("en")
	if len(zh) != len(en) {
		t.Fatalf("%s: %d facts in Chinese, %d in English", id, len(zh), len(en))
	}
	out := []rows.Text{}
	for n := range zh {
		out = append(out, text(zh[n], en[n]))
	}
	return out
}

// choice is one side of a fact that the table writes as "a / b".
func choice(fact rows.Text, n int) rows.Text {
	return text(strings.Split(fact.ZH, " / ")[n], strings.Split(fact.EN, " / ")[n])
}

// drawnRow is the Glance row of one tool: the engine orders rows by tool, not as a test lists them.
func drawnRow(t *testing.T, s wire.Surface, tool string) wire.SurfaceRow {
	t.Helper()
	i := slices.IndexFunc(s.Rows, func(row wire.SurfaceRow) bool { return row.RowID == tool })
	if i < 0 {
		t.Fatalf("no row of %s in %+v", tool, s.Rows)
	}
	return s.Rows[i]
}

// line is the conclusion as one reads it: the sentence, then the basis that gives way first.
func line(s wire.Surface) rows.Text {
	return text(s.Sentence.ZH+s.Note.ZH, strings.TrimSpace(s.Sentence.EN+" "+s.Note.EN))
}

func judged(w rows.WindowInput) rows.WindowInput {
	w.Forecast = &rows.WindowForecast{Pace: "on_track", Basis: "cycle-average"}
	return w
}

// lasting is a subscription whose every quota the engine judged to last to its reset.
func lasting(tool string) sub {
	return sub{tool: tool, windows: []rows.WindowInput{judged(five(62, 3*hour)), judged(week(71, 4*day))}}
}

var sixTools = []string{"codex", "claude", "gemini", "kimi", "antigravity", "zai"}

// sixWith is six lasting subscriptions, so the rows are dense, with the first one replaced.
func sixWith(first sub) []sub {
	out := []sub{first}
	for _, tool := range sixTools[1:] {
		out = append(out, lasting(tool))
	}
	return out
}

func TestGlanceTableReading(t *testing.T) {
	want := tableFacts(t, "reading", "")
	row := glanceRow(t, "reading")
	p := project(sub{tool: "codex", unread: true}, sub{tool: "claude", unread: true})
	for name, got := range map[string]wire.Surface{"no rows yet": at(p, now).Glance, "no engine yet": Offline(wire.SurfaceLoading).Glance} {
		row.holds(got.Sentence == want[0] && got.Note == want[1], "%s: %+v / %+v, want %+v", name, got.Sentence, got.Note, want)
		if len(got.Rows) != 0 || len(got.Days) != 0 {
			t.Errorf("%s: the table hides the rows and the strip: %d rows, %d days", name, len(got.Rows), len(got.Days))
		}
	}
	// The widget has one waiting tile, however many tools are being read (widget table, "widget-reading").
	if tiles := at(p, now).Widget.Rows; len(tiles) != 1 || tiles[0].Tile != wire.SurfaceTileReading {
		t.Errorf("widget tiles = %+v", tiles)
	}
}

func TestGlanceTableRunOut(t *testing.T) {
	want := tableFacts(t, "conclusion-run-out", "", "{名称}", "Codex", "{name}", "Codex")[0]
	// The week runs out two days before its reset, the lead the row's words give.
	got := at(project(sub{tool: "codex", windows: []rows.WindowInput{runsOut(week(20, 4*day), 2*day)}}), now).Glance
	glanceRow(t, "conclusion-run-out").holds(line(got) == want, "run-out: %+v, want %+v", line(got), want)
}

func TestGlanceTableUsedUp(t *testing.T) {
	spent := sub{tool: "codex", windows: []rows.WindowInput{five(0, thursday1242), week(40, 4*day)}}
	want := tableFacts(t, "used-up", "", "{t}后恢复", "2天2时后恢复", "resets in {t}", "resets in 2d 2h", "{名称}", "Codex", "{name}", "Codex")
	glance := at(project(spent, lasting("claude")), now).Glance
	cell := drawnRow(t, glance, "codex").Short
	row := glanceRow(t, "used-up")
	row.holds(cell.Value == want[0] && cell.Detail == want[1] && glance.Sentence == want[2],
		"used up: %+v, %+v, %+v; want %+v", cell.Value, cell.Detail, glance.Sentence, want)
	// A dense row has one rounded-up unit and the same words.
	dense := drawnRow(t, at(project(sixWith(spent)...), now).Glance, "codex").Short
	back := tableFacts(t, "used-up", "", "{t}", "3天")[1]
	back.EN = strings.Replace(back.EN, "3天", "3d", 1)
	row.holds(dense.Value == want[0] && dense.Detail == back, "dense used up: %+v, %+v; want %+v", dense.Value, dense.Detail, back)

	// #4716: an announced reset at most 24 hours ahead is the return, and stands with its condition. It is a week that is
	// used up: no announcement concerns five hours.
	weekly := sub{tool: "codex", windows: []rows.WindowInput{week(0, thursday1242)}}
	near := at(project(weekly, lasting("claude")), now, told(codexAnnouncement(20*hour))).Glance
	nearRow := drawnRow(t, near, "codex")
	soon := tableFacts(t, "used-up", "", "{t}后恢复", "20时后恢复", "resets in {t}", "resets in 20h", "{名称}", "Codex", "{name}", "Codex")
	row.holds(line(near) == soon[3], "announced within a day, the line: %+v, want %+v", line(near), soon[3])
	row.holds(nearRow.Long != nil && nearRow.Long.Detail == soon[1], "announced within a day, the cell: %+v, want %+v", nearRow.Long, soon[1])
	says := func(got rows.Text) bool {
		return strings.Contains(got.ZH, soon[3].ZH) && strings.Contains(got.EN, soon[3].EN)
	}
	row.holds(nearRow.Tooltip != nil && says(*nearRow.Tooltip), "announced within a day, the hover: %+v, want %+v", nearRow.Tooltip, soon[3])
	row.holds(says(nearRow.Spoken), "announced within a day, the speech: %+v, want %+v", nearRow.Spoken, soon[3])

	// Further ahead the line and the row read as without the announcement. This holds today, whatever the mark says.
	plain := at(project(weekly, lasting("claude")), now).Glance
	far := at(project(weekly, lasting("claude")), now, told(codexAnnouncement(30*hour))).Glance
	farRow, plainRow := drawnRow(t, far, "codex"), drawnRow(t, plain, "codex")
	farRow.Lane, plainRow.Lane = nil, nil
	if line(far) != line(plain) || !reflect.DeepEqual(farRow, plainRow) {
		t.Errorf("announced further than a day ahead: %+v and %+v, want %+v and %+v", line(far), farRow, line(plain), plainRow)
	}
}

// codexAnnouncement is a reset of Codex announced for an exact time, not yet arrived on its account.
func codexAnnouncement(after time.Duration) rows.ResetEvent {
	e := announcedReset("codex", after)
	e.Provider = "openai"
	e.Arrivals = []rows.ResetArrival{{SubscriptionRef: "0000000000000001", State: "not_arrived"}}
	return e
}

func TestGlanceTableUsedUpUnknownReturn(t *testing.T) {
	five := five(0, hour)
	five.ResetsAt = nil
	spent := sub{tool: "codex", windows: []rows.WindowInput{five, week(40, 4*day)}}
	want := tableFacts(t, "used-up-unknown-return", "")
	row := glanceRow(t, "used-up-unknown-return")
	for name, subs := range map[string][]sub{"two rows": {spent, lasting("claude")}, "six rows": sixWith(spent)} {
		cell := drawnRow(t, at(project(subs...), now).Glance, "codex").Short
		row.holds(cell.Value == want[0] && cell.Detail == want[1], "%s: %+v, %+v; want %+v", name, cell.Value, cell.Detail, want)
		brief := same("—")
		if len(subs) == 6 {
			brief = text("未知", "unknown")
		}
		if cell.DetailShort != brief {
			t.Errorf("%s: compact return %+v, want %+v", name, cell.DetailShort, brief)
		}
	}
	surfaces := sceneNamed(t, "dense_used_up_unknown").Surfaces
	grok := drawnRow(t, surfaces.Glance, "grok")
	month := grok.Long
	if month.Value != want[0] || month.Detail != text("月 · 未知", "mo · unknown") || month.DetailShort != text("月 —", "mo —") {
		t.Errorf("unknown monthly return: %+v", month)
	}
	sentence := text("Grok Build，月额度用完，时间未知", "Grok Build, monthly quota used up, time unknown")
	tip := joined(" · ", sentence, text("上次成功 10:29", "last ok 10:29"))
	if grok.Tooltip == nil || *grok.Tooltip != tip || grok.Spoken != plus(sentence, opensDeck) {
		t.Errorf("unknown monthly return: tooltip %+v, spoken %+v", grok.Tooltip, grok.Spoken)
	}
	card := drawnRow(t, surfaces.Widget, "grok").Card
	if card == nil || len(card.Windows) != 1 || card.Windows[0].Detail != want[1] {
		t.Errorf("unknown monthly return on the card: %+v", card)
	}
}

func TestGlanceNamedUnknownReturnWithThreeRows(t *testing.T) {
	glance := sceneNamed(t, "used_up_unknown_named").Surfaces.Glance
	if len(glance.Rows) != 3 {
		t.Fatalf("expected three rows, got %d", len(glance.Rows))
	}
	daily := drawnRow(t, glance, "gemini").Short
	monthly := drawnRow(t, glance, "grok").Long
	for _, want := range []struct {
		cell          *wire.SurfaceCell
		detail, short rows.Text
	}{
		{daily, text("24时 · 未知", "24h · unknown"), text("24时 —", "24h —")},
		{monthly, text("月 · 未知", "mo · unknown"), text("月 —", "mo —")},
	} {
		if want.cell == nil || want.cell.Detail != want.detail || want.cell.DetailShort != want.short {
			t.Errorf("named return: %+v, want %+v and %+v", want.cell, want.detail, want.short)
		}
	}
}

// CR-4412c: with two rows too a cell can read "—", so each row's tooltip gives the whole sentence, then when it was read
// and that once, also where the reading is old.
func TestGlanceUsedUpUnknownReturnTooltipWithTwoRows(t *testing.T) {
	daily := window("daily", day, 0, hour)
	daily.ResetsAt = nil
	gemini := sub{tool: "gemini", windows: []rows.WindowInput{daily, week(40, 4*day)}}
	grok := plan("grok", noReset(month(0, day)))
	for name, c := range map[string]struct {
		age        time.Duration
		plan, read rows.Text
	}{
		"current": {0, rows.Text{}, text("上次成功 10:29", "last ok 10:29")},
		// Merely old: no read failed, and the plan line says when the reading was made.
		"old": {70 * time.Minute, text("上次 09:20", "last 09:20"), text("上次成功 09:20", "last ok 09:20")},
	} {
		daily, monthly := gemini, grok
		daily.age, monthly.age = c.age, c.age
		glance := at(project(daily, monthly), now).Glance
		if len(glance.Rows) != 2 {
			t.Fatalf("%s: rows %+v", name, glance.Rows)
		}
		for _, want := range []struct {
			tool           string
			cell, sentence rows.Text
		}{
			{"gemini", text("24时 —", "24h —"), text("Gemini CLI，24时额度用完，时间未知", "Gemini CLI, 24-hour quota used up, time unknown")},
			{"grok", text("月 —", "mo —"), text("Grok Build，月额度用完，时间未知", "Grok Build, monthly quota used up, time unknown")},
		} {
			row := drawnRow(t, glance, want.tool)
			cell := row.Short
			if want.tool == "grok" {
				cell = row.Long
			}
			if cell == nil || cell.DetailShort != want.cell {
				t.Errorf("%s, %s: cell %+v, want %+v", name, want.tool, cell, want.cell)
			}
			if row.Plan != c.plan || row.Mark != wire.SurfaceMarkNone {
				t.Errorf("%s, %s: plan %+v, mark %v", name, want.tool, row.Plan, row.Mark)
			}
			tip := joined(" · ", want.sentence, c.read)
			if row.Tooltip == nil || *row.Tooltip != tip {
				t.Errorf("%s, %s: tooltip %+v, want %+v", name, want.tool, row.Tooltip, tip)
			}
		}
	}
}

func TestGlanceUsedUpWhenCountingUsed(t *testing.T) {
	used := tableFacts(t, "used-up", "", "{t}", "2天")[0]
	for _, name := range []string{"glance_used_one", "glance_used_four", "glance_used_eight"} {
		row := drawnRow(t, sceneNamed(t, name).Surfaces.Glance, "codex")
		cell := row.Long
		if row.Value != used || cell.Value != used || row.Unit != (rows.Text{}) || cell.Unit != (rows.Text{}) ||
			cell.Bar.Lit != 0 || cell.Mark == wire.SurfaceMarkWarning {
			t.Errorf("%s: %+v", name, row)
		}
		if name == "glance_used_eight" {
			back := tableFacts(t, "used-up", "", "{t}后恢复", "2天后恢复", "resets in {t}", "back in 2d")[1]
			brief := text("2天", "2d")
			if cell.Detail != back || cell.DetailShort != brief {
				t.Errorf("%s: %+v, want full %+v and compact %+v", name, cell, back, brief)
			}
		}
	}
}

func TestGlanceFailedReadingEarlierDay(t *testing.T) {
	const id = "failed-reading-earlier-day"
	row := drawnRow(t, sceneNamed(t, "unreadable").Surfaces.Glance, "claude")
	plan, tip := tableFacts(t, id, "")[0], tableFacts(t, id, "tooltip")[0]
	glanceRow(t, id).holds(row.Plan == plan && row.Tooltip != nil && *row.Tooltip == tip,
		"plan %+v, tooltip %+v, want %+v and %+v", row.Plan, row.Tooltip, plan, tip)
}

func TestGlanceTableEverythingUsedUp(t *testing.T) {
	spent := func(tool string, reset time.Duration) sub {
		return sub{tool: tool, windows: []rows.WindowInput{five(0, reset), week(40, 6*day)}}
	}
	want := tableFacts(t, "everything-used-up", "", "{名称}", "Codex", "{name}", "Codex")[0]
	got := at(project(spent("codex", thursday1242), spent("claude", 3*day)), now).Glance
	glanceRow(t, "everything-used-up").holds(got.Sentence == want, "everything used up: %+v, want %+v", got.Sentence, want)
	// A return past the strip's range is still the line's fact.
	far := at(project(sub{tool: "cursor", windows: []rows.WindowInput{month(0, 12*day)}}, sub{tool: "codex", windows: []rows.WindowInput{week(0, 14*day)}}), now).Glance
	if far.Sentence != text("Cursor 12月27日 10:30 恢复", "Cursor back Dec 27 10:30") {
		t.Errorf("far return: %+v", far.Sentence)
	}
}

func TestGlanceTableEverythingUsedUpUnknown(t *testing.T) {
	spent := func(tool string) sub {
		w := week(0, hour)
		w.ResetsAt = nil
		return sub{tool: tool, windows: []rows.WindowInput{w}}
	}
	want := tableFacts(t, "everything-used-up-unknown", "")[0]
	got := at(project(spent("codex"), spent("claude")), now).Glance
	glanceRow(t, "everything-used-up-unknown").holds(got.Sentence == want && got.Note == (rows.Text{}),
		"unknown return: %+v / %+v, want %+v", got.Sentence, got.Note, want)
}

func TestGlanceTableCalm(t *testing.T) {
	want := tableFacts(t, "conclusion-calm", "")[0]
	alone, all := choice(want, 0), choice(want, 1)
	// "The pace in brackets belongs to both sentences."
	alone = text(alone.ZH+"（按当前速度）", alone.EN+" (at current pace)")
	row := glanceRow(t, "conclusion-calm")
	for name, c := range map[string]struct {
		want rows.Text
		subs []sub
	}{"one": {alone, []sub{lasting("codex")}}, "several": {all, []sub{lasting("codex"), lasting("claude")}}} {
		got := line(at(project(c.subs...), now).Glance)
		row.holds(got == c.want, "%s: %+v, want %+v", name, got, c.want)
	}
}

func TestGlanceTableSomeUnreadable(t *testing.T) {
	old := func(tool string) sub { s := lasting(tool); s.age = 45 * time.Minute; return s }
	unjudged := sub{tool: "claude", windows: []rows.WindowInput{five(62, 3*hour), week(71, 4*day)}}
	const id = "some-unreadable-rest-last"
	row := glanceRow(t, id)
	for name, c := range map[string]struct {
		want rows.Text
		subs []sub
	}{
		"the rest last":   {tableFacts(t, id, "", "{n}", "2")[0], []sub{lasting("codex"), lasting("claude"), old("gemini")}},
		"no judgement":    {tableFacts(t, id, "no_judgement")[0], []sub{lasting("codex"), unjudged, old("gemini")}},
		"nothing current": {tableFacts(t, id, "nothing_current")[0], []sub{old("codex"), old("claude")}},
	} {
		got := line(at(project(c.subs...), now).Glance)
		row.holds(got == c.want, "%s: %+v, want %+v", name, got, c.want)
	}
}

// A run-out past the strip's range, and a quota used up beyond it, are no "all last": the engine claims only that
// nothing changes within the range.
func TestGlanceNeverSaysAllLastOverAKnownLimit(t *testing.T) {
	quiet := text("7天内没有已知变化", "No known changes in the next 7 days")
	for name, s := range map[string]sub{
		"run-out after the range": {tool: "cursor", windows: []rows.WindowInput{runsOut(month(40, 20*day), 8*day)}},
		"used up past the range":  {tool: "cursor", windows: []rows.WindowInput{month(0, 12*day)}},
	} {
		if got := at(project(s, lasting("codex")), now).Glance.Sentence; got != quiet {
			t.Errorf("%s: %+v", name, got)
		}
	}
}

func TestGlanceTableKeptDenseOld(t *testing.T) {
	want := tableFacts(t, "kept-dense-old", "")[0]
	old := lasting("codex")
	old.age = read0920
	failed := old
	failed.failed = string(rows.CodeNetwork)
	// The week alone is kept from 09:20; the five hours are current.
	keptWeek := lasting("codex")
	keptWeek.windows[1].ObservedAt = in(-read0920)
	table := glanceRow(t, "kept-dense-old")
	for name, first := range map[string]sub{"old": old, "failed": failed, "kept window": keptWeek} {
		row := drawnRow(t, at(project(sixWith(first)...), now).Glance, "codex")
		table.holds(row.Plan == want, "%s: plan %+v, want %+v", name, row.Plan, want)
		if !row.PlanIsAge {
			t.Errorf("%s: the dense row must identify the plan text as an age", name)
		}
		if row.Long == nil || row.Long.Detail != (rows.Text{}) || row.Long.DetailShort != (rows.Text{}) {
			t.Errorf("%s: a kept window carries a time: %+v", name, row.Long)
		}
	}
}

func TestDenseKeptWeekTooltip(t *testing.T) {
	scene := sceneNamed(t, "dense_kept_week").Surfaces.Glance
	earlier := lasting("antigravity")
	earlier.windows[1].ObservedAt = in(-day - read0920)
	for name, c := range map[string]struct {
		glance wire.Surface
		age    rows.Text
		tip    rows.Text
	}{
		"today": {scene, text("旧 09:20", "old 09:20"),
			text("Antigravity · 上次成功 10:29 · 周额度上次读到 09:20", "Antigravity · last ok 10:29 · week last read 09:20")},
		"earlier": {at(project(sixWith(earlier)...), now).Glance, text("旧 12/14", "old 12/14"),
			text("Antigravity · 上次成功 10:29 · 周额度上次读到 12/14 09:20", "Antigravity · last ok 10:29 · week last read 12/14 09:20")},
	} {
		row := drawnRow(t, c.glance, "antigravity")
		if !row.PlanIsAge || row.Plan != c.age || row.Tooltip == nil || *row.Tooltip != c.tip {
			t.Errorf("%s: age %+v and tooltip %+v, want %+v and %+v", name, row.Plan, row.Tooltip, c.age, c.tip)
		}
	}
	old := drawnRow(t, scene, "claude")
	if want := text("Claude Code · 上次成功 09:20", "Claude Code · last ok 09:20"); old.Tooltip == nil || *old.Tooltip != want {
		t.Errorf("wholly old: tooltip %+v, want %+v", old.Tooltip, want)
	}
}

// #4297: one kept window beside a current one says so at every row count. With two to four rows its time takes the plan
// line, and the spoken text names the kept figure and the time it was read.
func TestKeptWindowBesideACurrentOneAtEveryRowCount(t *testing.T) {
	words := tableFacts(t, "kept-dense-old", "")[0] // 旧 09:20 / old 09:20
	on := func(stamp string) rows.Text {
		return text(strings.Replace(words.ZH, "09:20", stamp, 1), strings.Replace(words.EN, "09:20", stamp, 1))
	}
	for name, c := range map[string]struct {
		age          time.Duration
		plan         rows.Text
		spoken, tail rows.Text
	}{
		"today": {read0920, words, text("。周额度剩 71%，上次成功 09:20", ". weekly quota 71% left, last read 09:20"),
			text("周额度上次读到 09:20", "week last read 09:20")},
		"an earlier day": {day + read0920, on("12/14"), text("。周额度剩 71%，上次成功 12/14 09:20", ". weekly quota 71% left, last read 12/14 09:20"),
			text("周额度上次读到 12/14 09:20", "week last read 12/14 09:20")},
	} {
		for count := 2; count <= len(sixTools); count++ {
			kept := lasting("codex")
			kept.plan = "prolite"
			kept.windows[1].ObservedAt = in(-c.age)
			subs := sixWith(kept)[:count]
			glance := at(project(subs...), now).Glance
			row := drawnRow(t, glance, "codex")
			if row.Plan != c.plan || !row.PlanIsAge {
				t.Errorf("%s, %d rows: plan %+v (age %v), want %+v", name, count, row.Plan, row.PlanIsAge, c.plan)
			}
			// The five hours stay the current number.
			if row.Emphasis != wire.SurfaceEmphasisValue || row.Short == nil || row.Short.Emphasis != wire.SurfaceEmphasisValue {
				t.Errorf("%s, %d rows: the current row turned grey: %+v", name, count, row)
			}
			if want := plus(c.spoken, opensDeck); !strings.HasSuffix(row.Spoken.ZH, want.ZH) || !strings.HasSuffix(row.Spoken.EN, want.EN) {
				t.Errorf("%s, %d rows: spoken %+v, want to end %+v", name, count, row.Spoken, want)
			}
			if row.Tooltip == nil || !strings.HasSuffix(row.Tooltip.ZH, c.tail.ZH) || !strings.HasSuffix(row.Tooltip.EN, c.tail.EN) {
				t.Errorf("%s, %d rows: tooltip %+v, want to end %+v", name, count, row.Tooltip, c.tail)
			}
			if other := drawnRow(t, glance, "claude"); other.PlanIsAge || other.Plan != (rows.Text{}) || strings.Contains(other.Spoken.EN, "last read") {
				t.Errorf("%s, %d rows: a current row changed: %+v", name, count, other)
			}
		}
	}
}

// The same rule in the other direction, and what it leaves alone: a wholly kept row keeps its words.
func TestKeptFiveHoursAndWhollyKeptRows(t *testing.T) {
	five5 := lasting("codex")
	five5.windows[0].ObservedAt = in(-read0920)
	five5.windows[1] = runsOut(week(20, 4*day), friday1530)
	row := drawnRow(t, at(project(five5, lasting("claude")), now).Glance, "codex")
	if want := text("旧 09:20", "old 09:20"); row.Plan != want || !strings.Contains(row.Spoken.EN, "5-hour quota 62% left, last read 09:20") {
		t.Errorf("kept five hours beside the week: %+v / %+v", row.Plan, row.Spoken)
	}
	old := lasting("codex")
	old.age = read0920
	whole := drawnRow(t, at(project(old, lasting("claude")), now).Glance, "codex")
	if want := text("上次 09:20", "last 09:20"); whole.Plan != want || whole.PlanIsAge || strings.Contains(whole.Spoken.EN, "weekly quota") {
		t.Errorf("wholly kept row: %+v (age %v) / %+v", whole.Plan, whole.PlanIsAge, whole.Spoken)
	}
	used := at(project(func() sub { s := lasting("codex"); s.windows[1].ObservedAt = in(-read0920); return s }(), lasting("claude")), now,
		func(in *Input) { in.Params.Basis = wire.SurfaceBasisUsed }).Glance
	if got := drawnRow(t, used, "codex").Spoken; !strings.Contains(got.EN, "weekly quota 29% used, last read 09:20") || !strings.Contains(got.ZH, "周额度已用 29%，上次成功 09:20") {
		t.Errorf("counted as used: %+v", got)
	}
}

func TestGlanceTableFailedReading(t *testing.T) {
	want := tableFacts(t, "failed-reading-no-action", "")[0]
	row := glanceRow(t, "failed-reading-no-action")
	for name, age := range map[string]time.Duration{"within the hour": read0920, "a kept timeout": 11 * time.Minute} {
		s := lasting("codex")
		s.failed, s.age = string(rows.CodeTimeout), age
		said := want
		if age != read0920 {
			said = text(strings.Replace(want.ZH, "09:20", "10:19", 1), strings.Replace(want.EN, "09:20", "10:19", 1))
		}
		got := drawnRow(t, at(project(s, lasting("claude")), now).Glance, "codex").Plan
		row.holds(got == said, "%s: %+v, want %+v", name, got, said)
	}
}

// failed-cause-texts: each "?" row names its cause in the table's words, which are the engine's sentence, and the day
// its own account was last read stands under it. Without a recorded time there is no second line.
func TestUnfinishedRemovalShowsTheSameActionOnGlanceAndWidget(t *testing.T) {
	for _, name := range []string{"key_removal_kept", "key_removal_lost"} {
		scene := sceneNamed(t, name)
		glance, widget := scene.Surfaces.Glance.Rows[0], scene.Surfaces.Widget.Rows[0]
		cause := text("密钥移除未完成", "Key removal did not finish")
		step := text("重新粘贴或移除", "Paste it again, or remove it")
		if glance.Mark != wire.SurfaceMarkQuestion || glance.Recovery == nil || *glance.Recovery != step ||
			glance.RunningUntil != nil || widget.RunningUntil != nil || widget.Mark != wire.SurfaceMarkQuestion ||
			widget.Card == nil || widget.Card.Cause != cause || widget.Card.NextStep != step {
			t.Fatalf("%s: glance %+v, widget %+v", name, glance, widget)
		}
		if name == "key_removal_kept" {
			if glance.Plan != cause || glance.Emphasis != wire.SurfaceEmphasisNone || widget.Emphasis != wire.SurfaceEmphasisNone ||
				widget.Card.LastOK == (rows.Text{}) || widget.Tile != wire.SurfaceTileKept {
				t.Fatal("the kept reading needs its date and grey numbers")
			}
		} else if glance.Value != cause || widget.Tile != wire.SurfaceTileUnreadable {
			t.Fatal("the unreadable key needs its cause without a number")
		}
	}
}

func TestGlanceTableCauses(t *testing.T) {
	s := sceneNamed(t, "causes")
	for tool, want := range map[string][2]rows.Text{
		"codex":  {text("登录过期", "Sign-in expired"), text("上次成功 12/12", "last ok 12/12")},
		"claude": {text("没有读取权限", "No permission to read"), text("上次成功 12/11", "last ok 12/11")},
		"cursor": {text("需要钥匙串访问权限", "Keychain access needed"), text("上次成功 12/10", "last ok 12/10")},
	} {
		row := drawnRow(t, s.Surfaces.Glance, tool)
		if row.Mark != wire.SurfaceMarkQuestion || row.Value != want[0] || row.Detail != want[1] {
			t.Errorf("%s: %s %+v / %+v, want %+v", tool, row.Mark, row.Value, row.Detail, want)
		}
	}
	signIn, permission := text("登录过期", "Sign-in expired"), text("没有读取权限", "No permission to read")
	keychain := text("需要钥匙串访问权限", "Keychain access needed")
	// Every code the user must act on has words that fit the cell.
	for code, want := range map[rows.Code]rows.Text{
		rows.CodeLoginExpired: signIn, rows.CodeHTTP401: signIn,
		rows.CodeHTTP403: permission, rows.CodeFileUnreadable: permission, rows.CodeFileLinked: permission,
		rows.CodeKeychainUnset: keychain, rows.CodeKeychainDenied: keychain, rows.CodeKeychainCanceled: keychain,
		rows.CodeKeychainNotFound: keychain, rows.CodeKeychainUnavailable: keychain, rows.CodeKeychainConfirmationNeeded: keychain,
		rows.CodeSavedKeyWaits:      text("保存的密钥需要授权", "Saved key needs permission"),
		rows.CodeSavedKeyRefused:    text("密钥已失效", "Key no longer works"),
		rows.CodeKeySaveUnconfirmed: text("密钥保存未确认", "Key save not confirmed"),
		rows.CodeKeyRemovalUnfinished: text("密钥移除未完成", "Key removal did not finish"),
	} {
		if got := cause(failedMember("claude", code)); got != want || rows.Describe(code).Class != rows.ClassUserMustAct {
			t.Errorf("%s: %+v, want %+v", code, got, want)
		}
	}
	// Without a time, or with one that is still ahead, the row has no second line.
	for name, read := range map[string]*time.Time{"no read time": nil, "a time ahead": in(48 * time.Hour)} {
		for i := range s.Projection.Rows {
			for j := range s.Projection.Rows[i].Accounts {
				s.Projection.Rows[i].Accounts[j].ObservedAt = read
			}
		}
		if row := drawnRow(t, at(s.Projection, now).Glance, "codex"); row.Mark != wire.SurfaceMarkQuestion || row.Detail != (rows.Text{}) {
			t.Errorf("%s: %s / %+v", name, row.Mark, row.Detail)
		}
	}
}

// failedMember is the subscription of a tool that was read before and whose last read failed, as the engine sends it.
func failedMember(tool string, code rows.Code) member {
	row := placeProjection(tool, placeInput{code: string(code), consent: rows.ConsentAllowed, before: true}).Rows[0]
	m := member{row: row}
	if len(row.Accounts) > 0 {
		m.account = row.Accounts[0]
	}
	return m
}

func TestGlanceTablePaidUse(t *testing.T) {
	paid := func(reset time.Duration) rows.WindowInput {
		w := five(0, reset)
		w.Forecast = &rows.WindowForecast{Pace: "full", Basis: "recent-rate"}
		return w
	}
	want := tableFacts(t, "paid-use-overage", "")[0]
	row := at(project(sub{tool: "cursor", windows: []rows.WindowInput{paid(2 * hour)}}), now).Glance.Rows[0]
	table := glanceRow(t, "paid-use-overage")
	table.holds(row.Short.Detail == want, "cell: %+v, want %+v", row.Short.Detail, want)
	tip := tableFacts(t, "paid-use-overage", "tooltip")[0]
	table.holds(row.Detail == tip, "full sentence: %+v, want %+v", row.Detail, tip)
	dense := drawnRow(t, at(project(sixWith(sub{tool: "codex", windows: []rows.WindowInput{paid(2 * hour)}})...), now).Glance, "codex")
	table.holds(dense.Short.Detail == want, "dense cell: %+v, want %+v", dense.Short.Detail, want)
}

func TestGlanceTablePrepaidBalance(t *testing.T) {
	want := tableFacts(t, "prepaid-balance", "")[0]
	row := at(project(wallet), now).Glance.Rows[0]
	got := text(strings.Fields(want.ZH)[1], strings.Fields(want.EN)[1])
	glanceRow(t, "prepaid-balance").holds(row.Detail == got, "label: %+v, want %+v", row.Detail, got)
}

func TestGlanceTableNothingConnected(t *testing.T) {
	for id, p := range map[string]rows.Projection{
		"no-tool":     project(),
		"readers-off": rows.Build(rows.Input{Now: now, ReadersOff: true}),
	} {
		want := tableFacts(t, id, "")
		row := glanceRow(t, id)
		glance := at(p, now).Glance
		if len(glance.Rows) != 1 || glance.Rows[0].Kind != wire.SurfaceRowAdd {
			t.Fatalf("%s: rows %+v", id, glance.Rows)
		}
		said := []rows.Text{glance.Rows[0].Name, glance.Rows[0].Plan}
		if len(want) > 2 {
			said = append(said, glance.Sentence)
		} else {
			row.holds(glance.Sentence == (rows.Text{}), "%s: a second sentence %+v", id, glance.Sentence)
		}
		row.holds(slices.Equal(said, want) && glance.Note == (rows.Text{}), "%s: %+v, want %+v", id, said, want)
		if len(glance.Days) != 0 {
			t.Errorf("%s: the table hides the strip", id)
		}
	}
	// A tool that was found but is not shown is no "nothing was found".
	refused := at(project(sub{tool: "codex", consent: rows.ConsentDenied}), now).Glance
	if refused.Rows[0].Name != text("接入订阅", "Add a subscription") {
		t.Errorf("refused tool: %+v", refused.Rows[0])
	}
}
