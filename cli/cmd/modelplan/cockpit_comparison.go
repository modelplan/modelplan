// SPDX-License-Identifier: MIT
package main

import (
	"encoding/json"
	"math"
	"slices"
	"sort"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// cockpitComparisonBudget: the encoded size the knob's comparison may take in a cockpit update, beside the usage
// ranking's quarter of the 1 MiB message. cockpitComparisonModels: the most models a scope lists.
const (
	cockpitComparisonBudget = 96 << 10
	cockpitComparisonModels = 32
	// cockpitFallbackLadderMax is the wire's limit on FallbackLadders.
	cockpitFallbackLadderMax = 256
)

type comparisonEntry struct {
	key     string // published ID, or "unlisted:" + display name
	display *string
	model   *digest.Model // nil for a model the publication does not list
	tokens  int64
	lastAt  time.Time // the aggregates' latest observation, for the ranking's tie-break only
	// position is the earliest subscription that used the model, len(order) when none did, for the tie-break only.
	position int
	latest   *comparisonEvidence
}

// cockpitComparisons computes the knob's comparison (arch K2) from one verified client publication (the same one
// the public fields are converted from) and the admitted local history. "all" leaves out the verified subscriptions in
// hidden, and the result names them. Per range and scope ("all", or one verified
// subscription) it ranks the models by their total tokens, taken from the full scoped aggregates (every thread once,
// before any list is capped), and picks each model's current effort: that of its newest exactly dated request
// (cockpit_current_effort.go). Day totals only rank, and dated fallback (≈) models are never observed. Then each model
// and current effort gets one K1 comparison per published effort. A scope without a current effort can use
// FallbackLadders, which carry the public recommendation or just detents when there is no recommendation.
// order lists the subscriptions as the client shows them by default, for the ranking's tie-break.
// Nil without a verified client publication or local history.
func cockpitComparisons(perf speed.PerfView, published *digest.Digest, sources map[string]bool, verified map[string]bool, hidden []string, order ...string) *wire.CockpitEffortComparisons {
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
	// Accounting-only responses belong to Usage. The knob ranks observed turns
	// and uses the response ledger only to recover missing kinds on those days.
	view.Ledger.UsageRows = nil
	view.Ledger.Rows = nil
	for _, r := range perf.Ledger.Rows {
		if sources[r.Source] {
			view.Ledger.Rows = append(view.Ledger.Rows, r)
		}
	}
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
	var applied []string
	for _, ref := range hidden {
		if verified[ref] {
			applied = append(applied, ref)
		}
	}
	sort.Strings(applied)
	live := view.LiveEvidence()
	evidence := collectEffortEvidence(view, live, verified, applied, resolve, trusted)
	now := perf.Now
	local := now.Local()
	midnight := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, time.Local)
	ranges := []struct {
		window speed.UsageWindow
		days   int
	}{{u.Today, 1}, {u.Recent7d, 7}, {u.Recent30d, 30}}
	lists := make([][]comparisonScope, len(ranges))
	for i, r := range ranges {
		lists[i] = comparisonScopes(r.window, midnight.AddDate(0, 0, -(r.days-1)), now, live, verified, applied, order, resolve, evidence)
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
		out := &wire.CockpitEffortComparisons{PublicationID: published.PublicationID, Ladders: []wire.CockpitEffortLadder{}, HiddenSubscriptions: applied}
		ladders := map[[2]string]bool{}
		emit := func(scopes []comparisonScope) []wire.CockpitComparisonScope {
			result := make([]wire.CockpitComparisonScope, 0, len(scopes))
			for i, scope := range scopes {
				if i > keep { // scopes[0] is "all"
					out.Truncated = true
					continue
				}
				list := func(entries []*comparisonEntry) []wire.CockpitComparisonModel {
					entries = entries[:min(len(entries), limit)]
					models := make([]wire.CockpitComparisonModel, 0, len(entries))
					for _, e := range entries {
						m := wire.CockpitComparisonModel{Model: e.key, Tokens: e.tokens}
						if e.display != nil {
							m.Model, m.ModelDisplay = "unknown", e.display
						}
						if e.latest != nil {
							m.Current = &wire.CockpitCurrentEffort{Effort: e.latest.effort, Basis: e.latest.basis, Source: e.latest.source, ObservedAt: e.latest.at.UTC()}
							if key := [2]string{e.key, e.latest.effort}; !ladders[key] {
								ladders[key] = true
								out.Ladders = append(out.Ladders, cockpitEffortLadder(e.model, e.latest.effort))
							}
						}
						if key := [2]string{e.key, ""}; e.model != nil && len(e.model.Efforts) != 0 && !ladders[key] {
							ladders[key] = true
							out.FallbackLadders = append(out.FallbackLadders, cockpitFallbackLadder(e.model))
						}
						models = append(models, m)
					}
					return models
				}
				entry := wire.CockpitComparisonScope{Scope: scope.name, Models: list(scope.entries), LiveModels: list(scope.live)}
				entry.OtherModels = len(scope.entries) - len(entry.Models)
				// OtherModels counts measured models only; a cut live list also leaves membership incomplete.
				if len(entry.LiveModels) < len(scope.live) {
					out.Truncated = true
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
		sort.Slice(out.FallbackLadders, func(i, j int) bool { return out.FallbackLadders[i].Model < out.FallbackLadders[j].Model })
		if b, err := json.Marshal(out); err == nil && len(b) <= cockpitComparisonBudget {
			addUnusedFallbackLadders(out, published, listed, len(b))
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
	live    []*comparisonEntry // a live record in the range, no recorded usage there
}

// comparisonScopes builds one range's scopes, "all" first and then the verified subscriptions in reference order.
// "all" holds the sessions bound to no subscription and every verified one not in hidden; a session bound to an unverified
// subscription is in no scope (its aggregates are never built). Tokens come only from the aggregates.
func comparisonScopes(w speed.UsageWindow, from, now time.Time, live []speed.LiveSession, verified map[string]bool, hidden, order []string,
	resolve func(raw, source string) (string, *string, *digest.Model), evidence effortEvidence) []comparisonScope {
	scopes := map[string]map[string]*comparisonEntry{}
	position := func(ref string) int {
		if i := slices.Index(order, ref); i >= 0 {
			return i
		}
		return len(order)
	}
	add := func(scope, ref string, key speed.UsageModelKey, o speed.UsageModelObservation) {
		id, display, m := resolve(key.Model, key.Source)
		if id == "" {
			return
		}
		if scopes[scope] == nil {
			scopes[scope] = map[string]*comparisonEntry{}
		}
		entry := scopes[scope][id]
		if entry == nil {
			entry = &comparisonEntry{key: id, display: display, model: m, position: len(order)}
			scopes[scope][id] = entry
		}
		entry.position = min(entry.position, position(ref))
		entry.tokens += min(max(o.Tokens, 0), math.MaxInt64-entry.tokens)
		if o.LastAt.After(entry.lastAt) {
			entry.lastAt = o.LastAt
		}
	}
	for key, o := range w.UnboundModels {
		add("all", "", key, o)
	}
	for _, scope := range w.ProjectScopes {
		if !verified[scope.SubscriptionRef] {
			continue
		}
		for key, o := range scope.Models {
			add(scope.SubscriptionRef, scope.SubscriptionRef, key, o)
			if !slices.Contains(hidden, scope.SubscriptionRef) {
				add("all", scope.SubscriptionRef, key, o)
			}
		}
	}
	// The aggregates only rank: a day rollup dates no configuration. A live record never adds tokens or enters the
	// ranking (its thread's completed turns are in the aggregates, and an open turn is not yet measured); a model that
	// has nothing else is kept apart, for the knob.
	liveOnly := map[string]map[string]*comparisonEntry{}
	for _, s := range live {
		id, display, m := resolve(s.Model, s.Source)
		if id == "" || s.LastAt.Before(from) || s.LastAt.After(now) {
			continue
		}
		for _, scope := range evidenceScopes(subscriptionOf(s), verified, hidden) {
			if scopes[scope][id] != nil {
				continue
			}
			if liveOnly[scope] == nil {
				liveOnly[scope] = map[string]*comparisonEntry{}
			}
			entry := liveOnly[scope][id]
			if entry == nil {
				entry = &comparisonEntry{key: id, display: display, model: m, lastAt: s.LastAt, position: len(order)}
				liveOnly[scope][id] = entry
			} else if s.LastAt.After(entry.lastAt) {
				entry.lastAt = s.LastAt
			}
			entry.position = min(entry.position, position(subscriptionOf(s)))
		}
	}
	for scope := range liveOnly {
		if scopes[scope] == nil {
			scopes[scope] = map[string]*comparisonEntry{}
		}
	}
	if len(scopes) > 0 && scopes["all"] == nil {
		scopes["all"] = map[string]*comparisonEntry{} // only hidden subscriptions have records: "all" is empty, not missing
	}
	for scope, entries := range scopes {
		for _, entry := range entries {
			if entry.model != nil {
				entry.latest = evidence.current(scope, entry.key, entry.lastAt)
			}
		}
	}
	// No day is recorded here, and a live record's lastAt can be a completion after midnight, so nothing outdates the
	// newest request.
	for scope, entries := range liveOnly {
		for _, entry := range entries {
			if entry.model != nil {
				entry.latest = evidence.current(scope, entry.key, time.Time{})
			}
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
		out = append(out, comparisonScope{name: name, entries: ranked(scopes[name]), live: ranked(liveOnly[name])})
	}
	return out
}

// ranked: the entries by tokens. On equal use the model whose current effort is the recommended one (the key's ★)
// leads, then subscription order; the newest and then the model key only make the rest stable.
func ranked(models map[string]*comparisonEntry) []*comparisonEntry {
	entries := make([]*comparisonEntry, 0, len(models))
	for _, entry := range models {
		entries = append(entries, entry)
	}
	star := func(e *comparisonEntry) bool { return e.latest != nil && e.latest.effort == e.model.Recommended }
	sort.Slice(entries, func(i, j int) bool {
		a, b := entries[i], entries[j]
		if a.tokens != b.tokens {
			return a.tokens > b.tokens
		}
		if star(a) != star(b) {
			return star(a)
		}
		if a.position != b.position {
			return a.position < b.position
		}
		if !a.lastAt.Equal(b.lastAt) {
			return a.lastAt.After(b.lastAt)
		}
		return a.key < b.key
	})
	return entries
}

// cockpitSubscriptionOrder is the engine's default subscription order: the rows' accounts as the projection lists
// them. A client's saved order stays in the client.
func cockpitSubscriptionOrder(projection rows.Projection) []string {
	order := []string{}
	for _, row := range projection.Rows {
		for _, account := range row.Accounts {
			if ref := account.SubscriptionRef; ref != nil && !slices.Contains(order, *ref) {
				order = append(order, *ref)
			}
		}
	}
	return order
}

// cockpitEffortLadder: the model's published effort order and one K1 comparison per effort against current.
func cockpitEffortLadder(m *digest.Model, current string) wire.CockpitEffortLadder {
	out := wire.CockpitEffortLadder{Model: m.ID, Current: current, Efforts: []string{}, Targets: []wire.CockpitEffortComparison{}}
	for _, e := range m.Efforts {
		if len(out.Efforts) == 32 {
			break
		}
		out.Efforts = append(out.Efforts, e.Effort)
		if current == "" {
			continue
		}
		c := digest.CompareEfforts(m, current, e.Effort)
		out.Targets = append(out.Targets, wire.CockpitEffortComparison{Effort: e.Effort, AbilityBaseline: c.AbilityBaseline, AbilityTarget: c.AbilityTarget,
			AbilityDelta: c.AbilityDelta, AbilityRelative: c.AbilityRelative, AbilityRatio: c.AbilityRatio, AbilityPercent: c.AbilityPercent, CostCurrent: c.CostCurrent,
			CostTarget: c.CostTarget, CostRatio: c.CostRatio, TimeCurrent: c.TimeCurrent, TimeTarget: c.TimeTarget, SpeedRatio: c.SpeedRatio})
	}
	return out
}

// addUnusedFallbackLadders gives the models no scope lists (a subscription's unused models, which the client draws as
// hollow rings and can select) the same comparison against their baseline, so a client never has to compute one:
// only Go knows the within-model chain. They follow the scoped ladders and take only what is left of the budget, in
// the publication's order; a model that does not fit keeps bare detents on the client. size is the encoded size of out.
func addUnusedFallbackLadders(out *wire.CockpitEffortComparisons, published *digest.Digest, listed map[string]*digest.Model, size int) {
	have := map[string]bool{}
	for _, l := range out.FallbackLadders {
		have[l.Model] = true
	}
	added := false
	for i := range published.Models {
		m := &published.Models[i]
		if listed[m.ID] != m || have[m.ID] || len(m.Efforts) == 0 || len(out.FallbackLadders) >= cockpitFallbackLadderMax {
			continue
		}
		ladder := cockpitFallbackLadder(m)
		b, err := json.Marshal(ladder)
		if err != nil || size+len(b)+1 > cockpitComparisonBudget {
			continue
		}
		size += len(b) + 1
		have[m.ID] = true
		out.FallbackLadders = append(out.FallbackLadders, ladder)
		added = true
	}
	if added {
		sort.Slice(out.FallbackLadders, func(i, j int) bool { return out.FallbackLadders[i].Model < out.FallbackLadders[j].Model })
	}
}
