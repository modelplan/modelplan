// SPDX-License-Identifier: MIT
package main

import (
	"encoding/json"
	"math"
	"sort"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// cockpitUsage ranks every session and project by total tokens over today, 7 and 30 days (owner decision D470).
// Only admitted sources count. Labels and titles cross only while project labels are on; the bucket kinds
// (independent chats, home, none) never carry a label.
func cockpitUsage(perf speed.PerfView, allowed map[string]bool, groups map[string][]wire.CockpitAccount, labels bool, models []digest.Model, tiers []digest.SpeedTier, windows ...digest.MultiplierWindow) *wire.CockpitUsage {
	var pricer speed.Pricer
	if publishesPrices(models) {
		pricer = newPublicationPricer(models, tiers, windows...)
	}
	view := perf
	view.Ledger.Sessions = nil
	for _, s := range perf.Ledger.Sessions {
		if allowed[s.Source] {
			view.Ledger.Sessions = append(view.Ledger.Sessions, s)
		}
	}
	view.Ledger.UsageSessions = map[string][]speed.SessionResponse{}
	for key, rs := range perf.Ledger.UsageSessions {
		for _, r := range rs {
			if allowed[r.Source] {
				view.Ledger.UsageSessions[key] = append(view.Ledger.UsageSessions[key], r)
			}
		}
	}
	conv := func(w speed.UsageWindow) wire.CockpitUsageWindow {
		out := wire.CockpitUsageWindow{Tokens: usageTokens(w.Total), SessionCount: w.Sessions, ProjectCount: w.Projects,
			Projects: []wire.CockpitUsageProject{}, Sessions: []wire.CockpitUsageSession{},
			OtherProjects: usageOther(w.OtherProjects), OtherSessions: usageOther(w.OtherSessions)}
		out.CostUsd, out.CostState = usageCost(w.Cost)
		for _, r := range w.ProjectRows {
			out.Projects = append(out.Projects, usageProject(r, labels, models))
		}
		for _, r := range w.SessionRows {
			out.Sessions = append(out.Sessions, usageSession(r, labels, models))
		}
		if w.Review.Runs > 0 {
			b := &wire.CockpitBackgroundReview{Runs: w.Review.Runs, Tokens: usageTokens(w.Review.Tokens), Share: usageShare(w.Review.Share),
				ModelApprox: w.Review.ModelApprox, LastObservedAt: w.Review.LastAt.UTC()}
			b.CostUsd, b.CostState = usageCost(w.Review.Cost)
			b.Model = usageModel(w.Review.Model, "codex", models)
			out.BackgroundReview = b
		}
		return out
	}
	// macrevb-1303-4: the cockpit update is one message under the page's and the native host's 1 MiB limit, and a
	// refused message drops every other figure with it. The ranking therefore stays within cockpitUsageBudget: when
	// 200 rows per list (with long Unicode names) would not fit, fewer rows are listed and the rest are summed into
	// "other", so totals and shares stay exact and the cut is explicit (other.count).
	verified := func(ref string) bool { _, ok := groups[ref]; return ok }
	for limit := speed.RankCap; ; limit /= 2 {
		u := view.UsageCappedWithProjectScopes(pricer, limit, verified)
		out := &wire.CockpitUsage{Measure: u.Measure, Today: conv(u.Today), Recent7d: conv(u.Recent7d), Recent30d: conv(u.Recent30d)}
		for scopedLimit := limit; ; scopedLimit /= 2 {
			out.Today.SubscriptionProjects = cockpitProjectScopes(u.Today.ProjectScopes, labels, scopedLimit, models)
			out.Recent7d.SubscriptionProjects = cockpitProjectScopes(u.Recent7d.ProjectScopes, labels, scopedLimit, models)
			out.Recent30d.SubscriptionProjects = cockpitProjectScopes(u.Recent30d.ProjectScopes, labels, scopedLimit, models)
			if b, err := json.Marshal(out); err == nil && len(b) <= cockpitUsageBudget {
				return out
			}
			if limit > cockpitUsageMinRows {
				break
			}
			// At the floor for the global lists, trim scoped projects and models. Each scope keeps
			// its session count and omitted project count, plus its leading model when one is known.
			if scopedLimit == 0 {
				return out
			}
		}
	}
}

func cockpitProjectScopes(scopes []speed.UsageProjectScope, labels bool, limit int, models []digest.Model) *[]wire.CockpitUsageProjectScope {
	scopes = scopes[:min(len(scopes), 128)]
	out := make([]wire.CockpitUsageProjectScope, 0, len(scopes))
	for _, scope := range scopes {
		count := min(len(scope.Projects), limit)
		projects := make([]wire.CockpitUsageScopedProject, 0, count)
		for _, row := range scope.Projects[:count] {
			kind := usageKind(row.ProjectKind)
			projects = append(projects, wire.CockpitUsageScopedProject{Kind: kind, Label: usageProjectLabel(row.Label, kind, labels),
				Tokens: row.Tokens.Total, Sessions: row.Sessions})
		}
		entry := wire.CockpitUsageProjectScope{SubscriptionRef: scope.SubscriptionRef, SessionCount: scope.SessionCount,
			Projects: projects, OtherProjects: len(scope.Projects) - count}
		if uses := cockpitScopedModels(scope.SessionRows, models, min(max(1, limit), 128)); len(uses) != 0 {
			entry.Models = &uses
		}
		out = append(out, entry)
	}
	return &out
}

func cockpitScopedModels(sessions []speed.UsageRow, models []digest.Model, limit int) []wire.CockpitUsageScopedModel {
	byModel := map[string]wire.CockpitUsageScopedModel{}
	latestRef := map[string]string{}
	for _, session := range sessions {
		if session.ModelApprox {
			continue
		}
		id := usageModel(session.Model, session.Source, models)
		if id == nil {
			continue
		}
		entry := byModel[*id]
		entry.Model = *id
		entry.Tokens += min(session.Tokens.Total, math.MaxInt64-entry.Tokens)
		// Pick the reported effort from the latest session, with a stable tie-break at minute precision.
		if session.LastAt.After(entry.LastObservedAt) || (session.LastAt.Equal(entry.LastObservedAt) &&
			(latestRef[*id] == "" || session.Ref < latestRef[*id])) {
			entry.LastObservedAt = session.LastAt.UTC()
			entry.Effort = usageEffort(session.Configs)
			latestRef[*id] = session.Ref
		}
		byModel[*id] = entry
	}
	out := make([]wire.CockpitUsageScopedModel, 0, len(byModel))
	for _, entry := range byModel {
		out = append(out, entry)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Tokens != out[j].Tokens {
			return out[i].Tokens > out[j].Tokens
		}
		return out[i].Model < out[j].Model
	})
	return out[:min(len(out), limit)]
}

