// SPDX-License-Identifier: MIT
package surfaces

import (
	"slices"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// A verdict can change for other reasons, including a forecast or the end of a hold.
// A retained reading can lose usability while its verdict and windows are already stale.
func expires(before, after rows.QuotaDisplay) bool {
	// A kept wallet has no windows. Its last amount can disappear after
	// the reading has already lost usability and become stale.
	if before.State == rows.QuotaStateStale && after.State == rows.QuotaStateNone {
		return true
	}
	if before.ReadingUsable && !after.ReadingUsable {
		return true
	}
	if before.State != rows.QuotaStateStale && after.State == rows.QuotaStateStale {
		return true
	}
	for _, window := range before.Windows {
		i := slices.IndexFunc(after.Windows, func(w rows.QuotaWindowDisplay) bool { return w.ID == window.ID })
		if i < 0 || window.State != rows.QuotaStateStale && after.Windows[i].State == rows.QuotaStateStale {
			return true
		}
	}
	return false
}

// Keep the order and the words of the accepted picture, including the countdowns on other rows.
// Each step carries forward earlier expiries, even when a query has been waiting through several.
func (b *builder) glanceExpiries(glance wire.Surface, list []member, visible int) []wire.SurfaceGlanceExpiry {
	type change struct {
		index   int
		verdict rows.QuotaDisplay
	}
	changes := map[time.Time][]change{}
	var times []time.Time
	// Members behind +N still contribute to the conclusion and the dense strip.
	for i, m := range list {
		before := m.QuotaDisplay
		for _, next := range m.account.QuotaDisplay {
			if next.From == nil || !next.From.After(b.in.Now) {
				continue
			}
			if expires(before, next) {
				at := next.From.UTC()
				if len(changes[at]) == 0 {
					times = append(times, at)
				}
				changes[at] = append(changes[at], change{i, next})
			}
			before = next
		}
	}
	// Once a picture is held, a time alone stops identifying the read at local midnight.
	if len(times) > 0 {
		y, m, d := b.in.Now.In(b.in.Zone).Date()
		midnight := time.Date(y, m, d+1, 0, 0, 0, 0, b.in.Zone).UTC()
		if len(changes[midnight]) == 0 {
			times = append(times, midnight)
		}
	}
	slices.SortFunc(times, time.Time.Compare)
	var out []wire.SurfaceGlanceExpiry
	// A used-up wait that an announced reset starts or stops counting for is drawn again, with its lane (#4668).
	announced := make([]bool, visible)
	for i := range announced {
		_, announced[i] = b.announcedWait(list[i])
	}
	for _, at := range times {
		later := *b
		later.in.Now = at
		later.fixedReadTimes = true
		glance.Rows = slices.Clone(glance.Rows)
		changed := make([]bool, visible)
		restChanged := false
		for _, c := range changes[at] {
			old := list[c.index]
			m := later.facts(member{id: old.id, name: old.name, row: old.row, account: old.account, QuotaDisplay: c.verdict})
			list[c.index] = m
			if c.index < visible {
				changed[c.index] = true
			} else {
				restChanged = true
			}
		}
		glance.Columns = later.columns(list[:visible])
		for i, m := range list[:visible] {
			if _, ok := later.announcedWait(m); ok != announced[i] {
				changed[i], announced[i] = true, ok
			}
			if changed[i] || m.old() {
				glance.Rows[i] = later.glanceRow(m)
			} else if m.readTime() != nil {
				// Keep the current value and its countdown, refreshing the date of the read.
				glance.Rows[i].Tooltip = later.tooltip(m, glance.Rows[i])
			}
		}
		if restChanged {
			glance.Rows[visible] = later.glanceRest(list[visible:])
		}
		expired, updates := expiredNotice(list)
		glance.Sentence, glance.Note, glance.Subject = later.conclusion(list, glance.State, expired, updates)
		glance.NoteDrops = glance.Note == paceBasis
		if len(list) == 1 || b.dense {
			glance.Single, glance.PeakLegend, glance.LanesRest = nil, nil, nil
			later.shape(&glance, list)
		} else if glance.Lanes != nil {
			lanes := slices.Clone(*glance.Lanes)
			for index, redrawn := range changed {
				if !redrawn {
					continue
				}
				m := list[index]
				i := slices.IndexFunc(lanes, func(l wire.SurfaceStripLane) bool { return l.MemberID == m.id })
				if i >= 0 {
					if lane := glance.Rows[index].Lane; lane != nil {
						lanes[i] = stripLane(m, lane)
					} else {
						lanes = slices.Delete(lanes, i, i+1)
					}
				}
			}
			glance.Lanes = &lanes
		}
		out = append(out, wire.SurfaceGlanceExpiry{At: at, Glance: glance})
	}
	return out
}
