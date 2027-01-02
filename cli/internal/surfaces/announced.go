// SPDX-License-Identifier: MIT
package surfaces

import (
	"slices"
	"time"

	"github.com/modelplan/modelplan/cli/internal/catalogue"
	"github.com/modelplan/modelplan/cli/internal/resetevents/deadline"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// announcement is one official reset ahead that is not yet confirmed. A date has no time of day.
type announcement struct {
	id       string
	at       time.Time
	dateOnly bool
	arrival  rows.ResetArrival
}

// announcements are those of this subscription within the strip's range, the earliest first. A confirmation that names an
// announcement replaces it, and a banked reset is no reset of a lane.
func (b *builder) announcements(m member) []announcement {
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
		next := announcement{id: e.ID, at: e.Schedule.Moment(b.in.Zone), dateOnly: e.Schedule.Precision == "date"}
		if next.dateOnly {
			next.at = b.announcedDay(*e.Schedule, next.at)
			if next.at.IsZero() {
				continue
			}
		}
		if m.account.SubscriptionRef != nil {
			for _, answer := range e.Arrivals {
				if answer.SubscriptionRef == *m.account.SubscriptionRef {
					next.arrival = answer
					break
				}
			}
		}
		today := next.dateOnly && !next.at.After(b.in.Now)
		if today || b.inRange(&next.at) {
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

// reset is the window's effective reset (#4668) and the announcement it follows, nil where it is the regular one. It
// wakes the caller when the announced one passes or lapses.
func (b *builder) reset(m member, w *rows.Window) (*time.Time, *rows.ResetEvent) {
	at, by := deadline.Window(b.in.Now, m.row.ID, m.account, *w, b.in.ResetEvents)
	if by != nil {
		b.wake(*at)
		b.wake(by.ExpiresAt)
	}
	return at, by
}

// wait is the reset a used-up window is waited for (#4668): an announced time that is at most a day ahead, and then the
// announcement it follows, else the regular one. A reading that is not current follows no announcement.
func (b *builder) wait(m member, w *rows.Window) (*time.Time, *rows.ResetEvent) {
	if !m.current() {
		return w.ResetsAt, nil
	}
	at, by := b.reset(m, w)
	if by == nil {
		return at, nil
	}
	b.wake(at.Add(-deadline.Lead))
	if at.Sub(b.in.Now) > deadline.Lead {
		return w.ResetsAt, nil
	}
	return at, by
}

// usedUpReturn is when a used-up subscription is back: the last of the waits of what is used up, and the announcement
// that moved it, nil where it is the regular return. It is unknown while one of them has no reset ahead.
func (b *builder) usedUpReturn(m member) (*time.Time, *rows.ResetEvent) {
	if m.blocker == nil || m.returnsAt == nil {
		return m.returnsAt, nil
	}
	var last *time.Time
	var moved *rows.ResetEvent
	for _, w := range m.plan() {
		if *w.RemainingPercent > 0 || w.Full {
			continue
		}
		at, by := b.wait(m, w)
		if at != nil && (last == nil || at.After(*last)) {
			last = at
		}
		if w == m.blocker {
			moved = by
		}
	}
	if last == nil || !last.Before(*m.returnsAt) {
		return m.returnsAt, nil
	}
	return last, moved
}

// announcedWait is the announced time that a used-up subscription waits for, as its line, its hover and its speech
// write it; false for the regular return. Where another used-up quota resets later by itself, the words still name the
// announcement, whose condition that return hangs on.
func (b *builder) announcedWait(m member) (rows.Text, bool) {
	if _, moved := b.usedUpReturn(m); moved == nil {
		return rows.Text{}, false
	}
	at, by := b.reset(m, m.blocker)
	return b.latestTime(*at, by), true
}

// endingAtWait is a used-up window as it is drawn: a copy that ends at its wait where that is an announced time, and
// the announcement it follows; else the window itself.
func (b *builder) endingAtWait(m member, w *rows.Window) (*rows.Window, *rows.ResetEvent) {
	if w == nil || w.RemainingPercent == nil || *w.RemainingPercent > 0 || w.Full || w.OneTime {
		return w, nil
	}
	at, by := b.wait(m, w)
	if by == nil {
		return w, nil
	}
	moved := *w
	moved.ResetsAt = at
	return &moved, by
}

// counted is a used-up member as its Glance row counts it: where an announced reset moves its return, its cells, its
// needle and its words count to the same time as its lane. Otherwise every time stays regular, because the row's hover
// and speech would say no condition.
func (b *builder) counted(m member) member {
	until, moved := b.usedUpReturn(m)
	if moved == nil {
		return m
	}
	m.returnsAt = until
	window, _ := b.endingAtWait(m, m.window)
	short, long := window, window
	if m.short != m.window {
		short, _ = b.endingAtWait(m, m.short)
	}
	if m.long != m.window {
		long, _ = b.endingAtWait(m, m.long)
	}
	m.window, m.short, m.long = window, short, long
	return m
}

// latestTime is the latest moment an announcement names, as the sentence writes it; of a date only the day.
func (b *builder) latestTime(at time.Time, by *rows.ResetEvent) rows.Text {
	if by.Schedule.Precision == "date" {
		return b.announcedTime(announcement{at: at.AddDate(0, 0, -1), dateOnly: true})
	}
	return b.glanceTime(at, false)
}

// A lane marks the middle of a range. The conclusion uses the latest moment,
// including when the midpoint is already past.
func (b *builder) tightDeadline(m *member) (*time.Time, *rows.ResetEvent) {
	if !m.current() {
		return nil, nil
	}
	w := m.window
	if m.blocker != nil {
		w = m.blocker
	} else if m.risk() {
		w = m.forecast
	}
	if w == nil || m.blocker == nil && (w.Forecast == nil || w.Forecast.Pace != "tight") {
		return nil, nil
	}
	at, by := b.reset(*m, w)
	if by == nil {
		return nil, nil
	}
	b.wake(at.Add(-deadline.Lead))
	if at.Sub(b.in.Now) > deadline.Lead {
		return nil, nil
	}
	return at, by
}

// announcedTime is the time of an announcement; of a date only the day.
func (b *builder) announcedTime(a announcement) rows.Text {
	if !a.dateOnly {
		return b.glanceTime(a.at, false)
	}
	local, days := a.at.In(b.in.Zone), -b.daysSince(a.at)
	switch {
	case days == 0:
		// #4288: by its weekday today would read as the same day next week, which the seven days ahead end on.
		return todayText
	case days >= -6 && days <= 6:
		return text("周"+weekdaysZH[local.Weekday()], local.Format("Mon"))
	}
	return text(local.Format("1月2日"), local.Format("Jan 2"))
}

// confirmedReset selects the newest confirmed extra reset for a visible plan.
func (b *builder) confirmedReset(list []member) (*member, rows.Text) {
	var latest time.Time
	var resetAt *time.Time
	var subject *member
	for _, e := range b.in.ResetEvents {
		if e.Status != "confirmed" || e.Kind == "reset_credit" || !e.ExpiresAt.After(b.in.Now) {
			continue
		}
		phase := e.PublishedAt
		if e.ConfirmedAt != nil {
			phase = *e.ConfirmedAt
		}
		if phase.After(b.in.Now) || subject != nil && !phase.After(latest) {
			continue
		}
		if i := slices.IndexFunc(list, func(m member) bool {
			return m.hasQuota() && m.row.ID == e.RowID && (len(e.PlanIDs) == 0 || slices.Contains(e.PlanIDs, m.account.Plan.ID))
		}); i >= 0 {
			subject = &list[i]
			latest = phase
			resetAt = e.ResetTime(subject.account.SubscriptionRef)
			b.wake(e.ExpiresAt)
		}
	}
	if subject == nil {
		return nil, rows.Text{}
	}
	en, zh := catalogue.Message{Key: "reset.confirmed"}, catalogue.Message{Key: "reset.confirmed"}
	if resetAt != nil && !resetAt.After(b.in.Now) {
		clock := b.glanceTime(*resetAt, false)
		en, zh = catalogue.Message{Key: "reset.confirmedAt", Params: map[string]any{"time": clock.EN}}, catalogue.Message{Key: "reset.confirmedAt", Params: map[string]any{"time": clock.ZH}}
	}
	english, _ := en.Text("en")
	chinese, _ := zh.Text("zh-CN")
	return subject, text(chinese, english)
}
