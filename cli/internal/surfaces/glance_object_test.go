// SPDX-License-Identifier: MIT
package surfaces

import (
	"encoding/json"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// #3140: the fields the Glance state table asks for, held to desktop/tests/shared/states/glance.json. The clock is that of
// glance_table_test.go: Tuesday 10:30 in Shanghai.

var friday2042 = 3*day + 10*hour + 12*time.Minute // 五 20:42

func laneNames(t *testing.T, s wire.Surface) []string {
	t.Helper()
	if s.Lanes == nil {
		t.Fatal("no lanes")
	}
	out := []string{}
	for _, l := range *s.Lanes {
		out = append(out, l.Name.EN)
	}
	return out
}

func restLine(s wire.Surface) rows.Text {
	if s.LanesRest == nil {
		return rows.Text{}
	}
	return *s.LanesRest
}

// bandTimes are the times a lane writes, full and short, "-" for a segment without one.
func bandTimes(l wire.SurfaceLane) []string {
	out := []string{}
	for _, b := range l.Bands {
		if b.Time == nil || b.TimeShort == nil {
			out = append(out, "-")
			continue
		}
		out = append(out, b.Time.ZH+" | "+b.TimeShort.ZH+" | "+b.Time.EN+" | "+b.TimeShort.EN)
	}
	return out
}

func announcedReset(tool string, after time.Duration) rows.ResetEvent {
	at := now.Add(after)
	return rows.ResetEvent{Version: 1, ID: "announced-" + tool, Provider: map[string]string{"codex": "openai", "claude": "anthropic", "grok": "xai", "antigravity": "google"}[tool],
		RowID: tool, Status: "announced", Kind: "direct_reset", PublishedAt: now.Add(-hour),
		Schedule: &rows.ResetSchedule{Precision: "deadline", From: at, Through: at}, ExpiresAt: at.Add(day)}
}

func told(events ...rows.ResetEvent) func(*Input) {
	return func(in *Input) { in.ResetEvents = events }
}

func TestGlanceTableOneSubscription(t *testing.T) {
	want := tableFacts(t, "rows-1", "", "{名称}", "Codex", "{name}", "Codex", "{n}", "2", "exp. {t}", "exp. Dec 27", "{t}到期", "12月27日到期")
	s := sub{tool: "codex", plan: "pro", reserve: 2, lapses: in(12 * day), windows: []rows.WindowInput{
		judged(month(20, 9*day+hour)), judged(five(20, 4*hour)), runsOut(week(20, 4*day), friday1530+7*time.Minute)}}
	glance := at(project(s), now).Glance
	row := glanceRow(t, "rows-1")
	row.holds(glance.Title == want[0], "title %+v, want %+v", glance.Title, want[0])
	single := glance.Single
	if single == nil || len(single.Windows) != 3 || single.Reserve == nil {
		t.Fatalf("single: %+v", single)
	}
	for i, w := range single.Windows {
		row.holds(w.Name == choice(want[1], i) && w.Period == choice(want[2], i),
			"window %d: %+v / %+v, want %+v / %+v", i, w.Name, w.Period, choice(want[1], i), choice(want[2], i))
		if w.Value != same("20") || w.Unit != same("%") || w.Bar == nil || w.Bar.Lit != 3 || w.Bar.Needle == nil {
			t.Errorf("window %d: share %+v%+v, bar %+v", i, w.Value, w.Unit, w.Bar)
		}
	}
	weekly, short, monthly := single.Windows[0], single.Windows[1], single.Windows[2]
	if weekly.Detail != text("4天后", "in 4d") || short.Detail != text("4时后", "in 4h") || monthly.Detail != text("9天1时后", "in 9d 1h") {
		t.Errorf("times: %+v / %+v / %+v", weekly.Detail, short.Detail, monthly.Detail)
	}
	// The run-out is written as the sentence writes it, its basis apart.
	if weekly.Pace != text("约 周五 15:30 用完", "runs out ~Fri 15:30") || weekly.PaceBasis != paceBasis || weekly.Mark != wire.SurfaceMarkWarning {
		t.Errorf("run-out: %+v %+v %q", weekly.Pace, weekly.PaceBasis, weekly.Mark)
	}
	// 80 % used with 20 % of five hours gone, and with 70 % of the month gone: the words are the quota table's.
	for _, w := range []wire.SurfaceWindow{short, monthly} {
		if w.Pace != text("用得比时间快", "over pace") || w.PaceBasis != (rows.Text{}) || w.Mark != wire.SurfaceMarkNone {
			t.Errorf("%s: pace %+v %+v %q", w.Name.EN, w.Pace, w.PaceBasis, w.Mark)
		}
	}
	reserve := *single.Reserve
	got := joined(" ", reserve.Name, reserve.Value)
	row.holds(got == want[3] && reserve.Expiry == want[4], "reserve: %+v / %+v, want %+v / %+v", got, reserve.Expiry, want[3], want[4])
	if single.Plan == (rows.Text{}) || strings.Contains(single.Plan.EN, "res.") {
		t.Errorf("plan in the header: %+v", single.Plan)
	}
	if got := laneNames(t, glance); !slices.Equal(got, []string{"Week", "5h", "Month"}) {
		t.Errorf("lanes per window: %v", got)
	}
	lanes := *glance.Lanes
	if got := bandTimes(lanes[0].Lane); !slices.Equal(got, []string{"五 15:30 | 五 15:30 | Fri 15:30 | Fri 15:30", "六 10:30 | 六 10:30 | Sat 10:30 | Sat 10:30", "-"}) {
		t.Errorf("week lane: %q", got)
	}
	if got := drawn(&lanes[1].Lane); got != "+ | 4" {
		t.Errorf("five-hour lane: %q", got)
	}

	// Used up, with a time, and without one.
	for _, c := range []struct {
		id    string
		reset *time.Time
	}{{"used-up", in(thursday1242)}, {"used-up-unknown-return", nil}} {
		spent := five(0, hour)
		spent.ResetsAt = c.reset
		got := at(project(sub{tool: "codex", windows: []rows.WindowInput{spent, week(40, 4*day)}}), now).Glance.Single.Windows[1]
		words := tableFacts(t, c.id, "", "{t}后恢复", "2天2时后恢复", "resets in {t}", "resets in 2d 2h")
		glanceRowElsewhere(t, c.id).holds(got.Value == words[0] && got.Detail == words[1], "%s: %+v / %+v", c.id, got.Value, got.Detail)
		if got.Pace != (rows.Text{}) {
			t.Errorf("%s: a pace %+v", c.id, got.Pace)
		}
	}
}

func TestGlanceSingleKeepsOldWeekApartFromFreshFiveHours(t *testing.T) {
	s := lasting("codex")
	s.windows[0] = judged(five(40, 3*hour))
	s.windows[1].ObservedAt = in(-10 * time.Minute)
	glance := at(project(s), now).Glance
	if glance.Single == nil || len(glance.Single.Windows) != 2 || glance.Lanes == nil || len(*glance.Lanes) != 2 {
		t.Fatalf("expected both windows and lanes: %+v", glance)
	}
	weekly, short := glance.Single.Windows[0], glance.Single.Windows[1]
	if weekly.Name.EN != "Week" || weekly.Value != same("71") || weekly.Pace != text("10 分钟前", "10m ago") {
		t.Errorf("old week: %+v", weekly)
	}
	if short.Name.EN != "5h" || short.Pace != text("用得比时间快", "over pace") {
		t.Errorf("fresh five hours: %+v", short)
	}
	lanes := *glance.Lanes
	if got := drawn(&lanes[0].Lane); got != "- | 96" {
		t.Errorf("old week lane: %q", got)
	}
	if got := drawn(&lanes[1].Lane); got != "+ | 3" {
		t.Errorf("fresh five-hour lane: %q", got)
	}
}

// The one subscription view is for a value that can be listed by window, and the reading of an old one stays grey.
func TestTheSingleViewNeedsAReadableValue(t *testing.T) {
	failed := codexOK
	failed.failed, failed.age = string(rows.CodeLoginExpired), read0920
	for name, subs := range map[string][]sub{
		"two subscriptions": {codexOK, claudeOK}, "after a failed read": {failed}, "a prepaid balance": {wallet},
		"waiting for consent": {{tool: "codex", consent: rows.ConsentUnset}}, "a count of MCP calls alone": {{tool: "zai", windows: []rows.WindowInput{mcp(5, 9*day)}}},
	} {
		if got := at(project(subs...), now).Glance; got.Single != nil || got.Title != text("额度 · 全部", "Quota · All") {
			t.Errorf("%s: %+v %+v", name, got.Title, got.Single)
		}
	}
	old := lasting("codex")
	old.age = 45 * time.Minute
	single := at(project(old), now).Glance.Single
	if single == nil || single.Plan != text("45 分钟前", "45m ago") {
		t.Fatalf("old: %+v", single)
	}
	for _, w := range single.Windows {
		if w.Emphasis != wire.SurfaceEmphasisNone || w.Mark != wire.SurfaceMarkNone || w.Pace != (rows.Text{}) {
			t.Errorf("old %s: %+v", w.Name.EN, w)
		}
	}
}

func TestGlanceTableFiveToEightRows(t *testing.T) {
	title := tableFacts(t, "rows-5-8", "", "{n}", "6")[0]
	rest := tableFacts(t, "rows-5-8", "", "{n}", "3")[1]
	subs := []sub{}
	for _, tool := range sixTools {
		subs = append(subs, lasting(tool))
	}
	glance := at(project(subs...), now).Glance
	glanceRow(t, "rows-5-8").holds(glance.Title == title && restLine(glance) == rest,
		"%+v / %+v, want %+v / %+v", glance.Title, restLine(glance), title, rest)
	if got := laneNames(t, glance); len(got) != 3 || got[0] != glance.Rows[0].Name.EN || got[2] != glance.Rows[2].Name.EN {
		t.Errorf("three lanes in the order of the rows: %v", got)
	}
	// Four rows keep a lane each and say nothing about others.
	four := at(project(subs[:4]...), now).Glance
	if len(laneNames(t, four)) != 4 || four.LanesRest != nil || four.Title != text("额度 · 全部", "Quota · All") {
		t.Errorf("four rows: %v %+v %+v", laneNames(t, four), four.LanesRest, four.Title)
	}
}

func TestGlanceTableLanesRest(t *testing.T) {
	facts := func(n, m int) []rows.Text {
		return tableFacts(t, "lanes-rest", "", "{n}", strconv.Itoa(n), "{m}", strconv.Itoa(m))
	}
	six := func(change func(i int, s *sub)) wire.Surface {
		subs := []sub{}
		for i, tool := range sixTools {
			s := lasting(tool)
			change(i, &s)
			subs = append(subs, s)
		}
		return at(project(subs...), now).Glance
	}
	row := glanceRow(t, "lanes-rest")
	got, want := restLine(six(func(int, *sub) {})), facts(3, 0)[0]
	row.holds(got == want, "all last: %+v, want %+v", got, want)
	unjudged := six(func(i int, s *sub) {
		if i == 5 {
			s.windows = []rows.WindowInput{five(62, 3*hour), week(71, 4*day)}
		}
	})
	got, want = restLine(unjudged), facts(3, 2)[1]
	row.holds(got == want, "some last: %+v, want %+v", got, want)
	one := six(func(i int, s *sub) {
		if i >= 4 {
			s.windows = []rows.WindowInput{week(71, 4*day)}
		}
	})
	want = facts(3, 1)[1]
	want.EN = strings.Replace(want.EN, " last to their ", " lasts to its ", 1)
	got = restLine(one)
	row.holds(got == want, "one lasts: %+v, want %+v", got, want)
	// Five run out: the three earliest have a lane, two more change.
	changing := six(func(i int, s *sub) {
		if i > 0 {
			s.windows = []rows.WindowInput{runsOut(week(20, 5*day), time.Duration(100-i*10)*hour)}
		}
	})
	got, want = restLine(changing), facts(2, 0)[2]
	row.holds(got == want, "more change: %+v, want %+v", got, want)
	lanes := *changing.Lanes
	if len(lanes) != 3 || lanes[0].RowID != changing.Rows[tableRow(changing, "zai")].RowID || !lanes[0].Lane.Bands[0].Until.Equal(now.Add(50*hour)) ||
		!lanes[2].Lane.Bands[0].Until.Equal(now.Add(70*hour)) {
		t.Errorf("the earliest first: %v", laneNames(t, changing))
	}
	// The line for an unjudged rest is in code_differs.
	none := six(func(i int, s *sub) { s.windows = []rows.WindowInput{week(71, 4*day)} })
	stale := six(func(i int, s *sub) { s.age = 45 * time.Minute })
	if got, want := restLine(none), text("其余 3 个没有已知的提前用完", "No early run-out known for the other 3"); got != want {
		t.Errorf("none judged: %+v, want %+v", got, want)
	}
	if got, want := restLine(stale), facts(6, 0)[3]; got != want || stale.Lanes == nil {
		t.Errorf("nothing current: %+v, want %+v", got, want)
	}
	if len(*stale.Lanes) != 0 {
		t.Errorf("an old reading has no lane among three: %v", laneNames(t, stale))
	}
}

func TestGlanceNoLanesRestWhileWaitingForConsent(t *testing.T) {
	var waiting []sub
	for _, tool := range sixTools {
		waiting = append(waiting, sub{tool: tool, consent: rows.ConsentUnset})
	}
	g := at(project(waiting...), now).Glance
	if len(g.Rows) != 6 || len(laneNames(t, g)) != 0 || g.LanesRest != nil {
		t.Errorf("waiting for consent: %d rows, lanes %v, rest %+v", len(g.Rows), laneNames(t, g), g.LanesRest)
	}
}

func TestGlanceLanesRestCountsBalancesWithoutLanes(t *testing.T) {
	old := []sub{}
	for _, tool := range sixTools[:4] {
		s := lasting(tool)
		s.age = 45 * time.Minute
		old = append(old, s)
	}
	mixed := at(project(append(old, wallet)...), now).Glance
	want := tableFacts(t, "lanes-rest", "", "{n}", "5")[3]
	if mixed.Title.EN != "Quota · All 5" || len(laneNames(t, mixed)) != 0 || restLine(mixed) != want {
		t.Errorf("four old readings and a balance: title %q, lanes %v, rest %+v, want %+v", mixed.Title.EN, laneNames(t, mixed), mixed.LanesRest, want)
	}
	balances := at(project(wallet, wallet, wallet, wallet, wallet), now).Glance
	if balances.Title.EN != "Quota · All 5" || len(laneNames(t, balances)) != 0 || restLine(balances) != want {
		t.Errorf("balances only: title %q, lanes %v, rest %+v, want %+v", balances.Title.EN, laneNames(t, balances), balances.LanesRest, want)
	}
}

func tableRow(s wire.Surface, tool string) int {
	return slices.IndexFunc(s.Rows, func(row wire.SurfaceRow) bool { return row.RowID == tool })
}

func TestGlanceTableStrip(t *testing.T) {
	today := tableFacts(t, "strip", "")[0]
	spent := sub{tool: "codex", windows: []rows.WindowInput{five(0, 2*hour), week(60, 4*day)}}
	out := sub{tool: "claude", windows: []rows.WindowInput{runsOut(week(20, 4*day), friday1530+7*time.Minute)}}
	glance := at(project(spent, out), now).Glance
	d := glance.Days[0]
	if d.At != nil {
		t.Errorf("the line of now has a time: %v", d.At)
	}
	table := glanceRow(t, "strip")
	table.holds(d.Label == today, "the line of now: %+v, want %+v", d.Label, today)
	// #4716: a used-up wait ends at an announced reset at most 24 hours ahead, and writes that time.
	blocked := sub{tool: "codex", windows: []rows.WindowInput{week(0, thursday1242)}}
	lane := func(change ...func(*Input)) wire.SurfaceLane {
		return *drawnRow(t, at(project(blocked, lasting("claude")), now, change...).Glance, "codex").Lane
	}
	written := tableFacts(t, "strip", "")[1]
	soon := lane(told(codexAnnouncement(20 * hour))).Bands[0]
	table.holds(!soon.Usable && soon.Until != nil && soon.Until.Equal(now.Add(20*hour)) && soon.Time != nil && *soon.Time == written,
		"announced within a day: %q, want the wait to end at %+v", bandTimes(lane(told(codexAnnouncement(20*hour)))), written)
	// Further ahead the wait is the regular one and the announcement only its mark. This holds today, whatever the mark says.
	later, plain := lane(told(codexAnnouncement(30*hour))), lane()
	if !slices.Equal(bandTimes(later), bandTimes(plain)) || len(later.Announced) != 1 || !later.Announced[0].Equal(now.Add(30*hour)) {
		t.Errorf("announced further than a day ahead: %q with marks %v, want %q with its mark", bandTimes(later), later.Announced, bandTimes(plain))
	}
	want := map[string][]string{
		"codex":  {"12:30 | 12:30 | 12:30 | 12:30", "-"},
		"claude": {"五 15:30 | 五 15:30 | Fri 15:30 | Fri 15:30", "六 10:30 | 六 10:30 | Sat 10:30 | Sat 10:30", "-"},
	}
	for _, lane := range *glance.Lanes {
		if got := bandTimes(lane.Lane); !slices.Equal(got, want[lane.RowID]) {
			t.Errorf("%s: %q, want %q", lane.RowID, got, want[lane.RowID])
		}
		if row := glance.Rows[tableRow(glance, lane.RowID)]; !slices.Equal(bandTimes(*row.Lane), want[lane.RowID]) {
			t.Errorf("%s: the row's lane %q", lane.RowID, bandTimes(*row.Lane))
		}
	}
	// A return past the strip is written on the open segment; a date stands for itself where no day tick names the day.
	far := at(project(sub{tool: "cursor", windows: []rows.WindowInput{month(0, 31*day)}}, sub{tool: "grok", windows: []rows.WindowInput{month(0, 12*day)}}), now).Glance
	if got := bandTimes((*far.Lanes)[0].Lane); !slices.Equal(got, []string{"1月15日 10:30 | 1月15日 | Jan 15 10:30 | Jan 15"}) {
		t.Errorf("past the range: %q", got)
	}
	if got := bandTimes((*far.Lanes)[1].Lane); !slices.Equal(got, []string{"12月27日 10:30 | 12月27日 | Dec 27 10:30 | Dec 27", "-"}) {
		t.Errorf("within thirty days: %q", got)
	}
	// An old reading keeps its bands and says no time.
	old := spent
	old.age = 45 * time.Minute
	for _, lane := range *at(project(old, out), now).Glance.Lanes {
		if lane.RowID == "codex" && !slices.Equal(bandTimes(lane.Lane), []string{"-", "-"}) {
			t.Errorf("old: %q", bandTimes(lane.Lane))
		}
	}
}

func tightAnnouncement() rows.ResetEvent {
	e := announcedReset("codex", 20*hour)
	e.Schedule.Precision = "window"
	e.Schedule.From = now.Add(12 * hour)
	e.Arrivals = []rows.ResetArrival{{SubscriptionRef: "0000000000000001", State: "not_arrived"}}
	return e
}

func TestGlanceTightAnnouncementUsesOnlyItsOwnReturn(t *testing.T) {
	codex := sub{tool: "codex", windows: []rows.WindowInput{runsOut(week(47, 6*day), 17*hour)}}
	claude := sub{tool: "claude", windows: []rows.WindowInput{week(0, 2*hour)}}
	glance := at(project(codex, claude), now, told(tightAnnouncement())).Glance
	want, note := runOutAnnounced(t, "Codex", "5", "Wed 06:30", "周三 06:30")
	if got := glance.Sentence; got != want || glance.Note != note {
		t.Fatalf("Codex conclusion with Claude returning in two hours: got %+v, want %+v", got, want)
	}
}

func TestGlanceTightAnnouncedReset(t *testing.T) {
	want := tableFacts(t, "tight-announced-reset", "", "{名称}", "Codex", "{name}", "Codex")[0]
	for _, hours := range []int{20, 17, 9, 0} {
		w := week(47, 6*day)
		if hours == 0 {
			w.Forecast = &rows.WindowForecast{Pace: "tight", Basis: "none"}
		} else {
			w = runsOut(w, time.Duration(hours)*hour)
		}
		p := project(sub{tool: "codex", windows: []rows.WindowInput{w}})
		glance := at(p, now, told(tightAnnouncement())).Glance
		if hours == 0 {
			if got := line(glance); got != want {
				t.Errorf("tight without a run-out: got %+v, want %+v", got, want)
			}
			continue
		}
		// #4668: a projected run-out keeps its warning and names both.
		days := map[int]string{20: "5", 17: "5", 9: "6"}[hours]
		sentence, note := runOutAnnounced(t, "Codex", days, "Wed 06:30", "周三 06:30")
		if glance.Sentence != sentence || glance.Note != note || glance.Subject.Mark != wire.SurfaceMarkWarning {
			t.Errorf("%d hours: got %+v / %+v, want %+v / %+v", hours, glance.Sentence, glance.Note, sentence, note)
		}
	}
	p := project(sub{tool: "codex", windows: []rows.WindowInput{runsOut(week(47, 6*day), 17*hour)}})
	e := tightAnnouncement()
	e.Schedule.From = now.Add(-22 * hour)
	sentence, note := runOutAnnounced(t, "Codex", "5", "Wed 06:30", "周三 06:30")
	if got := at(p, now, told(e)).Glance; got.Sentence != sentence || got.Note != note {
		t.Errorf("elapsed midpoint: %+v", line(got))
	}
	spent := project(sub{tool: "codex", windows: []rows.WindowInput{week(0, 6*day)}})
	covered := tableFacts(t, "used-up", "", "{名称}", "Codex", "{name}", "Codex")[3]
	if got := line(at(spent, now, told(e)).Glance); got != covered {
		t.Errorf("used up: %+v, want %+v", got, covered)
	}
	e.Arrivals[0].State = "arrived"
	if got := line(at(p, now, told(e)).Glance); got != line(at(p, now).Glance) {
		t.Errorf("already arrived: %+v", got)
	}
}

func TestGlanceIdentifiesTheSelectedAnnouncement(t *testing.T) {
	first := announcedReset("codex", friday2042)
	later := announcedReset("codex", friday2042+hour)
	later.ID = "later"
	tight := tightAnnouncement()
	other := tightAnnouncement()
	other.ID = "other"
	other.Schedule.Through = tight.Schedule.Through.Add(hour)
	for _, tc := range []struct {
		name   string
		plan   sub
		events []rows.ResetEvent
		want   string
	}{
		{"earliest", lasting("codex"), []rows.ResetEvent{later, first}, first.ID},
		{"deadline", sub{tool: "codex", windows: []rows.WindowInput{tightNoRunOut(week(47, 6*day))}}, []rows.ResetEvent{other, tight}, tight.ID},
		// #4668: a used-up line says the state of the quota, so it names no announcement that news would retire.
		{"used-up wait", sub{tool: "codex", windows: []rows.WindowInput{week(0, 6*day)}}, []rows.ResetEvent{other, tight}, ""},
		{"ordinary return", sub{tool: "codex", windows: []rows.WindowInput{week(0, 2*hour)}}, []rows.ResetEvent{later, first}, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			glance := at(project(tc.plan), now, told(tc.events...)).Glance
			if glance.Subject == nil {
				t.Fatal("missing conclusion subject")
			}
			data, err := json.Marshal(glance.Subject)
			if err != nil {
				t.Fatal(err)
			}
			var decoded struct {
				ResetEventID string `json:"resetEventId"`
			}
			if err := json.Unmarshal(data, &decoded); err != nil {
				t.Fatal(err)
			}
			if decoded.ResetEventID != tc.want {
				t.Fatalf("resetEventId = %q, want %q", decoded.ResetEventID, tc.want)
			}
		})
	}
}