// cockpitUsageBudget: the encoded size the usage ranking may take in a cockpit update (a quarter of the 1 MiB
// message limit, beside the rest of the cockpit). cockpitUsageMinRows: the fewest rows a list is cut to; at the
// bounded name and title lengths that many rows always fit.
const (
	cockpitUsageBudget  = 256 << 10
	cockpitUsageMinRows = 12
)

func usageTokens(t speed.TokenSums) wire.CockpitUsageTokens {
	return wire.CockpitUsageTokens{Total: t.Total, Input: t.Input, Output: t.Output, CacheRead: t.CacheRead, CacheWrite: t.CacheWrite, Complete: t.Complete}
}

func usageOther(o speed.UsageOther) wire.CockpitUsageOther {
	out := wire.CockpitUsageOther{Count: o.Count, Tokens: usageTokens(o.Tokens), Share: usageShare(o.Share)}
	out.CostUsd, out.CostState = usageCost(o.Cost)
	return out
}

// usageShare: four decimals, so a page can show a percentage and the rows still add up to 1 within rounding.
func usageShare(s float64) float64 { return math.Round(s*10000) / 10000 }

func usageCost(c speed.Cost) (*float64, wire.CockpitCostState) {
	state := wire.CostStateUnpriced
	switch c.State {
	case speed.CostPriced:
		state = wire.CostStatePriced
	case speed.CostPartial:
		state = wire.CostStatePartial
	}
	if c.USD == nil {
		return nil, state
	}
	v := math.Round(*c.USD*100) / 100
	return &v, state
}

