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

// runOutAnnounced is the sentence and the grey line of run-out-announced-reset. The arrow of the row is drawn by the face.
func runOutAnnounced(t *testing.T, name, days, by, byZH string) (sentence, note rows.Text) {
	t.Helper()
	facts := tableFacts(t, "run-out-announced-reset", "", "{名称}", name, "{name}", name, " ›", "",
		"约 2 天", "约 "+days+" 天", "~2d", "~"+days+"d", "周五 16:00", byZH, "Fri 16:00", by)
	return facts[0], facts[1]
}

// The week runs out Friday 15:30, two days before it resets on Sunday.
var earlyWeek = runsOut(week(20, friday1530+2*day), friday1530)

var friday1600 = friday1530 + 30*time.Minute

// toldOf is an announcement that this account's reading can answer: Codex by its arrival check, the others by their own
// reading.
func toldOf(tool string, after time.Duration) rows.ResetEvent {
	e := announcedReset(tool, after)
	if tool == "codex" {
		e.Arrivals = []rows.ResetArrival{{SubscriptionRef: "0000000000000001", State: "not_arrived"}}
	}
	return e
}

var announcedFriday = time.Date(2026, 12, 18, 0, 0, 0, 0, time.FixedZone("local", 8*3600)).UTC()

var runOutBeside = []sub{{tool: "codex", windows: []rows.WindowInput{earlyWeek}}, lasting("claude")}

// announcedRange names a range of hours, announcedDate a day without a clock time, announcedPassed a time gone by.
func announcedRange(tool string, from, through time.Duration) rows.ResetEvent {
	e := toldOf(tool, through)
	e.Schedule = &rows.ResetSchedule{Precision: "window", From: now.Add(from), Through: now.Add(through)}
	return e
}

func announcedDate(tool string, day time.Time) rows.ResetEvent {
	e := toldOf(tool, friday1600)
	e.Schedule = &rows.ResetSchedule{Precision: "date", From: day, Through: day}
	return e
}

func announcedPassed(tool string) rows.ResetEvent {
	e := toldOf(tool, -hour)
	e.PublishedAt = now.Add(-2 * hour)
	return e
}

// tightNoRunOut is a tight window that no forecast runs out.
func tightNoRunOut(w rows.WindowInput) rows.WindowInput {
	w.Forecast = &rows.WindowForecast{Pace: "tight", Basis: "none"}
	return w
}

func TestGlanceRunOutNamesTheAnnouncedReset(t *testing.T) {
	for _, tool := range []string{"codex", "claude", "grok", "antigravity"} {
		p := project(sub{tool: tool, windows: []rows.WindowInput{earlyWeek}})
		name := at(p, now).Glance.Subject.Name.EN
		exact := toldOf(tool, friday1600)
		window := announcedRange(tool, friday1600-day, friday1600)
		dated := announcedDate(tool, announcedFriday)
		for _, c := range []struct {
			kind     string
			event    rows.ResetEvent
			by, byZH string
		}{
			{"exact time", exact, "Fri 16:00", "周五 16:00"},
			{"window", window, "Fri 16:00", "周五 16:00"},
			{"date only", dated, "Fri", "周五"},
		} {
			sentence, note := runOutAnnounced(t, name, "2", c.by, c.byZH)
			glance := at(p, now, told(c.event)).Glance
			if glance.Sentence != sentence || glance.Note != note {
				t.Errorf("%s, %s: %+v / %+v, want %+v / %+v", tool, c.kind, glance.Sentence, glance.Note, sentence, note)
			}
			if glance.Subject.Mark != wire.SurfaceMarkWarning || glance.NoteDrops || glance.Subject.ResetEventID != nil {
				t.Errorf("%s, %s: the warning stays and the line stays whole: %+v", tool, c.kind, glance.Subject)
			}
		}
	}
}

