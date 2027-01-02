// SPDX-License-Identifier: MIT
package surfaces

import (
	"slices"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

type outage struct {
	from, until *time.Time       // no until: not back within what is known
	by          *rows.ResetEvent // the announcement until follows; nil: the window's regular reset
}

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

// peaks are the hatched parts of a lane: the official peak hours cut to the time the subscription can be used. An old
// reading does not say when that is and keeps them whole. On thirty days they are too narrow to read.
func (b *builder) peaks(m member, bands []wire.SurfaceBand) []wire.SurfacePeak {
	out := []wire.SurfacePeak{}
	if b.monthly {
		return nil
	}
	usable := []outage{}
	if m.old() {
		usable = append(usable, outage{})
	}
	var start *time.Time
	for _, band := range bands {
		if band.Usable && !m.old() {
			usable = append(usable, outage{from: start, until: band.Until})
		}
		start = band.Until
	}
	for _, p := range b.peaksOf(m) {
		for _, span := range usable {
			from, until := p.StartsAt, p.EndsAt
			if span.from != nil && span.from.After(from) {
				from = *span.from
			}
			if span.until != nil && (until == nil || span.until.Before(*until)) {
				until = span.until
			}
			if len(out) == 32 || until != nil && !until.After(from) {
				continue
			}
			next := wire.SurfacePeak{From: from.UTC(), Tentative: p.Status != "confirmed"}
			if until != nil {
				at := until.UTC()
				next.Until = &at
			}
			out = append(out, next)
		}
	}
	return out
}

// peaksOf are the subscription's published peak windows that touch the range of the strip, in order.
func (b *builder) peaksOf(m member) []wire.CockpitPeak {
	out := []wire.CockpitPeak{}
	for _, p := range b.in.Peaks {
		if p.RowID != m.row.ID || p.EndsAt != nil && !p.EndsAt.After(b.in.Now) {
			continue
		}
		if p.StartsAt.After(b.in.Now) && !b.inRange(&p.StartsAt) {
			continue
		}
		out = append(out, p)
	}
	slices.SortStableFunc(out, func(x, y wire.CockpitPeak) int { return x.StartsAt.Compare(y.StartsAt) })
	return out
}

// rulesMissing: the plan has published peak hours, and none could be read. As on the Deck.
func (b *builder) rulesMissing(m member) bool {
	return m.row.ID == "zai" && m.hasQuota() && !b.monthly && !slices.ContainsFunc(b.in.Peaks, func(p wire.CockpitPeak) bool { return p.RowID == m.row.ID })
}

var peakUnavailable = text("读不到高峰规则", "Peak rules unavailable")

// peakLegend is the line under the lanes of the one subscription: when its peak hours are, or that they cannot be read.
func (b *builder) peakLegend(m member, lanes []wire.SurfaceStripLane) *rows.Text {
	if b.rulesMissing(m) {
		return &peakUnavailable
	}
	if !slices.ContainsFunc(lanes, func(l wire.SurfaceStripLane) bool { return len(l.Lane.Peaks) > 0 }) {
		return nil
	}
	peaks, hours, tentative := b.peaksOf(m), []rows.Text{}, 0
	days, starts := map[string][]rows.Text{}, map[string][]time.Time{}
	for _, p := range peaks {
		start := p.StartsAt.In(b.in.Zone)
		date := start.Format(time.DateOnly)
		said := b.peakHours(p)
		days[date], starts[date] = append(days[date], said), append(starts[date], start)
		if !slices.Contains(hours, said) {
			hours = append(hours, said)
		}
		if p.Status != "confirmed" {
			tentative++
		}
	}
	weekdays, differ := b.weekdayHours(days, starts)
	said := joinTexts(hours, "、", ", ")
	if len(hours) > 2 || differ {
		said = text("各段时间不同", "hours differ")
	} else if weekdays != nil {
		said = plus(text("工作日 ", "weekdays "), joinTexts(weekdays, "、", ", "))
	}
	tail := rows.Text{}
	switch tentative {
	case 0:
	case len(peaks):
		tail = text("（暂定）", " (tentative)")
	default:
		tail = text("（部分暂定）", " (some tentative)")
	}
	line := plus(wordf("斜线 = 高峰 %s", "Hatching = peak, %s", said), tail)
	return &line
}

// peakHours are the clock times of one peak: 10–18, or 10:30–18:00. One of a day or longer names its start.
func (b *builder) peakHours(p wire.CockpitPeak) rows.Text {
	if p.EndsAt == nil || p.EndsAt.Sub(p.StartsAt) >= 24*time.Hour {
		return wordf("%s 起", "from %s", b.when(p.StartsAt, false))
	}
	from, until, layout := p.StartsAt.In(b.in.Zone), p.EndsAt.In(b.in.Zone), "15:04"
	if from.Minute() == 0 && until.Minute() == 0 {
		layout = "15"
	}
	return same(from.Format(layout) + "–" + until.Format(layout))
}

// weekdayHours returns the full weekday schedule and whether the days differ. days and starts hold the peaks of each
// date in order: their hours as said, and when they start.
func (b *builder) weekdayHours(days map[string][]rows.Text, starts map[string][]time.Time) (weekdays []rows.Text, differ bool) {
	y, month, d := b.in.Now.In(b.in.Zone).Date()
	var today []rows.Text
	var seventh []time.Time // when the peaks of the weekday schedule start on day 7
	for i := range 8 {
		day := time.Date(y, month, d+i, 12, 0, 0, 0, b.in.Zone)
		date := day.Format(time.DateOnly)
		hours := days[date]
		// The strip ends inside day 7, so a day 7 without a drawn peak says nothing.
		if i == 7 && len(hours) == 0 {
			break
		}
		if day.Weekday() == time.Saturday || day.Weekday() == time.Sunday {
			if len(hours) > 0 {
				return nil, false
			}
			continue
		}
		switch {
		case i == 0:
			today = hours
		case i == 7:
			// It has the peaks of the schedule that start before the strip ends.
			drawn := 0
			for drawn < len(seventh) && seventh[drawn].Sub(b.in.Now) <= b.reach() {
				drawn++
			}
			differ = differ || !slices.Equal(hours, weekdays[:drawn])
		case len(hours) == 0:
			return nil, false
		case weekdays == nil:
			weekdays = hours
			for _, start := range starts[date] {
				seventh = append(seventh, start.AddDate(0, 0, 7-i))
			}
		case !slices.Equal(weekdays, hours):
			differ = true
		}
	}
	// peaksOf has already dropped today's ended peaks.
	if len(today) > len(weekdays) || !slices.Equal(today, weekdays[len(weekdays)-len(today):]) {
		differ = true
	}
	return weekdays, differ
}

// hasQuota: a subscription with a quota window. A prepaid balance, ZCode's count of MCP calls alone and a tool that was
// never read have none, and no lane.
func (m member) hasQuota() bool {
	return !m.reading && !m.api() && slices.ContainsFunc(m.account.Windows, func(w rows.Window) bool { return !mcpCount(w) && w.UsedCredits == nil })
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
	// An announced date has no time of day: its band names the day.
	ends := func(band wire.SurfaceBand, o outage) wire.SurfaceBand {
		if !m.old() && o.by != nil && o.by.Schedule.Precision == "date" {
			day := b.latestTime(*o.until, o.by)
			band.Time, band.TimeShort = &day, &day
			return band
		}
		return timed(band, *o.until, false)
	}
	usable := true
	var beyond outage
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
			beyond = o
			break
		}
		out.Bands = append(out.Bands, ends(wire.SurfaceBand{Usable: false, Until: o.until}, o))
		usable = true
	}
	last := wire.SurfaceBand{Usable: usable}
	if beyond.until != nil && beyond.until.After(b.in.Now) {
		last = ends(last, beyond)
	}
	out.Bands = append(out.Bands, last)
	for _, a := range b.announcements(m) {
		out.Announced = append(out.Announced, a.at.UTC())
	}
	out.Peaks = b.peaks(m, out.Bands)
	return out
}

