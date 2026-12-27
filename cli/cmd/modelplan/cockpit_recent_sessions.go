// SPDX-License-Identifier: MIT
package main

import (
	"math"
	"sort"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

const (
	cockpitRecentSessionDays  = 7
	cockpitRecentSessionLimit = 200
)

// cockpitRecentSessions exports the recorded sessions last seen within the past seven days, newest first and
// capped. The sessions are already admitted against the current grant epochs; a source whose consent scope is
// not admitted is skipped. A session keeps only what the 7-day time view shows: when it was last seen, its
// model on its last recorded day, that model's last dated effort, its project label while labels are on, and a subscription only
// under a binding the cockpit already verified. It has no end time. Its title (the tool's own, while labels are on), total tokens and
// ≈cost are added by enrichRecentSessions when known (D470).
func cockpitRecentSessions(sessions []speed.PerfSession, allowed map[string]bool, sourceScope map[string]string, verified map[string]*wire.CockpitSubscriptionDetails, labels bool, models []digest.Model, now time.Time) []wire.CockpitRecentSession {
	out := cockpitWindowSessions(sessions, allowed, sourceScope, verified, labels, models, now)
	if len(out) > cockpitRecentSessionLimit {
		out = out[:cockpitRecentSessionLimit]
	}
	return out
}

// cockpitWindowSessions is the full admitted last-sighting window, in tape order.
func cockpitWindowSessions(sessions []speed.PerfSession, allowed map[string]bool, sourceScope map[string]string, verified map[string]*wire.CockpitSubscriptionDetails, labels bool, models []digest.Model, now time.Time) []wire.CockpitRecentSession {
	from := now.Add(-cockpitRecentSessionDays * 24 * time.Hour)
	recent := make([]speed.PerfSession, 0, len(sessions))
	for _, session := range sessions {
		if !allowed[sourceScope[session.Source]] || !cockpitSubscriptionRef.MatchString(session.Ref) || session.LastAt.Before(from) || session.LastAt.After(now) {
			continue
		}
		recent = append(recent, session)
	}
	sort.SliceStable(recent, func(i, j int) bool {
		if !recent[i].LastAt.Equal(recent[j].LastAt) {
			return recent[i].LastAt.After(recent[j].LastAt)
		}
		return recent[i].Ref < recent[j].Ref
	})
	out := make([]wire.CockpitRecentSession, 0, len(recent))
	for _, session := range recent {
		entry := wire.CockpitRecentSession{SessionRef: session.Ref, Source: session.Source, Model: "unknown", LastObservedAt: session.LastAt.UTC()}
		raw, lastDay := "", session.LastAt.Local().Format("2006-01-02")
		if len(session.Days) > 0 {
			// The newest recorded day by date, not the last one read: a log read out of order must not reverse it.
			last := session.Days[0]
			for _, d := range session.Days[1:] {
				if d.Day >= last.Day {
					last = d
				}
			}
			raw, lastDay = last.Model, last.Day
			entry.Effort = recentSessionEffort(session.LastRequests, raw, lastDay, now)
		}
		// macrevb-1299-9: a Codex session under no named model is shown as the dated fallback model, marked as an
		// approximation (the same rule as the usage rows); an observed model never is.
		if model, approx := speed.SessionModel(session.Source, raw, lastDay); approx {
			if id := cockpitModelID(model, session.Source, models); id != "unknown" {
				entry.Model, entry.ModelApprox = id, true
			}
		} else if raw != "" {
			entry.Model = cockpitModelID(raw, session.Source, models)
			entry.ModelDisplay = cockpitUnlistedModelDisplay(entry.Model, raw)
		}
		entry.ProjectKind = usageKind(session.Kind())
		var ref, label *string
		if session.ProjectRef != "" {
			ref = &session.ProjectRef
		}
		if safeCockpitLabel(session.ProjectLabel) {
			label = &session.ProjectLabel
		}
		entry.ProjectState, entry.ProjectLabel = cockpitProjectState(ref, label, entry.ProjectKind, labels)
		if labels && session.Title != "" && safeCockpitTitle(session.Title) {
			v := session.Title
			entry.Title = &v
		}
		if session.SubscriptionRef != "" && verified[session.SubscriptionRef] != nil {
			v := session.SubscriptionRef
			entry.SubscriptionRef = &v
		}
		out = append(out, entry)
	}
	return out
}

// Day groups count requests of each effort. Only a dated request can establish which effort ran last.
func recentSessionEffort(requests []speed.SessionRequest, model, lastDay string, now time.Time) *string {
	var history []comparisonEvidence
	for _, r := range requests {
		if r.Model != model || r.At.IsZero() || r.At.After(now) || r.At.Local().Format(time.DateOnly) < lastDay {
			continue
		}
		history = append(history, comparisonEvidence{effort: r.Effort, at: r.At, minuteOnly: r.MinuteOnly()})
	}
	if winner := newestEffort(nil, history); winner != nil {
		return reportedUsageEffort(winner.effort, "reported")
	}
	return nil
}

// enrichRecentSessions adds each session's total tokens and ≈cost so far (the tape's tokens slot, D470). Absent
// while unknown, never zero.
func enrichRecentSessions(sessions []wire.CockpitRecentSession, perf speed.PerfView, pricer speed.Pricer) {
	applyRecentSessionTotals(sessions, perf.SessionTotals(pricer))
}

func applyRecentSessionTotals(sessions []wire.CockpitRecentSession, totals map[string]speed.SessionTotal) {
	for i := range sessions {
		t, ok := totals[sessions[i].SessionRef]
		if !ok {
			continue
		}
		sessions[i].TotalTokens = t.Tokens
		sessions[i].CostUsd, _ = usageCost(t.Cost)
	}
}

// cockpitMainModels ranks the complete admitted window by known session totals. A session with an
// unknown or approximate model or incomplete tokens contributes to coverage, but cannot win.
func cockpitMainModels(sessions []wire.CockpitRecentSession, verified map[string]*wire.CockpitSubscriptionDetails, models []digest.Model) {
	byID := make(map[string]digest.Model, len(models))
	for _, model := range models {
		byID[model.ID] = model
	}
	type ranking struct {
		windowCount, tokenCount int
		models                  map[string]*wire.CockpitMainModel
		seen                    map[string]bool
		counted                 []rankedSession
	}
	rankings := map[string]*ranking{}
	for _, session := range sessions {
		if session.SubscriptionRef == nil {
			continue
		}
		ref := *session.SubscriptionRef
		if verified[ref] == nil {
			continue
		}
		r := rankings[ref]
		if r == nil {
			r = &ranking{models: map[string]*wire.CockpitMainModel{}, seen: map[string]bool{}}
			rankings[ref] = r
		}
		if r.seen[session.SessionRef] {
			continue
		}
		r.seen[session.SessionRef] = true
		r.windowCount++
		model, listed := byID[session.Model]
		if !listed || session.ModelApprox {
			continue
		}
		m := r.models[model.ID]
		if m == nil {
			m = &wire.CockpitMainModel{Model: model.ID, Name: model.Name, Effort: session.Effort, Basis: "total-tokens"}
			m.Recommended = session.Effort != nil && *session.Effort == model.Recommended
			r.models[model.ID] = m
		}
		if session.TotalTokens == nil || *session.TotalTokens < 0 {
			continue
		}
		r.tokenCount++
		m.SessionCount++
		m.TotalTokens += min(*session.TotalTokens, math.MaxInt64-m.TotalTokens)
		r.counted = append(r.counted, rankedSession{model: model.ID, tokens: *session.TotalTokens, lastAt: session.LastObservedAt})
	}
	for ref, r := range rankings {
		totals := make(map[string]int64, len(r.models))
		for id, m := range r.models {
			totals[id] = m.TotalTokens
		}
		main := r.models[mainModelID(totals)]
		if main != nil {
			main.WindowSessionCount, main.TokenSessionCount = r.windowCount, r.tokenCount
			main.Coverage = "partial"
			if r.windowCount == r.tokenCount {
				main.Coverage = "complete"
			}
			main.ValidUntil = mainModelValidUntil(main.Model, totals, r.counted)
			verified[ref].MainModel = main
		}
	}
}

// rankedSession is one session's part in the ranking: the tokens it adds until it leaves the window.
type rankedSession struct {
	model  string
	tokens int64
	lastAt time.Time
}

// mainModelID is the model with the most tokens, the lower id on a tie; empty when none has any.
func mainModelID(totals map[string]int64) string {
	main := ""
	for id, tokens := range totals {
		if tokens > 0 && (main == "" || tokens > totals[main] || tokens == totals[main] && id < main) {
			main = id
		}
	}
	return main
}

// mainModelValidUntil is the last instant at which main still ranks first with no new readings: sessions leave
// the seven-day window oldest first, and those last seen at the same instant leave together. It consumes totals.
func mainModelValidUntil(main string, totals map[string]int64, counted []rankedSession) time.Time {
	sort.Slice(counted, func(i, j int) bool { return counted[i].lastAt.Before(counted[j].lastAt) })
	for i, session := range counted {
		totals[session.model] -= session.tokens
		if i+1 < len(counted) && counted[i+1].lastAt.Equal(session.lastAt) {
			continue
		}
		if mainModelID(totals) != main {
			return session.lastAt.Add(cockpitRecentSessionDays * 24 * time.Hour).UTC()
		}
	}
	return time.Time{} // unreachable: with every session gone there is no winner
}
