// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"strconv"
	"testing"
	"time"
)

// #3180: a limit the provider marks as spent shows as used up, with the provider's own reset time.
// Every answer here is invented. Each case goes the whole way of its route: the answer, the refresh,
// the stored reading, the report and its evaluation.

// lockedWant is one window of the report: what is left, and when the provider says it resets.
type lockedWant struct {
	left  float64
	reset time.Time
}

func checkLocked(t *testing.T, r Report, now time.Time, want map[string]lockedWant) {
	t.Helper()
	if len(r.Accounts) != 1 {
		t.Fatalf("accounts = %+v", r.Accounts)
	}
	a := &r.Accounts[0]
	Evaluate(a, now)
	if len(a.Windows) != len(want) {
		t.Fatalf("windows = %+v, want %d", a.Windows, len(want))
	}
	spent := false
	for _, w := range a.Windows {
		key := w.Kind + "/" + w.Limit
		v, ok := want[key]
		if !ok || w.RemainingPercent == nil || *w.RemainingPercent != v.left {
			left := -1.0 // no number at all
			if w.RemainingPercent != nil {
				left = *w.RemainingPercent
			}
			t.Errorf("%s: left = %v, want %v", key, left, v.left)
			continue
		}
		if w.ResetsAt == nil || !w.ResetsAt.Equal(v.reset) {
			t.Errorf("%s: resets at %v, want %v", key, w.ResetsAt, v.reset)
		}
		if (w.Pace == "exhausted") != (v.left == 0) {
			t.Errorf("%s: pace %q with %v left", key, w.Pace, v.left)
		}
		// A model's own window does not exhaust the account.
		spent = spent || v.left == 0 && a.InPool(&w)
	}
	if (a.Headroom == "exhausted") != spent {
		t.Errorf("headroom = %q, a spent account window: %v", a.Headroom, spent)
	}
}

func TestIssue3906ClaudeCriticalWithoutPercentage(t *testing.T) {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal([]byte(`{
		"five_hour":{"utilization":11},"seven_day":{"utilization":11},"seven_day_opus":{"utilization":11},
		"limits":[
			{"kind":"session","percent":null,"severity":"critical"},
			{"kind":"weekly_all","severity":"critical","resets_at":"2000-01-01T00:00:00Z"},
			{"kind":"weekly_scoped","severity":"critical","scope":{"model":{"display_name":"Opus"}}}
		]}`), &raw); err != nil {
		t.Fatal(err)
	}
	ws, ok := parseClaudeUsage(raw, claudeTestNow)
	if !ok || len(ws) != 3 {
		t.Fatal(ws)
	}
	for _, w := range ws {
		want := 100.0
		if w.Kind == "weekly" && w.Limit == "" {
			want = 11
		}
		if w.UsedPercent == nil || *w.UsedPercent != want {
			t.Errorf("%s/%s: want %v used, got %+v", w.Kind, w.Limit, want, w)
		}
	}
}

