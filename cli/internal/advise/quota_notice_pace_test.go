package advise

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/quota"
)

// weekAt is a weekly window "elapsed" into its cycle at the fixed test clock, used% as given.
func weekAt(used float64, elapsed time.Duration) quota.Account {
	a := claude("medium", used, 7*24*time.Hour-elapsed, 10080)
	a.Windows[0].Kind = "weekly"
	quota.Evaluate(&a, now)
	a.Windows[0].RecentPercentPerHour = f(0)
	return a
}

// weekTold replays one week hour by hour (used is the share after hour h) for one thread and
// one user, and returns, in order, "<kind>@<hour>" of every pushed model notice and
// "user-<type>@<hour>" of every user-only warning.
func weekTold(t *testing.T, used func(h int) float64) []string {
	t.Helper()
	s, user := Load(t.TempDir()), Load(t.TempDir())
	var told []string
	reset := now.Add(7 * 24 * time.Hour)
	for h := 1; h <= 168; h++ {
		at := reset.Add(-7 * 24 * time.Hour).Add(time.Duration(h) * time.Hour)
		a := quota.Account{Source: "claude-code", ObservedAt: at.Add(-time.Minute), Harness: &quota.Harness{Model: "claude-opus-5-5", Effort: "medium"},
			Windows: []quota.Window{{Kind: "weekly", UsedPercent: f(used(h)), ResetsAt: &reset, WindowMinutes: 10080, ResetMode: "fixed", ObservedAt: at.Add(-time.Minute)}}}
		quota.Evaluate(&a, at)
		a.Windows[0].RecentPercentPerHour = f(0)
		for _, n := range s.QuotaNotices("thread", &a, at) {
			told = append(told, fmt.Sprintf("%s@%d", n.Kind, h))
		}
		for _, e := range paceEvents(&a, user, at) {
			user.MarkSeen([]Event{e}, at)
			told = append(told, fmt.Sprintf("user-%s@%d", strings.TrimSuffix(strings.TrimPrefix(e.Type, "window_"), "_warning"), h))
		}
	}
	return told
}

func curve(f func(h int) float64) func(int) float64 {
	return func(h int) float64 { return min(100, f(h)) }
}

// Three made-up weeks, as the owner decision D889 states them.
func TestWeeklyRuleOnMadeUpWeeks(t *testing.T) {
	for _, c := range []struct {
		name string
		used func(h int) float64
		want string
	}{
		// 20% on each of five days, all inside 8 working hours: a peak, never a pace. The week is
		// only "nearly out" on day 5 (85% used, 2 days to go) and used up at its end.
		{"working week", curve(func(h int) float64 {
			day, hr := (h-1)/24, (h-1)%24+1
			total := float64(min(day, 5)) * 20
			if day < 5 && hr > 4 {
				total += 20 * float64(min(hr-4, 8)) / 8
			}
			return total
		}), "near@102 user-near@102 out@108"},
		// 1.5% an hour: 28.6% (twice the even share of day 1) is crossed in hour 20 of day 1.
		{"flat 1.5 per hour", curve(func(h int) float64 { return 1.5 * float64(h) }), "fast@20 user-pace@20 out@67"},
		// One day of 35% and then quiet: told once on that day.
		{"one heavy day", curve(func(h int) float64 { return 35 * float64(min(h, 24)) / 24 }), "fast@20 user-pace@20"},
	} {
		t.Run(c.name, func(t *testing.T) {
			if got := strings.Join(weekTold(t, c.used), " "); got != c.want {
				t.Fatalf("told %q, want %q", got, c.want)
			}
		})
	}
}

func TestWeeklyTooFastIsTwiceTheEvenShareOfTheDaysBegun(t *testing.T) {
	for _, c := range []struct {
		name    string
		used    float64
		elapsed time.Duration
		want    string
	}{
		{"day 1 just under 2x14.3", 28.5, 2 * time.Hour, ""},
		{"day 1 at 2x14.3", 28.6, 2 * time.Hour, "fast:weekly+runout"},
		{"the first minute is day 1", 29, time.Minute, "fast:weekly+runout"},
		{"24 h exactly is still day 1", 29, 24 * time.Hour, "fast:weekly+runout"},
		{"a minute into day 2 the share doubles", 29, 24*time.Hour + time.Minute, ""},
		{"day 2 at 57.2", 57.2, 30 * time.Hour, "fast:weekly+runout"},
		{"day 2 under", 56, 30 * time.Hour, ""},
		{"day 3 at 85.8 is also nearly out, one line", 85.8, 60 * time.Hour, "fast:weekly+runout"},
		{"day 4 cannot be twice the even share", 99, 80 * time.Hour, "near:weekly+runout"},
	} {
		t.Run(c.name, func(t *testing.T) {
			a := weekAt(c.used, c.elapsed)
			if got := kinds(Load(t.TempDir()).QuotaNotices("thread", &a, now)); got != c.want {
				t.Fatalf("got %q, want %q", got, c.want)
			}
		})
	}
}

