// SPDX-License-Identifier: MIT
package speed

import (
	"maps"
	"slices"
	"sort"
	"time"
)

// Timing usage from before the response accounting (legacy usage) stays only while no accounted
// response repeats it. The timing ledger keeps no response identity. What it does keep is a session's
// first and last minute, its sums per day and model and the exact end of its newest request of each
// model. A copied response keeps its original time, so a log that holds that newest request, or that
// holds responses its own copy-skipping reader did not time, says which accounted responses are copies.
// A shared start minute and counts that fit say nothing: independent sessions have both.

// endedIn: for each log, the sessions of other logs whose newest request it holds, at the same instant
// and under the same model. Such a log carries that session's history.
func endedIn(l accountingLedger, sessions []PerfSession) map[string]map[string]bool {
	type end struct {
		source, model string
		at            int64
	}
	ends := map[end][]string{}
	for _, s := range sessions {
		if f := l.Files[s.Key]; f.LiveObserved && len(f.Records) > 0 {
			continue // its own log was read
		}
		for _, r := range s.LastRequests {
			if r.Exact {
				k := end{s.Source, r.Model, r.At.UnixNano()}
				ends[k] = append(ends[k], s.Key)
			}
		}
	}
	out := map[string]map[string]bool{}
	if len(ends) == 0 {
		return out
	}
	for key, f := range l.Files {
		for _, r := range f.Records {
			for _, session := range ends[end{f.Source, r.Model, r.At.UnixNano()}] {
				if session == key {
					continue
				}
				if out[key] == nil {
					out[key] = map[string]bool{}
				}
				out[key][session] = true
			}
		}
	}
	return out
}

// unreadDays gives what stays of each session whose log was never read for accounting, by its index:
// its days without the responses that a read log copied from it.
func (v PerfView) unreadDays() map[int][]SessionDay {
	type log struct{ source, key string }
	started := map[log]time.Time{}
	days := map[int][]SessionDay{}
	for i := range v.Ledger.Sessions {
		s := &v.Ledger.Sessions[i]
		k := log{s.Source, s.Key}
		if at, ok := started[k]; !ok || s.FirstAt.Before(at) {
			started[k] = s.FirstAt
		}
		if !v.Ledger.scanned(s) {
			days[i] = slices.Clone(s.Days)
		}
	}
	if len(days) == 0 {
		return days
	}
	skipsCopies := map[string]bool{} // sources whose timing reader skips requests another log counted
	for _, r := range v.Ledger.UsageRows {
		if r.Parser == ParserClaude {
			skipsCopies[r.Source] = true
		}
	}
	type candidate struct {
		session     int
		from, until time.Time // the copied responses lie in [from, until)
		ended       bool
	}
	for _, key := range slices.Sorted(maps.Keys(v.Ledger.UsageSessions)) {
		responses := slices.Clone(v.Ledger.UsageSessions[key])
		if len(responses) == 0 {
			continue
		}
		source := responses[0].Source
		own, timed := started[log{source, key}]
		var from []candidate
		for i := range days {
			s := &v.Ledger.Sessions[i]
			if s.Source != source || s.Key == key {
				continue
			}
			c := candidate{session: i, from: s.FirstAt, until: s.LastAt.Add(time.Minute)}
			switch {
			case v.Ledger.usageScans != nil && v.Ledger.usageScans.ended[key][s.Key]:
				c.ended, c.until = true, time.Time{}
				for _, r := range s.LastRequests {
					if r.Exact && !r.At.Before(c.until) {
						c.until = r.At.Add(1)
					}
				}
			case skipsCopies[source]:
				// Its reader skips requests another transcript counted: what precedes the log's own first turn
				// is a copy, or a turn that never finished, which nothing stored tells from one.
				if timed && own.Before(c.until) {
					c.until = own
				}
			default:
				continue
			}
			if c.from.Before(c.until) {
				from = append(from, c)
			}
		}
		if len(from) == 0 {
			continue
		}
		sort.Slice(from, func(a, b int) bool {
			x, y := from[a], from[b]
			if x.ended != y.ended {
				return x.ended
			}
			if !x.from.Equal(y.from) {
				return x.from.After(y.from)
			}
			return v.Ledger.Sessions[x.session].Key < v.Ledger.Sessions[y.session].Key
		})
		sort.SliceStable(responses, func(a, b int) bool { return responses[a].At.Before(responses[b].At) })
		for _, r := range responses {
			if r.sidechain {
				continue // the timing reader counts none
			}
			unfit := -1
			for _, c := range from {
				if r.At.Before(c.from) || !r.At.Before(c.until) {
					continue
				}
				held, taken := takeResponse(days[c.session], v.Ledger.Sessions[c.session].Days, r)
				if taken {
					unfit = -1
					break
				}
				if held && unfit < 0 {
					unfit = c.session
				}
			}
			if unfit >= 0 {
				days[unfit] = nil // the overlap cannot be told apart: the accounted responses win
			}
		}
	}
	return days
}