func TestGlanceRunOutWithoutAnEffectiveAnnouncement(t *testing.T) {
	p := project(sub{tool: "claude", plan: "pro", windows: []rows.WindowInput{earlyWeek}})
	plain := line(at(p, now).Glance)
	undated, otherPlan, arrived, unread := toldOf("claude", friday1600), toldOf("claude", friday1600), toldOf("claude", friday1600), toldOf("claude", friday1600)
	undated.Schedule = nil
	otherPlan.PlanIDs = []string{"max"}
	arrived.Arrivals = []rows.ResetArrival{{SubscriptionRef: "0000000000000001", State: "arrived"}}
	unread.PublishedAt = now.Add(-30 * time.Second)
	passed := announcedPassed("claude")
	confirmed := rows.ResetEvent{ID: "done", RowID: "claude", Status: "confirmed", Confirms: "announced-claude", ExpiresAt: now.Add(day)}
	for name, events := range map[string][]rows.ResetEvent{
		"no time": {undated}, "another plan": {otherPlan}, "arrived": {arrived}, "the reading is older than the announcement": {unread},
		"passed": {passed}, "after the regular reset": {toldOf("claude", friday1530+3*day)}, "confirmed": {toldOf("claude", friday1600), confirmed},
	} {
		if got := at(p, now, told(events...)).Glance.Sentence.EN; strings.Contains(got, "early") {
			t.Errorf("%s: %s", name, got)
		}
	}
	if got := line(at(p, now, told(passed)).Glance); got != plain {
		t.Errorf("passed: %+v, want the regular line %+v", got, plain)
	}
	codex := project(sub{tool: "codex", windows: []rows.WindowInput{earlyWeek}})
	if got := line(at(codex, now, told(announcedReset("codex", friday1600))).Glance); got != line(at(codex, now).Glance) {
		t.Errorf("Codex whose history cannot tell: %+v", got)
	}
}

// bandEnds are the ends of a lane's bands and the words on them; a band without an end is left out.
func bandEnds(lane wire.SurfaceLane) (ends []time.Time, said []string) {
	for _, band := range lane.Bands {
		if band.Until == nil {
			continue
		}
		ends = append(ends, *band.Until)
		if band.Time != nil {
			said = append(said, band.Time.EN)
		}
	}
	return ends, said
}

func TestStripEndsAtTheEffectiveReset(t *testing.T) {
	runsOutAt, regular := now.Add(friday1530), now.Add(friday1530+2*day)
	spent := week(0, friday1530+2*day)
	dated := announcedDate("claude", announcedFriday)
	for _, c := range []struct {
		name   string
		window rows.WindowInput
		events []rows.ResetEvent
		ends   []time.Time
		said   string // the word where the subscription is back
		// by is the announced time a used-up quota's sentence gives beside its regular return, as it must to end there.
		by string
	}{
		{"run-out, no announcement", earlyWeek, nil, []time.Time{runsOutAt, regular}, "Sun 15:30", ""},
		{"run-out before the announced reset", earlyWeek, []rows.ResetEvent{toldOf("claude", friday1600)}, []time.Time{runsOutAt, now.Add(friday1600)}, "Fri 16:00", ""},
		{"run-out after the announced reset stays", earlyWeek, []rows.ResetEvent{toldOf("claude", friday1600-day)}, []time.Time{runsOutAt, regular}, "Sun 15:30", ""},
		{"run-out, announced date", earlyWeek, []rows.ResetEvent{dated}, []time.Time{runsOutAt, announcedFriday.Add(day)}, "Fri", ""},
		{"used up, no announcement", spent, nil, []time.Time{regular}, "Sun 15:30", ""},
		{"used up, announced reset", spent, []rows.ResetEvent{toldOf("claude", friday1600)}, []time.Time{now.Add(friday1600)}, "Fri 16:00", "Fri 16:00"},
		{"used up, announced date", spent, []rows.ResetEvent{dated}, []time.Time{announcedFriday.Add(day)}, "Fri", "Fri"},
	} {
		claude := sub{tool: "claude", windows: []rows.WindowInput{c.window}}
		// One subscription draws a lane for each window; two draw a lane for each subscription.
		for form, p := range map[string]rows.Projection{"its window": project(claude), "the subscription": project(claude, lasting("codex"))} {
			glance := at(p, now, told(c.events...)).Glance
			ends, said := claudeEnds(glance)
			if !slices.EqualFunc(ends, c.ends, time.Time.Equal) || len(said) == 0 || said[len(said)-1] != c.said {
				t.Errorf("%s, lane of %s: %v %v, want %v ending %q", c.name, form, ends, said, c.ends, c.said)
			}
			if c.by == "" {
				continue
			}
			want := "Claude Code back Sun 15:30, announced reset by " + c.by
			if glance.Sentence.EN != want || glance.Note.EN != "(if it covers your account)" {
				t.Errorf("%s, sentence over the lane of %s: %q %q, want %q with its condition", c.name, form, glance.Sentence.EN, glance.Note.EN, want)
			}
		}
	}
}

