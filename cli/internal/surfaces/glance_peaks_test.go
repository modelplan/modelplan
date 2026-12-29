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

var shanghai = time.FixedZone("", 8*3600)

func withPeaks(peaks []wire.CockpitPeak) func(*Input) {
	return func(in *Input) { in.Peaks = peaks }
}

func peakSpans(lane wire.SurfaceLane) []string {
	out := []string{}
	for _, p := range lane.Peaks {
		until := "-"
		if p.Until != nil {
			until = p.Until.In(shanghai).Format("2 15:04")
		}
		out = append(out, p.From.In(shanghai).Format("2 15:04")+" > "+until)
	}
	return out
}

// Peak hours are hatched where the subscription can be used; an old reading does not say when, so its lane keeps them all.
func TestPeaksStandOnTheUsablePartOfTheirLane(t *testing.T) {
	out := runsOut(week(20, 4*day), 53*hour) // Thursday 15:30, back on Saturday 10:30
	s := sub{tool: "codex", windows: []rows.WindowInput{out}}
	peaks := withPeaks(weekdayPeaks("codex", "confirmed"))
	lane := (*at(project(s, lasting("claude")), now, peaks).Glance.Lanes)
	i := slices.IndexFunc(lane, func(l wire.SurfaceStripLane) bool { return l.Name.EN == "Codex" })
	if got, want := peakSpans(lane[i].Lane), []string{"15 10:00 > 15 18:00", "16 10:00 > 16 18:00", "17 10:00 > 17 15:30", "21 10:00 > 21 18:00", "22 10:00 > 22 18:00"}; !slices.Equal(got, want) {
		t.Errorf("cut at the run-out: %q, want %q", got, want)
	}
	if other := lane[1-i].Lane.Peaks; len(other) != 0 {
		t.Errorf("the lane of the other subscription: %+v", other)
	}
	s.age = read0920
	lane = (*at(project(s, lasting("claude")), now, peaks).Glance.Lanes)
	i = slices.IndexFunc(lane, func(l wire.SurfaceStripLane) bool { return l.Name.EN == "Codex" })
	if i < 0 || len(lane[i].Lane.Peaks) != 6 {
		t.Errorf("an old lane: %+v", lane)
	}
	monthly := sub{tool: "cursor", windows: []rows.WindowInput{month(60, 20*day)}}
	glance := at(project(monthly), now, withPeaks(weekdayPeaks("cursor", "confirmed"))).Glance
	if glance.PeakLegend != nil || slices.ContainsFunc(*glance.Lanes, func(l wire.SurfaceStripLane) bool { return len(l.Lane.Peaks) > 0 }) {
		t.Errorf("thirty days are too narrow for hours: %+v", glance.PeakLegend)
	}
}

