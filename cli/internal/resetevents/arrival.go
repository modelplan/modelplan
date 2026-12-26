// SPDX-License-Identifier: MIT
package resetevents

import (
	"encoding/json"
	"slices"
	"sort"
	"time"

	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

const (
	Arrived    = "arrived"
	NotArrived = "not_arrived"
	CannotTell = "cannot_tell"
	// Allow for a late post or a reset slightly ahead of a published window.
	earlyAllowance = 6 * time.Hour
)

type announcement struct {
	id, rawID   string
	post, start time.Time
}

// Assess assigns each observed restart once, even if its announcement has since
// expired or been replaced by a confirmation. A linked confirmation keeps the
// original announcement's clock. A completion alone supplies no lower bound.
func Assess(records []json.RawMessage, account *quota.Account, now time.Time) map[string]rows.ResetArrival {
	answers := map[string]rows.ResetArrival{}
	if account.Source != "codex" || len(records) == 0 {
		return answers
	}
	var events []announcement
	for _, raw := range records {
		var r record
		if json.Unmarshal(raw, &r) != nil || r.Provider != "openai" || r.EventType != "direct_reset_announced" ||
			(r.Status != "upstream-announced" && r.Status != "upstream-confirmed") ||
			r.PublishedAt.IsZero() || r.PublishedAt.After(now) ||
			(r.PlanIDs != nil && !slices.Contains(*r.PlanIDs, account.Plan)) {
			continue
		}
		id, ok := eventID(r)
		if !ok {
			continue
		}
		start := r.PublishedAt
		if r.Schedule != nil && !r.Schedule.From.IsZero() && r.Schedule.Precision != "deadline" {
			start = r.Schedule.From
		}
		events = append(events, announcement{id, r.ID, r.PublishedAt, start})
	}
	sort.Slice(events, func(i, j int) bool {
		if events[i].post.Equal(events[j].post) {
			return events[i].id < events[j].id
		}
		return events[i].post.Before(events[j].post)
	})
	observed, restarts := evidence(account, now)
	for _, event := range events {
		answer := rows.ResetArrival{State: CannotTell}
		if !observed.Before(event.post) {
			answer.State = NotArrived
			for i, at := range restarts {
				if at.Before(event.start.Add(-earlyAllowance)) {
					continue
				}
				answer.State, answer.ArrivedAt = Arrived, &at
				restarts = append(restarts[:i], restarts[i+1:]...)
				break
			}
		}
		answers[event.id] = answer
		answers[event.rawID] = answer
	}
	return answers
}

// evidence requires a current observation and a matching, earlier clock.
// Multiple windows starting together describe a single restart.
func evidence(account *quota.Account, now time.Time) (time.Time, []time.Time) {
	var restarts []time.Time
	var observed time.Time
	if !account.Stale {
		for _, w := range account.Windows {
			clock, ok := w.ResetClock()
			if !ok || w.Stale || !clock.Reset.After(now) || clock.At.After(now) || now.Sub(clock.At) > quota.ObservationFreshness {
				continue
			}
			var readings []quota.ResetReading
			for _, r := range account.ResetReadings {
				if r.Matches(w) {
					readings = append(readings, r)
				}
			}
			if len(readings) < 2 {
				continue
			}
			last := readings[len(readings)-1]
			if !last.At.Equal(clock.At) || !last.Reset.Equal(clock.Reset) {
				continue
			}
			if last.At.After(observed) {
				observed = last.At
			}
			for i := 1; i < len(readings); i++ {
				before, after := readings[i-1], readings[i]
				began := after.Reset.Add(-time.Duration(w.WindowMinutes) * time.Minute)
				// A regular rollover begins at the old deadline. Reject clock
				// jitter, future starts and changes predating the earlier read.
				if !before.At.IsZero() && before.Reset.After(before.At) && before.At.Before(began) && !began.After(after.At) && began.Before(before.Reset.Add(-time.Minute)) &&
					after.Reset.After(before.Reset.Add(time.Minute)) {
					restarts = append(restarts, began.UTC())
				}
			}
		}
	}
	slices.SortFunc(restarts, time.Time.Compare)
	restarts = slices.CompactFunc(restarts, time.Time.Equal)
	return observed, restarts
}

// AttachArrivals joins only the verified subscriptions present in this projection.
// A public record can be shown without a local reading, including on a first run.
func AttachArrivals(events []Event, records []json.RawMessage, projection rows.Projection, report quota.Report, now time.Time) {
	byRef := map[string]map[string]rows.ResetArrival{}
	for i := range report.Accounts {
		a := &report.Accounts[i]
		if a.Source == "codex" && a.Subscription != nil && a.Subscription.Status == "verified" && a.Subscription.Ref != "" {
			byRef[a.Subscription.Ref] = Assess(records, a, now)
		}
	}
	for i := range events {
		e := &events[i]
		if e.Kind == KindResetCredit {
			continue
		}
		for _, row := range projection.Rows {
			if row.ID != e.RowID {
				continue
			}
			for _, a := range row.Accounts {
				if a.SubscriptionRef == nil || *a.SubscriptionRef == "" || (len(e.PlanIDs) > 0 && !slices.Contains(e.PlanIDs, a.Plan.ID)) {
					continue
				}
				var answer rows.ResetArrival
				if row.ID == "codex" {
					answer = byRef[*a.SubscriptionRef][e.ID]
				}
				if answer.State == "" {
					answer.State = CannotTell
				}
				answer.SubscriptionRef = *a.SubscriptionRef
				e.Arrivals = append(e.Arrivals, answer)
			}
		}
	}
}
