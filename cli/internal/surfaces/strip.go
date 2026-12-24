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
	if m.tool != toolNone {
		return nil
	}
	out := &wire.SurfaceLane{Bands: []wire.SurfaceBand{}, Resets: []time.Time{}}
	usable := true
	for _, o := range b.outages(m) {
		if o.from != nil {
			if !b.inRange(o.from) {
				break
			}
			out.Bands = append(out.Bands, wire.SurfaceBand{Usable: true, Until: o.from})
		}
		usable = false
		if !b.inRange(o.until) {
			break
		}
		out.Bands = append(out.Bands, wire.SurfaceBand{Usable: false, Until: o.until})
		usable = true
	}
	out.Bands = append(out.Bands, wire.SurfaceBand{Usable: usable})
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

// days label the strip: "Now" at its left edge, then each following day at its local noon. Thirty days name their Mondays.
func (b *builder) days() []wire.SurfaceDay {
	out := []wire.SurfaceDay{{Label: text("现在", "Now")}}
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
			out = append(out, wire.SurfaceDay{At: &at, Label: text([]string{"日", "一", "二", "三", "四", "五", "六"}[name], name.String()[:3])})
		}
	}
	return out
}
