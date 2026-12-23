// SPDX-License-Identifier: MIT
package speed

import (
	"slices"
	"time"
)

// Existing pricing slots already contain split input. Preserve them only when
// the same source requests reproduce them, including the recorded provider.
func repairSlotsMatch(row *PerfRow, requests []repairRequest) bool {
	if len(row.Slots) == 0 {
		return true
	}
	var current PerfRow
	for _, r := range requests {
		q := dbRequest(r.dbRow, config{}, time.UnixMilli(r.end))
		q.slot = slotted(row.Source) || q.priceProvider != ""
		current.addSlot(q)
	}
	return slices.Equal(row.Slots, current.Slots) || slices.Equal(row.Slots, hourlessSlots(current.Slots))
}

// A row can be retotaled only if its entire request set is covered. Stage the
// related writes as a unit, including a compacted hour that spans models.
func (l *PerfLedger) planRepairViews(long *LongLedger, source string, epoch *GrantEpoch, changes map[repairCohort][]repairRequest) ([]func(), bool) {
	var patches []func()
	stage := func(group []repairRequest, count int, output *int64, kinds *TokenKinds) bool {
		usage := sumRepairUsage(group)
		if len(group) != count || !usage.matches(source, *output, kinds) {
			return false
		}
		patches = append(patches, func() { usage.apply(source, output, kinds) })
		return true
	}
	hours := map[string][]repairRequest{}
	for key, group := range changes {
		for _, r := range group {
			r.model = key.model
			h := localHour(time.UnixMilli(r.end))
			hours[h] = append(hours[h], r)
		}
	}
	for i := range l.Hourly {
		h := &l.Hourly[i]
		if h.Source != source || !sameEpoch(h.GrantEpoch, epoch) {
			continue
		}
		group := hours[h.Hour]
		if h.Model != "" {
			group = slices.DeleteFunc(slices.Clone(group), func(r repairRequest) bool { return r.model != h.Model })
		}
		kinds := &h.TokenKinds
		if h.Model == "" {
			kinds = nil // compaction discarded the token buckets
			if source == "zcode" && h.ObservedRequests > len(group) {
				continue // the hour also holds other models, and has no input to correct
			}
		}
		if len(group) != 0 && !stage(group, h.ObservedRequests, &h.ObservedOutputTokens, kinds) {
			return nil, false
		}
	}
	for i := range l.Sessions {
		s := &l.Sessions[i]
		if s.Source != source || !sameEpoch(s.GrantEpoch, epoch) {
			continue
		}
		for j := range s.Days {
			d := &s.Days[j]
			group := changes[repairCohort{d.Day, d.Model}]
			group = slices.DeleteFunc(slices.Clone(group), func(r repairRequest) bool { return r.session != s.Key })
			kinds := d.Kinds
			if kinds != nil && *kinds == (TokenKinds{}) {
				kinds = nil // begun before session days kept buckets, so every one stayed unknown
			}
			if len(group) != 0 && !stage(group, d.ObservedRequests, &d.ObservedOutputTokens, kinds) {
				return nil, false
			}
		}
	}
	for i := range long.Rows {
		d := &long.Rows[i]
		group := changes[repairCohort{d.Day, d.Model}]
		if d.Source != source || len(group) == 0 {
			continue
		}
		shared := slices.ContainsFunc(l.Rows, func(r PerfRow) bool {
			return r.Source == source && r.Day == d.Day && r.Model == d.Model && r.ObservedRequests > 0 &&
				(r.Origin != "" || !sameEpoch(r.GrantEpoch, epoch))
		})
		if shared || d.Day < day(l.Since) || d.Day == day(l.Since) && long.Since.Before(l.Since) ||
			!stage(group, d.ObservedRequests, &d.ObservedOutputTokens, &d.TokenKinds) {
			return nil, false
		}
	}
	return patches, true
}
