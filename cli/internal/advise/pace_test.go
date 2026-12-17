// SPDX-License-Identifier: MIT
package advise_test

import (
	"encoding/json"
	"fmt"
	"github.com/modelplan/modelplan/cli/internal/advise"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/testenv"
	"testing"
	"time"
)

func paceAccount(t *testing.T, at time.Time, used, before float64) quota.Account {
	t.Helper()
	cache := t.TempDir()
	reset := at.Add(time.Duration(float64(7*24*time.Hour) * .6)).Unix() // 40% elapsed
	var latest quota.StatuslineInput
	for _, reading := range []struct {
		at   time.Time
		used float64
	}{{at.Add(-24 * time.Hour), before}, {at.Add(-20 * time.Minute), used}, {at, used}} {
		var in quota.StatuslineInput
		raw := fmt.Sprintf(`{"model":{"id":"synthetic-model"},"effort":{"level":"medium"},"rate_limits":{"seven_day":{"used_percentage":%g,"resets_at":%d}}}`, reading.used, reset)
		if err := json.Unmarshal([]byte(raw), &in); err != nil {
			t.Fatal(err)
		}
		if err := quota.RecordClaudeCode(cache, in, reading.at); err != nil {
			t.Fatal(err)
		}
		latest = in
	}
	a := latest.Account(at)
	quota.AttachRecent(cache, &a)
	quota.Evaluate(&a, at)
	return a
}

func paceOnly(es []advise.Event) []advise.Event {
	out := []advise.Event{}
	for _, e := range es {
		if e.Type == advise.WindowPace {
			out = append(out, e)
		}
	}
	return out
}

// paceAccount is 40% of the way through the week: day 3 begun, so twice the even share is 85.7%.
func TestPaceWarningIsTwiceTheEvenShare(t *testing.T) {
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_HISTORY", "")
	at := time.Date(2026, 10, 31, 12, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name         string
		used, before float64
		want         bool
	}{
		{"on pace", 40, 20, false},
		{"well ahead of an even pace, not twice it", 60, 40, false},
		{"just under twice the even share", 85.6, 70, false},
		{"twice the even share of the days begun", 85.8, 70, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := paceAccount(t, at, tc.used, tc.before)
			es := paceOnly(advise.Derive(advise.Input{Report: quota.Report{Accounts: []quota.Account{a}}, Now: at}))
			if (len(es) == 1) != tc.want {
				t.Fatalf("pace events=%+v", es)
			}
			if tc.want && (es[0].UsedPercent == nil || es[0].DaysBegun != 3 || es[0].DaysTotal != 7 || es[0].Suggest != nil) {
				t.Fatal(es)
			}
		})
	}
}

// A burst is not the week's pace: exactly on pace with a heavy last day tells neither the user
// nor the model; twice the even share tells both, once.
func TestWeeklyBurstTellsNobodyButTheEvenShareRuleDoes(t *testing.T) {
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_HISTORY", "")
	at := time.Date(2026, 10, 31, 12, 0, 0, 0, time.UTC)
	a := paceAccount(t, at, 40, 20)
	state := advise.Load(t.TempDir())
	if got := paceOnly(advise.Derive(advise.Input{Report: quota.Report{Accounts: []quota.Account{a}}, State: state, Now: at})); len(got) != 0 {
		t.Fatalf("user warning: %+v", got)
	}
	if notices := state.QuotaNotices("synthetic-thread", &a, at); len(notices) != 0 {
		t.Fatalf("model notice: %+v", notices)
	}
	b := paceAccount(t, at, 86, 70)
	notices := state.QuotaNotices("synthetic-thread", &b, at)
	if len(notices) != 1 || notices[0].Kind != "fast" || notices[0].Window != "weekly" || notices[0].DaysBegun != 3 || notices[0].RunsOutIn == nil {
		t.Fatalf("model must receive the fact: %+v", notices)
	}
}