func TestWeeklyNearlyOutNeedsMoreThanADayToTheReset(t *testing.T) {
	for _, c := range []struct {
		name    string
		used    float64
		elapsed time.Duration
		want    string
	}{
		{"15 left, 2 days to go", 85, 5 * 24 * time.Hour, "near:weekly+runout"},
		{"16 left", 84, 5 * 24 * time.Hour, ""},
		{"15 left, exactly a day to go", 85, 6 * 24 * time.Hour, ""},
		{"15 left, a day and a minute to go", 85, 6*24*time.Hour - time.Minute, "near:weekly+runout"},
		{"average pace lasts to the reset, no run-out clause", 90, 6*24*time.Hour - time.Minute, "near:weekly+runout"},
	} {
		t.Run(c.name, func(t *testing.T) {
			a := weekAt(c.used, c.elapsed)
			got := Load(t.TempDir()).QuotaNotices("thread", &a, now)
			if kinds(got) != c.want {
				t.Fatalf("got %q, want %q", kinds(got), c.want)
			}
		})
	}
}

// The first weekly notice goes out once per window cycle and thread. A new cycle
// can notify again, and marks survive a reload.
func TestWeeklyNoticesOncePerCycleAndThread(t *testing.T) {
	cache := t.TempDir()
	s := Load(cache)
	a := weekAt(35, 6*time.Hour)
	if got := kinds(s.QuotaNotices("one", &a, now)); got != "fast:weekly+runout" {
		t.Fatalf("first: %q", got)
	}
	if got := kinds(s.QuotaNotices("one", &a, now)); got != "" {
		t.Fatalf("repeat: %q", got)
	}
	if got := kinds(s.QuotaNotices("two", &a, now)); got != "fast:weekly+runout" {
		t.Fatalf("another session is told once too: %q", got)
	}
	if err := s.Save(cache, now); err != nil {
		t.Fatal(err)
	}
	s = Load(cache)
	b := weekAt(60, 40*time.Hour) // later in the same cycle: still told, nothing new
	if got := kinds(s.QuotaNotices("one", &b, now)); got != "" {
		t.Fatalf("same cycle after reload: %q", got)
	}
	c := weekAt(90, 100*time.Hour) // nearly out cannot repeat the cycle's pace notice
	if got := kinds(s.QuotaNotices("one", &c, now)); got != "" {
		t.Fatalf("repeated notice after too fast: %q", got)
	}
	// An early reset: the window starts again with a later reset time.
	d := weekAt(35, time.Hour)
	if got := kinds(s.QuotaNotices("one", &d, now)); got != "fast:weekly+runout" {
		t.Fatalf("after an early reset: %q", got)
	}
}

func TestStaleSavePreservesWeeklyNotice(t *testing.T) {
	const thread = "thread"
	for _, tc := range []struct {
		kind    string
		used    float64
		elapsed time.Duration
		marked  func(QuotaMark) bool
	}{
		{"fast", 35, 6 * time.Hour, func(m QuotaMark) bool { return m.Fast }},
		{"near", 90, 100 * time.Hour, func(m QuotaMark) bool { return m.Near }},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			cache := t.TempDir()
			a := weekAt(tc.used, tc.elapsed)
			w := &a.Windows[0]
			key := noticeKey(&a, w)
			want := tc.kind + ":weekly+runout"

			// A prior client already saved a low notice for this window and cycle.
			seed := Load(cache)
			seed.Quotas = map[string]QuotaSession{thread: {
				At: now, Windows: map[string]QuotaMark{key: {LowResetAt: *w.ResetsAt}},
			}}
			seed.changed = true
			if err := seed.Save(cache, now); err != nil {
				t.Fatal(err)
			}

			status := Load(cache)
			if got := kinds(ClaimSpendNotices(cache, thread, &a, now, stateLockWait)); got != want {
				t.Fatalf("spawn hook claimed %q, want %q", got, want)
			}
			status.NoteShown(Event{Type: BetterModel, Key: "better|test"}, now)
			if err := status.Save(cache, now); err != nil {
				t.Fatal(err)
			}
			if mark := Load(cache).Quotas[thread].Windows[key]; !tc.marked(mark) {
				t.Errorf("stale status-line save lost %s: %+v", tc.kind, mark)
			}
			if got := kinds(ClaimSpendNotices(cache, thread, &a, now, stateLockWait)); got != "" {
				t.Errorf("spawn hook repeated %q in the same session and cycle", got)
			}

			week := 7 * 24 * time.Hour
			reset := w.ResetsAt.Add(week)
			w.ResetsAt = &reset
			w.ObservedAt = w.ObservedAt.Add(week)
			a.ObservedAt = a.ObservedAt.Add(week)
			if got := kinds(ClaimSpendNotices(cache, thread, &a, now.Add(week), stateLockWait)); got != want {
				t.Errorf("spawn hook after a reset claimed %q, want %q", got, want)
			}
			if mark := Load(cache).Quotas[thread].Windows[key]; !mark.ResetAt.Equal(reset) || mark.Level != 0 {
				t.Errorf("expected a fresh cycle at %v, got %+v", reset, mark)
			}
		})
	}
}

