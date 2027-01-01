// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/queries"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/history"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/snapshot"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// cockpitHistoryNow is the producer's clock, replaced by tests.
var cockpitHistoryNow = time.Now

func admittedHistorySources(admission consent.Admission) map[string]bool {
	allowed := map[string]bool{}
	for _, source := range toolid.LedgerSources() {
		if admission.Allows(toolid.LedgerTool(source), consent.Local) {
			allowed[source] = true
		}
	}
	return allowed
}

// cockpitHistory assembles the negotiated 7/30-day history section. It never widens consent: a
// source contributes only when its scope is admitted and its ledger rows are stamped with the
// current grant epoch, and a subscription row appears only under the one unambiguous current
// binding (as the today totals); everything else stays in the unattributed rankings.
func (s sharedCockpit) cockpitHistory(ctx context.Context, view appserver.View, admission queries.CockpitAdmission, groups map[string][]wire.CockpitAccount) (wire.CockpitHistory, error) {
	empty := wire.CockpitHistory{Version: 1, Sources: []string{}, Coverage: "unavailable", Subscriptions: []wire.CockpitSubscriptionHistory{},
		Models: emptyCockpitEntityRanking(), Tools: emptyCockpitEntityRanking(), Daily: []wire.CockpitSourceBucket{}, Hourly: []wire.CockpitSourceBucket{}, Projects: emptyCockpitProjects(), Cycles: []wire.CockpitCycleGroup{}}
	current := consent.Capture()
	fence := current.Fence()
	if fence.StoreEpoch != admission.Stamp.Epoch || fence.Generation != admission.Stamp.Generation {
		return empty, appserver.ProtocolError{Code: wire.CodeConsentChanged}
	}
	allowed := scopedHistorySources(admission.Scopes)
	now := cockpitHistoryNow()
	coverage, costFrom := map[string]string{}, map[string]string{}
	usage := s.admittedUsage(allowed, current, now)
	perf, live, imported, importedProjects, impLedger := usage.merged, usage.live, usage.imported, usage.projects, usage.ledger
	section := snapshot.BuildPerfHistory(perf, view.QuotaReport.Accounts, allowed, now)
	out := wire.CockpitHistory{Version: 1, Sources: []string{}, Coverage: section.Coverage, RecordingSince: section.RecordingSince,
		Subscriptions: []wire.CockpitSubscriptionHistory{}, Models: emptyCockpitEntityRanking(), Tools: emptyCockpitEntityRanking(), Daily: []wire.CockpitSourceBucket{}, Hourly: []wire.CockpitSourceBucket{}, Projects: emptyCockpitProjects(), Cycles: []wire.CockpitCycleGroup{}}
	out.ProviderHistory = cockpitProviderHistory(s.cache, view.Projection.Rows, admission.Scopes, current, now)
	if section.Coverage == "local-history" {
		out.Sources = append(out.Sources, "local-history")
		if perf != nil {
			out.DailyFrom, out.Daily, out.Hourly = cockpitBuckets(*live, imported, allowed, now)
			cleared := speed.LoadCleared(s.cache)
			for source := range allowed {
				if from := speed.SourceCoverageFrom(*live, impLedger, current, cleared, source); from != "" {
					coverage[source] = from
				}
			}
			out.Projects = cockpitProjects(perf.Projects().WithImportedProjects(s.cache, now, importedProjects, imported), projectLabels(), view.PublicModels)
			options := cockpitUsageOptions{coverage: appserver.CockpitDisplayCoverageEnabled(ctx)}
			if view.Publication != nil {
				options.publicationID = view.Publication.PublicationID
			}
			out.Usage = options.project(*perf, allowed, groups, projectLabels(), view.PublicModels, view.PublicSpeedTiers, view.PublicMultipliers...)
			out.Cost = cockpitCost(*perf, allowed, view.PublicModels, view.PublicSpeedTiers, now, view.PublicMultipliers...)
			if out.Cost != nil {
				for source := range allowed {
					costFrom[source] = speed.CostCoverageFrom(*live, source)
				}
				stale := snapshot.PublicationStaleAt(view.PublicCheckedAt, now)
				out.Cost.PublicationStale = &stale
			}
			if ledger, ok := history.LoadPace(s.cache); ok {
				pace := history.PaceView{Ledger: ledger, OK: true, Recording: !history.Off(), Now: now}
				out.Cycles = cockpitCycles(pace.GroupsShowing(cockpitCycleScan), snapshot.SourceBindings(view.QuotaReport.Accounts, now), allowed, groups, view.PublicModels)
			}
		}
		out.Models, out.Tools = cockpitPublishedModels(cockpitEntityRanking(section.Models), view.PublicModels), cockpitEntityRanking(section.Tools)
		for _, sub := range section.Subscriptions {
			if _, ok := groups[sub.SubscriptionRef]; !ok {
				continue // only references the grouped cockpit rows already verified
			}
			if len(out.Subscriptions) == 128 {
				break
			}
			entry := wire.CockpitSubscriptionHistory{SubscriptionRef: sub.SubscriptionRef, Sources: []wire.CockpitSourceHistory{}}
			for _, src := range sub.Sources {
				entry.Sources = append(entry.Sources, wire.CockpitSourceHistory{Source: src.Source, BindingBasis: src.BindingBasis,
					Recent7d: cockpitHistorySums(src.Recent7d), Recent30d: cockpitHistorySums(src.Recent30d)})
			}
			out.Subscriptions = append(out.Subscriptions, entry)
		}
		cockpitSubscriptionUsage(&out, coverage, costFrom, now)
	}
	if appserver.CockpitQuotaDaysEnabled(ctx) {
		out.QuotaDays = cockpitQuotaDays(s.cache, view.Projection.Rows, allowed, groups, now)
	}
	if appserver.CockpitLocalCountsEnabled(ctx) {
		projectLocalHistory(&out, s.cache, admission.Scopes, current, view.PublicModels, view.QuotaReport.Accounts, groups, perf, allowed, now)
	}
	return out, ctx.Err()
}

