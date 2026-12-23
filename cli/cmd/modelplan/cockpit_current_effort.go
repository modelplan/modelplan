// SPDX-License-Identifier: MIT
package main

import (
	"math"
	"slices"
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
	minuteOnly            bool
}

// newestEffort chooses the latest request across both sources of evidence. Live is the basis when both hold the same
// request. Different efforts at one exact time, or in overlapping legacy minutes, leave it unknown.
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
			if e.at.Equal(winner.at) {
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
func collectEffortEvidence(view speed.PerfView, live []speed.LiveSession, verified map[string]bool, hidden []string,
	resolve func(raw, source string) (string, *string, *digest.Model), trusted func(m *digest.Model, effort, status string) string) effortEvidence {
	out := effortEvidence{live: map[string]map[string][]comparisonEvidence{}, history: map[string]map[string][]comparisonEvidence{}}
	add := func(into map[string]map[string][]comparisonEvidence, basis, ref, model, source, effort string, at time.Time, minuteOnly bool) {
		id, _, m := resolve(model, source)
		if m == nil || at.IsZero() || at.After(view.Now) {
			return
		}
		status := "reported"
		if effort == "" {
			status = "unreported"
		}
		for _, scope := range evidenceScopes(ref, verified, hidden) {
			if into[scope] == nil {
				into[scope] = map[string][]comparisonEvidence{}
			}
			into[scope][id] = append(into[scope][id], comparisonEvidence{effort: trusted(m, effort, status), source: source, basis: basis, at: at, minuteOnly: minuteOnly})
		}
	}
	for _, s := range live {
		add(out.live, "live", subscriptionOf(s), s.Model, s.Source, s.Effort, s.LastAt, false)
	}
	for _, s := range view.Ledger.Sessions {
		for _, r := range s.LastRequests {
			add(out.history, "history", s.SubscriptionRef, r.Model, s.Source, r.Effort, r.At, r.MinuteOnly())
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

// evidenceScopes: "all" and the thread's own subscription; only its own for a hidden one, and none for a thread bound
// to an unverified one.
func evidenceScopes(ref string, verified map[string]bool, hidden []string) []string {
	if ref == "" {
		return []string{"all"}
	}
	if !verified[ref] {
		return nil
	}
	if slices.Contains(hidden, ref) {
		return []string{ref}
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

// cockpitFallbackLadder gives published detents a scope-independent comparison against a baseline that is never a
// current effort: the recommended one, or, for a model with no recommendation, the effort the page would show for it
// (the highest scored ability, the cheaper on a tie; the client's displayEffort). A model with no scored effort has
// detents alone.
func cockpitFallbackLadder(m *digest.Model) wire.CockpitEffortLadder {
	base, basis := m.Recommended, "recommended"
	if m.Effort(base) == nil {
		base, basis = unrecommendedBaseline(m), "fallback"
	}
	if base == "" {
		return cockpitEffortLadder(m, "")
	}
	out := cockpitEffortLadder(m, base)
	out.Current, out.Baseline = "", &wire.CockpitLadderBaseline{Effort: base, Basis: basis}
	return out
}

// unrecommendedBaseline is displayEffort's pick for a model without a ★ tier, "" when no effort has both a finite
// ability and a finite cost.
func unrecommendedBaseline(m *digest.Model) string {
	var best *digest.Effort
	for i := range m.Efforts {
		e := &m.Efforts[i]
		if e.Ability == nil || e.Cost == nil || math.IsNaN(*e.Ability) || math.IsInf(*e.Ability, 0) || math.IsNaN(*e.Cost) || math.IsInf(*e.Cost, 0) {
			continue
		}
		if best == nil || *e.Ability > *best.Ability || (*e.Ability == *best.Ability && *e.Cost < *best.Cost) {
			best = e
		}
	}
	if best == nil {
		return ""
	}
	return best.Effort
}