func claudeEnds(glance wire.Surface) ([]time.Time, []string) {
	lanes := *glance.Lanes
	return bandEnds(lanes[slices.IndexFunc(lanes, func(l wire.SurfaceStripLane) bool { return l.RowID == "claude" })].Lane)
}

// A used-up wait ends at an announced time only under a sentence that names that time with its condition (#4668).
func TestUsedUpReturnAndStripNameTheSameTimes(t *testing.T) {
	week6 := sub{tool: "claude", windows: []rows.WindowInput{week(0, 6*day)}}
	kept := week6
	kept.age = 30 * time.Minute
	noReturn := month(0, day)
	noReturn.ResetsAt = nil
	unknown := sub{tool: "claude", windows: []rows.WindowInput{week(0, 6*day), noReturn}}
	month20 := sub{tool: "claude", windows: []rows.WindowInput{month(0, 20*day)}}
	spentCodex := sub{tool: "codex", windows: []rows.WindowInput{week(0, 2*day)}}
	bothSpent := sub{tool: "claude", windows: []rows.WindowInput{week(0, 2*day), month(0, 20*day)}}
	for _, c := range []struct {
		name      string
		subs      []sub
		announced time.Duration
		sentence  rows.Text
		ends      []time.Duration // of Claude's lane inside the strip
	}{
		{"named, more than a day ahead", []sub{week6, lasting("codex")}, 3 * day,
			text("Claude Code 周一 10:30 恢复，官方预告 周五 10:30 前重置", "Claude Code back Mon 10:30, announced reset by Fri 10:30"), []time.Duration{3 * day}},
		{"beside a used-up one that is back first", []sub{week6, spentCodex}, 3 * day,
			text("Codex 周四 10:30 恢复", "Codex back Thu 10:30"), []time.Duration{6 * day}},
		{"beside a run-out, more than a day ahead", []sub{week6, runOutBeside[0]}, 3 * day, rows.Text{}, []time.Duration{6 * day}},
		{"beside a run-out, within a day", []sub{week6, runOutBeside[0]}, hour, rows.Text{}, []time.Duration{6 * day}},
		{"a kept reading names no announcement", []sub{kept, lasting("codex")}, 3 * day,
			text("Claude Code 周一 10:30 恢复", "Claude Code back Mon 10:30"), []time.Duration{6 * day}},
		// The month's return is unknown, so no sentence names a return; the week's lane keeps its own.
		{"the only one, with an unknown return", []sub{unknown}, 3 * day, rows.Text{}, []time.Duration{6 * day}},
		{"back past the strip, announced inside it", []sub{month20, lasting("codex")}, 3 * day,
			text("Claude Code 1月4日 10:30 恢复，官方预告 周五 10:30 前重置", "Claude Code back Jan 4 10:30, announced reset by Fri 10:30"), []time.Duration{3 * day}},
		{"back and announced past the strip, beside a calm sentence", []sub{month20, lasting("codex")}, 10 * day, rows.Text{}, nil},
		// Its first lane is the week's, which resets before the announced time.
		{"the only one, back and announced past the strip", []sub{bothSpent}, 10 * day,
			text("Claude Code 1月4日 10:30 恢复，官方预告 12月25日 10:30 前重置", "Claude Code back Jan 4 10:30, announced reset by Dec 25 10:30"),
			[]time.Duration{2 * day}},
		{"back past the strip, announced within a day", []sub{month20, lasting("codex")}, 20 * hour,
			text("Claude Code 1月4日 10:30 恢复，官方预告 周三 06:30 前重置", "Claude Code back Jan 4 10:30, announced reset by Wed 06:30"), []time.Duration{20 * hour}},
	} {
		event := toldOf("claude", c.announced)
		glance := at(project(c.subs...), now, told(event)).Glance
		ends, _ := claudeEnds(glance)
		want := []time.Time{}
		for _, after := range c.ends {
			want = append(want, now.Add(after))
		}
		if !slices.EqualFunc(ends, want, time.Time.Equal) {
			t.Errorf("%s: waits end %v, want %v", c.name, ends, want)
		}
		if c.sentence == (rows.Text{}) {
			if glance.Note.EN == "(if it covers your account)" {
				t.Errorf("%s: %q", c.name, glance.Sentence.EN)
			}
			continue
		}
		if glance.Sentence != c.sentence {
			t.Errorf("%s: %+v, want %+v", c.name, glance.Sentence, c.sentence)
		}
		named := strings.Contains(c.sentence.EN, "announced reset")
		if covered := glance.Note.EN == "(if it covers your account)"; covered != named ||
			(glance.Subject.ResetEventID != nil) != named {
			t.Errorf("%s: note %q, event %v", c.name, glance.Note.EN, glance.Subject.ResetEventID)
		}
	}
}