// admittedUsage is the locally recorded usage that the current grant admits: the live ledgers alone, and merged with the
// imported history of the same sources. Both views are nil without a readable ledger.
type admittedUsage struct {
	merged, live *speed.PerfView
	imported     []speed.PerfRow
	projects     []speed.ImportProject
	ledger       speed.ImportLedger
}

func (s sharedCockpit) admittedUsage(allowed map[string]bool, current consent.Admission, now time.Time) (out admittedUsage) {
	if s.cache == "" || len(allowed) == 0 {
		return out
	}
	ledger, ok := speed.LoadPerf(s.cache)
	// Imported history (observed/imported.json) counts only for admitted sources, only before a
	// source's first live day, and only while the file is readable.
	var impOK bool
	out.ledger, impOK = speed.LoadImported(s.cache)
	var impRows []speed.PerfRow
	if impOK && !speed.Off() {
		for _, r := range out.ledger.Rows {
			if allowed[r.Source] {
				impRows = append(impRows, r)
			}
		}
		out.ledger.Rows = impRows
		var impProjects []speed.ImportProject
		for _, p := range out.ledger.Projects {
			if allowed[p.Source] {
				impProjects = append(impProjects, p)
			}
		}
		out.ledger.Projects = impProjects
	}
	if ok && ledger.Since.IsZero() && len(out.ledger.Rows) != 0 {
		// Live recording has not written yet: the imported days alone start the record.
		if d := speed.ImportedFirstDay(out.ledger.Rows); d != "" {
			if t, err := time.ParseInLocation("2006-01-02", d, time.Local); err == nil {
				ledger.Since = t.UTC()
			}
		}
	}
	if ok && !ledger.Since.IsZero() {
		// Long rows carry no grant epoch; the snapshot's scope and cleanup rule is what admits them.
		long, longOK := speed.LoadLong(s.cache)
		_, _, long = speed.LegacyAdmitted(speed.Ledger{}, speed.PerfLedger{}, long, current)
		v := speed.PerfView{Ledger: ledger, Long: long, LongOK: longOK, OK: ok, Recording: !speed.Off(), Now: now}.Admitted(current)
		out.live = &v
		out.imported = v.ImportedRows(out.ledger, current)
		out.projects = v.ImportedProjects(out.ledger, current)
		merged := v.WithImported(out.imported)
		out.merged = &merged
	}
	return out
}