func TestGlanceTableAnnouncedReset(t *testing.T) {
	// This scene ends at 20:42; the table's example ends at 16:00.
	want := tableFacts(t, "announced-reset", "", "16:00", "20:42")[0]
	want = text("Codex "+want.ZH, "Codex "+want.EN)
	p := project(lasting("codex"), lasting("claude"))
	event := announcedReset("codex", friday2042)
	glance := at(p, now, told(event)).Glance
	got := line(glance)
	row := glanceRow(t, "announced-reset")
	row.holds(glance.Note == (rows.Text{}), "basis: %+v", glance.Note)
	row.holds(got == want, "line: %+v / %+v, want %+v", got, glance.Note, want)

	places := func(s wire.Surface, tool string) []time.Time {
		return s.Rows[tableRow(s, tool)].Lane.Announced
	}
	if got := places(glance, "codex"); len(got) != 1 || !got[0].Equal(now.Add(friday2042)) {
		t.Errorf("the mark: %v", got)
	}
	for _, lane := range *glance.Lanes {
		if (len(lane.Lane.Announced) == 1) != (lane.RowID == "codex") {
			t.Errorf("strip mark of %s: %v", lane.RowID, lane.Lane.Announced)
		}
	}
	// A run-out ahead takes the line; the mark stays.
	ahead := at(project(sub{tool: "codex", windows: []rows.WindowInput{runsOut(week(20, 4*day), friday1530)}}), now, told(event)).Glance
	if !strings.Contains(ahead.Sentence.EN, "runs out") || len((*ahead.Lanes)[0].Lane.Announced) != 1 {
		t.Errorf("behind a run-out: %+v %v", ahead.Sentence, (*ahead.Lanes)[0].Lane.Announced)
	}
	// A date has no time of day.
	dated := event
	dated.Schedule = &rows.ResetSchedule{Precision: "date", From: now.Add(3 * day), Through: now.Add(3 * day)}
	if got := at(p, now, told(dated)).Glance.Sentence; got != text("Codex 官方公告 周五 重置", "Codex announced reset Fri") {
		t.Errorf("date: %+v", got)
	}
	// An old reading keeps its mark and announces nothing.
	stale := lasting("codex")
	stale.age = 45 * time.Minute
	kept := at(project(stale), now, told(event)).Glance
	if strings.Contains(kept.Sentence.EN, "announced") || len(places(kept, "codex")) != 1 {
		t.Errorf("old: %+v %v", kept.Sentence, places(kept, "codex"))
	}
	confirmed := rows.ResetEvent{ID: "done", RowID: "codex", Status: "confirmed", Confirms: event.ID, ExpiresAt: now.Add(day)}
	banked, otherPlan, past, far := event, event, announcedReset("codex", -hour), announcedReset("codex", 9*day)
	banked.Kind, otherPlan.PlanIDs = "reset_credit", []string{"another"}
	for name, events := range map[string][]rows.ResetEvent{"confirmed": {event, confirmed}, "a banked reset": {banked}, "another plan": {otherPlan}, "past": {past}, "past the range": {far}} {
		got := at(p, now, told(events...)).Glance
		if strings.Contains(got.Sentence.EN, "announced") || len(places(got, "codex")) != 0 {
			t.Errorf("%s: %+v %v", name, got.Sentence, places(got, "codex"))
		}
	}
}

