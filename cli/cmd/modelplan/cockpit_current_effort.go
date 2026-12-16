// SPDX-License-Identifier: MIT
package main

import (
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// comparisonEvidence is one exactly dated request of a model. Effort is the published effort key, or "" when the
// record reported none or one the model's published ladder lacks: such a record is no baseline.
type comparisonEvidence struct {
	effort, source, basis string
	at                    time.Time
}

// newestEffort is the baseline the evidence establishes, or nil: the newest record's, when it reported a published
// effort and no other thread reported another (or none) in that minute. No older effort is carried forward.
func newestEffort(evidence []comparisonEvidence) *comparisonEvidence {
	var w *comparisonEvidence
	for i := range evidence {
		if w == nil || evidence[i].at.After(w.at) {
			w = &evidence[i]
		}
	}
	if w == nil || w.effort == "" {
		return nil
	}
	for _, e := range evidence {
		if sameMinute(e.at, w.at) && e.effort != w.effort {
			return nil
		}
	}
	return w
}

func sameMinute(a, b time.Time) bool {
	return a.Truncate(time.Minute).Equal(b.Truncate(time.Minute))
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
	add := func(into map[string]map[string][]comparisonEvidence, basis, ref, model, source, effort string, at time.Time) {
		id, _, m := resolve(model, source)
		if m == nil || at.After(view.Now) {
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
			into[scope][id] = append(into[scope][id], comparisonEvidence{effort: trusted(m, effort, status), source: source, basis: basis, at: at})
		}
	}
	for _, s := range live {
		add(out.live, "live", subscriptionOf(s), s.Model, s.Source, s.Effort, s.LastAt)
	}
	for _, s := range view.Ledger.Sessions {
		for _, r := range s.LastRequests {
			add(out.history, "history", s.SubscriptionRef, r.Model, s.Source, r.Effort, r.At)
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

// current is the model's current effort in scope, or nil. Live records decide when they are as new as the history (to
// the minute, which is how the history is dated). used is the model's newest recorded day: when that is past the
// evidence's, a newer request exists whose effort nothing dates.
func (e effortEvidence) current(scope, id string, used time.Time) *comparisonEvidence {
	live, history := e.live[scope][id], e.history[scope][id]
	newest := func(evidence []comparisonEvidence) (at time.Time) {
		for _, x := range evidence {
			if x.at.After(at) {
				at = x.at
			}
		}
		return at
	}
	evidence, at := live, newest(live)
	if h := newest(history); h.Truncate(time.Minute).After(at.Truncate(time.Minute)) {
		evidence, at = history, h
	}
	if at.Local().Format(time.DateOnly) < used.Local().Format(time.DateOnly) {
		return nil
	}
	return newestEffort(evidence)
}

// cockpitFallbackLadder: for a model with no known current effort, its ladder against the published ★ recommendation,
// marked as such. ok is false when the publication recommends none: there is nothing to turn from.
func cockpitFallbackLadder(m *digest.Model) (wire.CockpitEffortLadder, bool) {
	if m.Recommended == "" || m.Effort(m.Recommended) == nil {
		return wire.CockpitEffortLadder{}, false
	}
	out := cockpitEffortLadder(m, m.Recommended)
	out.Current, out.Baseline = "", &wire.CockpitLadderBaseline{Effort: m.Recommended, Basis: "recommended"}
	return out, true
}
