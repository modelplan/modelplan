// SPDX-License-Identifier: MIT
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/advise"
	"github.com/modelplan/modelplan/cli/internal/history"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/render"
)

// Issue 2542: two open sessions of one subscription render in turn. One is current at 92%; the
// other is idle and repeats the 55% of its last response. Every surface keeps 92.
func TestIdleSessionNeverLowersTheClaudeReadingOnAnySurface(t *testing.T) {
	at := time.Now().UTC().Truncate(time.Second)
	st, _ := paceWarningFixture(t, at, "codex", false) // the publication and home only
	cache := st.Dir
	weekly, five := at.Add(33*time.Hour).Unix(), at.Add(2*time.Hour).Unix()
	style := render.Style{T: render.EN}
	line := func(session string, week, hour float64) string {
		t.Helper()
		var out strings.Builder
		in := fmt.Sprintf(`{"session_id":%q,"model":{"id":"native-z"},"effort":{"level":"medium"},"rate_limits":{"five_hour":{"used_percentage":%g,"resets_at":%d},"seven_day":{"used_percentage":%g,"resets_at":%d}}}`, session, hour, five, week, weekly)
		if code := statusline(strings.NewReader(in), &out, style, st, common{offline: true}, "claude-code", "", "", false); code != 0 {
			t.Fatal(code)
		}
		return out.String()
	}
	claude := func() quota.Account {
		t.Helper()
		p := quotaPaths(st)
		p.CodexHome = ""
		for _, a := range quota.ReadPermitted(p, time.Now()).Accounts {
			if a.Source == "claude-code" {
				return a
			}
		}
		t.Fatal("no Claude reading")
		return quota.Account{}
	}
	line("current", 92, 80)
	for turn := 0; turn < 3; turn++ {
		for _, x := range []struct {
			session    string
			week, hour float64
		}{{"idle", 55, 20}, {"current", 92, 80}, {"idle", 55, 20}} {
			out := line(x.session, x.week, x.hour)
			if strings.Contains(out, "45%") || !strings.Contains(out, "8%") {
				t.Fatalf("turn %d, %s status line: %s", turn, x.session, out)
			}
			a := claude()
			for _, w := range a.Windows {
				want := map[string]float64{"weekly": 92, "five_hour": 80}[w.Kind]
				if w.UsedPercent == nil || *w.UsedPercent != want || w.Pace == "surplus" {
					t.Fatalf("turn %d after %s: %s used %v, pace %s", turn, x.session, w.Kind, w.UsedPercent, w.Pace)
				}
			}
			if a.Headroom == "spend" {
				t.Fatalf("turn %d after %s: headroom %s", turn, x.session, a.Headroom)
			}
			for _, e := range advise.Derive(advise.Input{Report: quota.Report{Accounts: []quota.Account{a}}, Digest: mustEffortDigest(t), State: advise.Load(cache), Now: time.Now()}) {
				if e.Type == advise.ResetSoonSurplus {
					t.Fatalf("turn %d after %s: surplus hint %+v", turn, x.session, e)
				}
			}
		}
	}
	pace, ok := history.LoadPace(cache)
	if !ok || len(pace.Cycles) != 2 {
		t.Fatalf("pace ledger %v %+v", ok, pace.Cycles)
	}
	for _, c := range pace.Cycles {
		if c.Drops != 0 || c.Points != 0 {
			t.Fatalf("the idle session entered the pace ledger: %+v", c)
		}
	}
	raw, err := os.ReadFile(filepath.Join(cache, "observed", "claude-code.json"))
	if err != nil || strings.Contains(string(raw), `"current"`) || strings.Contains(string(raw), `"idle"`) {
		t.Fatal("the snapshot must hold hashed session keys only", err)
	}
}

func TestStatuslinePaceDaysSeparateClaudeSubscriptions(t *testing.T) {
	at := time.Now()
	st, _ := paceWarningFixture(t, at, "codex", false)
	t.Setenv("MODELPLAN_IDENTITY", "")
	t.Setenv("MODELPLAN_HISTORY", "")
	file := quota.ClaudeConfigFile(os.Getenv("HOME"))
	for i, account := range []string{"synthetic-one", "synthetic-number-two"} {
		if err := os.WriteFile(file, []byte(fmt.Sprintf(`{"oauthAccount":{"accountUuid":%q}}`, account)), 0600); err != nil {
			t.Fatal(err)
		}
		in := fmt.Sprintf(`{"session_id":%q,"model":{"id":"native-z"},"rate_limits":{"five_hour":{"used_percentage":%d,"resets_at":%d}}}`,
			account, 80-70*i, at.Add(2*time.Hour).Unix())
		if code := statusline(strings.NewReader(in), &strings.Builder{}, render.Style{T: render.EN}, st, common{offline: true}, "claude-code", "", "", false); code != 0 {
			t.Fatal(code)
		}
	}
	l, ok := history.LoadPace(st.Dir)
	if !ok || len(l.Days) != 2 || len(l.Cycles) != 2 {
		t.Fatalf("pace ledger: %+v", l)
	}
	a, b := l.Days[0], l.Days[1]
	if a.SubscriptionRef == "" || b.SubscriptionRef == "" || a.SubscriptionRef == b.SubscriptionRef ||
		a.FirstUsed != 80 || b.FirstUsed != 10 || a.Drop || b.Drop || l.Cycles[0].Drops != 0 || l.Cycles[1].Drops != 0 {
		t.Fatalf("account switch: %+v", l)
	}
}

