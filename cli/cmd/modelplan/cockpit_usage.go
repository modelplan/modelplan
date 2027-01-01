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
	return cockpitUsageOptions{}.project(perf, allowed, groups, labels, models, tiers, windows...)
}

type cockpitUsageOptions struct {
	coverage      bool
	publicationID string
}

func (options cockpitUsageOptions) project(perf speed.PerfView, allowed map[string]bool, groups map[string][]wire.CockpitAccount, labels bool, models []digest.Model, tiers []digest.SpeedTier, windows ...digest.MultiplierWindow) *wire.CockpitUsage {
	var pricer speed.Pricer
	if publishesPrices(models) {
		pricer = newPublicationPricer(models, tiers, windows...)
	}
	view := perf
	view.Ledger.Rows = nil
	for _, r := range perf.Ledger.Rows {
		if allowed[r.Source] {
			view.Ledger.Rows = append(view.Ledger.Rows, r)
		}
	}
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
	conv := func(w speed.UsageWindow, minutes map[string]int) wire.CockpitUsageWindow {
		out := wire.CockpitUsageWindow{Tokens: usageTokens(w.Total), SessionCount: w.Sessions, ProjectCount: w.Projects,
			Projects: []wire.CockpitUsageProject{}, Sessions: []wire.CockpitUsageSession{},
			OtherProjects: usageOther(w.OtherProjects), OtherSessions: usageOther(w.OtherSessions)}
		out.CostUsd, out.CostState = usageCost(w.Cost)
		bindings := make([]wire.CockpitUsageBinding, 0, len(w.Bindings))
		for _, b := range w.Bindings {
			entry := wire.CockpitUsageBinding{Source: b.Source, State: wire.CockpitBindingState(speed.BindingOutcome(b.SubscriptionRef, b.Reason).State), Reason: wire.CockpitBindingReason(b.Reason), Sessions: b.Sessions, Tokens: usageTokens(b.Tokens), CostUsd: b.Cost.USD, PricedTokens: b.Cost.PricedTokens(), Approximate: b.Cost.Approximate()}
			var sum int64
			for _, slot := range b.Slots {
				value := slot.Total
				if !b.Tokens.Complete {
					value = slot.Output
				}
				entry.Slots = append(entry.Slots, value)
				sum += value
			}
			expected := b.Tokens.Total
			if !b.Tokens.Complete {
				expected = b.Tokens.Output
			}
			if sum != expected {
				entry.Slots = nil
			}
			if b.SubscriptionRef != "" {
				ref := b.SubscriptionRef
				entry.SubscriptionRef = &ref
			}
			bindings = append(bindings, entry)
		}
		out.Bindings = &bindings
		for _, r := range w.ProjectRows {
			out.Projects = append(out.Projects, usageProject(r, labels, models))
		}
		for _, r := range w.SessionRows {
			session := usageSession(r, labels, models)
			session.SameMinuteNumber = minutes[r.Ref]
			out.Sessions = append(out.Sessions, session)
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
		// Every session of the shorter windows is in the longest one, so the numbers are the same in each.
		minutes := sameMinuteNumbers(u.Recent30d.AllSessionRows, labels)
		out := &wire.CockpitUsage{Measure: u.Measure, Today: conv(u.Today, minutes), Recent7d: conv(u.Recent7d, minutes), Recent30d: conv(u.Recent30d, minutes)}
		if options.coverage {
			out.AccountingVersion = 1
			if pricer != nil {
				out.PricingPublicationID = options.publicationID
			}
		}
		for scopedLimit := limit; ; scopedLimit /= 2 {
			scope := func(target *wire.CockpitUsageWindow, source speed.UsageWindow) {
				target.SubscriptionProjects = options.cockpitProjectScopes(source.ProjectScopes, labels, scopedLimit, models)
				ranked, omitted := cockpitScopedModels(source.UnboundModels, models, min(max(1, scopedLimit), 128))
				target.UnboundModels = ranked
				if options.coverage {
					target.OtherSubscriptionProjects = len(source.ProjectScopes) - len(*target.SubscriptionProjects)
					target.OtherUnboundModels = omitted
				}
			}
			scope(&out.Today, u.Today)
			scope(&out.Recent7d, u.Recent7d)
			scope(&out.Recent30d, u.Recent30d)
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

func (options cockpitUsageOptions) cockpitProjectScopes(scopes []speed.UsageProjectScope, labels bool, limit int, models []digest.Model) *[]wire.CockpitUsageProjectScope {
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
		uses, omitted := cockpitScopedModels(scope.Models, models, min(max(1, limit), 128))
		if options.coverage {
			entry.OtherModels = omitted
		}
		if len(uses) != 0 {
			entry.Models = &uses
		}
		out = append(out, entry)
	}
	return &out
}

func cockpitScopedModels(observations map[speed.UsageModelKey]speed.UsageModelObservation, models []digest.Model, limit int) ([]wire.CockpitUsageScopedModel, int) {
	byModel := map[string]wire.CockpitUsageScopedModel{}
	for key, observed := range observations {
		id := cockpitModelID(key.Model, key.Source, models)
		display := cockpitUnlistedModelDisplay(id, key.Model)
		modelKey := id
		if id == "unknown" {
			if display == nil {
				continue
			}
			modelKey = "unlisted:" + *display
		}
		entry := byModel[modelKey]
		entry.Model, entry.ModelDisplay = id, display
		entry.Tokens += min(observed.Tokens, math.MaxInt64-entry.Tokens)
		effort := reportedUsageEffort(observed.Effort, observed.EffortStatus)
		if observed.LastAt.After(entry.LastObservedAt) || (observed.LastAt.Equal(entry.LastObservedAt) &&
			effort != nil && (entry.Effort == nil || *effort < *entry.Effort)) {
			entry.LastObservedAt = observed.LastAt.UTC()
			entry.Effort = effort
		}
		byModel[modelKey] = entry
	}
	keys := make([]string, 0, len(byModel))
	for key := range byModel {
		keys = append(keys, key)
	}
	sort.Slice(keys, func(i, j int) bool {
		if a, b := byModel[keys[i]].Tokens, byModel[keys[j]].Tokens; a != b {
			return a > b
		}
		return keys[i] < keys[j]
	})
	keys = keys[:min(len(keys), limit)]
	out := make([]wire.CockpitUsageScopedModel, 0, len(keys))
	for _, key := range keys {
		out = append(out, byModel[key])
	}
	return out, len(byModel) - len(out)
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
	return reportedUsageEffort(configs[0].Effort, configs[0].EffortStatus)
}

func reportedUsageEffort(e, status string) *string {
	switch e {
	case "low", "medium", "high", "xhigh", "max", "ultra":
		if status == "reported" {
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
	if labels {
		s.Title, s.TitleOrigin = usageTitle(r)
	}
	s.TokenShares = usageShares(r)
	s.LastModel = usageLastModel(r, models)
	s.CostUsd, s.CostState = usageCost(r.Cost)
	s.Model = usageModel(r.Model, r.Source, models)
	if s.Model == nil && !s.ModelApprox {
		s.ModelDisplay = cockpitUnlistedModelDisplay("unknown", r.Model)
	}
	return s
}

// usageTitle is the session's title and its origin. A given title that cannot be shown on one line is no title.
func usageTitle(r speed.UsageRow) (*string, wire.CockpitTitleOrigin) {
	switch {
	case r.TitleOrigin == speed.TitleNamed && r.Title != nil && safeCockpitTitle(*r.Title):
		return r.Title, wire.TitleOriginNamed
	case r.TitleOrigin == speed.TitleFirstMessage:
		return nil, wire.TitleOriginFirstMessage
	}
	return nil, wire.TitleOriginUnknown
}

func usageShares(r speed.UsageRow) []wire.CockpitTokenShare {
	entry := func(base wire.CockpitShareBase, share speed.TokenShare) wire.CockpitTokenShare {
		out := wire.CockpitTokenShare{Base: base, State: wire.CockpitShareState(share.State)}
		if share.State == speed.ShareKnown {
			out.Percent = &share.Percent
		}
		return out
	}
	out := []wire.CockpitTokenShare{entry(wire.ShareBaseAll, r.ShareOfAll)}
	if r.ShareOfSubscription != nil {
		out = append(out, entry(wire.ShareBaseSubscription, *r.ShareOfSubscription))
	}
	return out
}

func usageLastModel(r speed.UsageRow, models []digest.Model) *wire.CockpitLastModel {
	use := r.LastUse
	out := &wire.CockpitLastModel{Model: usageModel(use.Model, r.Source, models), Approx: use.Approx, Effort: reportedUsageEffort(use.Effort, "reported")}
	if out.Model == nil && !use.Approx {
		out.ModelDisplay = cockpitUnlistedModelDisplay("unknown", use.Model)
	}
	if out.Model == nil && out.ModelDisplay == nil {
		return nil
	}
	if use.Fast {
		out.Fast = &use.Fast
	}
	return out
}

// sameMinuteNumbers numbers the sessions that share the minute of their first record and the project name a surface can
// show. Without a name to show (none, unreadable or hidden) they read alike whatever their project, so they are numbered
// together. The order is by reference: it is random but stays the same from one reply to the next.
func sameMinuteNumbers(rows []speed.UsageRow, labels bool) map[string]int {
	type group struct {
		project string
		minute  int64
	}
	groups := map[group][]string{}
	for _, r := range rows {
		key := group{minute: r.FirstAt.Unix() / 60}
		if state, label := cockpitProjectState(r.ProjectRef, r.Label, usageKind(r.ProjectKind), labels); state == wire.ProjectNamed {
			key.project = *label
		}
		groups[key] = append(groups[key], r.Ref)
	}
	numbers := map[string]int{}
	for _, refs := range groups {
		if len(refs) < 2 {
			continue
		}
		sort.Strings(refs)
		for i, ref := range refs {
			numbers[ref] = i + 1
		}
	}
	return numbers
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
