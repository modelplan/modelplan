// SPDX-License-Identifier: MIT
package main

import (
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