// An idle session that no longer reports its lapsed five-hour window still sees the shared one: an
// exhausted limit must not vanish from its status line while hooks and `quota` show it.
func TestStatuslineShowsEverySharedWindowToASessionThatReportsSome(t *testing.T) {
	at := time.Now().UTC().Truncate(time.Second)
	st, _ := paceWarningFixture(t, at, "codex", false)
	weekly, five := at.Add(100*time.Hour).Unix(), at.Add(2*time.Hour).Unix()
	line := func(session, limits string) string {
		t.Helper()
		var out strings.Builder
		in := fmt.Sprintf(`{"session_id":%q,"model":{"id":"native-z"},"effort":{"level":"medium"}%s}`, session, limits)
		if code := statusline(strings.NewReader(in), &out, render.Style{T: render.EN}, st, common{offline: true}, "claude-code", "", "", false); code != 0 {
			t.Fatal(code)
		}
		return out.String()
	}
	week := func(used int) string {
		return fmt.Sprintf(`"seven_day":{"used_percentage":%d,"resets_at":%d}`, used, weekly)
	}
	own := line("current", fmt.Sprintf(`,"rate_limits":{"five_hour":{"used_percentage":100,"resets_at":%d},%s}`, five, week(40)))
	idle := line("idle", `,"rate_limits":{`+week(10)+`}`)
	if !strings.Contains(own, "5h") || idle != own {
		t.Fatalf("idle session: %s\ncurrent session: %s", idle, own)
	}
	if strings.Contains(idle, "↑") {
		t.Fatalf("spending advice with an exhausted limit: %s", idle)
	}
	// Without any limits it may be starting up or on an API key: not told apart, so no quota is shown.
	if out := line("starting", ""); strings.Contains(out, "5h") || strings.Contains(out, "week") {
		t.Fatalf("a session without limits: %s", out)
	}
}

// Formal review round 2: the hint as the status line, hooks and `advise` give it.
func TestNoSurplusHintFromRepeatedOrDifferingSessions(t *testing.T) {
	type report struct {
		session string
		used    float64
		ago     time.Duration
	}
	repeated := []report{}
	for m := 70; m >= 0; m-- {
		repeated = append(repeated, report{"idle", 55, time.Duration(m) * time.Minute})
	}
	for _, tc := range []struct {
		name    string
		reports []report
		hint    bool
	}{
		{"one current reading", []report{{"a", 55, 0}}, true},
		{"55 repeated every minute for 70 minutes", repeated, false},
		{"55 then 51", []report{{"a", 55, 2 * time.Minute}, {"b", 51, time.Minute}, {"a", 55, 0}}, false},
		{"51 then 55", []report{{"b", 51, 2 * time.Minute}, {"a", 55, time.Minute}, {"b", 51, 0}}, false},
		{"51 then 55, current session last", []report{{"b", 51, time.Minute}, {"a", 55, 0}}, false},
		{"the same number in both", []report{{"b", 55, time.Minute}, {"a", 55, 0}}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			at := time.Now().UTC().Truncate(time.Second)
			st, _ := paceWarningFixture(t, at, "codex", false)
			reset := at.Add(33 * time.Hour).Unix()
			input := func(r report) string {
				return fmt.Sprintf(`{"session_id":%q,"model":{"id":"native-z"},"effort":{"level":"medium"},"rate_limits":{"seven_day":{"used_percentage":%g,"resets_at":%d}}}`, r.session, r.used, reset)
			}
			for _, r := range tc.reports[:len(tc.reports)-1] {
				var in quota.StatuslineInput
				if err := json.Unmarshal([]byte(input(r)), &in); err != nil {
					t.Fatal(err)
				}
				if err := quota.RecordClaudeCode(st.Dir, in, at.Add(-r.ago)); err != nil {
					t.Fatal(err)
				}
			}
			var out strings.Builder
			if code := statusline(strings.NewReader(input(tc.reports[len(tc.reports)-1])), &out, render.Style{T: render.EN}, st, common{offline: true}, "claude-code", "", "", false); code != 0 {
				t.Fatal(code)
			}
			if strings.Contains(out.String(), "↑") != tc.hint {
				t.Fatalf("status line, want hint %v: %s", tc.hint, out.String())
			}
			p := quotaPaths(st)
			p.CodexHome = ""
			got := false
			for _, e := range advise.Derive(advise.Input{Report: quota.ReadPermitted(p, time.Now()), Digest: mustEffortDigest(t), State: advise.Load(t.TempDir()), Now: time.Now()}) {
				got = got || e.Type == advise.ResetSoonSurplus && e.Source == "claude-code"
			}
			if got != tc.hint {
				t.Fatalf("advice gives a surplus hint: %v, want %v", got, tc.hint)
			}
		})
	}
}