func freshResetSurfaces(when time.Time, events ...rows.ResetEvent) wire.Surfaces {
	w := judged(week(71, 4*day))
	w.ResetsAt = ptr(when.Add(4 * day))
	return at(projectAt(when, sub{tool: "codex", windows: []rows.WindowInput{w}}), when, told(events...))
}

func TestConfirmedResetAfterWake(t *testing.T) {
	wake := time.Date(2026, 12, 29, 3, 46, 0, 0, time.UTC) // 11:46 in the surface zone
	confirmed := wake.Add(-156 * time.Minute)
	restart := confirmed.Add(-2 * time.Minute)
	const ref = "0000000000000001"
	event := rows.ResetEvent{ID: "reset", RowID: "codex", Status: "confirmed", Kind: "direct_reset",
		PublishedAt: confirmed.Add(-time.Hour), ExpiresAt: wake.Add(day)}
	for _, tc := range []struct {
		name    string
		at      *time.Time
		basis   string
		arrival string
		want    string
	}{
		{"feed", &confirmed, "published", "", "extra reset 09:10 (confirmed)"},
		{"own week", &confirmed, "published", ref, "extra reset 09:08 (confirmed)"},
		{"other week", &confirmed, "published", "other", "extra reset 09:10 (confirmed)"},
		{"fresh process", &wake, "firstSeen", "", "extra reset (confirmed)"},
		{"status changed", &wake, "observed", "", "extra reset (confirmed)"},
		{"no time", nil, "", "", "extra reset (confirmed)"},
		{"arrival alone", nil, "", ref, "extra reset 09:08 (confirmed)"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := event
			e.ConfirmedAt, e.ConfirmedAtBasis = tc.at, tc.basis
			if tc.arrival != "" {
				e.Arrivals = []rows.ResetArrival{{SubscriptionRef: tc.arrival, State: "arrived", ArrivedAt: &restart}}
			}
			got := freshResetSurfaces(wake, e)
			if card := got.Widget.Rows[0].Card.ResetEvent.EN; card != tc.want {
				t.Errorf("card %q, want %q", card, tc.want)
			}
			if glance := got.Glance.Sentence.EN; glance != "Codex "+tc.want {
				t.Errorf("Glance %q, want Codex %s", glance, tc.want)
			}
		})
	}
}

