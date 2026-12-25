// SPDX-License-Identifier: MIT
package surfaces

import (
	"slices"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

type outage struct{ from, until *time.Time } // no until: not back within what is known

// inRange: the strip draws this instant now. It wakes the caller when that changes, at either end.
func (b *builder) inRange(at *time.Time) bool {
	if at == nil || !at.After(b.in.Now) {
		return false
	}
	b.wake(at.Add(-b.reach()))
	b.wake(*at)
	return at.Sub(b.in.Now) <= b.reach()
}

// lane is one subscription on the time strip. It reads the same run-out and return as the row and the sentence.
func (b *builder) lane(m member) *wire.SurfaceLane {
	if !m.hasQuota() {
		return nil
	}
	out := b.bands(m, b.outages(m))
	for _, w := range m.account.Windows {
		shown := slices.ContainsFunc(m.Windows, func(d rows.QuotaWindowDisplay) bool { return d.ID == w.ID })
		long := w.DurationSeconds != nil && *w.DurationSeconds > 86_400
		if shown && long && planWindow(w) && b.inRange(w.ResetsAt) && !slices.ContainsFunc(out.Resets, w.ResetsAt.Equal) {
			out.Resets = append(out.Resets, w.ResetsAt.UTC())
		}
	}
	slices.SortFunc(out.Resets, time.Time.Compare)
	return out
}

// hasQuota: a subscription with a quota window. A prepaid balance, ZCode's count of MCP calls alone and a tool that was
// never read have none, and no lane.
func (m member) hasQuota() bool {
	return m.tool == toolNone && !m.api() && slices.ContainsFunc(m.account.Windows, func(w rows.Window) bool { return !mcpCount(w) })
}

// bands draws the outages from now to the end of the strip, with the announced resets of the subscription. A segment
// says when it ends, and the last one when the quota is back past the strip; an old reading says no time.
func (b *builder) bands(m member, outages []outage) *wire.SurfaceLane {
	out := &wire.SurfaceLane{Bands: []wire.SurfaceBand{}, Resets: []time.Time{}}
	timed := func(band wire.SurfaceBand, at time.Time, forecast bool) wire.SurfaceBand {
		if !m.old() {
			band.Time, band.TimeShort = b.laneTime(at, forecast)
		}
		return band
	}
	usable := true
	var beyond *time.Time
	for _, o := range outages {
		if o.from != nil {
			if !b.inRange(o.from) {
				break
			}
			// A usable segment ends at a projected run-out.
			out.Bands = append(out.Bands, timed(wire.SurfaceBand{Usable: true, Until: o.from}, *o.from, true))
		}
		usable = false
		if !b.inRange(o.until) {
			beyond = o.until
			break
		}
		out.Bands = append(out.Bands, timed(wire.SurfaceBand{Usable: false, Until: o.until}, *o.until, false))
		usable = true
	}
	last := wire.SurfaceBand{Usable: usable}
	if beyond != nil && beyond.After(b.in.Now) {
		last = timed(last, *beyond, false)
	}
	out.Bands = append(out.Bands, last)
	for _, a := range b.announcements(m) {
		out.Announced = append(out.Announced, a.at.UTC())
	}
	return out
}

// laneTime is the end of a segment: the time as the sentence writes it, and shorter the clock alone where the day ticks
// of seven days say which day, else the date alone. A forecast is rounded down to the quarter hour (D759).
func (b *builder) laneTime(at time.Time, forecast bool) (full, short *rows.Text) {
	if forecast {
		at = at.Truncate(15 * time.Minute)
	}
	whole, local := b.when(at, false), at.In(b.in.Zone)
	brief := same(local.Format("15:04"))
	if days := -b.daysSince(at); days != 0 && (b.monthly || days > 6) {
		brief = text(local.Format("1月2日"), local.Format("Jan 2"))
	}
	return &whole, &brief
}

// outages are the times in which the subscription cannot be used, in order and apart from each other: now until the
// return of what is used up, then each projected run-out until that window's reset. What cannot be read, or waits for
// consent, is not known to be usable at any time.
func (b *builder) outages(m member) []outage {
	if !m.ReadingUsable || !m.api() && m.left == nil || m.api() && !m.Available {
		return []outage{{}}
	}
	if m.api() {
		return nil
	}
	list := []outage{}
	if m.blocker != nil {
		list = append(list, outage{until: m.returnsAt})
		if m.returnsAt == nil {
			return list
		}
	}
	for _, d := range m.Windows {
		i := slices.IndexFunc(m.account.Windows, func(w rows.Window) bool { return w.ID == d.ID })
		if d.State != rows.QuotaStateRunsOut || d.RunsOutAt == nil || i < 0 || !planWindow(m.account.Windows[i]) {
			continue
		}
		// Nothing is spent while another limit blocks the subscription, so a run-out inside that time does not happen.
		if m.blocker != nil && d.RunsOutAt.Before(*m.returnsAt) {
			continue
		}
		list = append(list, outage{from: d.RunsOutAt, until: m.account.Windows[i].ResetsAt})
	}
	slices.SortStableFunc(list, func(a, b outage) int {
		if a.from == nil || b.from == nil {
			return 0 // only the first has no start
		}
		return a.from.Compare(*b.from)
	})
	apart := list[:0]
	for _, o := range list {
		if n := len(apart); n > 0 && !o.from.After(*apart[n-1].until) {
			if o.until.After(*apart[n-1].until) {
				apart[n-1].until = o.until
			}
			continue
		}
		apart = append(apart, o)
	}
	return apart
}

// days label the strip: "now" at its left edge, then each following day at its local noon. Thirty days name their Mondays.
func (b *builder) days() []wire.SurfaceDay {
	out := []wire.SurfaceDay{{Label: text("今", "now")}}
	y, m, d := b.in.Now.In(b.in.Zone).Date()
	b.wake(time.Date(y, m, d+1, 0, 0, 0, 0, b.in.Zone))
	for i := 1; i <= int(b.reach()/(24*time.Hour)); i++ {
		noon := time.Date(y, m, d+i, 12, 0, 0, 0, b.in.Zone)
		if b.monthly && noon.Weekday() != time.Monday {
			continue
		}
		if b.inRange(&noon) {
			at, name := noon.UTC(), noon.Weekday()
			if b.monthly {
				out = append(out, wire.SurfaceDay{At: &at, Label: text(noon.Format("1/2"), noon.Format("Jan 2"))})
				continue
			}
			out = append(out, wire.SurfaceDay{At: &at, Label: text(weekdaysZH[name], name.String()[:3])})
		}
	}
	return out
}