// laneTime is the end of a segment: the time as the sentence writes it, and shorter the date alone where there is one. A
// clock never stands without its weekday: on the strip it would read as today. A forecast is rounded down to the quarter
// hour (D759).
func (b *builder) laneTime(at time.Time, forecast bool) (full, short *rows.Text) {
	if forecast {
		at = at.Truncate(15 * time.Minute)
	}
	whole, local := b.when(at, false), at.In(b.in.Zone)
	brief := whole
	if days := -b.daysSince(at); days != 0 && (b.monthly || days > 6) {
		brief = text(local.Format("1月2日"), local.Format("Jan 2"))
	}
	return &whole, &brief
}

// outages are the times in which the subscription cannot be used, in order and apart from each other: now until the
// return of what is used up, then each projected run-out until that window's reset. What cannot be read
// is not known to be usable at any time.
func (b *builder) outages(m member) []outage {
	if !m.ReadingUsable || !m.api() && m.left == nil || m.api() && !m.Available {
		return []outage{{}}
	}
	if m.api() {
		return nil
	}
	list := []outage{}
	var blocked *time.Time // until when a used-up quota blocks the subscription
	if m.blocker != nil {
		until, by := b.usedUpUntil(m)
		list = append(list, outage{until: until, by: by})
		if until == nil {
			return list
		}
		blocked = until
	}
	for _, d := range m.Windows {
		i := slices.IndexFunc(m.account.Windows, func(w rows.Window) bool { return w.ID == d.ID })
		if d.State != rows.QuotaStateRunsOut || d.RunsOutAt == nil || i < 0 || !planWindow(m.account.Windows[i]) {
			continue
		}
		// Nothing is spent while another limit blocks the subscription, so a run-out inside that time does not happen.
		if blocked != nil && d.RunsOutAt.Before(*blocked) {
			continue
		}
		list = append(list, b.runOutOutage(m, &m.account.Windows[i], d.RunsOutAt))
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
				apart[n-1].until, apart[n-1].by = o.until, o.by
			}
			continue
		}
		apart = append(apart, o)
	}
	return apart
}

// runOutOutage ends at the window's effective reset (#4668). A run-out after an announced reset is still projected, and
// lasts until the regular one.
func (b *builder) runOutOutage(m member, w *rows.Window, from *time.Time) outage {
	if at, by := b.reset(m, w); by != nil && from.Before(*at) {
		return outage{from: from, until: at, by: by}
	}
	return outage{from: from, until: w.ResetsAt}
}

// usedUpUntil is when a used-up subscription is back on the strip: the last of the effective resets of what is used up,
// whether or not an announcement moved that one; nil if one of them is unknown. A headline names its window outside the
// plan's, so there is none to reckon and the return stays as read.
func (b *builder) usedUpUntil(m member) (until *time.Time, by *rows.ResetEvent) {
	if m.returnsAt == nil {
		return nil, nil
	}
	for _, w := range m.plan() {
		if *w.RemainingPercent > 0 || w.Full {
			continue
		}
		if at, announced := b.reset(m, w); at != nil && (until == nil || at.After(*until)) {
			until, by = at, announced
		}
	}
	if until == nil {
		return m.returnsAt, nil
	}
	return until, by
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