func TestGlanceConfirmedResetPreviousDay(t *testing.T) {
	wake := time.Date(2026, 12, 29, 2, 30, 0, 0, time.UTC)
	confirmed := wake.Add(-13 * time.Hour)
	event := rows.ResetEvent{ID: "reset", RowID: "codex", Status: "confirmed", Kind: "direct_reset",
		PublishedAt: confirmed.Add(-time.Hour), ConfirmedAt: &confirmed, ConfirmedAtBasis: "published",
		ExpiresAt: confirmed.Add(day)}
	if got := freshResetSurfaces(wake, event).Glance.Sentence.ZH; got != "Codex 周一 21:30 额外重置（已确认）" {
		t.Errorf("Glance %q, want the full weekday for yesterday's confirmation", got)
	}
}

func TestDateResetSurfaces(t *testing.T) {
	zone, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	local := func(date, h, min int) time.Time {
		return time.Date(2026, time.December, date, h, min, 0, 0, zone)
	}
	from, through := local(29, 16, 0), local(30, 16, 0)
	morning := local(29, 9, 50)
	event := announcedReset("codex", 0)
	event.PublishedAt = morning.Add(-hour)
	event.ExpiresAt = through.Add(2 * day)
	event.Schedule = &rows.ResetSchedule{Precision: "date", From: from, Through: through}
	prior := rows.ResetEvent{ID: "prior", RowID: "codex", Status: "confirmed", Kind: "direct_reset",
		ConfirmedAt: ptr(local(29, 8, 0)), ExpiresAt: local(30, 8, 0)}
	confirmed := prior
	confirmed.ID, confirmed.Confirms = "done", event.ID
	confirmed.ConfirmedAt, confirmed.ExpiresAt = ptr(local(30, 1, 0)), local(31, 1, 0)
	for _, tc := range []struct {
		name   string
		when   time.Time
		events []rows.ResetEvent
		mark   time.Time
		card   string
	}{
		{"before the window", morning, []rows.ResetEvent{prior, event}, local(30, 0, 0), "announced reset Wed (unconfirmed)"},
		{"announcement alone", morning, []rows.ResetEvent{event}, local(30, 0, 0), "announced reset Wed (unconfirmed)"},
		// #4288: on the day itself its weekday would read as next week, so it is named today.
		{"after midnight", local(30, 0, 1), []rows.ResetEvent{prior, event}, local(30, 0, 0), "announced reset today (unconfirmed)"},
		{"last minute", local(30, 15, 59), []rows.ResetEvent{event}, local(30, 0, 0), "announced reset today (unconfirmed)"},
		{"window ended", through, []rows.ResetEvent{event}, time.Time{}, ""},
		{"confirmed", local(30, 2, 0), []rows.ResetEvent{event, confirmed}, time.Time{}, "extra reset 01:00 (confirmed)"},
		{"confirmation alone", morning, []rows.ResetEvent{prior}, time.Time{}, "extra reset 08:00 (confirmed)"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := freshResetSurfaces(tc.when, tc.events...)
			if tc.when.Equal(through.Add(-time.Minute)) && (got.NextChangeAt == nil || !got.NextChangeAt.Equal(through)) {
				t.Errorf("next change: %v, want window end %v", got.NextChangeAt, through)
			}
			card := got.Widget.Rows[0].Card.ResetEvent
			if card.EN != tc.card {
				t.Errorf("hover card: %q, want %q", card.EN, tc.card)
			}
			today, sentence := strings.Contains(tc.card, " today "), got.Glance.Sentence.EN
			if today && (card.ZH != "官宣 今天 重置（待确认）" || got.Glance.Sentence.ZH != "Codex 官方公告 今天 重置") {
				t.Errorf("Chinese: %q and %q", card.ZH, got.Glance.Sentence.ZH)
			}
			marks := (*got.Glance.Lanes)[0].Lane.Announced
			if tc.mark.IsZero() {
				if strings.Contains(sentence, "announced") || len(marks) != 0 {
					t.Errorf("unexpected announcement: %q, strip %v", sentence, marks)
				}
			} else if want := "Codex announced reset " + map[bool]string{true: "today", false: "Wed"}[today]; sentence != want ||
				len(marks) != 1 || !marks[0].Equal(tc.mark) {
				t.Errorf("Glance: %q, strip: %v, want %q and %v", sentence, marks, want, tc.mark)
			}
		})
	}
}