// One line says both when a week is too fast and nearly out at once; the second is not told after.
func TestWeeklyFastAndNearlyOutInOneLine(t *testing.T) {
	s := Load(t.TempDir())
	a := weekAt(90, 3*24*time.Hour-time.Hour)
	if got := kinds(s.QuotaNotices("thread", &a, now)); got != "fast:weekly+runout" {
		t.Fatalf("got %q", got)
	}
	if m := s.Quotas["thread"].Windows[noticeKey(&a, &a.Windows[0])]; !m.Fast || !m.Near {
		t.Fatalf("marks: %+v", m)
	}
	b := weekAt(92, 4*24*time.Hour)
	if got := kinds(s.QuotaNotices("thread", &b, now)); got != "" {
		t.Fatalf("near after the combined line: %q", got)
	}
}

func TestWeeklyNoticeIgnoresUnknownAndStaleReadings(t *testing.T) {
	for _, c := range []struct {
		name string
		mod  func(a *quota.Account)
	}{
		{"stale account", func(a *quota.Account) { a.Stale = true }},
		{"no recent rate", func(a *quota.Account) { a.Windows[0].RecentPercentPerHour = nil }},
		{"reading older than an hour", func(a *quota.Account) { a.Windows[0].ObservedAt = now.Add(-2 * time.Hour) }},
		{"no reset time", func(a *quota.Account) { a.Windows[0].ResetsAt = nil }},
		{"rolling window", func(a *quota.Account) { a.Windows[0].ResetMode = "rolling" }},
		{"reset passed", func(a *quota.Account) { a.Windows[0].ResetsAt = at(-time.Minute) }},
	} {
		t.Run(c.name, func(t *testing.T) {
			a := weekAt(60, 10*time.Hour)
			c.mod(&a)
			quota.Evaluate(&a, now)
			a.Windows[0].RecentPercentPerHour = f(0)
			c.mod(&a) // Evaluate recomputes staleness
			if got := Load(t.TempDir()).QuotaNotices("thread", &a, now); len(got) != 0 {
				t.Fatalf("got %+v", got)
			}
			if es := paceEvents(&a, nil, now); len(es) != 0 {
				t.Fatalf("user warning: %+v", es)
			}
		})
	}
}

// A changed plan is another allowance: its week is told again once.
func TestWeeklyNoticeAfterAPlanChange(t *testing.T) {
	s := Load(t.TempDir())
	a := weekAt(35, 6*time.Hour)
	a.Plan = "pro"
	if got := kinds(s.QuotaNotices("thread", &a, now)); got != "fast:weekly+runout" {
		t.Fatalf("pro: %q", got)
	}
	b := weekAt(35, 6*time.Hour)
	b.Plan = "max"
	if got := kinds(s.QuotaNotices("thread", &b, now)); got != "fast:weekly+runout" {
		t.Fatalf("max: %q", got)
	}
	if got := kinds(s.QuotaNotices("thread", &b, now)); got != "" {
		t.Fatalf("max again: %q", got)
	}
}

func TestFiveHourNoticeNeedsHalfUsedAndAnHourToSpare(t *testing.T) {
	for _, c := range []struct {
		name     string
		used     float64
		resetIn  time.Duration
		runsOut  int
		wantKind string
	}{
		{"half used, out 60 min before reset", 50, 3 * time.Hour, 120, "runout:five_hour+runout"},
		{"half used, out 59 min before reset", 50, 3 * time.Hour, 121, ""},
		{"under half used", 49, 3 * time.Hour, 20, ""},
		{"out after the reset", 70, 3 * time.Hour, 200, ""},
		{"out soon, little lead is not enough", 90, 30 * time.Minute, 10, ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			a := claude("medium", c.used, c.resetIn, 300)
			a.Windows[0].RunsOutInMinutes = n(c.runsOut)
			got := kinds(Load(t.TempDir()).QuotaNotices("thread", &a, now))
			if got != c.wantKind {
				t.Fatalf("got %q, want %q", got, c.wantKind)
			}
			if es := paceEvents(&a, nil, now); (len(es) == 1) != (c.wantKind != "") {
				t.Fatalf("user warning: %+v", es)
			}
		})
	}
}

func TestUsedUpStaysAndResends(t *testing.T) {
	s := Load(t.TempDir())
	a := weekAt(100, 100*time.Hour)
	if got := kinds(s.QuotaNotices("thread", &a, now)); got != "out:weekly" {
		t.Fatalf("got %q", got)
	}
	if r := s.QuotaResend("thread", &a, now); kinds(r) != "out:weekly" {
		t.Fatalf("resend: %+v", r)
	}
}

func TestWeeklyResendOnlyWhatStillHolds(t *testing.T) {
	s := Load(t.TempDir())
	a := weekAt(35, 6*time.Hour)
	s.QuotaNotices("thread", &a, now)
	if r := kinds(s.QuotaResend("thread", &a, now)); r != "fast:weekly+runout" {
		t.Fatalf("resend: %q", r)
	}
	slow := weekAt(10, 6*time.Hour)
	if r := s.QuotaResend("thread", &slow, now); len(r) != 0 {
		t.Fatalf("no longer too fast: %+v", r)
	}
}
