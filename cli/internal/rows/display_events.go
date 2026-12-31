// SPDX-License-Identifier: MIT
package rows

import (
	"slices"
	"time"
)

// WithDisplayEvents enriches only a negotiated cockpit projection, leaving the shared
// snapshot and subscription copies alone. Never truncate a candidate list: if a large
// timeline exhausts the reply budget, the client uses its adapter for that whole entry.
func WithDisplayEvents(input []Row, notices []ResetEvent, now time.Time) []Row {
	out := slices.Clone(input)
	budget := 1024
	for i := range out {
		row := &out[i]
		row.Accounts = slices.Clone(row.Accounts)
		for j := range row.Accounts {
			account := &row.Accounts[j]
			if account.Kind == AccountKindAPI || account.ValueState != ValueStateCurrent {
				continue
			}
			timeline := slices.Clone(account.QuotaDisplay)
			account.QuotaDisplay = timeline
			for index := range timeline {
				display := &timeline[index]
				if display.State != QuotaStateNormal && display.State != QuotaStateRunsOut && display.State != QuotaStateUsedUp {
					continue
				}
				start := now
				if display.From != nil && display.From.After(start) {
					start = *display.From
				}
				var until *time.Time
				if index+1 < len(timeline) {
					until = timeline[index+1].From
					if until != nil && !until.After(start) {
						continue
					}
				}
				candidates := displayEvents(row.ID, *account, *display, notices, start.In(now.Location()), until)
				if len(candidates) <= 256 && len(candidates) <= budget {
					display.Events = &candidates
					budget -= len(candidates)
				}
			}
		}
	}
	return out
}

type eventWindow struct {
	Window
	runOut *time.Time
}

// A block ends at the first reset after which no overlapping hard limit still applies.
func restoreTime(windows []eventWindow, now time.Time) *time.Time {
	var first *time.Time
	for _, candidate := range windows {
		at := candidate.ResetsAt
		if at == nil || !at.After(now) || first != nil && !at.Before(*first) {
			continue
		}
		blocked := slices.ContainsFunc(windows, func(w eventWindow) bool {
			finished := w.ResetsAt != nil && w.ResetsAt.After(now) && !at.Before(*w.ResetsAt)
			return !w.Full && !finished && (*w.RemainingPercent == 0 || w.runOut != nil && !at.Before(*w.runOut))
		})
		if !blocked {
			first = at
		}
	}
	return first
}

func displayEvents(tool string, account Account, display QuotaDisplay, notices []ResetEvent, now time.Time, until *time.Time) []DisplayEventCandidate {
	events := []DisplayEventCandidate{}
	add := func(kind DisplayEventKind, at *time.Time, id string, expires *time.Time, dateOnly bool) {
		if at == nil {
			return
		}
		end := *at
		if dateOnly && kind == EventAnnounced {
			end = end.AddDate(0, 0, 1)
		}
		for _, limit := range []*time.Time{until, expires} {
			if limit != nil && limit.Before(end) {
				end = *limit
			}
		}
		if !end.After(now) {
			return
		}
		status, priority := EventMeasured, 0
		switch kind {
		case EventForecast:
			status, priority = EventEstimate, 1
		case EventAnnounced:
			status, priority = EventPending, 2
		}
		events = append(events, DisplayEventCandidate{Kind: kind, Status: status, Priority: priority,
			At: at.UTC(), ExpiresAt: end.UTC(), WindowID: id, DateOnly: dateOnly})
	}

	// A current zero can block the plan or start overage. Overage ends only when every
	// exhausted plan window has a current value, allows overage and has reset.
	var windows []eventWindow
	var back *time.Time
	blocked, overage := false, true
	for _, w := range account.Windows {
		if !PlanWide(w) || (w.Role == RoleMonthly && w.LimitKey == "mcp") || w.RemainingPercent == nil {
			continue
		}
		index := slices.IndexFunc(display.Windows, func(shown QuotaWindowDisplay) bool { return shown.ID == w.ID })
		if index < 0 {
			continue
		}
		shown := display.Windows[index]
		if shown.State == QuotaStateStale || shown.State == QuotaStateFailed {
			if *w.RemainingPercent == 0 {
				overage = false
			}
			continue
		}
		windows = append(windows, eventWindow{w, shown.RunsOutAt})
		if *w.RemainingPercent == 0 {
			blocked = blocked || !w.Full
			if !w.Full || w.ResetsAt == nil || !w.ResetsAt.After(now) {
				overage = false
			} else if back == nil || w.ResetsAt.After(*back) {
				back = w.ResetsAt
			}
		}
	}
	var restore *time.Time
	if blocked && !slices.ContainsFunc(windows, func(w eventWindow) bool {
		return !w.Full && *w.RemainingPercent == 0 && (w.ResetsAt == nil || !w.ResetsAt.After(now))
	}) {
		restore = restoreTime(windows, now)
		add(EventRestore, restore, "", nil, false)
	}
	for _, w := range windows {
		if !blocked {
			add(EventForecast, w.runOut, w.ID, nil, false)
		}
		if w.ResetsAt == nil || restore != nil && !w.Full && *w.RemainingPercent == 0 && restore.Equal(*w.ResetsAt) {
			continue
		}
		if overage && back != nil && *w.RemainingPercent == 0 && back.Equal(*w.ResetsAt) {
			add(EventOverage, w.ResetsAt, w.ID, nil, false)
		} else if w.runOut != nil || w.DurationSeconds != nil && *w.DurationSeconds >= 86400 {
			add(EventReset, w.ResetsAt, w.ID, nil, false)
		}
	}
	for _, event := range notices {
		if event.Kind == "reset_credit" || event.RowID != tool || event.Schedule == nil ||
			len(event.PlanIDs) > 0 && !slices.Contains(event.PlanIDs, account.Plan.ID) {
			continue
		}
		kind := EventAnnounced
		if event.Status == "confirmed" {
			kind = EventConfirmed
		} else if slices.ContainsFunc(notices, func(other ResetEvent) bool {
			return other.Status == "confirmed" && other.Confirms == event.ID
		}) {
			continue
		}
		// The strip and the conclusion agree: an account's arrived reset is no longer ahead of it.
		if account.SubscriptionRef != nil && slices.ContainsFunc(event.Arrivals, func(answer ResetArrival) bool {
			return answer.SubscriptionRef == *account.SubscriptionRef && answer.State == "arrived"
		}) {
			continue
		}
		at := event.Schedule.Moment(now.Location())
		add(kind, &at, "", &event.ExpiresAt, event.Schedule.Precision == "date")
	}
	return events
}