// usageModel: a published model ID, or nil. A model the publication does not list is never sent as a raw ID.
func usageModel(raw, source string, models []digest.Model) *string {
	if raw == "" {
		return nil
	}
	if id := cockpitModelID(raw, source, models); id != "unknown" {
		return &id
	}
	return nil
}

func usageEffort(configs []speed.SessionConfig) *string {
	if len(configs) == 0 {
		return nil
	}
	switch e := configs[0].Effort; e {
	case "low", "medium", "high", "xhigh", "max", "ultra":
		if configs[0].EffortStatus == "reported" {
			return &e
		}
	}
	return nil
}

func usageKind(k string) wire.CockpitProjectKind {
	switch k {
	case speed.KindRepo, speed.KindWorkspace, speed.KindIndependent, speed.KindHome, speed.KindNone:
		return wire.CockpitProjectKind(k)
	}
	return ""
}

// cockpitProjectState: bucket kinds are "no project" whatever their reference; otherwise a name is shown,
// withheld (labels off) or unreadable.
func cockpitProjectState(ref *string, label *string, kind wire.CockpitProjectKind, labels bool) (wire.CockpitProjectState, *string) {
	switch {
	case ref == nil, kind == wire.ProjectKindIndependent, kind == wire.ProjectKindHome, kind == wire.ProjectKindNone:
		return wire.ProjectNone, nil
	case !labels:
		return wire.ProjectHidden, nil
	case label != nil && safeCockpitLabel(*label):
		return wire.ProjectNamed, label
	}
	return wire.ProjectUnnamed, unnamedProjectLabel(*ref)
}

func usageProject(r speed.UsageRow, labels bool, models []digest.Model) wire.CockpitUsageProject {
	kind := usageKind(r.ProjectKind)
	p := wire.CockpitUsageProject{Ref: r.Ref, Kind: kind, Sessions: r.Sessions, Sources: r.Sources, SubscriptionRefs: r.SubscriptionRefs,
		FirstObservedAt: r.FirstAt.UTC(), LastObservedAt: r.LastAt.UTC(), Running: r.Running, Tokens: usageTokens(r.Tokens), Share: usageShare(r.Share),
		ModelApprox: r.ModelApprox, Effort: usageEffort(r.Configs)}
	if p.Sources == nil {
		p.Sources = []string{}
	}
	if p.SubscriptionRefs == nil {
		p.SubscriptionRefs = []string{}
	}
	p.Label = usageProjectLabel(r.Label, kind, labels)
	p.CostUsd, p.CostState = usageCost(r.Cost)
	p.Model = usageModel(r.Model, r.Source, models)
	return p
}

func usageProjectLabel(label *string, kind wire.CockpitProjectKind, labels bool) *string {
	if labels && label != nil && safeCockpitLabel(*label) && kind != wire.ProjectKindIndependent && kind != wire.ProjectKindHome && kind != wire.ProjectKindNone {
		return label
	}
	return nil
}

func usageSession(r speed.UsageRow, labels bool, models []digest.Model) wire.CockpitUsageSession {
	kind := usageKind(r.ProjectKind)
	state, label := cockpitProjectState(r.ProjectRef, r.Label, kind, labels)
	s := wire.CockpitUsageSession{SessionRef: r.Ref, Source: r.Source, SubscriptionRef: r.SubscriptionRef, ProjectRef: r.ProjectRef, ProjectKind: kind,
		ProjectLabel: label, ProjectState: state, FirstObservedAt: r.FirstAt.UTC(), LastObservedAt: r.LastAt.UTC(), Running: r.Running,
		Tokens: usageTokens(r.Tokens), Share: usageShare(r.Share), ModelApprox: r.ModelApprox, Effort: usageEffort(r.Configs)}
	if labels && r.Title != nil && safeCockpitTitle(*r.Title) {
		s.Title = r.Title
	}
	s.CostUsd, s.CostState = usageCost(r.Cost)
	s.Model = usageModel(r.Model, r.Source, models)
	return s
}

// safeCockpitTitle: a session title is shown as is, one line, bounded.
func safeCockpitTitle(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	return len([]rune(s)) <= 96
}
