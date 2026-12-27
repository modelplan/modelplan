// SPDX-License-Identifier: MIT
package surfaces

import (
	"slices"
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

// announcement is one official reset ahead that is not yet confirmed. A date has no time of day.
type announcement struct {
	at       time.Time
	dateOnly bool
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
		next := announcement{at: e.Schedule.Moment(b.in.Zone), dateOnly: e.Schedule.Precision == "date"}
		if b.inRange(&next.at) {
			out = append(out, next)
		}
	}
	slices.SortFunc(out, func(x, y announcement) int { return x.at.Compare(y.at) })
	return out
}

// nextAnnouncement is the earliest one of a subscription with a current reading, and whose it is.
func (b *builder) nextAnnouncement(list []member) (whose *member, next announcement) {
	for i := range list {
		if !list[i].current() {
			continue
		}
		if found := b.announcements(list[i]); len(found) > 0 && (whose == nil || found[0].at.Before(next.at)) {
			whose, next = &list[i], found[0]
		}
	}
	return whose, next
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
func (b *builder) confirmedReset(list []member) rows.Text {
	var latest time.Time
	for _, e := range b.in.ResetEvents {
		if e.Status != "confirmed" || e.Kind == "reset_credit" || e.ConfirmedAt == nil || e.ConfirmedAt.After(b.in.Now) || !e.ExpiresAt.After(b.in.Now) || !e.ConfirmedAt.After(latest) {
			continue
		}
		if slices.ContainsFunc(list, func(m member) bool {
			return m.hasQuota() && m.row.ID == e.RowID && (len(e.PlanIDs) == 0 || slices.Contains(e.PlanIDs, m.account.Plan.ID))
		}) {
			latest = *e.ConfirmedAt
			b.wake(e.ExpiresAt)
		}
	}
	if latest.IsZero() {
		return rows.Text{}
	}
	return wordf("%s 额外重置（已确认）", "extra reset %s (confirmed)", b.glanceTime(latest, false))
}
