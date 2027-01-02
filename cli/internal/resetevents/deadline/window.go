// SPDX-License-Identifier: MIT
package deadline

import (
	"slices"
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

// earlyAllowance is how far ahead of a published time a reset may come and still be the announced one, the same margin as
// the arrival check in resetevents.
const earlyAllowance = 6 * time.Hour

// Window is the reset one window of an account is reckoned to (#4668), and the announcement it follows: nil where it is
// the window's regular reset. An announcement counts for a plan's own window over five hours, at the latest moment it
// names, while the account's own reading says that it has not arrived. Of several, the earliest counts.
func Window(now time.Time, rowID string, a rows.Account, w rows.Window, events []rows.ResetEvent) (*time.Time, *rows.ResetEvent) {
	at := w.ResetsAt
	var by *rows.ResetEvent
	if w.DurationSeconds == nil || *w.DurationSeconds <= 5*3600 || !rows.PlanWide(w) || w.OneTime || w.LimitKey == "mcp" || w.UsedCredits != nil {
		return at, nil
	}
	for i := range events {
		e := &events[i]
		if e.Status != "announced" || e.Kind == "reset_credit" || e.RowID != rowID || !e.ExpiresAt.After(now) ||
			len(e.PlanIDs) > 0 && !slices.Contains(e.PlanIDs, a.Plan.ID) || e.Schedule == nil ||
			slices.ContainsFunc(events, func(c rows.ResetEvent) bool { return c.Status == "confirmed" && c.Confirms == e.ID }) {
			continue
		}
		latest := Latest(e.Schedule.Precision, e.Schedule.From, e.Schedule.Through)
		if next, announced := Effective(now, at, latest, arrival(a, w, *e)); announced {
			at, by = next, e
		}
	}
	return at, by
}

// arrival is what the account's own reading says about one announcement. The arrival check answers for Codex, from its
// record of earlier readings. No other provider has that record: there, a current reading taken after the announcement,
// of a period that began before the announced reset could have come, shows that it has not arrived.
func arrival(a rows.Account, w rows.Window, e rows.ResetEvent) string {
	if a.SubscriptionRef != nil {
		for _, answer := range e.Arrivals {
			if answer.SubscriptionRef == *a.SubscriptionRef && (answer.State == Arrived || answer.State == NotArrived) {
				return answer.State
			}
		}
	}
	if e.Provider == "openai" || w.ResetMode != rows.ResetModeFixed || !w.Current || w.ObservedAt == nil || w.ResetsAt == nil ||
		w.ObservedAt.Before(e.PublishedAt) {
		return ""
	}
	earliest := e.Schedule.From
	if earliest.IsZero() || e.Schedule.Precision == "deadline" {
		earliest = e.PublishedAt
	}
	if !w.ResetsAt.Add(-time.Duration(*w.DurationSeconds) * time.Second).Before(earliest.Add(-earlyAllowance)) {
		return ""
	}
	return NotArrived
}