// surfaceSpend returns today's and the last seven days' estimates by subscription under the same admission
// as the cockpit's cost section. Glance uses today's figure. No ledger is read without a metered account.
func (s sharedCockpit) surfaceSpend(ctx context.Context, view appserver.View, now time.Time) (map[string]float64, map[string]float64, error) {
	metered := map[string]bool{}
	for _, row := range view.Projection.Rows {
		for _, account := range row.Accounts {
			if account.Kind == rows.AccountKindAPI && account.SubscriptionRef != nil {
				metered[*account.SubscriptionRef] = true
			}
		}
	}
	if len(metered) == 0 {
		return nil, nil, ctx.Err()
	}
	current := consent.Capture()
	if fence := current.Fence(); fence.StoreEpoch != view.Stamp.Epoch || fence.Generation != view.Stamp.Generation {
		return nil, nil, appserver.ProtocolError{Code: wire.CodeConsentChanged}
	}
	allowed, bound := scopedHistorySources(view.Scopes), map[string]string{}
	for source, ref := range snapshot.SourceBindings(view.QuotaReport.Accounts, now) {
		if allowed[source] && metered[ref] {
			bound[source] = ref
		}
	}
	if len(bound) == 0 {
		return nil, nil, ctx.Err()
	}
	usage := s.admittedUsage(allowed, current, now)
	if usage.merged == nil {
		return nil, nil, ctx.Err()
	}
	cost := cockpitCost(*usage.merged, allowed, view.PublicModels, view.PublicSpeedTiers, now, view.PublicMultipliers...)
	if cost == nil {
		return nil, nil, ctx.Err()
	}
	out, week := map[string]float64{}, map[string]float64{}
	today := now.Local().Format(time.DateOnly)
	first := now.Local().AddDate(0, 0, -6).Format(time.DateOnly)
	for _, bucket := range cost.Daily {
		if ref := bound[bucket.Source]; ref != "" && bucket.At >= first && bucket.At <= today && bucket.PricedTokens > 0 {
			week[ref] += bucket.EstimatedUsd
			if bucket.At == today {
				out[ref] += bucket.EstimatedUsd
			}
		}
	}
	return out, week, ctx.Err()
}

// scopedHistorySources are the ledger sources whose own history scope is granted.
func scopedHistorySources(scopes []string) map[string]bool {
	allowed := map[string]bool{}
	for _, source := range toolid.LedgerSources() {
		if slices.Contains(scopes, toolid.LocalHistoryScope(source)) {
			allowed[source] = true
		}
	}
	return allowed
}

// Use the history reader's own consent admission and cached availability for every
// tool row, whether or not an account on it has a bound subscription or recorded usage. The
// status is the tool's, never one account's. Never open the conversation store here. A tool whose
// figures come from the history ledgers has no entry (localusage.UsageState).
func cockpitProviderHistory(cache string, toolRows []rows.Row, scopes []string, admission consent.Admission, now time.Time) []wire.CockpitProviderHistory {
	seen := map[string]bool{}
	var out []wire.CockpitProviderHistory
	for _, row := range toolRows {
		tool := toolid.Canonical(row.ID)
		if seen[tool] || len(out) == 128 {
			continue
		}
		seen[tool] = true
		if state := localusage.UsageState(cache, tool, scopes, admission, now); state != "" {
			out = append(out, wire.CockpitProviderHistory{Tool: tool, Availability: state})
		}
	}
	slices.SortFunc(out, func(a, b wire.CockpitProviderHistory) int { return strings.Compare(a.Tool, b.Tool) })
	return out
}