func TestPaceWarningOncePerToolWindowAcrossModels(t *testing.T) {
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_HISTORY", "")
	at := time.Date(2026, 10, 31, 12, 0, 0, 0, time.UTC)
	a := paceAccount(t, at, 86, 70)
	cache := t.TempDir()
	state := advise.Load(cache)
	derive := func(a quota.Account) []advise.Event {
		return paceOnly(advise.Derive(advise.Input{Report: quota.Report{Accounts: []quota.Account{a}}, State: state, Now: at}))
	}
	first := derive(a)
	if len(first) != 1 || advise.ConfigKey(first[0]) != first[0].Key {
		t.Fatal(first)
	}
	state.NoteShown(first[0], at)
	if err := state.Save(cache, at); err != nil {
		t.Fatal(err)
	}
	state = advise.Load(cache)
	a.Harness.Model, a.Harness.Effort = "different", "high"
	if len(derive(a)) != 0 {
		t.Fatal("model change repeated window warning")
	}
	reset := a.Windows[0].ResetsAt.Add(time.Second)
	a.Windows[0].ResetsAt = &reset
	quota.Evaluate(&a, at)
	if len(derive(a)) != 0 {
		t.Fatal("reset jitter repeated the same window warning")
	}
	a.Source = "codex"
	if len(derive(a)) != 1 {
		t.Fatal("one tool consumed another tool's window")
	}
	later := at.Add(7 * 24 * time.Hour)
	a = paceAccount(t, later, 86, 70)
	at = later
	if len(derive(a)) != 1 {
		t.Fatal("new window suppressed")
	}
}

func TestPaceWarningClaimLastsThroughMonthlyWindow(t *testing.T) {
	at := time.Date(2026, 10, 31, 12, 0, 0, 0, time.UTC)
	reset := at.Add(30 * 24 * time.Hour)
	key := advise.WindowPace + "|claude-code||monthly||" + reset.Format(time.RFC3339)
	cache := t.TempDir()
	state := advise.Load(cache)
	state.MarkSeen([]advise.Event{{Key: key}}, at)
	if err := state.Save(cache, at); err != nil {
		t.Fatal(err)
	}
	state = advise.Load(cache)
	later := at.Add(10 * 24 * time.Hour)
	state.Once("other event", later)
	if err := state.Save(cache, later); err != nil {
		t.Fatal(err)
	}
	if _, exists := advise.Load(cache).Seen[key]; !exists {
		t.Fatal("pace notice expired before its window")
	}
}

func TestWeeklyRecentPaceReachesUserAndModel(t *testing.T) {
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_HISTORY", "")
	at := time.Date(2026, 1, 2, 12, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name                              string
		alreadyNoticed, outsidePool, want bool
	}{
		{name: "fast and early", want: true},
		{name: "already noticed in this cycle", alreadyNoticed: true},
		{name: "outside the pool", outsidePool: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cache := t.TempDir()
			reset := at.Add(5 * 24 * time.Hour)
			var latest quota.StatuslineInput
			for _, reading := range []struct {
				ago  time.Duration
				used float64
			}{{3 * time.Hour, 4}, {30 * time.Minute, 10}, {0, 12}} {
				raw := fmt.Sprintf(`{"rate_limits":{"seven_day":{"used_percentage":%g,"resets_at":%d}}}`, reading.used, reset.Unix())
				if err := json.Unmarshal([]byte(raw), &latest); err != nil {
					t.Fatal(err)
				}
				if err := quota.RecordClaudeCode(cache, latest, at.Add(-reading.ago)); err != nil {
					t.Fatal(err)
				}
			}
			a := latest.Account(at)
			quota.AttachRecent(cache, &a)
			quota.Evaluate(&a, at)
			if tc.outsidePool {
				a.Pool = "other"
				a.Windows = append(a.Windows, quota.Window{Kind: "five_hour", Limit: a.Pool})
			}
			state := advise.Load(cache)
			derive := func() []advise.Event {
				return paceOnly(advise.Derive(advise.Input{
					Report: quota.Report{Accounts: []quota.Account{a}}, State: state, Now: at,
				}))
			}
			if tc.alreadyNoticed {
				state.MarkSeen(derive(), at)
				state.QuotaNotices("thread", &a, at)
			}
			user := derive()
			model := state.QuotaNotices("thread", &a, at)
			if (len(user) == 1) != tc.want || (len(model) == 1) != tc.want {
				t.Fatalf("user = %+v, model = %+v, want notice = %t", user, model, tc.want)
			}
			if tc.want {
				out := a.Windows[0].RunsOutInMinutes
				if out == nil || user[0].RunsOutInMinutes != out || model[0].RunsOutIn != out ||
					user[0].UsedPercent == nil || *user[0].UsedPercent != 12 || model[0].Used != 12 ||
					user[0].DaysBegun != 2 || model[0].DaysBegun != 2 {
					t.Fatalf("user = %+v, model = %+v, want weekly facts and quota forecast", user, model)
				}
			}
		})
	}
}
