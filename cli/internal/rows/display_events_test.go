// SPDX-License-Identifier: MIT
package rows

import (
	"testing"
	"time"
)

func TestDisplayEventsFollowQuotaTimeline(t *testing.T) {
	row, account := q2Base()
	account.Windows[1].Forecast = q2Forecast(time.Hour)
	mcp := q2Window("mcp", RoleMonthly, 30*86400, 0, 4*time.Hour)
	mcp.LimitKey = "mcp"
	scoped := q2Window("scoped", RoleWeekly, 7*86400, 0, 5*time.Hour)
	scoped.PoolKey = "other"
	account.Windows = append(account.Windows, mcp, scoped)
	account.QuotaDisplay = quotaTimeline(row, account, q2Now)
	row.Accounts = []Account{account}
	projected := WithDisplayEvents([]Row{row}, nil, q2Now)
	if account.QuotaDisplay[0].Events != nil || row.Accounts[0].QuotaDisplay[0].Events != nil {
		t.Fatal("negotiated events leaked into the shared projection")
	}
	timeline := projected[0].Accounts[0].QuotaDisplay
	first := *timeline[0].Events
	if len(first) != 2 || first[0].Kind != EventForecast || first[0].WindowID != "w" ||
		first[0].Status != EventEstimate || first[0].Priority != 1 || !first[0].At.Equal(*q2In(time.Hour)) ||
		!first[0].ExpiresAt.Equal(*timeline[1].From) || first[1].Kind != EventReset || first[1].WindowID != "w" {
		t.Fatalf("plan events: %+v", first)
	}
	if timeline[1].Events != nil {
		t.Fatal("stale timeline still has candidates")
	}
}

func TestDisplayEventsRestoreAndOverage(t *testing.T) {
	row, account := q2Base()
	account.Windows[0].RemainingPercent = ptr(0.0)
	account.Windows[1].Forecast = q2Forecast(time.Hour)
	events := func() []DisplayEventCandidate {
		return displayEvents(row.ID, account, decideQuota(row, account, q2Now), nil, q2Now, nil)
	}
	if got := events(); len(got) != 2 || got[0].Kind != EventRestore || !got[0].At.Equal(*q2In(72 * time.Hour)) {
		t.Fatalf("the week runs out before the session resets: %+v", got)
	}
	account.Windows[0].ResetsAt = nil
	if got := events(); len(got) != 1 || got[0].Kind != EventReset {
		t.Fatalf("unknown reset cannot restore the plan: %+v", got)
	}
	account.Windows[0].Full, account.Windows[0].ResetsAt = true, q2In(2*time.Hour)
	if got := events(); len(got) != 3 || got[0].Kind != EventOverage || got[1].Kind != EventForecast {
		t.Fatalf("overage does not block a forecast: %+v", got)
	}
}

func TestDisplayEventsPublicationPlanAndExpiry(t *testing.T) {
	row, account := q2Base()
	account.Plan.ID = "pro"
	notice := ResetEvent{RowID: row.ID, ID: "one", Status: "announced", PlanIDs: []string{"pro"}, ExpiresAt: *q2In(5 * time.Minute),
		Schedule: &ResetSchedule{Precision: "deadline", From: *q2In(time.Hour), Through: *q2In(time.Hour)}}
	expired, other, confirmed := notice, notice, notice
	expired.ID, expired.ExpiresAt = "old", q2Now
	other.ID, other.PlanIDs = "other", []string{"team"}
	confirmed.ID, confirmed.Status, confirmed.Confirms = "confirmation", "confirmed", notice.ID
	events := func(notices ...ResetEvent) []DisplayEventCandidate {
		return displayEvents(row.ID, account, decideQuota(row, account, q2Now), notices, q2Now, nil)
	}
	if got := events(expired, other, notice); len(got) != 2 || got[1].Kind != EventAnnounced ||
		got[1].Priority != 2 || !got[1].ExpiresAt.Equal(notice.ExpiresAt) {
		t.Fatalf("announcement: %+v", got)
	}
	if got := events(notice, confirmed); len(got) != 2 || got[1].Kind != EventConfirmed || got[1].Priority != 0 {
		t.Fatalf("confirmation: %+v", got)
	}
	ref := "0123456789abcdef"
	account.SubscriptionRef = &ref
	arrived := notice
	arrived.Arrivals = []ResetArrival{{SubscriptionRef: ref, State: "arrived"}}
	if got := events(arrived); len(got) != 1 {
		t.Fatalf("arrived: %+v", got)
	}
	for _, answer := range []ResetArrival{{SubscriptionRef: ref, State: "not_arrived"}, {SubscriptionRef: "fedcba9876543210", State: "arrived"}} {
		arrived.Arrivals = []ResetArrival{answer}
		if got := events(arrived); len(got) != 2 {
			t.Fatalf("waiting: %+v", got)
		}
	}
}

