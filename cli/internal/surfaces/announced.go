// SPDX-License-Identifier: MIT
package surfaces

import (
	"slices"
	"time"

	"github.com/modelplan/modelplan/cli/internal/resetevents/deadline"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// announcement is one official reset ahead that is not yet confirmed. A date has no time of day.
type announcement struct {
	at       time.Time
	dateOnly bool
	through  time.Time
	arrival  rows.ResetArrival
}

// announcements are those of this subscription within the strip's range, the earliest first. A confirmation that names an
// announcement replaces it, and a banked reset is no reset of a lane.
func (b *builder) announcements(m member) []announcement {
	return b.scheduled(m, false)
}

func (b *builder) scheduled(m member, deadlines bool) []announcement {
	out := []announcement{}
	if !m.hasQuota() {
		return out
	}
	for _, e := range b.in.ResetEvents {
		if e.Status != "announced" || e.Kind == "reset_credit" || e.RowID != m.row.ID || !e.ExpiresAt.After(b.in.Now) ||
			len(e.PlanIDs) > 0 && !slices.Contains(e.PlanIDs, m.account.Plan.ID) || e.Schedule == nil || e.Schedule.From.IsZero() ||
			slices.ContainsFunc(b.in.ResetEvents, func(c rows.ResetEvent) bool { return c.Status == "confirmed" && c.Confirms == e.ID }) {
			continue
		}
		b.wake(e.ExpiresAt)
		next := announcement{at: b.moment(*e.Schedule), dateOnly: e.Schedule.Precision == "date"}
		if next.at.IsZero() {
			continue
		}
		if m.account.SubscriptionRef != nil {
			for _, answer := range e.Arrivals {
				if answer.SubscriptionRef == *m.account.SubscriptionRef {
					next.arrival = answer
					break
				}
			}
		}
		if !next.dateOnly && e.Provider == "openai" && e.Kind == "direct_reset" {
			next.through = e.Schedule.Through
		}
		today := next.dateOnly && !next.at.After(b.in.Now)
		if deadlines || today || b.inRange(&next.at) {
			out = append(out, next)
		}
	}
	slices.SortFunc(out, func(x, y announcement) int { return x.at.Compare(y.at) })
	return out
}

func (b *builder) localMidnight(at time.Time) time.Time {
	y, m, d := at.In(b.in.Zone).Date()
	return time.Date(y, m, d, 0, 0, 0, 0, b.in.Zone)
}

// announcedDay keeps the midpoint's local day visible until the window ends.
// A legacy single marker covers that whole day.
func (b *builder) announcedDay(s rows.ResetSchedule, day time.Time) time.Time {
	end := s.Through
	if end.IsZero() || end.Equal(s.From) {
		end = day.AddDate(0, 0, 1)
	}
	if !end.After(b.in.Now) {
		return time.Time{}
	}
	b.wake(end)
	if day.After(b.in.Now) {
		return day
	}
	today := b.localMidnight(b.in.Now)
	b.wake(today.AddDate(0, 0, 1))
	return today
}

// moment places a date on its local day, an exact deadline to the minute, else the
// middle of the window on the day's half-hour grid.
func (b *builder) moment(s rows.ResetSchedule) time.Time {
	at := s.From
	if !s.Through.IsZero() {
		at = at.Add(s.Through.Sub(s.From) / 2)
	}
	start := b.localMidnight(at)
	if s.Precision == "date" {
		return b.announcedDay(s, start)
	}
	if s.Precision == "deadline" && s.Through.Equal(s.From) {
		return s.From
	}
	return start.Add(at.Sub(start).Truncate(30 * time.Minute))
}

// nextAnnouncement is the earliest one of a subscription with a current reading, and whose it is.
func (b *builder) nextAnnouncement(list []member) (whose *member, next announcement) {
	for i := range list {
		if !list[i].current() {
			continue
		}
		for _, a := range b.announcements(list[i]) {
			if a.arrival.State != deadline.Arrived && (whose == nil || a.at.Before(next.at)) {
				whose, next = &list[i], a
			}
		}
	}
	return whose, next
}

// A lane marks the middle of a range. The conclusion uses its deadline,
// including when the midpoint is already past.
func (b *builder) tightDeadline(m *member) time.Time {
	if !m.current() {
		return time.Time{}
	}
	w := m.window
	if m.blocker != nil {
		w = m.blocker
	} else if m.risk() {
		w = m.forecast
	}
	if w == nil || w.DurationSeconds == nil || *w.DurationSeconds <= 5*3600 ||
		(m.blocker == nil && (w.Forecast == nil || w.Forecast.Pace != "tight")) {
		return time.Time{}
	}
	var earliest time.Time
	for _, a := range b.scheduled(*m, true) {
		if a.through.IsZero() {
			continue
		}
		b.wake(a.through.Add(-deadline.Lead))
		if deadline.Upcoming(b.in.Now, a.through, w.ResetsAt, a.arrival.State) &&
			(earliest.IsZero() || a.through.Before(earliest)) {
			earliest = a.through
		}
	}
	b.wake(earliest)
	return earliest
}

// announcedTime is the time of an announcement; of a date only the day.
func (b *builder) announcedTime(a announcement) rows.Text {
	if !a.dateOnly {
		return b.glanceTime(a.at, false)
	}
	local := a.at.In(b.in.Zone)
	if days := -b.daysSince(a.at); days >= -6 && days <= 6 {
		return text("周"+weekdaysZH[local.Weekday()], local.Format("Mon"))
	}
	return text(local.Format("1月2日"), local.Format("Jan 2"))
}

// confirmedReset selects the newest confirmed extra reset for a visible plan.
func (b *builder) confirmedReset(list []member) (*member, rows.Text) {
	var latest time.Time
	var subject *member
	for _, e := range b.in.ResetEvents {
		if e.Status != "confirmed" || e.Kind == "reset_credit" || e.ConfirmedAt == nil || e.ConfirmedAt.After(b.in.Now) || !e.ExpiresAt.After(b.in.Now) || !e.ConfirmedAt.After(latest) {
			continue
		}
		if i := slices.IndexFunc(list, func(m member) bool {
			return m.hasQuota() && m.row.ID == e.RowID && (len(e.PlanIDs) == 0 || slices.Contains(e.PlanIDs, m.account.Plan.ID))
		}); i >= 0 {
			subject = &list[i]
			latest = *e.ConfirmedAt
			b.wake(e.ExpiresAt)
		}
	}
	if subject == nil {
		return nil, rows.Text{}
	}
	return subject, wordf("%s 额外重置（已确认）", "extra reset %s (confirmed)", b.glanceTime(latest, false))
}
