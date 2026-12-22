// SPDX-License-Identifier: MIT
package main

import (
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// comparisonEvidence is one dated request of a model. Effort is the published effort key, or "" when the
// record reported none or one the model's published ladder lacks: such a record is no baseline.
type comparisonEvidence struct {
	effort, source, basis string
	at                    time.Time
	since                 time.Time // set when the request is only known to have ended between since and at
	minuteOnly            bool
}

// span is when the request can have ended, first to last: one instant for an exact time, the minute an older engine
// rounded down, or what an older live record leaves open.
func (e *comparisonEvidence) span() (first, last time.Time) {
	switch {
	case !e.since.IsZero():
		return e.since, e.at
	case e.minuteOnly:
		return e.at, e.at.Add(time.Minute - time.Nanosecond)
	}
	return e.at, e.at
}

// newestEffort is the evidence whose effort surely ran last: every request of another effort ended before the
// winner's span began. Overlapping spans of different efforts, one exact time included, leave it unknown. The evidence
// that begins last is the only candidate, since no other can be surely newer than it. Of several that begin together
// the most precise is the basis, then live.
func newestEffort(live, history []comparisonEvidence) *comparisonEvidence {
	var winner *comparisonEvidence
	var first, last time.Time
	groups := [][]comparisonEvidence{live, history}
	for _, group := range groups {
		for i := range group {
			f, l := group[i].span()
			if winner == nil || f.After(first) || (f.Equal(first) && l.Before(last)) {
				winner, first, last = &group[i], f, l
			}
		}
	}
	if winner == nil || winner.effort == "" {
		return nil
	}
	for _, group := range groups {
		for i := range group {
			if _, l := group[i].span(); group[i].effort != winner.effort && !l.Before(first) {
				return nil
			}
		}
	}
	return winner
}

// effortEvidence holds what dates a model's effort exactly, by scope and model key: the live records, and the newest
// recorded request of each thread. Day totals are not in it, and neither are imported rows: those are day totals of no
// known account.
type effortEvidence struct {
	live, history map[string]map[string][]comparisonEvidence
}

// collectEffortEvidence reads view, which the caller has narrowed to the admitted sources.
func collectEffortEvidence(view speed.PerfView, live []speed.LiveSession, verified map[string]bool,
	resolve func(raw, source string) (string, *string, *digest.Model), trusted func(m *digest.Model, effort, status string) string) effortEvidence {
	out := effortEvidence{live: map[string]map[string][]comparisonEvidence{}, history: map[string]map[string][]comparisonEvidence{}}
	add := func(into map[string]map[string][]comparisonEvidence, basis, ref, model, source, effort string, at, since time.Time, minuteOnly bool) {
		id, _, m := resolve(model, source)
		if m == nil || at.IsZero() || at.After(view.Now) {
			return
		}
		status := "reported"
		if effort == "" {
			status = "unreported"
		}
		for _, scope := range evidenceScopes(ref, verified) {
			if into[scope] == nil {
				into[scope] = map[string][]comparisonEvidence{}
			}
			into[scope][id] = append(into[scope][id], comparisonEvidence{effort: trusted(m, effort, status), source: source, basis: basis, at: at, since: since, minuteOnly: minuteOnly})
		}
	}
	for _, s := range live {
		add(out.live, "live", subscriptionOf(s), s.Model, s.Source, s.LastRequest.Effort, s.LastRequest.At, s.RequestSince, false)
	}
	for _, s := range view.Ledger.Sessions {
		for _, r := range s.LastRequests {
			add(out.history, "history", s.SubscriptionRef, r.Model, s.Source, r.Effort, r.At, time.Time{}, r.MinuteOnly())
		}
	}
	return out
}

func subscriptionOf(s speed.LiveSession) string {
	if s.SubscriptionRef == nil {
		return ""
	}
	return *s.SubscriptionRef
}

// evidenceScopes: "all" and the thread's own subscription; none for a thread bound to an unverified one.
func evidenceScopes(ref string, verified map[string]bool) []string {
	if ref == "" {
		return []string{"all"}
	}
	if !verified[ref] {
		return nil
	}
	return []string{"all", ref}
}

// current is the model's current effort in scope. A newer recorded day establishes that there
// was a more recent request whose effort is unknown, also when the winner's span only may reach into that day.
func (e effortEvidence) current(scope, id string, used time.Time) *comparisonEvidence {
	winner := newestEffort(e.live[scope][id], e.history[scope][id])
	if winner == nil {
		return nil
	}
	if first, _ := winner.span(); first.Local().Format(time.DateOnly) < used.Local().Format(time.DateOnly) {
		return nil
	}
	return winner
}

// cockpitFallbackLadder gives published detents a scope-independent comparison when the publication
// recommends an effort. Models with efforts alone still have detents.
func cockpitFallbackLadder(m *digest.Model) wire.CockpitEffortLadder {
	if m.Effort(m.Recommended) == nil {
		return cockpitEffortLadder(m, "")
	}
	out := cockpitEffortLadder(m, m.Recommended)
	out.Current, out.Baseline = "", &wire.CockpitLadderBaseline{Effort: m.Recommended, Basis: "recommended"}
	return out
}