const (
	cockpitHistoryDays = 182
	cockpitOriginLive  = "live"
	// cockpitHourlyLimit: 30 local days of 24 hours for each of the four sources, plus a repeated daylight-saving hour.
	cockpitHourlyLimit = speed.HourlyKeepDays*24*4 + 4
)

// cockpitBuckets sums the ledgers across models. Only admitted sources count, and the days are
// the ledgers' own local days.
//
// perf is the live view alone; imported holds the already guarded imported rows (never a day a live
// ledger covers). Each bucket names its origin, so a day is never one origin's figure presented as
// the other's: "live" or "import". The first date is the earliest day either origin covers.
func cockpitBuckets(perf speed.PerfView, imported []speed.PerfRow, allowed map[string]bool, now time.Time) (*string, []wire.CockpitSourceBucket, []wire.CockpitSourceBucket) {
	first := now.Local().AddDate(0, 0, -(cockpitHistoryDays - 1)).Format("2006-01-02")
	days, hours := map[[3]string]int64{}, map[[3]string]int64{}
	for _, d := range perf.DailyLong() {
		if allowed[d.Source] && d.Day >= first {
			days[[3]string{d.Day, d.Source, cockpitOriginLive}] += d.ObservedOutputTokens
		}
	}
	for _, d := range speed.ImportedDaily(imported, first) {
		if allowed[d.Source] {
			days[[3]string{d.Day, d.Source, speed.OriginImport}] += d.ObservedOutputTokens
		}
	}
	for _, h := range perf.HourlyDays(speed.HourlyKeepDays) {
		if allowed[h.Source] {
			hours[[3]string{h.Hour, h.Source, cockpitOriginLive}] += h.ObservedOutputTokens
		}
	}
	bucket := func(values map[[3]string]int64, limit int) []wire.CockpitSourceBucket {
		out := make([]wire.CockpitSourceBucket, 0, len(values))
		for k, v := range values {
			out = append(out, wire.CockpitSourceBucket{At: k[0], Source: k[1], Origin: k[2], ObservedOutputTokens: v})
		}
		sort.Slice(out, func(i, j int) bool {
			if out[i].At != out[j].At {
				return out[i].At < out[j].At
			}
			if out[i].Source != out[j].Source {
				return out[i].Source < out[j].Source
			}
			return out[i].Origin < out[j].Origin
		})
		if len(out) > limit {
			out = out[len(out)-limit:] // the newest survive
		}
		return out
	}
	from := perf.LongCoverage().From
	if d := speed.ImportedFirstDay(imported); d != "" && (from == nil || d < *from) {
		from = &d
	}
	if from != nil && *from < first {
		from = &first
	}
	return from, bucket(days, 728), bucket(hours, cockpitHourlyLimit)
}

const (
	cockpitCycleLimit = 10
	// cockpitCycleScan leaves room for open cycles above the closed ones in a newest-first list.
	cockpitCycleScan = cockpitCycleLimit + 4
)

