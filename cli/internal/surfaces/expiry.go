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
	slices.SortFunc(times, time.Time.Compare)
	var out []wire.SurfaceGlanceExpiry
	for _, at := range times {
		later := *b
		later.in.Now = at
		glance.Rows = slices.Clone(glance.Rows)
		for _, c := range changes[at] {
			old := list[c.index]
			m := later.facts(member{id: old.id, name: old.name, row: old.row, account: old.account, QuotaDisplay: c.verdict})
			list[c.index] = m
			if c.index < visible {
				glance.Rows[c.index] = later.glanceRow(m)
			}
		}
		expired, updates := expiredNotice(list)
		glance.Sentence, glance.Note, glance.Subject = later.conclusion(list, glance.State, expired, updates)
		glance.NoteDrops = glance.Note == paceBasis
		if len(list) == 1 || b.dense {
			glance.Single, glance.PeakLegend, glance.LanesRest = nil, nil, nil
			later.shape(&glance, list)
			// The single face speaks the window's pace, while the plan above it is visual only.
			// Put the age in that place too when the whole reading has gone stale.
			if single := glance.Single; single != nil && list[0].old() {
				for i := range single.Windows {
					single.Windows[i].Pace = single.Plan
				}
			}
		} else if glance.Lanes != nil {
			lanes := slices.Clone(*glance.Lanes)
			for _, c := range changes[at] {
				m := list[c.index]
				i := slices.IndexFunc(lanes, func(l wire.SurfaceStripLane) bool { return l.MemberID == m.id })
				if i >= 0 {
					if lane := glance.Rows[c.index].Lane; lane != nil {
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