func TestDisplayEventsLocalDay(t *testing.T) {
	zone, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	local := func(day, hour, minute int) time.Time {
		return time.Date(2026, time.March, day, hour, minute, 0, 0, zone)
	}
	for _, tc := range []struct {
		name, precision string
		start, end, now time.Time
	}{
		{"noon", "date", local(7, 0, 0), local(8, 0, 0), local(7, 12, 0)},
		{"last minute", "date", local(7, 0, 0), local(8, 0, 0), local(7, 23, 59)},
		{"next midnight", "date", local(7, 0, 0), local(8, 0, 0), local(8, 0, 0)},
		{"spring forward", "date", local(8, 0, 0), local(9, 0, 0), local(8, 23, 59)},
		{"after spring forward", "date", local(8, 0, 0), local(9, 0, 0), local(9, 0, 0)},
		{"exact before", "deadline", local(7, 12, 42), local(7, 12, 42), local(7, 12, 41)},
		{"exact at", "deadline", local(7, 12, 42), local(7, 12, 42), local(7, 12, 42)},
		{"window at midpoint", "window", local(7, 12, 0), local(7, 12, 0), local(7, 12, 0)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			schedule := &ResetSchedule{Precision: tc.precision, From: tc.start.UTC(), Through: tc.end.UTC()}
			if tc.precision == "window" {
				schedule.From, schedule.Through = tc.start.Add(-time.Hour), tc.start.Add(time.Hour)
			}
			notice := ResetEvent{RowID: "codex", Status: "announced", ExpiresAt: tc.end.Add(time.Hour), Schedule: schedule}
			account := Account{ValueState: ValueStateCurrent, QuotaDisplay: []QuotaDisplay{{State: QuotaStateNormal}}}
			projected := WithDisplayEvents([]Row{{ID: notice.RowID, Accounts: []Account{account}}}, []ResetEvent{notice}, tc.now)
			events := *projected[0].Accounts[0].QuotaDisplay[0].Events
			if !tc.now.Before(tc.end) {
				if len(events) != 0 {
					t.Fatalf("expired at %v: %+v", tc.now, events)
				}
				return
			}
			if len(events) != 1 || !events[0].At.Equal(tc.start) || !events[0].ExpiresAt.Equal(tc.end) || events[0].DateOnly != (tc.precision == "date") {
				t.Fatalf("at %v: %+v", tc.now, events)
			}
		})
	}
}

func TestDisplayEventsConfirmedDateAtNoon(t *testing.T) {
	start := time.Date(2026, time.December, 30, 0, 0, 0, 0, time.FixedZone("local", 8*3600))
	notice := ResetEvent{RowID: "codex", Status: "confirmed", ExpiresAt: start.AddDate(0, 0, 2),
		Schedule: &ResetSchedule{Precision: "date", From: start, Through: start.AddDate(0, 0, 1)}}
	events := displayEvents("codex", Account{}, QuotaDisplay{}, []ResetEvent{notice}, start.Add(12*time.Hour), nil)
	if len(events) != 0 {
		t.Fatalf("confirmed date survives its moment: %+v", events)
	}
}
