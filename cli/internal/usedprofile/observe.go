// SPDX-License-Identifier: MIT

package usedprofile

import (
	"fmt"
	"maps"
	"slices"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// Views is what one app session shows of a profile.
type Views struct {
	// Projection is what Settings and the Deck read (rows/subscribe).
	Projection rows.Projection
	Surfaces   wire.Surfaces
	// History is what the cockpit says of each tool's local usage records (cockpit/query).
	History []wire.CockpitProviderHistory
	// Engine holds what an engine test counted while it drove the engine over the profile, by row.
	Engine map[string]map[string]string
	Now    time.Time
}

// Observe reads the facts of one expectation from the views, in the words of its Want map.
func (v Views) Observe(e Expectation) (map[string]string, error) {
	switch e.Surface {
	case "settings":
		return v.settings(e), nil
	case "deck":
		return v.deck(e), nil
	case "glance":
		return surfaceRow(e, v.Surfaces.Glance)
	case "widget":
		return surfaceRow(e, v.Surfaces.Widget)
	case "usage":
		got := map[string]string{"availability": ""}
		for _, h := range v.History {
			if h.Tool == e.Row {
				got["availability"] = h.Availability
			}
		}
		return got, nil
	case "engine":
		facts, ok := v.Engine[e.Row]
		if !ok {
			return nil, fmt.Errorf("engine %s: nothing was counted", e.Row)
		}
		return facts, nil
	}
	return nil, fmt.Errorf("unknown surface %q", e.Surface)
}

func (v Views) settings(e Expectation) map[string]string {
	got := map[string]string{"shown": "no"}
	for _, row := range v.Projection.Rows {
		if row.ID != e.Row || !slices.Contains(row.Surfaces, rows.SurfaceSettings) {
			continue
		}
		got["shown"], got["consent"], got["state"], got["reason"] = "yes", string(row.Consent), string(row.State), string(row.Reason.Code)
		got["valueState"], got["failure"], got["windowLabel"] = string(rows.ValueStateNone), "", ""
		if row.NextStep != nil {
			got["action"] = string(row.NextStep.Action)
		}
		if len(row.Accounts) > 0 {
			a := row.Accounts[0]
			got["valueState"] = string(a.ValueState)
			if a.LastFailure != nil {
				got["failure"] = string(a.LastFailure.Code)
			}
			if len(a.Windows) > 0 {
				got["windowLabel"] = a.Windows[0].Label.EN
			}
		}
	}
	return got
}

// deck reads the row the Deck draws: it lists the rows with the "dock" surface and draws the
// engine's verdict of the moment (quotaDisplayV1).
func (v Views) deck(e Expectation) map[string]string {
	got := map[string]string{"shown": "no"}
	for _, row := range v.Projection.Rows {
		if row.ID != e.Row || !slices.Contains(row.Surfaces, rows.SurfaceDock) {
			continue
		}
		got["shown"] = "yes"
		timeline := row.QuotaDisplay
		if len(row.Accounts) > 0 {
			a := row.Accounts[0]
			timeline, got["valueState"] = a.QuotaDisplay, string(a.ValueState)
		}
		for _, verdict := range timeline {
			if verdict.From == nil || !verdict.From.After(v.Now) {
				got["state"] = string(verdict.State)
			}
		}
	}
	return got
}

func surfaceRow(e Expectation, surface wire.Surface) (map[string]string, error) {
	got := map[string]string{"shown": "no"}
	found := 0
	for _, row := range slices.Concat(surface.Rows, surface.RestRows) {
		if row.RowID != e.Row || row.MemberID == "" || e.Member != "" && row.Name.EN != e.Member {
			continue
		}
		found++
		got = map[string]string{"shown": "yes", "mark": string(row.Mark), "value": row.Value.EN, "name": row.Name.EN,
			"label": row.Label.EN, "plan": row.Plan.EN, "emphasis": string(row.Emphasis)}
	}
	if found > 1 {
		return nil, fmt.Errorf("%s: %d entries for %s; name one with member", e.Surface, found, e.Row)
	}
	return got, nil
}

// Check compares one expectation with what was observed. It returns one line per wrong value,
// and one line per known difference that still holds.
func (e Expectation) Check(got map[string]string) (wrong, waiting []string) {
	what := fmt.Sprintf("%s %s (%s)", e.Surface, e.Row, e.Table)
	for _, key := range slices.Sorted(maps.Keys(e.Want)) {
		want := e.Want[key]
		pending, known := e.Pending[key]
		switch {
		case !known && got[key] != want:
			wrong = append(wrong, fmt.Sprintf("%s: %s is %q, want %q", what, key, got[key], want))
		case known && got[key] == want:
			wrong = append(wrong, fmt.Sprintf("%s: %s is now %q as wanted; remove its pending mark (%s)", what, key, want, pending.WaitsFor))
		case known && got[key] != pending.Today:
			wrong = append(wrong, fmt.Sprintf("%s: %s is %q, want %q; the pending mark records %q", what, key, got[key], want, pending.Today))
		case known:
			waiting = append(waiting, fmt.Sprintf("%s: %s is %q, want %q, waits for %s", what, key, got[key], want, pending.WaitsFor))
		}
	}
	for key := range e.Pending {
		if _, ok := e.Want[key]; !ok {
			wrong = append(wrong, fmt.Sprintf("%s: pending %s has no wanted value", what, key))
		}
	}
	return wrong, waiting
}
