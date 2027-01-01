// SPDX-License-Identifier: MIT
package main

import (
	"slices"
	"sort"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// settleCockpitSpeeds fits each session's speed to the state it ends up with (#4254): an idle session has no value,
// and a client that negotiated liveSpeedV1 gets the state on every session.
func settleCockpitSpeeds(details *wire.CockpitDetails, negotiated bool) {
	for i := range details.Sessions {
		s := &details.Sessions[i]
		running := s.State == "running"
		if !running {
			s.Rate = nil
		}
		if negotiated && (!running || s.LiveSpeed == nil || s.LiveSpeed.State == rows.LiveSpeedIdle) {
			s.LiveSpeed = rows.NewLiveSpeed(running, nil, nil, nil)
		}
	}
}

// applyCockpitActivity keeps the rate, title and model from history when an
// activity verdict names that same session. The Dock and cockpit then use
// the same consent-fenced account verdict even before history catches up.
func applyCockpitActivity(details *wire.CockpitDetails, view appserver.View, allowed map[string]bool, sourceScope map[string]string, now time.Time) {
	if !view.ActivityObserved {
		return
	}
	sourceByTool := make(map[string]string)
	for _, signal := range speed.ActivitySignals {
		if signal.Implemented {
			sourceByTool[rows.CanonicalTool(signal.Tool)] = signal.Source
		}
	}
	type key struct{ source, ref string }
	historyByKey := make(map[key]int, len(details.Sessions))
	for i, s := range details.Sessions {
		if sourceByTool[rows.CanonicalTool(s.Source)] != s.Source {
			continue
		}
		historyByKey[key{s.Source, s.SessionRef}] = i
		details.Sessions[i].State = "idle"
	}
	seen := make(map[key]bool)
	for _, row := range view.Projection.Rows {
		source := sourceByTool[row.ID]
		if source == "" || !allowed[sourceScope[source]] || !slices.Contains(row.Surfaces, rows.SurfaceDock) {
			continue
		}
		for _, account := range row.Accounts {
			if account.SubscriptionRef == nil {
				continue
			}
			for _, a := range account.Activity {
				k := key{source, a.SessionRef}
				if seen[k] || !cockpitSubscriptionRef.MatchString(a.SessionRef) || !a.BindingVerified ||
					a.SubscriptionRef != *account.SubscriptionRef || a.RecordAt.After(now) || !now.Before(a.ExpiresAt) {
					continue
				}
				seen[k] = true
				subscription := a.SubscriptionRef
				session := wire.CockpitSession{
					SessionRef: a.SessionRef, Source: source, Model: "unknown",
					ProjectState: wire.ProjectHidden, LastObservedAt: a.RecordAt, State: "idle",
				}
				i, known := historyByKey[k]
				if known {
					history := details.Sessions[i]
					if history.SubscriptionRef == nil || *history.SubscriptionRef == subscription {
						session = history
						if a.RecordAt.After(session.LastObservedAt) {
							session.LastObservedAt = a.RecordAt
						}
					}
				}
				session.SubscriptionRef = &subscription
				if account.ValueState == rows.ValueStateCurrent && a.WorkingAt(now) {
					session.State = "running"
				}
				if known {
					details.Sessions[i] = session
				} else {
					details.Sessions = append(details.Sessions, session)
				}
			}
		}
	}
	if len(seen) > 0 {
		details.SessionCoverage = "local-last-seen"
		if !slices.Contains(details.Sources, "local-history") {
			details.Sources = append(details.Sources, "local-history")
			sort.Strings(details.Sources)
		}
	}
	sort.SliceStable(details.Sessions, func(i, j int) bool {
		a, b := details.Sessions[i], details.Sessions[j]
		if a.State != b.State {
			return a.State == "running"
		}
		return a.LastObservedAt.After(b.LastObservedAt)
	})
	details.Sessions = details.Sessions[:min(len(details.Sessions), 64)]
}
