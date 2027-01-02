// SPDX-License-Identifier: MIT
package surfaces

import (
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// The one subscription of the scene "one": three windows and a banked reset with its expiry.
var codexAll = sub{tool: "codex", plan: "prolite", running: true, reserve: 1, lapses: in(12 * day),
	windows: []rows.WindowInput{five(90, 2*hour), week(60, 3*day), month(20, 9*day+hour)}}

// weekdayPeaks are 10:00 to 18:00 in Shanghai from Monday to Friday, for the eight days from today on.
func weekdayPeaks(row, status string) []wire.CockpitPeak {
	out := []wire.CockpitPeak{}
	start := time.Date(2026, 12, 15, 2, 0, 0, 0, time.UTC)
	for i := range 8 {
		if at := start.AddDate(0, 0, i); at.Weekday() != time.Saturday && at.Weekday() != time.Sunday {
			out = append(out, wire.CockpitPeak{RowID: row, StartsAt: at, EndsAt: ptr(at.Add(8 * hour)), Status: status})
		}
	}
	return out
}

// tableScenes are the states of the Glance state table that the drawing scenes do not show (#3141). Which row of the
// table is drawn from which scene is written in desktop/tests/shared/glance-scenes.json.
func tableScenes() []scene {
	failed := func(s sub, code rows.Code, age time.Duration) sub { s.failed, s.age = string(code), age; return s }
	aged := func(s sub, age time.Duration) sub { s.age = age; return s }
	// gone: read three days ago, and every window it had has reset since.
	gone := func(tool string, code rows.Code) sub {
		return failed(sub{tool: tool, windows: []rows.WindowInput{five(62, -hour), week(71, -hour)}}, code, 3*day)
	}
	// lost: as gone, and the engine's record of it keeps its place when the user must act.
	lost := func(tool string, code rows.Code) sub { s := gone(tool, code); s.before = true; return s }
	unreadable := func(tool string, code rows.Code) sub { return sub{tool: tool, never: true, failed: string(code)} }
	noReturn := func(w rows.WindowInput) rows.WindowInput { w.ResetsAt = nil; return w }
	paid := five(0, 2*hour)
	paid.Forecast = &rows.WindowForecast{Pace: "full", Basis: "recent-rate"}
	six := func(last sub) []sub {
		out := []sub{}
		for _, tool := range sixTools[:5] {
			out = append(out, lasting(tool))
		}
		return append(out, last)
	}
	ref := func(n int) string { return []string{"0000000000000001", "0000000000000002"}[n] }
	unknown := six(plan("grok", noReturn(month(0, day))))
	unknown[0] = plan("codex", noReturn(five(0, hour)), week(40, 4*day))
	reset := func(id, status string, when time.Time) rows.ResetEvent {
		return rows.ResetEvent{Version: 1, ID: id, RowID: "codex", Status: status, PublishedAt: now.Add(-time.Hour), ExpiresAt: when.Add(day),
			Schedule: &rows.ResetSchedule{Precision: "deadline", From: when, Through: when}, Source: rows.ResetSource{Kind: "publication"}}
	}
	done := reset("confirmed", "confirmed", now.Add(-time.Hour))
	done.ConfirmedAt, done.ConfirmedAtBasis, done.ExpiresAt = in(-time.Hour), "publication", now.Add(day)
	untimed := done
	untimed.ConfirmedAt, untimed.ConfirmedAtBasis = nil, ""
	earlier := done
	earlier.PublishedAt, earlier.ConfirmedAt, earlier.ConfirmedAtBasis = now.Add(-14*hour), in(-13*hour), "published"
	earlier.ExpiresAt = earlier.ConfirmedAt.Add(day)
	keptWeek := lasting("antigravity")
	keptWeek.windows[1].ObservedAt = in(-read0920)
	keptOfThree := lasting("claude")
	keptOfThree.plan, keptOfThree.windows[1].ObservedAt = "max", in(-read0920)
	older := reset("older", "confirmed", now.Add(-2*time.Hour))
	older.PublishedAt = now.Add(-2 * time.Hour)
	older.RowID, older.ConfirmedAt, older.ConfirmedAtBasis = "claude", in(-2*time.Hour), "publication"
	two := []sub{lasting("codex"), lasting("claude")}
	// The card shows a return in 4d 7h, with 30% of the quota and 61% of the week left.
	cardRunOut := sub{tool: "codex", windows: []rows.WindowInput{runsOut(week(30, 4*day+7*hour+10*time.Minute), 190200*time.Second)}}
	// kept: a row whose 5-hour cell says more than a countdown, under the longest cause of the table.
	kept := func(short rows.WindowInput) []sub {
		return []sub{failed(sub{tool: "codex", windows: []rows.WindowInput{short, judged(week(71, 4*day))}}, rows.CodeKeychainDenied, read0920), lasting("claude")}
	}

	return []scene{
		{Name: "friday_risk", input: []sub{{tool: "codex", windows: []rows.WindowInput{runsOut(week(34, 4*day), friday1530)}}, lasting("claude")}},
		{Name: "thursday_return", input: []sub{{tool: "codex", windows: []rows.WindowInput{week(0, thursday1242)}}, {tool: "claude", windows: []rows.WindowInput{week(0, 3*day)}}}},
		{Name: "system_permission", input: []sub{lost("codex", rows.CodeFileUnreadable)}},
		{Name: "refill", refill: true, input: []sub{{tool: "codex", windows: []rows.WindowInput{week(100, 7*day)}}}},
		{Name: "unread_alerts", unread: []wire.UnreadRecord{{ID: "00000000000000000000000000000001", Source: "codex", SubscriptionRef: ref(0), WindowID: "weekly", ExpiresAt: *in(hour)}, {ID: "00000000000000000000000000000002", Source: "codex", SubscriptionRef: ref(0), WindowID: "session", ExpiresAt: *in(day)}}, input: []sub{codexOK}},
		{Name: "strip_marks", unread: []wire.UnreadRecord{{ID: "00000000000000000000000000000001", Source: "codex", SubscriptionRef: ref(0), WindowID: "weekly", ExpiresAt: *in(hour)}, {ID: "00000000000000000000000000000002", Source: "codex", SubscriptionRef: ref(0), WindowID: "session", ExpiresAt: *in(day)}}, input: []sub{{tool: "codex", windows: []rows.WindowInput{runsOut(week(34, 4*day), 26*hour)}}, {tool: "claude", windows: []rows.WindowInput{week(0, 26*hour)}}}, Order: []string{ref(0), ref(1)}},
		{Name: "spoken", input: []sub{{tool: "codex", running: true, windows: []rows.WindowInput{week(34, 4*day+14*hour)}}}},
		{Name: "login_kept", input: []sub{failed(sub{tool: "gemini", windows: []rows.WindowInput{week(34, 4*day)}}, rows.CodeLoginExpired, read0920)}},
		{Name: "login_lost", input: []sub{lost("gemini", rows.CodeLoginExpired)}},
		{Name: "network_kept", input: []sub{failed(sub{tool: "codex", windows: []rows.WindowInput{week(34, 4*day)}}, rows.CodeNetwork, read0920)}},
		{Name: "old_week", input: []sub{aged(sub{tool: "codex", windows: []rows.WindowInput{week(34, 4*day)}}, 25*time.Minute)}},
		{Name: "monthly_only", input: []sub{{tool: "grok", windows: []rows.WindowInput{judged(month(50, 12*day))}}}},
		{Name: "wallet_only", input: []sub{wallet}},
		{Name: "wallet_kept", input: []sub{failed(wallet, rows.CodeNetwork, 80*time.Minute)}},
		{Name: "one_week", input: []sub{{tool: "codex", windows: []rows.WindowInput{judged(week(34, 4*day))}}}},
		{Name: "quiet", input: []sub{unreadable("codex", rows.CodeNetwork), gone("claude", rows.CodeTimeout), lasting("kimi")}},
		{Name: "card_peak", input: two, peaks: []wire.CockpitPeak{{RowID: "codex", StartsAt: now.Add(-time.Hour), EndsAt: in(7*time.Hour + 30*time.Minute), Status: "confirmed"}}},
		{Name: "calm", input: []sub{func() sub { s := lasting("codex"); s.plan, s.reserve = "prolite", 1; return s }(),
			func() sub { s := lasting("claude"); s.plan = "max"; return s }()}},
		{Name: "calm_six", input: six(lasting("zai"))},
		{Name: "some_judged_six", input: six(sub{tool: "zai", windows: []rows.WindowInput{week(71, 4*day)}})},
		{Name: "dense_old", input: append([]sub{aged(lasting("codex"), read0920)}, six(lasting("zai"))[1:]...)},
		{Name: "dense_kept_week", input: []sub{lasting("codex"), aged(lasting("claude"), read0920),
			lasting("gemini"), lasting("kimi"), keptWeek, lasting("zai")}},
		// The same kept week with a plan line of its own to take (#4297).
		{Name: "kept_week_three", input: []sub{func() sub { s := lasting("codex"); s.plan = "prolite"; return s }(), keptOfThree,
			func() sub { s := lasting("gemini"); s.plan = "pro"; return s }()}},
		{Name: "failed_kept", input: []sub{failed(lasting("codex"), rows.CodeTimeout, read0920), lasting("claude")}},
		// Sign-ins that expired on earlier days, in seven rows: behind a dense name there is room for the date alone (#3320).
		{Name: "dense_earlier_day", input: []sub{lasting("codex"),
			failed(sub{tool: "claude", plan: "max", windows: []rows.WindowInput{week(71, 4*day)}}, rows.CodeLoginExpired, 11*hour),
			lasting("gemini"), lasting("kimi"), lasting("antigravity"), lasting("zai"),
			failed(sub{tool: "cursor", plan: "pro", windows: []rows.WindowInput{month(40, 12*day)}}, rows.CodeLoginExpired, 10*day)}},
		// The longest cause of the table beside kept numbers, where the row has a second line.
		{Name: "kept_keychain", input: []sub{failed(lasting("codex"), rows.CodeKeychainDenied, read0920), lasting("claude")}},
		// The same cause where the 5-hour cell holds a return time, paid use, or a window of another length (#3320).
		{Name: "kept_keychain_used_up", input: kept(five(0, 2*hour))},
		{Name: "kept_keychain_overage", input: kept(paid)},
		{Name: "kept_keychain_day_window", input: kept(window("daily", day, 40, 5*hour))},
		{Name: "all_kept", input: []sub{failed(lasting("codex"), rows.CodeNetwork, read0920), failed(lasting("claude"), rows.CodeNetwork, read0920)}},
		{Name: "sign_in_lost", input: []sub{lost("codex", rows.CodeLoginExpired), lasting("claude")}},
		// Each account was last read on its own day, which its "?" row names (#2990). The one the network fails has no row.
		{Name: "causes", input: []sub{lost("zai", rows.CodeNetwork), lost("codex", rows.CodeLoginExpired),
			aged(lost("claude", rows.CodeHTTP403), 4*day), aged(lost("cursor", rows.CodeKeychainDenied), 5*day), lost("kimi", rows.CodeHTTP401)}},
		// A saved key that is refused, beside kept numbers and without any: the sentence must fit both places (#3313).
		{Name: "saved_key_kept", input: []sub{failed(sub{tool: "zai", plan: "pro", key: true, windows: []rows.WindowInput{week(40, 4*day)}}, rows.CodeSavedKeyRefused, read0920), lasting("claude")}},
		{Name: "saved_key_lost", input: []sub{lost("zai", rows.CodeSavedKeyRefused), lasting("claude")}},
		{Name: "key_removal_kept", input: []sub{failed(sub{tool: "zai", plan: "pro", key: true, windows: []rows.WindowInput{week(40, 4*day)}}, rows.CodeKeyRemovalUnfinished, 26*hour)}},
		{Name: "key_removal_lost", input: []sub{{tool: "zai", never: true, key: true, failed: string(rows.CodeKeyRemovalUnfinished)}}},
		// An older saved key that waits for permission, on a subscription that was read before (#4291).
		{Name: "saved_key_waits", input: []sub{lost("opencodego", rows.CodeSavedKeyWaits), lasting("claude")}},
		{Name: "never_read", input: []sub{unreadable("codex", rows.CodeNetwork), lasting("claude")}},
		{Name: "no_information", input: []sub{gone("codex", rows.CodeTimeout), lasting("claude")}},
		{Name: "nothing_to_show", input: []sub{gone("codex", rows.CodeTimeout)}},
		{Name: "some_unread", input: []sub{lasting("codex"), lasting("claude"), aged(lasting("gemini"), 45*time.Minute)}},
		{Name: "used_up_unknown", input: []sub{{tool: "codex", windows: []rows.WindowInput{noReturn(five(0, hour)), week(40, 4*day)}}, lasting("claude")}},
		{Name: "all_used_up_unknown", input: []sub{{tool: "codex", windows: []rows.WindowInput{noReturn(week(0, hour))}}, {tool: "claude", windows: []rows.WindowInput{noReturn(week(0, hour))}}}},
		{Name: "overage", input: []sub{{tool: "cursor", windows: []rows.WindowInput{paid}}, lasting("claude")}},
		{Name: "tight_announced", input: []sub{{tool: "codex", windows: []rows.WindowInput{tightNoRunOut(week(47, 6*day))}}, lasting("claude")},
			ResetEvents: []rows.ResetEvent{tightAnnouncement()}},
		// #4668: a projected run-out beside an announced reset, named by its time, by the latest moment of its range or by
		// its day alone; and after the announced time passed without a reset.
		{Name: "run_out_announced", input: runOutBeside, ResetEvents: []rows.ResetEvent{toldOf("codex", friday1600)}},
		{Name: "run_out_announced_window", input: runOutBeside, ResetEvents: []rows.ResetEvent{announcedRange("codex", friday1600-day, friday1600)}},
		{Name: "run_out_announced_date", input: runOutBeside, ResetEvents: []rows.ResetEvent{announcedDate("codex", announcedFriday)}},
		{Name: "run_out_announced_passed", input: runOutBeside, ResetEvents: []rows.ResetEvent{announcedPassed("codex")}},
		// Used up with an announced reset within a day: the sentence names Codex with the announced time and its condition,
		// and its lane ends there. Claude's five hours reset later by themselves, so its lane waits for those.
		{Name: "used_up_announced", input: []sub{
			{tool: "codex", windows: []rows.WindowInput{runsOut(five(20, 4*hour), 2*hour), week(0, 6*day)}},
			{tool: "claude", windows: []rows.WindowInput{five(0, 2*hour), week(0, 6*day)}}},
			ResetEvents: []rows.ResetEvent{toldOf("codex", hour), toldOf("claude", hour)}},
		// The announced time is more than a day ahead: the sentence, the rows and the lanes keep the regular returns, and the
		// announcement is its mark on the strip. Once with a used-up subscription as the subject of the sentence, once beside
		// another's run-out.
		{Name: "used_up_announced_later", input: []sub{
			{tool: "codex", windows: []rows.WindowInput{five(62, 3*hour), week(0, friday1530+2*day)}},
			{tool: "claude", windows: []rows.WindowInput{five(80, 3*hour), week(0, friday1530+3*day)}}},
			ResetEvents: []rows.ResetEvent{toldOf("codex", friday1600), toldOf("claude", friday1600)}},
		{Name: "used_up_announced_later_beside", input: []sub{
			{tool: "codex", windows: []rows.WindowInput{five(62, 3*hour), week(0, friday1530+2*day)}},
			{tool: "claude", windows: []rows.WindowInput{runsOut(five(20, 4*hour), 2*hour), week(71, 4*day)}}},
			ResetEvents: []rows.ResetEvent{toldOf("codex", friday1600)}},
		// A wait from a near run-out to an announced time, wide enough for the lane to write it.
		{Name: "run_out_announced_gap", input: []sub{{tool: "codex", windows: []rows.WindowInput{runsOut(week(20, friday1530+2*day), 5*hour)}},
			lasting("claude")}, ResetEvents: []rows.ResetEvent{toldOf("codex", friday1600)}},
		// An announcement that names today alone, on the day this clock stands on.
		{Name: "tight_announced_today", input: []sub{{tool: "codex", windows: []rows.WindowInput{tightNoRunOut(week(47, 6*day))}}, lasting("claude")},
			ResetEvents: []rows.ResetEvent{announcedDate("codex", time.Date(2026, 12, 15, 0, 0, 0, 0, time.FixedZone("local", 8*3600)).UTC())}},
		{Name: "announced", input: two, ResetEvents: []rows.ResetEvent{reset("announced", "announced", now.Add(friday2042))}},
		{Name: "announced_claude", input: two, ResetEvents: []rows.ResetEvent{func() rows.ResetEvent {
			e := reset("announced", "announced", now.Add(29*hour))
			e.RowID = "claude"
			return e
		}()}},
		{Name: "run_out_long_name", Aliases: []wire.SurfaceAlias{{MemberID: ref(0), Alias: "Claude Code of the research group"}},
			input: []sub{{tool: "claude", plan: "max", windows: []rows.WindowInput{five(62, 130*time.Minute), runsOut(week(30, 4*day), 53*hour)}}, lasting("codex")}},
		{Name: "card_run_out", input: []sub{cardRunOut},
			Forecasts: wire.ProjectForecasts(project(cardRunOut), func(string) bool { return true }, now)},
		{Name: "confirmed_reset", input: two, ResetEvents: []rows.ResetEvent{done, older}},
		{Name: "confirmed_reset_untimed", input: two, ResetEvents: []rows.ResetEvent{untimed}},
		{Name: "confirmed_reset_earlier_day", input: two, ResetEvents: []rows.ResetEvent{earlier}},
		// Two plans of one provider, so the widget's plan word tells them apart too (#2971).
		{Name: "twins", input: []sub{func() sub { s := lasting("codex"); s.plan = "pro"; return s }(),
			func() sub { s := lasting("codex"); s.plan = "prolite"; return s }(), lasting("claude")}},
		{Name: "one_hidden", input: two, Hidden: []string{ref(1)}},
		{Name: "all_hidden", input: two, Hidden: []string{ref(0), ref(1)}},
		{Name: "hidden_and_nothing", input: []sub{lasting("codex"), gone("claude", rows.CodeTimeout)}, Hidden: []string{ref(0)}},
		{Name: "readers_off", readersOff: true},
		{Name: "consent_later", input: []sub{lasting("codex"), {tool: "claude", consent: rows.ConsentUnset}}},
		{Name: "peak", input: two, peaks: []wire.CockpitPeak{{RowID: "codex", StartsAt: now.Add(-time.Hour), EndsAt: in(3 * hour), Status: "confirmed"}}},
		{Name: "peak_one", input: two[:1], peaks: weekdayPeaks("codex", "confirmed")},
		{Name: "peak_tentative", input: []sub{lasting("zai")}, peaks: weekdayPeaks("zai", "tentative")},
		{Name: "peak_unavailable", input: []sub{lasting("zai")}},
		{Name: "glance_used_one", Basis: wire.SurfaceBasisUsed, input: []sub{codexOut}},
		{Name: "dense_used_up_month", input: six(plan("grok", month(0, 12*day+3*hour)))},
		{Name: "dense_used_up_unknown", input: unknown},
		// The same two used-up windows in three rows, where each cell names its window and marks the unknown return.
		{Name: "used_up_unknown_named", input: []sub{{tool: "gemini", windows: []rows.WindowInput{noReturn(window("daily", day, 0, hour)), week(40, 4*day)}},
			plan("grok", noReturn(month(0, day))), lasting("claude")}},
		{Name: "card_counted_used_up", Basis: wire.SurfaceBasisUsed, input: []sub{plan("codex", five(0, 2*hour), week(0, 26*hour))}},
	}
}
