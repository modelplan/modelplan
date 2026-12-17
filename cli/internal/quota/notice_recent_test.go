// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"testing"
	"time"
)

func TestWeeklyRecentPace(t *testing.T) {
	now := time.Date(2026, 1, 2, 12, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name                       string
		remaining                  time.Duration
		threeHoursAgo, halfHourAgo float64
		noRate, stale, want        bool
	}{
		{name: "fast and early", remaining: 5 * 24 * time.Hour, threeHoursAgo: 4, halfHourAgo: 10, want: true},
		{name: "only a day early", remaining: 46 * time.Hour, threeHoursAgo: 4, halfHourAgo: 10},
		{name: "fast but lasting", remaining: 6 * time.Hour, threeHoursAgo: 4, halfHourAgo: 10},
		{name: "early but quiet over three hours", remaining: 5 * 24 * time.Hour, threeHoursAgo: 11, halfHourAgo: 11},
		{name: "fast hour followed by a quiet hour", remaining: 5 * 24 * time.Hour, threeHoursAgo: 4, halfHourAgo: 12},
		{name: "no recent rate", remaining: 5 * 24 * time.Hour, noRate: true},
		{name: "stale", remaining: 5 * 24 * time.Hour, threeHoursAgo: 4, halfHourAgo: 10, stale: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			reset, observed, used := now.Add(tc.remaining), now, 12.0
			if tc.stale {
				observed = now.Add(-2 * time.Hour)
			}
			w := Window{Kind: "weekly", WindowMinutes: 10080, ResetsAt: &reset, ObservedAt: observed, UsedPercent: &used}
			if !tc.noRate {
				w.addSample(Sample{At: observed.Add(-3 * time.Hour), Used: tc.threeHoursAgo, ResetsAt: &reset})
				w.addSample(Sample{At: observed.Add(-30 * time.Minute), Used: tc.halfHourAgo, ResetsAt: &reset})
			}
			evalWindow(&w, now)
			facts, ok := w.WeeklyFacts(now)
			if got := ok && facts.TooFast(); got != tc.want {
				t.Fatalf("weekly pace notice = %t, want %t", got, tc.want)
			}
			if !tc.want {
				return
			}
			data, err := json.Marshal(w)
			if err != nil {
				t.Fatal(err)
			}
			var reading struct {
				RecentPercentPerHour *float64 `json:"recentPercentPerHour"`
				RunsOutInMinutes     *int     `json:"runsOutInMinutes"`
			}
			if err := json.Unmarshal(data, &reading); err != nil {
				t.Fatal(err)
			}
			if reading.RecentPercentPerHour == nil || *reading.RecentPercentPerHour != 4 ||
				reading.RunsOutInMinutes == nil || facts.RunsOutIn == nil || *reading.RunsOutInMinutes != *facts.RunsOutIn {
				t.Fatalf("notice forecast %v differs from window JSON %s", deref(facts.RunsOutIn), data)
			}
		})
	}
}