func TestIssue3180ClaudeSavedLoginShowsALockedLimitAsSpent(t *testing.T) {
	five, week := claudeTestNow.Add(3*time.Hour), claudeTestNow.Add(72*time.Hour)
	at := func(v time.Time) string { return `"resets_at":"` + v.Format(time.RFC3339) + `"` }
	flat := func(fiveExtra, weekExtra string) string {
		return `{"five_hour":{"utilization":40,` + at(five) + fiveExtra + `},"seven_day":{"utilization":55,` + at(week) + weekExtra + `}}`
	}
	both := func(fiveLeft, weekLeft float64) map[string]lockedWant {
		return map[string]lockedWant{"five_hour/": {fiveLeft, five}, "weekly/": {weekLeft, week}}
	}
	scoped := func(extra string) string {
		return `{"kind":"weekly_scoped","group":"weekly","percent":30,` + at(week) + extra + `,"scope":{"model":{"display_name":"Opus"}}}`
	}
	withScoped := map[string]lockedWant{"five_hour/": {60, five}, "weekly/": {45, week}, "weekly/Opus": {0, week}}
	critical := `{"kind":"weekly_scoped","severity":"critical","scope":{"model":{"display_name":"Opus"}}}`
	for _, tt := range []struct {
		name, body string
		want       map[string]lockedWant
	}{
		{"locked reason", flat(`,"locked_reason":"synthetic_lock"`, ""), both(0, 45)},
		{"lock behind a list total", `{"five_hour":{"utilization":40,"locked_reason":"synthetic_lock",` + at(five) + `},"limits":[{"kind":"session","percent":40,` + at(five) + `},{"kind":"weekly_all","percent":55,` + at(week) + `}]}`, both(0, 45)},
		{"critical severity", flat("", `,"severity":"Critical"`), both(60, 0)},
		{"list totals", `{"limits":[{"kind":"session","percent":40,"severity":"critical",` + at(five) + `},{"kind":"weekly_all","percent":55,"severity":"warning","locked_reason":null,` + at(week) + `}]}`, both(0, 45)},
		{"locked scoped limit", `{"five_hour":{"utilization":40,` + at(five) + `},"seven_day":{"utilization":55,` + at(week) + `},"limits":[` + scoped(`,"locked_reason":"synthetic_lock"`) + `]}`, withScoped},
		{"critical before measurement", `{"five_hour":{"utilization":40,` + at(five) + `},"seven_day":{"utilization":55,` + at(week) + `},"limits":[` + critical + "," + scoped("") + `]}`, withScoped},
		{"critical after measurement", `{"five_hour":{"utilization":40,` + at(five) + `},"seven_day":{"utilization":55,` + at(week) + `},"limits":[` + scoped("") + "," + critical + `]}`, withScoped},
		{"locked list entry of a flat window", `{"five_hour":{"utilization":40,` + at(five) + `},"seven_day":{"utilization":55,` + at(week) + `},"seven_day_opus":{"utilization":30,` + at(week) + `},"limits":[` + scoped(`,"severity":"critical"`) + `]}`, withScoped},
		{"no marker", flat("", ""), both(60, 45)},
		{"not spent", flat(`,"severity":"normal","locked_reason":null`, `,"severity":"warning"`), both(60, 45)},
		{"unknown words and shapes", flat(`,"severity":"synthetic_level","locked_reason":false`, `,"severity":7,"locked_reason":""`), both(60, 45)},
		{"unknown shapes", flat(`,"locked_reason":{"synthetic":1}`, `,"severity":{"level":"critical"},"locked_reason":0`), both(60, 45)},
		{"marker without a percentage", `{"five_hour":{"locked_reason":"synthetic_lock",` + at(five) + `},"seven_day":{"utilization":55,` + at(week) + `}}`, map[string]lockedWant{"weekly/": {45, week}}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			p := claudeTestPaths(t)
			status, paths := 200, []string{}
			claudeTestServer(t, &status, &paths, tt.body)
			if err := RefreshNative(context.Background(), p, claudeTestNow); err != nil {
				t.Fatal(err)
			}
			r := Report{}
			applyManaged(&r, p, "claude", claudeTestNow)
			checkLocked(t, r, claudeTestNow, tt.want)
		})
	}
}

// The reset times of the invented Codex answers, after acctNow.
var (
	lockedFive = acctNow.Add(3 * time.Hour)
	lockedWeek = acctNow.Add(72 * time.Hour)
)

func lockedCodexWant(five, week float64) map[string]lockedWant {
	return map[string]lockedWant{"five_hour/": {five, lockedFive}, "weekly/": {week, lockedWeek}}
}

func TestIssue3906CodexRefusalAfterReset(t *testing.T) {
	now := time.Unix(1800000000, 0)
	var app rlResponse
	if err := json.Unmarshal([]byte(`{"ordinaryUsageAllowed":false,"rateLimits":{
		"primary":{"usedPercent":22,"windowDurationMins":300,"resetsAt":1800003600},
		"secondary":{"usedPercent":90,"windowDurationMins":10080,"resetsAt":1800000000}
	}}`), &app); err != nil {
		t.Fatal(err)
	}
	saved := whamMainSnapshot([]byte(`{"spend_control":{"reached":true},"rate_limit":{
		"primary_window":{"used_percent":22,"limit_window_seconds":18000,"reset_at":1800003600},
		"secondary_window":{"used_percent":90,"limit_window_seconds":604800,"reset_at":1799999999}
	}}`), now)
	for route, r := range map[string]*rlResponse{"app-server": &app, "saved": {RateLimits: saved}} {
		ws := snapFrom(r, now).Windows
		if len(ws) == 0 || ws[0].Kind != "five_hour" || ws[0].UsedPercent == nil || *ws[0].UsedPercent != 100 {
			t.Errorf("%s: live window did not show spent", route)
		}
	}
}