func TestThePeakLegendIsOneTrueLine(t *testing.T) {
	weekdays := weekdayPeaks("codex", "confirmed")
	var split []wire.CockpitPeak
	for _, p := range weekdays {
		morning, afternoon := p, p
		morning.StartsAt = p.StartsAt.Add(-hour)
		morning.EndsAt = ptr(p.StartsAt.Add(2 * hour))
		afternoon.StartsAt = p.StartsAt.Add(4 * hour)
		split = append(split, morning, afternoon)
	}
	between := now.Add(150 * time.Minute) // 13:00 in Shanghai
	got := at(project(lasting("codex")), between, withPeaks(split)).Glance.PeakLegend
	want := text("斜线 = 高峰 工作日 09–12、14–18", "Hatching = peak, weekdays 09–12, 14–18")
	if got == nil || *got != want {
		t.Errorf("between weekday peaks: %+v, want %+v", got, want)
	}
	alternating := slices.Clone(weekdays)
	for i := 1; i < len(alternating); i += 2 {
		alternating[i].StartsAt = alternating[i].StartsAt.Add(2 * hour)
		alternating[i].EndsAt = ptr(alternating[i].EndsAt.Add(2 * hour))
	}
	some := slices.Clone(weekdays)
	some[2].Status = "tentative"
	halfPast := slices.Clone(weekdays)
	for i := range halfPast {
		halfPast[i].StartsAt = halfPast[i].StartsAt.Add(30 * time.Minute)
	}
	daily := weekdayPeaks("codex", "confirmed")
	saturday := time.Date(2026, 12, 19, 2, 0, 0, 0, time.UTC)
	daily = append(daily, wire.CockpitPeak{RowID: "codex", StartsAt: saturday, EndsAt: ptr(saturday.Add(8 * hour)), Status: "confirmed"})
	many := []wire.CockpitPeak{}
	for i := range 3 {
		start := now.Add(time.Duration(i+1) * 5 * hour)
		many = append(many, wire.CockpitPeak{RowID: "codex", StartsAt: start, EndsAt: ptr(start.Add(hour)), Status: "confirmed"})
	}
	open := []wire.CockpitPeak{{RowID: "codex", StartsAt: now.Add(29 * hour), Status: "confirmed"}}
	for name, c := range map[string]struct {
		peaks []wire.CockpitPeak
		want  rows.Text
	}{
		"alternating":    {alternating, text("斜线 = 高峰 各段时间不同", "Hatching = peak, hours differ")},
		"weekdays":       {weekdays, text("斜线 = 高峰 工作日 10–18", "Hatching = peak, weekdays 10–18")},
		"also Saturday":  {daily, text("斜线 = 高峰 10–18", "Hatching = peak, 10–18")},
		"half hours":     {halfPast, text("斜线 = 高峰 工作日 10:30–18:00", "Hatching = peak, weekdays 10:30–18:00")},
		"some tentative": {some, text("斜线 = 高峰 工作日 10–18（部分暂定）", "Hatching = peak, weekdays 10–18 (some tentative)")},
		"different":      {many, text("斜线 = 高峰 各段时间不同", "Hatching = peak, hours differ")},
		"no end":         {open, text("斜线 = 高峰 三 15:30 起", "Hatching = peak, from Wed 15:30")},
	} {
		got := at(project(lasting("codex")), now, withPeaks(c.peaks)).Glance.PeakLegend
		if got == nil || *got != c.want {
			t.Errorf("%s: %+v, want %+v", name, got, c.want)
		}
	}
	// The strip reaches seven days, so in the evening it draws the peaks of this weekday next week.
	evening := time.Date(2026, 12, 15, 11, 0, 0, 0, time.UTC) // Tuesday 19:00 in Shanghai
	sixDays := []wire.CockpitPeak{}
	for i := range 14 {
		if start := weekdays[0].StartsAt.AddDate(0, 0, i); start.Weekday() != time.Sunday {
			sixDays = append(sixDays, wire.CockpitPeak{RowID: "codex", StartsAt: start, EndsAt: ptr(start.Add(8 * hour)), Status: "confirmed"})
		}
	}
	nextTuesday := len(weekdays) - 1
	later := slices.Clone(weekdays)
	later[nextTuesday].StartsAt = later[nextTuesday].StartsAt.Add(4 * hour)
	noAfternoon := slices.Delete(slices.Clone(split), len(split)-1, len(split))
	// Its week is still running on Saturday, so the lane has a usable part to hatch.
	stillRunning := sub{tool: "codex", windows: []rows.WindowInput{judged(week(71, 6*day))}}
	for name, c := range map[string]struct {
		peaks []wire.CockpitPeak
		at    time.Time
		want  rows.Text
	}{
		"also next Saturday":             {sixDays, evening.AddDate(0, 0, 4), text("斜线 = 高峰 10–18", "Hatching = peak, 10–18")},
		"next Tuesday later":             {later, evening, text("斜线 = 高峰 各段时间不同", "Hatching = peak, hours differ")},
		"next Tuesday has one peak less": {noAfternoon, evening, text("斜线 = 高峰 各段时间不同", "Hatching = peak, hours differ")},
		"next Tuesday not drawn":         {weekdays[:nextTuesday], evening, text("斜线 = 高峰 工作日 10–18", "Hatching = peak, weekdays 10–18")},
	} {
		got := at(project(stillRunning), c.at, withPeaks(c.peaks)).Glance.PeakLegend
		if got == nil || *got != c.want {
			t.Errorf("%s: %+v, want %+v", name, got, c.want)
		}
	}
	if got := at(project(lasting("codex")), now).Glance.PeakLegend; got != nil {
		t.Errorf("a plan without published peak hours: %+v", got)
	}
	// With several subscriptions the missing rules are in the tooltip of the row alone.
	several := at(project(lasting("zai"), lasting("claude")), now).Glance
	if several.PeakLegend != nil || !strings.HasSuffix(drawnRow(t, several, "zai").Tooltip.EN, " · Peak rules unavailable") {
		t.Errorf("several: %+v, %+v", several.PeakLegend, drawnRow(t, several, "zai").Tooltip)
	}
	if tip := drawnRow(t, several, "claude").Tooltip; strings.Contains(tip.EN, "Peak") {
		t.Errorf("no peak hours are published for it: %+v", tip)
	}
}