// cockpitCycles lists a subscription's ten newest closed cycles per window kind, oldest first, the
// order the chart draws. One window per kind: the main limit if the source has one, then the
// group with the newest closed cycle, so an old plan cannot hide the current one.
func cockpitCycles(groups []history.PaceGroup, bindings map[string]string, allowed map[string]bool, verified map[string][]wire.CockpitAccount, models []digest.Model) []wire.CockpitCycleGroup {
	type slot struct {
		group  history.PaceGroup
		closed []history.PaceCycleView
	}
	isMain := func(limit string) bool { return limit == "" || limit == "main" }
	chosen := map[[2]string]slot{}
	var order [][2]string
	for _, g := range groups {
		ref, ok := bindings[g.Source]
		if _, known := verified[ref]; !ok || !known || !allowed[g.Source] || ref == "" || g.SubscriptionRef != ref {
			continue
		}
		candidate := slot{group: g}
		for _, c := range g.Cycles { // newest first
			if c.Closed && len(candidate.closed) < cockpitCycleLimit {
				candidate.closed = append(candidate.closed, c)
			}
		}
		if len(candidate.closed) == 0 {
			continue
		}
		key := [2]string{ref, g.Kind}
		current, taken := chosen[key]
		if !taken {
			order = append(order, key)
		}
		switch {
		case !taken:
		case isMain(g.Limit) != isMain(current.group.Limit):
			if !isMain(g.Limit) {
				continue
			}
		case !candidate.closed[0].ResetsAt.After(current.closed[0].ResetsAt):
			continue
		}
		chosen[key] = candidate
	}
	out := []wire.CockpitCycleGroup{}
	for _, key := range order {
		if len(out) == 64 {
			break
		}
		picked := chosen[key]
		entry := wire.CockpitCycleGroup{SubscriptionRef: key[0], Kind: key[1], Attribution: picked.group.Attribution, Cycles: []wire.CockpitCycle{}}
		if picked.group.Kind == "weekly" && isMain(picked.group.Limit) {
			entry.PastQuotaWeeks = cockpitPastQuotaWeeks(picked.group, verified[key[0]])
		}
		for i := len(picked.closed) - 1; i >= 0; i-- {
			c := picked.closed[i]
			cycle := wire.CockpitCycle{StartedAt: c.FirstObservedAt, ResetsAt: c.ResetsAt, Points: c.Points, HadDrop: c.HadDrop, Spent: []wire.CockpitCycleShare{}}
			for n, share := range c.Spent {
				if n == 16 {
					break
				}
				item := wire.CockpitCycleShare{Fast: share.Fast, Points: share.Points}
				if id := cockpitModelID(share.Model, picked.group.Source, models); id != "unknown" {
					item.Model = &id
				}
				switch share.Effort {
				case "low", "medium", "high", "xhigh", "max", "ultra":
					effort := share.Effort
					item.Effort = &effort
				}
				cycle.Spent = append(cycle.Spent, item)
			}
			entry.Cycles = append(entry.Cycles, cycle)
		}
		out = append(out, entry)
	}
	return out
}

// An older plan can still have the newest closed cycle just after a switch.
// Only a matching subscription window with a percentage can carry its verdict.
func cockpitPastQuotaWeeks(group history.PaceGroup, accounts []wire.CockpitAccount) *wire.CockpitPastQuotaWeeks {
	for _, member := range accounts {
		a := member.Account
		if member.Tool != toolid.LedgerTool(group.Source) || a.Kind == rows.AccountKindAPI ||
			a.Plan.Name == nil || a.Plan.Name.EN != rows.PlanLabel(member.Tool, group.Plan) {
			continue
		}
		for _, w := range a.Windows {
			if w.Role != rows.RoleWeekly || w.LimitKey != "main" || !rows.PlanWide(w) || w.RemainingPercent == nil {
				continue
			}
			if w.DurationSeconds != nil && group.WindowMinutes != 0 && *w.DurationSeconds != int64(group.WindowMinutes)*60 {
				continue
			}
			weeks := group.PastQuotaWeeks(cockpitCycleLimit)
			return &wire.CockpitPastQuotaWeeks{State: weeks.State, Counted: weeks.Counted, RanOut: weeks.RanOut,
				Lasted: weeks.Lasted, AverageLeft: weeks.AverageLeft}
		}
	}
	return nil
}

func emptyCockpitProjects() wire.CockpitProjectRanking {
	return wire.CockpitProjectRanking{Recent7d: []wire.CockpitRankedProject{}, Recent30d: []wire.CockpitRankedProject{}}
}

