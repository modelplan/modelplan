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

// newestEffort chooses the latest request across both sources of evidence. Live is the basis when both hold the same
// request. Different efforts at one exact time, in overlapping legacy minutes, or within the span of an older live record
// leave it unknown.
func newestEffort(live, history []comparisonEvidence) *comparisonEvidence {
	var winner *comparisonEvidence
	for _, group := range [][]comparisonEvidence{live, history} {
		for i := range group {
			e := &group[i]
			if winner == nil || e.at.After(winner.at) ||
				(e.at.Equal(winner.at) && winner.minuteOnly && !e.minuteOnly) {
				winner = e
			}
		}
	}
	if winner == nil || winner.effort == "" {
		return nil
	}
	for _, group := range [][]comparisonEvidence{live, history} {
		for _, e := range group {
			if e.effort == winner.effort {
				continue
			}
			if (e.minuteOnly || winner.minuteOnly) && e.at.Truncate(time.Minute).Equal(winner.at.Truncate(time.Minute)) {
				return nil
			}
			if e.at.Equal(winner.at) || (!winner.since.IsZero() && !e.at.Before(winner.since)) {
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
// was a more recent request whose effort is unknown.
func (e effortEvidence) current(scope, id string, used time.Time) *comparisonEvidence {
	winner := newestEffort(e.live[scope][id], e.history[scope][id])
	if winner == nil || winner.at.Local().Format(time.DateOnly) < used.Local().Format(time.DateOnly) {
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
