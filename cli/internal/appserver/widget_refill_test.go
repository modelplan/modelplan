// SPDX-License-Identifier: MIT
package appserver

import (
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

func TestD875_WidgetRefillFollowsObservedCycle(t *testing.T) {
	reset := time.Date(2026, 12, 16, 8, 0, 0, 0, time.UTC)
	before, after, weekly := reset.Add(-time.Minute), reset.Add(time.Minute), reset.Add(7*24*time.Hour)
	stamp := Stamp{Epoch: "test"}
	view := func(id, ref string, at, until time.Time, left float64, estimated bool) rows.Projection {
		reason := rows.CodeOK
		if estimated {
			reason = rows.CodeEstimated
		}
		return rows.Projection{Rows: []rows.Row{{ID: "codex", State: rows.StateFresh, Reason: rows.Reason{Code: reason},
			Accounts: []rows.Account{{SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent,
				QuotaDisplay: []rows.QuotaDisplay{{LimitingWindowID: id}},
				Windows:      []rows.Window{{ID: id, Current: true, RemainingPercent: &left, ObservedAt: &at, ResetsAt: &until, ValidUntil: &until}}}},
		}}}
	}
	for _, tc := range []struct {
		name, window, account                         string
		read, deadline                                time.Time
		estimate, baseline, gap, changedConsent, want bool
	}{
		{"confirmed", "week", "one", after, weekly, false, true, false, false, true},
		{"clock gap", "week", "one", after, weekly, false, true, true, false, true},
		{"estimate", "week", "one", after, weekly, true, true, false, false, false},
		{"jitter", "week", "one", after, reset.Add(90 * time.Second), false, true, false, false, false},
		{"different window", "five-hour", "one", after, weekly, false, true, false, false, false},
		{"different account", "week", "two", after, weekly, false, true, false, false, false},
		{"clock only", "week", "one", before, reset, false, true, false, false, false},
		{"first observation or restart", "week", "one", after, weekly, false, false, false, false, false},
		{"consent change", "week", "one", after, weekly, false, true, false, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var tracker widgetRefills
			old := view("week", "one", before, reset, 5, false)
			if tc.baseline {
				tracker.apply(&old, stamp, before)
			}
			if tc.gap {
				gap := view("week", "one", before, reset, 5, false)
				gap.Rows[0].State = rows.StateStale
				account := &gap.Rows[0].Accounts[0]
				account.ValueState, account.Windows, account.QuotaDisplay = rows.ValueStateNone, nil, nil
				tracker.apply(&gap, stamp, reset)
				if account.WidgetRefill != nil {
					t.Fatal("a clock-only gap emitted a refill")
				}
			}
			currentStamp := stamp
			if tc.changedConsent {
				currentStamp.Generation++
			}
			fresh := view(tc.window, tc.account, tc.read, tc.deadline, 92, tc.estimate)
			tracker.apply(&fresh, currentStamp, after)
			check := func(got *rows.WidgetRefill) {
				t.Helper()
				if (got != nil) != tc.want || (got != nil && (got.WindowID != tc.window || !got.At.Equal(after))) {
					t.Fatalf("refill = %+v, want cue %t", got, tc.want)
				}
			}
			check(fresh.Rows[0].Accounts[0].WidgetRefill)
			repeated := view(tc.window, tc.account, tc.read, tc.deadline, 92, tc.estimate)
			tracker.apply(&repeated, currentStamp, after)
			check(repeated.Rows[0].Accounts[0].WidgetRefill)
			if wire.Project(fresh).Rows[0].Accounts[0].WidgetRefill != nil {
				t.Fatal("unnegotiated rows carried a widget refill")
			}
			negotiated := wire.ProjectWithEvents(fresh, nil, false, false, false, false, false, false, false, false, false, false, true)
			check(negotiated.Rows[0].Accounts[0].WidgetRefill)
		})
	}
}