// Every row of a scene has a tooltip, in both languages, and the last good read has its date on another day.
func TestEveryGlanceRowHasATooltip(t *testing.T) {
	for name, s := range goldenScenes(t) {
		for _, row := range s.Surfaces.Glance.Rows {
			silent := row.Kind == wire.SurfaceRowAdd || row.Kind == wire.SurfaceRowSubscriptions || row.Kind == wire.SurfaceRowReading
			if row.RowID != "" && !silent && (row.Tooltip == nil || row.Tooltip.EN == "" || row.Tooltip.ZH == "") {
				t.Errorf("%s: %s has no tooltip", name, row.Name.EN)
			}
		}
	}
	failed := func(age time.Duration) rows.Text {
		s := lasting("codex")
		s.failed, s.age = string(rows.CodeNetwork), age
		return *drawnRow(t, at(project(s, lasting("claude")), now).Glance, "codex").Tooltip
	}
	if got, want := failed(read0920), text("连不上服务 · 上次成功 09:20", "Can't reach the service · last ok 09:20"); got != want {
		t.Errorf("today: %+v, want %+v", got, want)
	}
	// From five rows the mark and time sit beside the name, with the cause in the tooltip.
	expired := lasting("codex")
	expired.failed, expired.age = string(rows.CodeLoginExpired), read0920
	row := drawnRow(t, at(project(sixWith(expired)...), now).Glance, "codex")
	if row.Mark != wire.SurfaceMarkQuestion || row.Plan != tableFacts(t, "kept-dense-old", "")[0] {
		t.Errorf("a dense row needs the question mark and read time: %s %+v", row.Mark, row.Plan)
	}
	if want := text("登录过期 · 上次成功 09:20", "Sign-in expired · last ok 09:20"); row.Short == nil || row.Tooltip == nil || *row.Tooltip != want {
		t.Errorf("a dense row with its kept numbers: %+v, want the tooltip %+v", row, want)
	}
	if got, want := failed(11*hour), text("连不上服务 · 上次成功 12/14 23:30", "Can't reach the service · last ok 12/14 23:30"); got != want {
		t.Errorf("another day: %+v, want %+v", got, want)
	}
}

// #3320: behind a dense name there is no room for another day's clock time, so the tag says the date alone. The tooltip
// keeps the full time.
func TestADenseRowWritesAnEarlierDayAsItsDate(t *testing.T) {
	s := sceneNamed(t, "dense_earlier_day")
	if n := len(s.Surfaces.Glance.Rows); n != 7 {
		t.Fatalf("%d rows, want 7", n)
	}
	for tool, want := range map[string][2]rows.Text{
		"claude": {text("旧 12/14", "old 12/14"), text("登录过期 · 上次成功 12/14 23:30", "Sign-in expired · last ok 12/14 23:30")},
		"cursor": {text("旧 12/5", "old 12/5"), text("登录过期 · 上次成功 12/5 10:30", "Sign-in expired · last ok 12/5 10:30")},
	} {
		row := drawnRow(t, s.Surfaces.Glance, tool)
		if row.Mark != wire.SurfaceMarkQuestion || row.Short == nil && row.Long == nil {
			t.Errorf("%s: no kept numbers behind a question mark: %+v", tool, row)
		}
		if row.Plan != want[0] || row.Tooltip == nil || *row.Tooltip != want[1] {
			t.Errorf("%s: tag %+v, tooltip %+v, want %+v", tool, row.Plan, row.Tooltip, want)
		}
	}
	// A reading that is only old, with nothing for the user to do, is written the same way.
	old := lasting("codex")
	old.age = 11 * hour
	row := drawnRow(t, at(project(sixWith(old)...), now).Glance, "codex")
	if row.Mark != wire.SurfaceMarkNone || row.Plan != text("旧 12/14", "old 12/14") {
		t.Errorf("old, nothing to do: %s %+v", row.Mark, row.Plan)
	}
	if want := text("Codex · 上次成功 12/14 23:30", "Codex · last ok 12/14 23:30"); row.Tooltip == nil || *row.Tooltip != want {
		t.Errorf("old, nothing to do: tooltip %+v, want %+v", row.Tooltip, want)
	}
}

// #3320: the kept row of the longest cause, as the engine delivers it.
func TestAKeptRowCarriesTheKeychainCause(t *testing.T) {
	row := drawnRow(t, sceneNamed(t, "kept_keychain").Surfaces.Glance, "codex")
	if row.Mark != wire.SurfaceMarkQuestion || row.Plan != text("需要钥匙串访问权限", "Keychain access needed") || row.Short == nil || row.Long == nil {
		t.Errorf("kept numbers behind the Keychain cause: %+v", row)
	}
}