// The sentence can move to or from a used-up subscription while an answer waits; its lane moves with it.
func TestGlanceExpiryMovesTheAnnouncedWaitWithTheSentence(t *testing.T) {
	short := five(42, time.Minute)
	for _, c := range []struct {
		name          string
		claude, codex sub
		before, after []time.Duration
	}{
		{"to the used-up one", sub{tool: "claude", windows: []rows.WindowInput{week(0, 6*day)}},
			sub{tool: "codex", windows: []rows.WindowInput{runsOut(short, 30*time.Second)}},
			[]time.Duration{6 * day}, []time.Duration{3 * day}},
		{"away from it", sub{tool: "claude", windows: []rows.WindowInput{month(0, 20*day)}},
			sub{tool: "codex", windows: []rows.WindowInput{short}},
			[]time.Duration{3 * day}, nil},
	} {
		reply := BuildQuery(Input{Projection: project(c.claude, c.codex), Now: now, Zone: time.UTC, Params: params(),
			ResetEvents: []rows.ResetEvent{toldOf("claude", 3*day)}})
		if len(reply.GlanceExpiries) == 0 {
			t.Fatalf("%s: no expiry", c.name)
		}
		after := reply.GlanceExpiries[0].Glance
		for when, want := range map[string][]time.Duration{"before": c.before, "after": c.after} {
			glance := reply.Glance
			if when == "after" {
				glance = after
			}
			times := []time.Time{}
			for _, d := range want {
				times = append(times, now.Add(d))
			}
			i := slices.IndexFunc(glance.Rows, func(r wire.SurfaceRow) bool { return r.RowID == "claude" })
			strip, _ := claudeEnds(glance)
			own, _ := bandEnds(*glance.Rows[i].Lane)
			if !slices.EqualFunc(strip, times, time.Time.Equal) || !slices.EqualFunc(own, times, time.Time.Equal) {
				t.Errorf("%s, %s: %q, strip %v, row %v, want %v", c.name, when, glance.Sentence.EN, strip, own, times)
			}
		}
	}
}

