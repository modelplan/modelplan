// SPDX-License-Identifier: MIT
package advise

import (
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/quota"
)

// IsPaceWarning: the user-only factual warnings (window_pace_warning, window_near_warning).
// They do not change headroom, configure a harness, arm switch-back advice or enter the
// model's task brief.
func IsPaceWarning(t string) bool { return t == WindowPace || t == WindowNear }

// paceEvents are the user-only warnings, by the same rule as the model's notices (D889): the
// weekly window ahead of its even share, running out early at a sustained recent pace,
// or nearly out. The 5-hour window warns when half is used and it runs out at least
// an hour before reset. Each window warns at most once per cycle.
func paceEvents(a *quota.Account, state *State, now time.Time) []Event {
	var out []Event
	if a.Stale {
		return nil
	}
	for i := range a.Windows {
		w := &a.Windows[i]
		if !a.InPool(w) || w.UsedPercent == nil || w.ResetsAt == nil || w.ResetsInMinutes == nil {
			continue
		}
		reset := w.ResetsAt.UTC()
		add := func(typ string, runout *int, f *quota.WeeklyFacts) {
			key := windowKey(typ, a, w)
			if state != nil && (paceSeen(state, key, reset) ||
				w.Kind == "weekly" && paceSeen(state, OtherWeeklyPaceKey(key), reset)) {
				return
			}
			e := Event{Type: typ, Key: key, Severity: "warn", Source: a.Source,
				Plan: a.Plan, Window: w.Kind, Limit: a.SafeLimit(w.Limit), At: &reset,
				InMinutes: minutesUntil(reset, now), RemainingPercent: w.RemainingPercent, RunsOutInMinutes: runout}
			if f != nil {
				used := f.Used
				e.UsedPercent, e.DaysBegun, e.DaysTotal = &used, f.DaysBegun, f.DaysTotal
				e.RecentPace = f.RecentRunout != nil
			}
			out = append(out, e)
		}
		switch w.Kind {
		case "five_hour":
			if r := w.FiveHourRunout(now); r != nil {
				add(WindowPace, r, nil)
			}
		case "weekly":
			if f, ok := w.WeeklyFacts(now); ok {
				switch {
				case f.RecentRunout != nil:
					add(WindowPace, f.RecentRunout, &f)
				case f.TooFast():
					add(WindowPace, f.RunsOutIn, &f)
				case f.NearlyOut():
					add(WindowNear, f.RunsOutIn, &f)
				}
			}
		}
	}
	return out
}

// OtherWeeklyPaceKey pairs the two stored warning keys for the same weekly cycle.
func OtherWeeklyPaceKey(key string) string {
	if strings.HasPrefix(key, WindowNear+"|") {
		return WindowPace + "|" + PaceGroup(key)
	}
	return WindowNear + "|" + PaceGroup(key)
}

// PaceGroup is the key of a pace notice without its type: the tool, plan, window and reset of
// the cycle it belongs to, so the notices of one cycle can be claimed together.
func PaceGroup(key string) string {
	if i := strings.Index(key, "|"); i >= 0 {
		return key[i+1:]
	}
	return key
}

func paceSeen(state *State, key string, reset time.Time) bool {
	scope := key[:strings.LastIndex(key, "|")+1]
	for seen := range state.Seen {
		if !strings.HasPrefix(seen, scope) {
			continue
		}
		previous, err := time.Parse(time.RFC3339, strings.TrimPrefix(seen, scope))
		if delta := reset.Sub(previous); err == nil && delta > -2*time.Minute && delta < 2*time.Minute {
			return true
		}
	}
	return false
}
