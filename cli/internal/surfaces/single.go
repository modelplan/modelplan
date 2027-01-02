// SPDX-License-Identifier: MIT
package surfaces

import (
	"cmp"
	"slices"
	"strconv"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/catalogue"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// shape writes what depends on how many subscriptions are listed: the title, the one subscription as its windows, the
// lanes of the strip and the line about the others. The words are the Glance state table's.
func (b *builder) shape(glance *wire.Surface, list []member) {
	lanes := []wire.SurfaceStripLane{}
	switch {
	case b.dense:
		count := same(strconv.Itoa(len(list)))
		glance.Title = wordf("额度 · 全部 %s 个", "Quota · All %s", count)
		lanes, glance.LanesRest = b.threeLanes(list)
	case len(list) == 1 && b.readable(list[0]):
		m := list[0]
		glance.Title = wordf("额度 · %s", "Quota · %s", m.name)
		windows := b.listed(m)
		windows = windows[:min(len(windows), 3)]
		single := &wire.SurfaceSingle{MemberID: m.id, Plan: planName(m), Windows: []wire.SurfaceWindow{}, Reserve: b.reserve(m)}
		if m.old() {
			plan, spoken := b.readAt(m)
			single.Plan = plan
			if b.fixedReadTimes {
				single.SpokenRead = &spoken
			}
		}
		for _, w := range windows {
			single.Windows = append(single.Windows, b.windowRow(m, w))
			lane := stripLane(m, b.windowLane(m, w))
			lane.Name = m.windowName(*w)
			lanes = append(lanes, lane)
		}
		glance.Single, glance.PeakLegend = single, b.peakLegend(m, lanes)
	default:
		for _, m := range list {
			if lane := b.lane(m); lane != nil {
				lanes = append(lanes, stripLane(m, lane))
			}
		}
	}
	glance.Lanes = &lanes
}

func stripLane(m member, lane *wire.SurfaceLane) wire.SurfaceStripLane {
	return wire.SurfaceStripLane{MemberID: m.id, RowID: m.row.ID, VendorKey: m.row.VendorKey, Name: m.name, Lane: *lane}
}

// readable: the one subscription has a value to list by window. After a failed read the windows have no place to say so,
// and the one row of the subscription does (#2592).
func (b *builder) readable(m member) bool {
	return m.hasQuota() && m.State != rows.QuotaStateConsent && m.State != rows.QuotaStateFailed && !m.keptAfterFailure() && len(b.listed(m)) > 0
}

// listed are the windows with a row of their own: the week, the five hours, then the plan's others and last
// the model's or pool's, the least left first. ZCode's MCP count is not shown on the Glance.
func (b *builder) listed(m member) []*rows.Window {
	out := []*rows.Window{}
	for i := range m.account.Windows {
		if w := &m.account.Windows[i]; w.RemainingPercent != nil && !mcpCount(*w) && m.display(w) != nil {
			out = append(out, w)
		}
	}
	rank := func(w *rows.Window) int {
		switch {
		case !rows.PlanWide(*w):
			return 3
		case w.Role == rows.RoleWeekly:
			return 0
		case w.DurationSeconds != nil && *w.DurationSeconds == 18_000:
			return 1
		}
		return 2
	}
	slices.SortStableFunc(out, func(x, y *rows.Window) int {
		return cmp.Or(rank(x)-rank(y), cmp.Compare(*x.RemainingPercent, *y.RemainingPercent))
	})
	return out
}

// windowName is "Week", "5h" or "Month" for the plan's own window of that length. Any other window, and a further limit
// over the same period (#2988), keeps its own name.
func (m member) windowName(w rows.Window) rows.Text {
	own := func(key string) bool { return planWindow(w) && (w.LimitKey == "main" || w.LimitKey == key) }
	switch {
	case w.Role == rows.RoleWeekly && own("weekly"):
		return text("周", "Week")
	case w.DurationSeconds != nil && *w.DurationSeconds == 18_000 && own("five_hour"):
		short, _ := windowWords(w)
		return short
	case monthlyQuota(w) && planWindow(w):
		if _, long := m.words(w); long == w.Label {
			return w.Label
		}
		return text("月", "Month")
	}
	return w.Label
}

// period is how often a window refills: every 7d, every 5h.
func period(w rows.Window) rows.Text {
	if w.OneTime || w.DurationSeconds == nil || *w.DurationSeconds <= 0 {
		return rows.Text{}
	}
	seconds := int(*w.DurationSeconds)
	switch {
	case seconds%86_400 == 0:
		n := same(strconv.Itoa(seconds / 86_400))
		return wordf("每 %s 天", "every %sd", n)
	case seconds%3600 == 0:
		n := same(strconv.Itoa(seconds / 3600))
		return wordf("每 %s 小时", "every %sh", n)
	case seconds%60 == 0:
		n := same(strconv.Itoa(seconds / 60))
		return wordf("每 %s 分钟", "every %sm", n)
	}
	return rows.Text{}
}

// paceMargin: within five points of an even pace nothing is said (Q15, as on the Deck).
const paceMargin = 5.0

// pace says when a window runs out, else whether more or less of it is used than of its time is gone. Nothing is said of
// an old or kept value, of one that may run over, of a used-up one or without a reset ahead.
func (b *builder) pace(m member, w *rows.Window) (note, basis rows.Text) {
	shown := m.display(w)
	if m.old() || shown.State == rows.QuotaStateStale || w.Full || w.OneTime || *w.RemainingPercent <= 0 {
		return rows.Text{}, rows.Text{}
	}
	if shown.State == rows.QuotaStateRunsOut && shown.RunsOutAt != nil {
		return wordf("约 %s 用完", "runs out ~%s", b.glanceTime(*shown.RunsOutAt, true)), paceBasis
	}
	if w.ResetsAt == nil || w.DurationSeconds == nil || *w.DurationSeconds <= 0 {
		return rows.Text{}, rows.Text{}
	}
	length, left := time.Duration(*w.DurationSeconds)*time.Second, w.ResetsAt.Sub(b.in.Now)
	if left <= 0 || left > length {
		return rows.Text{}, rows.Text{}
	}
	used := 100 - *w.RemainingPercent
	ahead := used - 100*float64(length-left)/float64(length)
	// The words change by the clock alone when the elapsed share crosses either edge of the margin.
	for _, edge := range []float64{used - paceMargin, used + paceMargin} {
		b.wake(w.ResetsAt.Add(-length).Add(time.Duration(edge / 100 * float64(length))).Add(time.Second))
	}
	switch {
	case ahead > paceMargin:
		return text("用得比时间快", "over pace"), rows.Text{}
	case ahead < -paceMargin:
		return text("用得比时间慢", "under pace"), rows.Text{}
	}
	return rows.Text{}, rows.Text{}
}

// windowRow is one window of the only subscription.
func (b *builder) windowRow(m member, w *rows.Window) wire.SurfaceWindow {
	drawn, by := b.endingAtWait(m, w)
	out := wire.SurfaceWindow{Name: m.windowName(*w), Period: period(*w), Mark: wire.SurfaceMarkNone, Emphasis: wire.SurfaceEmphasisNone, Bar: b.bar(drawn)}
	out.Value, out.Unit, out.Detail = b.reading(drawn)
	out.Pace, out.PaceBasis = b.pace(m, w)
	// When the header still shows the plan, put the kept window's age in its idle pace field.
	if !m.old() && m.display(w).State == rows.QuotaStateStale {
		m.window, m.windowState = w, rows.QuotaStateStale
		out.Pace, _ = b.readAt(m)
	}
	if _, read := b.lastOK(m); read != (rows.Text{}) {
		out.Tooltip = &read
	}
	if by != nil {
		// The row has no room for the condition; its hover, which VoiceOver reads as help, says it (#4668).
		said := announcedByLine(m.name, b.latestTime(*drawn.ResetsAt, by))
		if out.Tooltip != nil {
			said = joined(" · ", said, *out.Tooltip)
		}
		out.Tooltip = &said
	}
	switch {
	case w.OneTime:
		out.Detail = b.expires(w.ExpiresAt)
	case w.Full && *w.RemainingPercent <= 0:
		left, full := unknownTime, out.Detail
		if at := w.ResetsAt; at != nil && at.After(b.in.Now) {
			left = wordf("%s后", "%s", b.span(at))
		}
		out.Tooltip = &full
		out.Detail = wordf("超额 · %s", "Overage · %s", left)
	}
	if m.display(w).State == rows.QuotaStateRunsOut && !m.old() {
		out.Mark = wire.SurfaceMarkWarning
	}
	if w == m.window && !m.old() {
		out.Emphasis = wire.SurfaceEmphasisValue
		if out.Unit == (rows.Text{}) {
			out.Emphasis = wire.SurfaceEmphasisDetail
		}
	}
	return out
}

// windowLane is one window on the strip: its own outage and nothing of the other windows.
func (b *builder) windowLane(m member, w *rows.Window) *wire.SurfaceLane {
	outages := []outage{}
	ahead := w.ResetsAt != nil && w.ResetsAt.After(b.in.Now)
	switch shown := m.display(w); {
	case !m.ReadingUsable || shown.State == rows.QuotaStateStale:
		outages = append(outages, outage{})
	case *w.RemainingPercent <= 0 && !w.Full:
		back := outage{}
		if ahead {
			back.until, back.by = b.wait(m, w)
		}
		outages = append(outages, back)
	case shown.State == rows.QuotaStateRunsOut && shown.RunsOutAt != nil:
		outages = append(outages, b.runOutOutage(m, w, shown.RunsOutAt))
	}
	out := b.bands(m, outages)
	if !w.OneTime && b.inRange(w.ResetsAt) {
		out.Resets = append(out.Resets, w.ResetsAt.UTC())
	}
	return out
}

// reserve is the row of banked resets. The rows state a first expiry only for a complete list.
func (b *builder) reserve(m member) *wire.SurfaceReserve {
	cards := m.account.ResetCards
	if cards == nil || cards.Count == nil || *cards.Count <= 0 {
		return nil
	}
	n := same(strconv.Itoa(*cards.Count))
	out := &wire.SurfaceReserve{Name: text("可重置", "Spare resets"), Value: wordf("%s 次", "%s×", n)}
	if first := cards.EarliestExpiresAt; first != nil && first.After(b.in.Now) {
		b.wake(*first)
		local := first.In(b.in.Zone)
		when := text(local.Format("1月2日"), local.Format("Jan 2"))
		if b.daysSince(*first) == 0 {
			when = same(local.Format("15:04"))
		}
		out.Expiry = wordf("%s到期", "exp. %s", when)
	}
	return out
}

// threeLanes are the lanes from five subscriptions on: those with something ahead first, by what it is and when, then the
// others with a current reading; and the line about the rest.
func (b *builder) threeLanes(list []member) ([]wire.SurfaceStripLane, *rows.Text) {
	type change struct {
		rank int
		at   time.Time
		id   string
	}
	changes := []change{}
	within := func(at *time.Time) bool { return at != nil && at.After(b.in.Now) && at.Sub(b.in.Now) <= b.reach() }
	for _, m := range list {
		if !m.current() || !m.hasQuota() {
			continue
		}
		switch told := b.announcements(m); {
		case m.risk() && within(m.runsOutAt):
			changes = append(changes, change{0, *m.runsOutAt, m.id})
		case m.ReadingUsable && within(m.returnsAt):
			changes = append(changes, change{1, *m.returnsAt, m.id})
		case m.overage() && within(m.window.ResetsAt):
			changes = append(changes, change{1, *m.window.ResetsAt, m.id})
		case len(told) > 0:
			changes = append(changes, change{2, told[0].at, m.id})
		}
	}
	slices.SortStableFunc(changes, func(x, y change) int { return cmp.Or(x.rank-y.rank, x.at.Compare(y.at)) })
	changing := func(m member) bool { return slices.ContainsFunc(changes, func(c change) bool { return c.id == m.id }) }
	picked := []member{}
	pick := func(m member) {
		if len(picked) < 3 && !slices.ContainsFunc(picked, func(p member) bool { return p.id == m.id }) {
			picked = append(picked, m)
		}
	}
	for _, c := range changes {
		pick(list[slices.IndexFunc(list, func(m member) bool { return m.id == c.id })])
	}
	for _, m := range list {
		if m.current() && m.hasQuota() {
			pick(m)
		}
	}
	lanes := []wire.SurfaceStripLane{}
	for _, m := range picked {
		lanes = append(lanes, stripLane(m, b.lane(m)))
	}
	if len(picked) == 0 {
		if !slices.ContainsFunc(list, func(m member) bool { return !m.waiting }) {
			return lanes, nil
		}
		line := wordf("%s 个都没有当前额度读数", "None of the %s has a current quota reading", same(strconv.Itoa(len(list))))
		return lanes, &line
	}
	// The number and the lanes add up to the title's, so a wallet is one of the others.
	rest := slices.DeleteFunc(slices.Clone(list), func(m member) bool {
		return slices.ContainsFunc(picked, func(p member) bool { return p.id == m.id })
	})
	if len(rest) == 0 {
		return lanes, nil
	}
	more, good := 0, 0
	for _, m := range rest {
		if changing(m) {
			more++
		}
		if m.current() && m.lasts() && !m.limited() {
			good++
		}
	}
	all, some := same(strconv.Itoa(len(rest))), same(strconv.Itoa(good))
	var line rows.Text
	switch {
	case more > 0:
		n, days := same(strconv.Itoa(more)), same(strconv.Itoa(int(b.reach()/(24*time.Hour))))
		line = wordf("另有 %s 个在这 %s 天内有变化，见上方各行", "%s more change in these %s days, see the rows", n, days)
	case good == len(rest):
		line = wordf("其余 %s 个都够用到下次重置", "The other %s last to their reset", all)
	case good == 1:
		line = catalogueText(catalogue.Message{Key: "glance.oneLasts", Params: map[string]any{"all": all.EN, "some": some.EN}})
	case good > 0:
		line = wordf("其余 %s 个里，%s 个够用到下次重置", "%[2]s of the other %[1]s last to their reset", all, some)
	default:
		line = wordf("其余 %s 个没有已知的提前用完", "No early run-out known for the other %s", all)
	}
	return lanes, &line
}