// A subscription waits for the last effective reset of what is used up, and only a run-out inside that wait is left out.
// The week is used up in each case: it resets in six days, and an announcement moves that.
func TestStripBlocksUntilTheLastEffectiveReset(t *testing.T) {
	spent := week(0, 6*day)
	for _, c := range []struct {
		name      string
		windows   []rows.WindowInput
		announced time.Duration
		ends      []time.Duration
	}{
		{"the five-hour reset is the last", []rows.WindowInput{five(0, 2*hour), spent}, hour, []time.Duration{2 * hour}},
		{"a run-out inside that wait", []rows.WindowInput{five(0, 2*hour), spent, runsOut(month(40, 20*day), 90*time.Minute)}, hour,
			[]time.Duration{2 * hour}},
		{"a run-out after the announced reset", []rows.WindowInput{runsOut(five(20, 4*hour), 2*hour), spent}, hour,
			[]time.Duration{hour, 2 * hour, 4 * hour}},
		{"a run-out before the announced reset", []rows.WindowInput{runsOut(five(20, 4*hour), 2*hour), spent}, 3 * hour,
			[]time.Duration{3 * hour}},
	} {
		want := []time.Time{}
		for _, after := range c.ends {
			want = append(want, now.Add(after))
		}
		p := project(sub{tool: "claude", windows: c.windows}, lasting("codex"))
		lanes := *at(p, now, told(toldOf("claude", c.announced))).Glance.Lanes
		lane := lanes[slices.IndexFunc(lanes, func(l wire.SurfaceStripLane) bool { return l.RowID == "claude" })].Lane
		ends, _ := bandEnds(lane)
		if !slices.EqualFunc(ends, want, time.Time.Equal) || lane.Bands[0].Usable || !lane.Bands[len(lane.Bands)-1].Usable {
			t.Errorf("%s: %+v, want waits ending %v", c.name, lane.Bands, want)
		}
	}
}

// tight-announced-reset is said of every provider with an announcement, at the latest moment it names.
func TestGlanceTightAnnouncedResetOfEveryProvider(t *testing.T) {
	const soon = 20 * time.Hour
	tomorrow := time.Date(2026, 12, 15, 0, 0, 0, 0, time.FixedZone("local", 8*3600)).UTC()
	for _, tool := range []string{"claude", "grok", "antigravity"} {
		p := project(sub{tool: tool, windows: []rows.WindowInput{tightNoRunOut(week(47, 6*day))}})
		name := at(p, now, told(toldOf(tool, soon))).Glance.Subject.Name.EN
		for _, c := range []struct {
			kind     string
			event    rows.ResetEvent
			by, byZH string
		}{
			{"exact time", toldOf(tool, soon), "Wed 06:30", "周三 06:30"},
			{"window", announcedRange(tool, soon-6*hour, soon), "Wed 06:30", "周三 06:30"},
			{"date only, today", announcedDate(tool, tomorrow), "today", "今天"},
		} {
			want := tableFacts(t, "tight-announced-reset", "", "{名称}", name, "{name}", name, "周三 06:30", c.byZH, "Wed 06:30", c.by)[0]
			if got := line(at(p, now, told(c.event)).Glance); got != want {
				t.Errorf("%s, %s: got %+v, want %+v", tool, c.kind, got, want)
			}
		}
	}
	// A used-up subscription says both its return and the announced time.
	spent := project(sub{tool: "claude", windows: []rows.WindowInput{week(0, 6*day)}})
	if got := line(at(spent, now, told(toldOf("claude", soon))).Glance); !strings.Contains(got.EN, "back Mon 10:30, announced reset by Wed 06:30") {
		t.Errorf("used up: %+v", got)
	}
}

func TestEarlyByNamesDaysHoursOrMinutes(t *testing.T) {
	for _, c := range []struct {
		gap    time.Duration
		zh, en string
	}{
		{2*day + 11*hour, "约 2 天", "~2d"},
		{23 * hour, "约 23 小时", "~23h"},
		{18*hour + 10*time.Minute, "约 18 小时", "~18h"},
		{20 * time.Minute, "约 20 分钟", "~20m"},
		{10 * time.Second, "约 1 分钟", "~1m"},
	} {
		if got := earlyBy(c.gap); got != text(c.zh, c.en) {
			t.Errorf("%v: %+v", c.gap, got)
		}
	}
}
