// SPDX-License-Identifier: MIT
package main

import (
	"encoding/json"
	"math"
	"sort"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// cockpitComparisonBudget: the encoded size the knob's comparison may take in a cockpit update, beside the usage
// ranking's quarter of the 1 MiB message. cockpitComparisonModels: the most models a scope lists.
const (
	cockpitComparisonBudget = 96 << 10
	cockpitComparisonModels = 32
)

// comparisonEvidence is one observation of a model's effort. Effort is the published effort key, or "" when the
// observation reported none, reported one the model's published ladder lacks, or mixed several: such an observation
// is not a baseline and blocks any baseline it could be newer than. The model's last use it describes happened at
// some time in [lo, hi]; precise evidence (a live record, or a thread's final turn when its final day holds one
// configuration only) has lo == hi.
type comparisonEvidence struct {
	effort, basis, source string
	lo, hi                time.Time
	precise               bool
}

// newestEffort is the baseline the evidence establishes, or nil. The candidate is the evidence that can be latest
// (the greatest hi; on a tie precise, then reported, then a fixed order). It stands only when it reported a published
// effort and every evidence of another effort (or of none) certainly ended before it: an overlap means the newest
// effort cannot be established, and no older effort is carried forward.
func newestEffort(evidence []comparisonEvidence) *comparisonEvidence {
	if len(evidence) == 0 {
		return nil
	}
	w := evidence[0]
	for _, e := range evidence[1:] {
		switch {
		case !e.hi.Equal(w.hi):
			if e.hi.After(w.hi) {
				w = e
			}
		case e.precise != w.precise:
			if e.precise {
				w = e
			}
		case (e.effort != "") != (w.effort != ""):
			if e.effort != "" {
				w = e
			}
		case e.basis+e.source+e.effort < w.basis+w.source+w.effort:
			w = e
		}
	}
	if w.effort == "" {
		return nil
	}
	for _, e := range evidence {
		if e.effort == w.effort {
			continue
		}
		// Evidence that ends exactly at a precise instant describes that same final turn, so it does not compete.
		if e.hi.After(w.lo) || (e.hi.Equal(w.lo) && !w.precise) {
			return nil
		}
	}
	return &w
}

// sessionEvidence is a recorded thread's evidence per raw (source, model) within the range's days. Day rollups carry
// no time per configuration, so only the model's latest day in range counts: its effort is known when that day holds
// one effort for the model, and its time is the thread's final turn when that day is the thread's last and holds no
// other configuration; otherwise it is anywhere in that day (from the thread's first turn, to its last).
func sessionEvidence(s speed.PerfSession, from, through string, trusted func(model, effort, status string) string) map[string]comparisonEvidence {
	type dayModel struct {
		efforts map[string]bool
	}
	lastDay := s.LastAt.Local().Format(time.DateOnly)
	byDay := map[string]map[string]*dayModel{}
	configs := map[string]map[[3]string]bool{}
	for _, d := range s.Days {
		if d.Day < from || d.Day > through {
			continue
		}
		total, _ := d.CompleteTotal()
		if total == 0 && d.ObservedOutputTokens <= 0 && d.ObservedRequests <= 0 {
			continue
		}
		if configs[d.Day] == nil {
			configs[d.Day], byDay[d.Day] = map[[3]string]bool{}, map[string]*dayModel{}
		}
		configs[d.Day][[3]string{d.Model, d.Effort, d.EffortStatus}] = true
		if d.Model == "" || d.Model == "unknown" || d.Model == "codex-auto-review" {
			continue
		}
		m := byDay[d.Day][d.Model]
		if m == nil {
			m = &dayModel{efforts: map[string]bool{}}
			byDay[d.Day][d.Model] = m
		}
		m.efforts[trusted(d.Model, d.Effort, d.EffortStatus)] = true
	}
	latest := map[string]string{}
	for day, models := range byDay {
		for model := range models {
			if day > latest[model] {
				latest[model] = day
			}
		}
	}
	out := map[string]comparisonEvidence{}
	for model, day := range latest {
		start, err := time.ParseInLocation(time.DateOnly, day, time.Local)
		if err != nil {
			continue
		}
		e := comparisonEvidence{basis: "history", source: s.Source, lo: start, hi: start.AddDate(0, 0, 1).Add(-time.Nanosecond)}
		if efforts := byDay[day][model].efforts; len(efforts) == 1 {
			for effort := range efforts {
				e.effort = effort
			}
		}
		if s.FirstAt.After(e.lo) && !s.FirstAt.After(e.hi) {
			e.lo = s.FirstAt
		}
		if day == lastDay && !s.LastAt.Before(e.lo) {
			e.hi = s.LastAt
			if len(configs[day]) == 1 {
				e.lo, e.precise = s.LastAt, true
			}
		}
		out[model] = e
	}
	return out
}

type comparisonEntry struct {
	key      string // published ID, or "unlisted:" + display name
	display  *string
	model    *digest.Model // nil for a model the publication does not list
	tokens   int64
	lastAt   time.Time // the aggregates' latest observation, for the ranking's tie-break only
	evidence []comparisonEvidence
	latest   *comparisonEvidence
}

// cockpitComparisons computes the knob's comparison (arch K2) from one verified client publication (the same one
// the public fields are converted from) and the admitted local history. Per range and scope ("all", or one verified
// subscription) it ranks the models by their total tokens, taken from the full scoped aggregates (every thread once,
// before any list is capped), and picks each model's current effort: the newest observation, from the day rollups
// or a live record of a model already listed there, counts only when it reported an effort the model's published
// ladder has. The ★ recommendation never stands in, and dated fallback (≈) models are never observed. Then each
// model and current effort gets one K1 comparison per published effort. Nil without a verified client publication or
// local history.
func cockpitComparisons(perf speed.PerfView, published *digest.Digest, sources map[string]bool, verified map[string]bool) *wire.CockpitEffortComparisons {
	if published == nil || published.Source != digest.ComponentClient || published.PublicationID == "" || len(published.PublicationID) > 128 || !perf.OK {
		return nil
	}
	// Only models the public fields carry (allCockpitModels' rule) can be compared, so a client finds each one there.
	listed := map[string]*digest.Model{}
	for i := range published.Models {
		if len(listed) == 256 {
			break
		}
		m := &published.Models[i]
		if _, ok := publishedCockpitModel(*m); ok && listed[m.ID] == nil {
			listed[m.ID] = m
		}
	}
	view := perf
	view.Ledger.Sessions, view.Ledger.Live = nil, nil
	for _, s := range perf.Ledger.Sessions {
		if sources[s.Source] {
			view.Ledger.Sessions = append(view.Ledger.Sessions, s)
		}
	}
	for _, r := range perf.Ledger.Live {
		if sources[r.Source] {
			view.Ledger.Live = append(view.Ledger.Live, r)
		}
	}
	view.Ledger.UsageSessions = map[string][]speed.SessionResponse{}
	for key, rs := range perf.Ledger.UsageSessions {
		for _, r := range rs {
			if sources[r.Source] {
				view.Ledger.UsageSessions[key] = append(view.Ledger.UsageSessions[key], r)
			}
		}
	}
	// Unpriced and listing one row: only the scoped model aggregates are read, and they are built before the cap.
	u := view.UsageCappedWithProjectScopes(nil, 1, func(ref string) bool { return verified[ref] })
	live := view.LiveSessions()
	models := published.Models
	resolve := func(raw, source string) (string, *string, *digest.Model) {
		id := cockpitModelID(raw, source, models)
		if m := listed[id]; m != nil {
			return id, nil, m
		}
		if display := cockpitUnlistedModelDisplay("unknown", raw); display != nil && id == "unknown" {
			return "unlisted:" + *display, display, nil
		}
		return "", nil, nil
	}
	trusted := func(m *digest.Model, effort, status string) string {
		if m == nil || reportedUsageEffort(effort, status) == nil {
			return ""
		}
		if e := m.Effort(effort); e != nil {
			return e.Effort
		}
		return ""
	}
	now := perf.Now
	local := now.Local()
	midnight := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, time.Local)
	ranges := []struct {
		window speed.UsageWindow
		days   int
	}{{u.Today, 1}, {u.Recent7d, 7}, {u.Recent30d, 30}}
	lists := make([][]comparisonScope, len(ranges))
	for i, r := range ranges {
		lists[i] = comparisonScopes(r.window, view.Ledger.Sessions, midnight.AddDate(0, 0, -(r.days-1)), now, live, verified, resolve, trusted)
	}
	subscriptions := 0
	for _, scopes := range lists {
		subscriptions = max(subscriptions, len(scopes))
	}
	// The budget holds at every size: models per scope are halved first (otherModels counts the rest); at one model
	// per scope the subscription scopes are dropped from the highest reference down ("all" stays) and the result says
	// it is truncated. A result that still does not fit is withheld.
	limit, keep := cockpitComparisonModels, subscriptions
	for {
		out := &wire.CockpitEffortComparisons{PublicationID: published.PublicationID, Ladders: []wire.CockpitEffortLadder{}}
		ladders := map[[2]string]bool{}
		emit := func(scopes []comparisonScope) []wire.CockpitComparisonScope {
			result := make([]wire.CockpitComparisonScope, 0, len(scopes))
			for i, scope := range scopes {
				if i > keep { // scopes[0] is "all"
					out.Truncated = true
					continue
				}
				count := min(len(scope.entries), limit)
				entry := wire.CockpitComparisonScope{Scope: scope.name, Models: make([]wire.CockpitComparisonModel, 0, count), OtherModels: len(scope.entries) - count}
				for _, e := range scope.entries[:count] {
					m := wire.CockpitComparisonModel{Model: e.key, Tokens: e.tokens}
					if e.display != nil {
						m.Model, m.ModelDisplay = "unknown", e.display
					}
					if e.model != nil && e.latest != nil && e.latest.effort != "" {
						m.Current = &wire.CockpitCurrentEffort{Effort: e.latest.effort, Basis: e.latest.basis, Source: e.latest.source, ObservedAt: e.latest.hi.UTC()}
						if key := [2]string{e.key, e.latest.effort}; !ladders[key] {
							ladders[key] = true
							out.Ladders = append(out.Ladders, cockpitEffortLadder(e.model, e.latest.effort))
						}
					}
					entry.Models = append(entry.Models, m)
				}
				result = append(result, entry)
			}
			return result
		}
		out.Today, out.Recent7d, out.Recent30d = emit(lists[0]), emit(lists[1]), emit(lists[2])
		sort.Slice(out.Ladders, func(i, j int) bool {
			a, b := out.Ladders[i], out.Ladders[j]
			if a.Model != b.Model {
				return a.Model < b.Model
			}
			return a.Current < b.Current
		})
		if b, err := json.Marshal(out); err == nil && len(b) <= cockpitComparisonBudget {
			return out
		}
		switch {
		case limit > 1:
			limit /= 2
		case keep > 0:
			keep /= 2
		default:
			return nil
		}
	}
}

