package render

import (
	"bytes"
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