func TestIssue3180CodexSavedSignInShowsASpentLimitAsSpent(t *testing.T) {
	at := func(v time.Time) string { return `"reset_at":` + strconv.FormatInt(v.Unix(), 10) }
	window := func(used, seconds string, reset time.Time) string {
		return `{"used_percent":` + used + `,"limit_window_seconds":` + seconds + `,` + at(reset) + `}`
	}
	body := func(extra string) string {
		return `{"plan_type":"pro","rate_limit":{"allowed":true,"limit_reached":false,"primary_window":` + window("22", "18000", lockedFive) +
			`,"secondary_window":` + window("43", "604800", lockedWeek) + `}` + extra + `}`
	}
	// The markers are the account's: they sit beside rate_limit and mark its most used window.
	for _, tt := range []struct {
		name, extra string
		want        map[string]lockedWant
	}{
		{"spend control reached", `,"spend_control":{"reached":true}`, lockedCodexWant(78, 0)},
		{"reached type", `,"rate_limit_reached_type":{"type":"rate_limit_reached"}`, lockedCodexWant(78, 0)},
		{"reached type as a word", `,"rate_limit_reached_type":"workspace_member_usage_limit_reached"`, lockedCodexWant(78, 0)},
		{"no marker", "", lockedCodexWant(78, 57)},
		{"not reached", `,"spend_control":{"reached":false},"rate_limit_reached_type":null`, lockedCodexWant(78, 57)},
		{"unknown values", `,"spend_control":{"reached":"true"},"rate_limit_reached_type":{"type":"synthetic_type"}`, lockedCodexWant(78, 57)},
		{"unknown shapes", `,"spend_control":true,"rate_limit_reached_type":true`, lockedCodexWant(78, 57)},
	} {
		t.Run(tt.name, func(t *testing.T) {
			home, srv, bin, _ := codexOAuthFixture(t)
			writeCodexAuth(t, home, codexSignedIn(t, acctNow.Add(240*time.Hour)))
			srv.body = []byte(body(tt.extra))
			cache := t.TempDir()
			if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
				t.Fatal(err)
			}
			if s := loadAccount(cache); s.Status != "ok" || s.Route != "oauth" {
				t.Fatalf("snap = %+v", s)
			}
			r := Report{}
			applyAccount(&r, cache, acctNow)
			checkLocked(t, r, acctNow, tt.want)
		})
	}
}

func TestIssue3180CodexAppServerShowsASpentLimitAsSpent(t *testing.T) {
	window := func(used, minutes string, reset time.Time) string {
		return `{"usedPercent":` + used + `,"windowDurationMins":` + minutes + `,"resetsAt":` + strconv.FormatInt(reset.Unix(), 10) + `}`
	}
	// Two groups: the account's own, and a model's, whose 5-hour window is its most used one.
	body := func(top, own, model string) string {
		return `{` + top + `"rateLimits":null,"rateLimitsByLimitId":{` +
			`"codex":{"limitId":"codex","primary":` + window("22", "300", lockedFive) + `,"secondary":` + window("43", "10080", lockedWeek) + own + `},` +
			`"synthetic_model":{"limitId":"synthetic_model","primary":` + window("70", "300", lockedFive) + `,"secondary":` + window("10", "10080", lockedWeek) + model + `}}}`
	}
	want := func(five, week, modelFive, modelWeek float64) map[string]lockedWant {
		m := lockedCodexWant(five, week)
		m["five_hour/synthetic_model"] = lockedWant{modelFive, lockedFive}
		m["weekly/synthetic_model"] = lockedWant{modelWeek, lockedWeek}
		return m
	}
	untouched := want(78, 57, 30, 90)
	for _, tt := range []struct {
		name, body string
		want       map[string]lockedWant
	}{
		{"ordinary usage refused", body(`"ordinaryUsageAllowed":false,`, "", ""), want(78, 0, 0, 90)},
		{"spend control reached", body("", `,"spendControlReached":true`, ""), want(78, 0, 30, 90)},
		{"reached type", body("", "", `,"rateLimitReachedType":"rate_limit_reached"`), want(78, 57, 0, 90)},
		{"no marker", body("", "", ""), untouched},
		{"not reached", body(`"ordinaryUsageAllowed":true,`, `,"spendControlReached":false,"rateLimitReachedType":null`, ""), untouched},
		{"unavailable", body(`"ordinaryUsageAllowed":null,`, `,"spendControlReached":null`, ""), untouched},
		{"unknown values", body(`"ordinaryUsageAllowed":"false",`, `,"spendControlReached":"true","rateLimitReachedType":"synthetic_type"`, `,"rateLimitReachedType":7`), untouched},
	} {
		t.Run(tt.name, func(t *testing.T) {
			isolateHome(t)
			cache := t.TempDir()
			bin, _ := fakeCodex(t, tt.body)
			if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
				t.Fatal(err)
			}
			if s := loadAccount(cache); s.Status != "ok" || s.Route != "app-server" {
				t.Fatalf("snap = %+v", s)
			}
			r := Report{}
			applyAccount(&r, cache, acctNow)
			checkLocked(t, r, acctNow, tt.want)
		})
	}
}