type comparisonScope struct {
	name    string
	entries []*comparisonEntry
}

// comparisonScopes builds one range's scopes, "all" first and then the verified subscriptions in reference order.
// "all" holds the sessions bound to no subscription and every verified one; a session bound to an unverified
// subscription is in no scope (its aggregates are never built). Tokens come only from the aggregates.
func comparisonScopes(w speed.UsageWindow, sessions []speed.PerfSession, from, now time.Time, live []speed.LiveSession, verified map[string]bool,
	resolve func(raw, source string) (string, *string, *digest.Model), trusted func(m *digest.Model, effort, status string) string) []comparisonScope {
	scopes := map[string]map[string]*comparisonEntry{}
	add := func(scope string, key speed.UsageModelKey, o speed.UsageModelObservation) {
		id, display, m := resolve(key.Model, key.Source)
		if id == "" {
			return
		}
		if scopes[scope] == nil {
			scopes[scope] = map[string]*comparisonEntry{}
		}
		entry := scopes[scope][id]
		if entry == nil {
			entry = &comparisonEntry{key: id, display: display, model: m}
			scopes[scope][id] = entry
		}
		entry.tokens += min(max(o.Tokens, 0), math.MaxInt64-entry.tokens)
		if o.LastAt.After(entry.lastAt) {
			entry.lastAt = o.LastAt
		}
	}
	for key, o := range w.UnboundModels {
		add("all", key, o)
	}
	for _, scope := range w.ProjectScopes {
		if !verified[scope.SubscriptionRef] {
			continue
		}
		for key, o := range scope.Models {
			add(scope.SubscriptionRef, key, o)
			add("all", key, o)
		}
	}
	// The aggregates rank; they never date an effort (a thread's day rollup gives every model of its final day the
	// thread's last turn). The baseline comes from each thread's own evidence, for models its scope already lists.
	targetsOf := func(ref *string) []string {
		if ref == nil || *ref == "" {
			return []string{"all"}
		}
		if !verified[*ref] {
			return nil
		}
		return []string{"all", *ref}
	}
	fromDay, throughDay := from.Format(time.DateOnly), now.Local().Format(time.DateOnly)
	for _, s := range sessions {
		ref := s.SubscriptionRef
		targets := targetsOf(&ref)
		if len(targets) == 0 {
			continue
		}
		evidence := sessionEvidence(s, fromDay, throughDay, func(raw, effort, status string) string {
			_, _, m := resolve(raw, s.Source)
			return trusted(m, effort, status)
		})
		for raw, e := range evidence {
			id, _, m := resolve(raw, s.Source)
			if m == nil {
				continue
			}
			for _, scope := range targets {
				if entry := scopes[scope][id]; entry != nil {
					entry.evidence = append(entry.evidence, e)
				}
			}
		}
	}
	// A live record dates its thread's current configuration exactly. It never adds a model or tokens: its thread's
	// completed turns are in the aggregates, and an open turn is not yet measured.
	for _, s := range live {
		if s.LastAt.Before(from) || s.LastAt.After(now) {
			continue
		}
		id, _, m := resolve(s.Model, s.Source)
		if m == nil {
			continue
		}
		for _, scope := range targetsOf(s.SubscriptionRef) {
			if entry := scopes[scope][id]; entry != nil {
				entry.evidence = append(entry.evidence, comparisonEvidence{effort: trusted(m, s.Effort, s.EffortStatus), basis: "live", source: s.Source, lo: s.LastAt, hi: s.LastAt, precise: true})
			}
		}
	}
	for _, entries := range scopes {
		for _, entry := range entries {
			entry.latest = newestEffort(entry.evidence)
		}
	}
	names := make([]string, 0, len(scopes))
	for name := range scopes {
		if name != "all" {
			names = append(names, name)
		}
	}
	sort.Strings(names)
	if scopes["all"] != nil {
		names = append([]string{"all"}, names...)
	}
	out := make([]comparisonScope, 0, len(names))
	for _, name := range names {
		entries := make([]*comparisonEntry, 0, len(scopes[name]))
		for _, entry := range scopes[name] {
			entries = append(entries, entry)
		}
		sort.Slice(entries, func(i, j int) bool {
			a, b := entries[i], entries[j]
			if a.tokens != b.tokens {
				return a.tokens > b.tokens
			}
			if !a.lastAt.Equal(b.lastAt) {
				return a.lastAt.After(b.lastAt)
			}
			return a.key < b.key
		})
		out = append(out, comparisonScope{name: name, entries: entries})
	}
	return out
}

// cockpitEffortLadder: the model's published effort order and one K1 comparison per effort against current.
func cockpitEffortLadder(m *digest.Model, current string) wire.CockpitEffortLadder {
	out := wire.CockpitEffortLadder{Model: m.ID, Current: current, Efforts: []string{}, Targets: []wire.CockpitEffortComparison{}}
	for _, e := range m.Efforts {
		if len(out.Efforts) == 32 {
			break
		}
		c := digest.CompareEfforts(m, current, e.Effort)
		out.Efforts = append(out.Efforts, e.Effort)
		out.Targets = append(out.Targets, wire.CockpitEffortComparison{Effort: e.Effort, AbilityBaseline: c.AbilityBaseline, AbilityTarget: c.AbilityTarget,
			AbilityDelta: c.AbilityDelta, AbilityRelative: c.AbilityRelative, AbilityPercent: c.AbilityPercent, CostCurrent: c.CostCurrent,
			CostTarget: c.CostTarget, CostRatio: c.CostRatio, TimeCurrent: c.TimeCurrent, TimeTarget: c.TimeTarget, SpeedRatio: c.SpeedRatio})
	}
	return out
}
