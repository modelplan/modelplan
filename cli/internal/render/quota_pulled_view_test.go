package render

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/quota"
)

func pulledWeek(used float64, projected *float64, runsOut *int) quota.Account {
	elapsed, in := 40.0, 6048
	reset := time.Date(2026, 10, 24, 12, 0, 0, 0, time.UTC)
	w := quota.Window{Kind: "weekly", UsedPercent: &used, ElapsedPercent: &elapsed, ResetsAt: &reset, ResetsInMinutes: &in, Pace: "on_track", ProjectedPercent: projected, RunsOutInMinutes: runsOut}
	return quota.Account{Source: "claude-code", Windows: []quota.Window{w}, Headroom: "normal", Deciding: "weekly"}
}

// The pulled view says "on track" only when the pace is known and the window lasts to its reset
// at the average pace so far; otherwise it states the fact (D889).
func TestPulledViewDoesNotSayOnTrackWhenPaceIsUnknownOrWindowWouldNotLast(t *testing.T) {
	p := func(v float64) *float64 { return &v }
	n := func(v int) *int { return &v }
	for _, c := range []struct {
		name           string
		a              quota.Account
		enWant, zhWant string
		enNot          []string
	}{
		{"lasts", pulledWeek(30, p(75), nil), "on track", "正常", nil},
		{"pace unknown (too early to project)", pulledWeek(3, nil, nil), "pace unclear", "速度未明", []string{"on track", "On pace", "no need to save"}},
		{"average pace would not last", pulledWeek(60, p(150), nil), "may not last", "可能撑不到重置", []string{"on track", "On pace", "no need to save"}},
		{"short burst, average lasts", pulledWeek(25, p(70), n(750)), "on track", "正常", []string{"may not last"}},
		{"short burst, average unknown", pulledWeek(3, nil, n(750)), "pace unclear", "速度未明", []string{"may not last", "on track"}},
	} {
		for _, st := range []struct {
			s    Style
			want string
		}{{Style{T: EN}, c.enWant}, {Style{T: ZH}, c.zhWant}} {
			var b bytes.Buffer
			st.s.Quota(&b, quota.Report{Accounts: []quota.Account{c.a}})
			out := b.String()
			if !strings.Contains(out, st.want) {
				t.Errorf("%s: %q missing %q", c.name, out, st.want)
			}
			if st.s.T == EN {
				if c.a.Windows[0].RunsOutInMinutes != nil && !strings.Contains(out, "at the recent rate") {
					t.Errorf("%s: %q lost the separately qualified recent forecast", c.name, out)
				}
				for _, bad := range c.enNot {
					if strings.Contains(out, bad) {
						t.Errorf("%s: %q says %q", c.name, out, bad)
					}
				}
			}
		}
	}
}

// With two weekly allowances the verdict describes the pool the session draws from, not the other one.
func TestPulledViewJudgesOnlyTheActivePool(t *testing.T) {
	over, lasts := 105.0, 97.0
	main := pulledWeek(42, &over, nil)
	a := pulledWeek(39, &lasts, nil)
	a.Pool = "reserve"
	a.Windows[0].Limit = "reserve"
	a.Windows = append(main.Windows, a.Windows...)
	if got := headroomKey(a); got != "normal" {
		t.Errorf("active reserve pool lasts, verdict %q, want normal", got)
	}
	a.Pool = ""
	if got := headroomKey(a); got != "normal_over" {
		t.Errorf("active main pool does not last, verdict %q, want normal_over", got)
	}
}

func TestPulledViewShortBurstKeepsAverageVerdict(t *testing.T) {
	now := time.Date(2026, 11, 4, 12, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name  string
		left  time.Duration
		known bool
	}{
		{"average lasts", 108 * time.Hour, true},
		{"average unknown", 167 * time.Hour, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			home := t.TempDir()
			day := filepath.Join(home, "sessions", now.Format("2006/01/02"))
			if err := os.MkdirAll(day, 0o700); err != nil {
				t.Fatal(err)
			}
			reset := now.Add(tc.left)
			line := func(at time.Time, used int) string {
				return fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":"token_count","rate_limits":{"limit_id":"codex","secondary":{"used_percent":%d,"window_minutes":10080,"resets_at":%d}}}}`+"\n",
					at.Format(time.RFC3339), used, reset.Unix())
			}
			path := filepath.Join(day, "rollout-2026-11-04T12-00-00-burst.jsonl")
			if err := os.WriteFile(path, []byte(line(now.Add(-15*time.Minute), 15)+line(now, 25)), 0o600); err != nil {
				t.Fatal(err)
			}
			report := quota.Read(quota.Paths{CodexHome: home}, now)
			if len(report.Accounts) != 1 || len(report.Accounts[0].Windows) != 1 {
				t.Fatalf("expected one evaluated weekly window, got %+v", report.Accounts)
			}
			a := report.Accounts[0]
			w := a.Windows[0]
			if a.Headroom != "conserve" || w.Pace != "tight" || w.RunsOutInMinutes == nil || *w.RunsOutInMinutes != 113 {
				t.Fatalf("expected the engine's tight 113-minute burst, got headroom=%q window=%+v", a.Headroom, w)
			}
			if lasts, known := w.LastsToReset(); known != tc.known || lasts != tc.known ||
				(tc.known && (w.ProjectedPercent == nil || *w.ProjectedPercent != 70)) ||
				(!tc.known && w.ProjectedPercent != nil) {
				t.Fatalf("unexpected cycle-average projection: lasts=%v known=%v window=%+v", lasts, known, w)
			}
			if f := w.RunOutForecast(); f == nil || f.Basis != "recent-rate" || f.RunsOutAt == nil ||
				!f.RunsOutAt.Equal(now.Add(112*time.Minute+30*time.Second)) {
				t.Fatalf("unexpected cockpit deadline: %+v", f)
			}
			for _, lang := range []struct {
				style                                        Style
				normal, unclear, recent, projected, conserve string
			}{
				{Style{T: EN}, "On pace:", "Pace unclear:", "at the recent rate, used up in 1h53m", "at the average pace so far, used by reset", "step down"},
				{Style{T: ZH}, "额度正常：", "额度速度未明：", "按最近的用量约 1时53分后用完", "按目前的平均速度重置时用到", "降一档"},
			} {
				var b bytes.Buffer
				lang.style.Quota(&b, report)
				got := b.String()
				want, reject := lang.unclear, lang.normal
				if tc.known {
					want, reject = lang.normal, lang.unclear
				}
				if !strings.Contains(got, "→ "+want) || !strings.Contains(got, lang.recent) ||
					strings.Contains(got, reject) || strings.Contains(got, lang.conserve) ||
					strings.Contains(got, lang.projected+" 70%") != tc.known {
					t.Errorf("want verdict %q with a separate recent forecast, got:\n%s", want, got)
				}
			}
		})
	}
}