// Labels cross only while the preference is on; otherwise the page names a project by its rank.
func cockpitProjects(r speed.ProjectRanking, labels bool, models []digest.Model) wire.CockpitProjectRanking {
	window := func(w speed.ProjectWindow) []wire.CockpitRankedProject {
		out := []wire.CockpitRankedProject{}
		for _, p := range w.Top {
			var label *string
			if labels && p.Label != nil && safeCockpitLabel(*p.Label) {
				label = p.Label
			}
			entry := wire.CockpitRankedProject{Ref: p.Ref, Label: label, ObservedOutputTokens: p.ObservedOutputTokens, Share: p.Share}
			if len(p.Configs) > 0 {
				c := p.Configs[0]
				if id := cockpitModelID(c.Model, "", models); id != "unknown" {
					entry.Model = &id
				}
				switch c.Effort {
				case "low", "medium", "high", "xhigh", "max", "ultra":
					effort := c.Effort
					entry.Effort = &effort
				}
			}
			out = append(out, entry)
		}
		return out
	}
	return wire.CockpitProjectRanking{Recent7d: window(r.Recent7d), Recent30d: window(r.Recent30d)}
}

func emptyCockpitEntityRanking() wire.CockpitEntityRanking {
	return wire.CockpitEntityRanking{Measure: "observed-output-tokens", Attribution: "unattributed",
		Recent7d:  wire.CockpitEntityWindow{Top: []wire.CockpitRankedEntity{}},
		Recent30d: wire.CockpitEntityWindow{Top: []wire.CockpitRankedEntity{}}}
}

func cockpitEntityRanking(r speed.EntityRanking) wire.CockpitEntityRanking {
	out := wire.CockpitEntityRanking{Measure: r.Measure, Attribution: r.Attribution,
		Recent7d:  cockpitEntityWindow(r.Recent7d),
		Recent30d: cockpitEntityWindow(r.Recent30d)}
	return out
}

// Ledger model strings are local observations; only verified publication IDs cross. The window's
// totals still count every model.
func cockpitPublishedModels(r wire.CockpitEntityRanking, models []digest.Model) wire.CockpitEntityRanking {
	filter := func(w wire.CockpitEntityWindow) wire.CockpitEntityWindow {
		top := []wire.CockpitRankedEntity{}
		for _, e := range w.Top {
			// The ranking carries no tool: resolve once, unattributed, so harness aliases that disagree leave the
			// row unknown instead of picking one by map order (macrevb-1352-3).
			if id := cockpitModelID(e.Name, "", models); id != "unknown" {
				e.Name = id
				top = append(top, e)
			}
		}
		w.Top = top
		return w
	}
	r.Recent7d, r.Recent30d = filter(r.Recent7d), filter(r.Recent30d)
	return r
}

func cockpitEntityWindow(w speed.EntityWindow) wire.CockpitEntityWindow {
	out := wire.CockpitEntityWindow{Entities: w.Entities, TotalObservedOutputTokens: w.TotalObservedOutputTokens, Top: []wire.CockpitRankedEntity{}}
	for i := range w.Top {
		e := w.Top[i]
		out.Top = append(out.Top, wire.CockpitRankedEntity{Name: e.Name, ObservedRequests: e.ObservedRequests, ObservedOutputTokens: e.ObservedOutputTokens, Share: e.Share})
	}
	return out
}

func cockpitHistorySums(s snapshot.PerfWindowSums) wire.CockpitHistorySums {
	return wire.CockpitHistorySums{TotalTokens: s.TotalTokens, ReasoningTokens: s.ReasoningTokens, InputTokens: s.InputTokens, OutputTokens: s.OutputTokens, CacheReadTokens: s.CacheReadTokens, CacheWriteTokens: s.CacheWriteTokens,
		CacheHitRatio: s.CacheHitRatio, GenerationTps: s.GenerationTps, ObservedRequests: s.ObservedRequests, EligibleRequests: s.EligibleRequests}
}