// takeResponse takes a repeated response out of the day it was timed on: its own, or the day before
// when its turn ran across midnight. recorded: the days before anything was taken. held: such a day
// has requests of its model left and recorded as much output as the response has, else the response is
// none of them; taken: one could still hold it.
func takeResponse(days, recorded []SessionDay, r SessionResponse) (held, taken bool) {
	kinds := usageKinds(r.Buckets)
	out := r.Buckets.Output + r.Buckets.Reasoning
	for _, date := range []string{day(r.At), day(dayStart(r.At).Add(-time.Hour))} {
		fit := -1
		for i := range days {
			d := &days[i]
			if d.Day != date || d.Model != r.Model || d.ObservedRequests == 0 || recorded[i].ObservedOutputTokens < out {
				continue
			}
			held = true
			if d.ObservedOutputTokens < out || d.Kinds != nil && !holdsKinds(*d.Kinds, kinds) {
				continue
			}
			// A configuration's last request must be this very response, if another one can take it.
			if fit < 0 || d.ObservedRequests > 1 || d.ObservedOutputTokens == out {
				fit = i
			}
		}
		if fit < 0 {
			if held {
				return true, false
			}
			continue
		}
		d := &days[fit]
		if d.ObservedRequests--; d.ObservedRequests == 0 {
			d.ObservedOutputTokens, d.Kinds = 0, nil
			return true, true
		}
		d.ObservedOutputTokens -= out
		if d.Kinds != nil {
			left := bindingDayRemainingKinds(*d.Kinds, kinds)
			d.Kinds = &left
		}
		return true, true
	}
	return held, false
}

// holdsKinds: no kind known on both sides is larger in b than in a.
func holdsKinds(a, b TokenKinds) bool {
	for _, k := range [][2]*int64{{a.InputTokens, b.InputTokens}, {a.CacheReadTokens, b.CacheReadTokens}, {a.CacheWriteTokens, b.CacheWriteTokens}} {
		if k[0] != nil && k[1] != nil && *k[0] < *k[1] {
			return false
		}
	}
	return true
}

// accountedSources: the sources with accounted responses.
func (v PerfView) accountedSources() map[string]bool {
	sources := map[string]bool{}
	for _, r := range v.Ledger.UsageRows {
		sources[r.Source] = true
	}
	return sources
}

// withoutReadImports is the view whose imported rows are the ones the history totals count, for a
// view that reads the rows without accounted().
func (v PerfView) withoutReadImports() PerfView {
	sources := v.accountedSources()
	if len(sources) == 0 {
		return v
	}
	rows := slices.Clone(v.Ledger.Rows)
	v.dropReadImports(rows, sources)
	v.Ledger.Rows = rows
	return v
}

// dropReadImports takes out of the imported rows what accounting read again. An import that read usage
// replaced the source's rows in the same run, so they all go. Otherwise the import ended at the live
// ledger's start while a live scan reads that whole day: its responses from before the start, up to
// the row's newest sample, are the ones the import had read. Later ones are no part of any import.
func (v PerfView) dropReadImports(rows []PerfRow, sources map[string]bool) {
	legacy := map[string][]int{} // source -> its imported rows without accounted usage
	for i := range rows {
		r := &rows[i]
		if r.Origin != OriginImport || !sources[r.Source] {
			continue
		}
		if v.Ledger.usageScans != nil && v.Ledger.usageScans.imported[r.Source] {
			r.setUsage(PerfRow{})
			continue
		}
		legacy[r.Source] = append(legacy[r.Source], i)
	}
	if len(legacy) == 0 {
		return
	}
	for _, key := range slices.Sorted(maps.Keys(v.Ledger.UsageSessions)) {
		for _, q := range v.Ledger.UsageSessions[key] {
			if q.sidechain || !q.At.Before(v.Ledger.Since) {
				continue
			}
			var days []SessionDay
			var from []int
			for _, i := range legacy[q.Source] {
				r := &rows[i]
				if r.LastAt == nil || q.At.Before(r.LastAt.Add(time.Minute)) {
					days = append(days, SessionDay{Day: r.Day, Model: r.Model, ObservedRequests: r.ObservedRequests, ObservedOutputTokens: r.ObservedOutputTokens, Kinds: &r.TokenKinds})
					from = append(from, i)
				}
			}
			held, taken := takeResponse(days, days, q)
			for n, d := range days {
				if held && !taken && d.Model == q.Model && d.Day == day(q.At) {
					d = SessionDay{} // cannot be told apart
				}
				left := PerfRow{ObservedRequests: d.ObservedRequests, ObservedOutputTokens: d.ObservedOutputTokens}
				if d.Kinds != nil {
					left.TokenKinds = *d.Kinds
				}
				rows[from[n]].setUsage(left)
			}
		}
	}
}