func TestHoverPrefersPendingReset(t *testing.T) {
	prior := rows.ResetEvent{ID: "prior", RowID: "codex", Status: "confirmed", Kind: "direct_reset",
		ConfirmedAt: in(-hour), ExpiresAt: now.Add(day)}
	next := announcedReset("codex", friday2042)
	got := freshResetSurfaces(now, prior, next)
	if card := got.Widget.Rows[0].Card.ResetEvent.EN; card != "announced reset Fri 20:42 (unconfirmed)" {
		t.Errorf("hover card: %q", card)
	}
}

func TestLocalDateResetSurfaces(t *testing.T) {
	// The fixture clock is Tuesday 10:30 in Shanghai.
	midnight := now.Add(-10*hour - 30*time.Minute)
	for _, tc := range []struct {
		name                      string
		from, through, when, mark time.Time
		day                       string
	}{
		{"one local day", midnight, midnight.Add(day), now, midnight, "today"},
		{"local day ended", midnight, midnight.Add(day), midnight.Add(day), time.Time{}, ""},
		{"legacy marker", midnight, midnight, now, midnight, "today"},
		{"legacy day ended", midnight, midnight, midnight.Add(day), time.Time{}, ""},
		{"midpoint yesterday", midnight, midnight.Add(30 * hour), midnight.Add(25 * hour), midnight.Add(day), "today"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			event := announcedReset("codex", 2*day)
			event.Schedule = &rows.ResetSchedule{Precision: "date", From: tc.from, Through: tc.through}
			got := freshResetSurfaces(tc.when, event)
			card := got.Widget.Rows[0].Card.ResetEvent.EN
			sentence := got.Glance.Sentence.EN
			marks := (*got.Glance.Lanes)[0].Lane.Announced
			if tc.day == "" {
				if card != "" || strings.Contains(sentence, "announced") || len(marks) != 0 {
					t.Errorf("expired: %q, %q, %v", card, sentence, marks)
				}
				return
			}
			if card != "announced reset "+tc.day+" (unconfirmed)" || sentence != "Codex announced reset "+tc.day ||
				len(marks) != 1 || !marks[0].Equal(tc.mark) {
				t.Errorf("want %s: %q, %q, %v", tc.day, card, sentence, marks)
			}
		})
	}
}

func TestGlanceTablePrepaidBalanceHasNoLane(t *testing.T) {
	row := tableFacts(t, "prepaid-balance", "")[0]
	glance := at(project(wallet, codexOK, sub{tool: "zai", windows: []rows.WindowInput{mcp(5, 9*day)}}), now).Glance
	for _, tool := range []string{"deepseek", "zai"} {
		if got := glance.Rows[tableRow(glance, tool)].Lane; got != nil {
			t.Errorf("%s has a lane: %+v", tool, got)
		}
	}
	if got := laneNames(t, glance); !slices.Equal(got, []string{"Codex"}) {
		t.Errorf("strip: %v", got)
	}
	got := glance.Rows[tableRow(glance, "deepseek")].Detail
	glanceRowElsewhere(t, "prepaid-balance").holds(got.EN == strings.Fields(row.EN)[1], "the row stays: %+v", got)
}