// #3320: under a long cause the native face drops the text of a 5-hour cell only where it is a bare countdown, which it
// knows by "in …" with "…后". What else the cell of a kept row can say there has another form.
func TestOnlyABareCountdownReadsAsOne(t *testing.T) {
	for name, want := range map[string]struct {
		detail, brief rows.Text
		bare          bool
	}{
		"kept_keychain":            {text("3时后", "in 3h"), text("3时", "3h"), true},
		"kept_keychain_used_up":    {text("2时后恢复", "back in 2h"), text("2时", "2h"), false},
		"kept_keychain_overage":    {text("超额 · 2时后", "Overage · 2h"), text("超额 2时", "Overage 2h"), false},
		"kept_keychain_day_window": {text("24时 · 5时后", "24h · in 5h"), text("24时 5时", "24h 5h"), false},
	} {
		row := drawnRow(t, sceneNamed(t, name).Surfaces.Glance, "codex")
		if row.Mark != wire.SurfaceMarkQuestion || row.Plan != text("需要钥匙串访问权限", "Keychain access needed") || row.Short == nil {
			t.Errorf("%s: no kept row behind the Keychain cause: %+v", name, row)
			continue
		}
		got := row.Short
		if got.Detail != want.detail || got.DetailShort != want.brief {
			t.Errorf("%s: the 5-hour cell says %+v / %+v, want %+v / %+v", name, got.Detail, got.DetailShort, want.detail, want.brief)
		}
		if bare := strings.HasPrefix(got.Detail.EN, "in ") && strings.HasSuffix(got.Detail.ZH, "后"); bare != want.bare {
			t.Errorf("%s: %+v reads as a bare countdown: %t", name, got.Detail, bare)
		}
	}
}

// Any failure without words in the table is short in the row and whole in the tooltip; one it names says the same in both.
func TestAFailureSaysTheWordsOfTheTable(t *testing.T) {
	causes := tableFacts(t, "failed-cause-texts", "")[0]
	for code, want := range map[rows.Code][2]rows.Text{
		rows.CodeLoginExpired: {choice(causes, 0), choice(causes, 0)}, rows.CodeHTTP403: {choice(causes, 1), choice(causes, 1)},
		rows.CodeKeychainDenied: {choice(causes, 2), choice(causes, 2)}, rows.CodeParseError: {text("读不到", "Can't read"), rows.Describe(rows.CodeParseError).Text},
	} {
		m := member{account: rows.Account{LastFailure: &rows.Failure{Code: code, At: now}}}
		if got := [2]rows.Text{briefCause(m), cause(m)}; got != want {
			t.Errorf("%s: %+v, want %+v", code, got, want)
		}
	}
}

// failed-no-valid-reading-must-act: "Row opens the Deck on that subscription". The row carries the reference under which
// the Deck lists the same account, and says that it opens.
func TestARowTheUserMustActOnOpensItsSubscription(t *testing.T) {
	s := sceneNamed(t, "causes")
	if len(s.Surfaces.Glance.Rows) != 4 {
		t.Fatalf("rows: %+v", s.Surfaces.Glance.Rows)
	}
	for _, row := range s.Surfaces.Glance.Rows {
		listed := slices.ContainsFunc(s.Projection.Rows, func(r rows.Row) bool {
			return r.ID == row.RowID && slices.Contains(r.Surfaces, rows.SurfaceDock) && slices.ContainsFunc(r.Accounts, func(a rows.Account) bool {
				return a.SubscriptionRef != nil && *a.SubscriptionRef == row.MemberID
			})
		})
		if !listed || !strings.HasSuffix(row.Spoken.EN, opensDeck.EN) || !strings.HasSuffix(row.Spoken.ZH, opensDeck.ZH) {
			t.Errorf("%s: member %q, on the Deck %t, spoken %+v", row.Name.EN, row.MemberID, listed, row.Spoken)
		}
	}
}

// A sentence about one subscription carries it. Name and rest end the sentence; only a run-out says its pace before them.
func TestTheConclusionCarriesItsSubscription(t *testing.T) {
	about := 0
	for name, s := range goldenScenes(t) {
		g := s.Surfaces.Glance
		if g.NoteDrops != (g.Note == paceBasis) {
			t.Errorf("%s: only the basis of a forecast may go: %+v, %v", name, g.Note, g.NoteDrops)
		}
		if g.Subject == nil {
			continue
		}
		about++
		lead := rows.Text{}
		if g.Subject.Mark == wire.SurfaceMarkWarning {
			lead = paceLead
		}
		if plus(lead, g.Subject.Name, g.Subject.Rest) != g.Sentence || (g.Subject.Mark == wire.SurfaceMarkWarning) != strings.Contains(g.Sentence.EN, " runs out ") {
			t.Errorf("%s: %+v / %+v", name, g.Subject, g.Sentence)
		}
		if !slices.ContainsFunc(slices.Concat(g.Rows, g.RestRows), func(r wire.SurfaceRow) bool { return r.MemberID == g.Subject.MemberID }) {
			t.Errorf("%s: no row of %q", name, g.Subject.MemberID)
		}
	}
	if about < 6 {
		t.Errorf("only %d scenes are about one", about)
	}
}
