// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/advise"
	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/store"
)

const cockpitPeakHorizon = 24 * time.Hour

// surfacePeaks gives the native widget the same windows as the cockpit (AUD-10).
func surfacePeaks(st *store.Store) func(context.Context, appserver.View, time.Time) ([]wire.CockpitPeak, error) {
	return func(ctx context.Context, view appserver.View, now time.Time) ([]wire.CockpitPeak, error) {
		published, err := loadCockpitPublication(ctx, st)
		if err != nil {
			return nil, err
		}
		return cockpitPeaks(published, view, now), nil
	}
}

const cockpitPeakCalendarHorizon = 31 * cockpitPeakHorizon

// cockpitPeaks passes the advice's time-of-day windows to the cockpit: for each declared plan that has a row in
// this projection, its current or next raised-rate window within 24 hours. Only the verified client publication
// is read; a plan without published windows, or with an unknown rate, has no entry.
func cockpitPeaks(published *digest.Digest, view appserver.View, now time.Time) []wire.CockpitPeak {
	out := []wire.CockpitPeak{}
	if published == nil || published.Source != digest.ComponentClient {
		return out
	}
	rowIDs := map[string]bool{}
	for _, row := range view.Projection.Rows {
		rowIDs[row.ID] = true
	}
	for _, peak := range advise.Peaks(published, view.QuotaReport, now, cockpitPeakHorizon) {
		id := "declared:" + url.PathEscape(peak.Plan)
		if !rowIDs[id] || len(out) == 32 {
			continue
		}
		entry := wire.CockpitPeak{RowID: id, StartsAt: peak.StartsAt.UTC(), EndsAt: peak.EndsAt, Status: strings.ToLower(peak.Status)}
		if entry.Status != "confirmed" {
			entry.Status = "tentative"
		}
		out = append(out, entry)
	}
	// A subscription the tool read itself (ZCode by QR sign-in or key) has a tool row, not a declared one: the
	// provider's plan-wide windows apply to it, tentatively (D328).
	for i := range view.QuotaReport.Accounts {
		a := &view.QuotaReport.Accounts[i]
		if a.Source == "user" || rows.CanonicalTool(a.Source) != "zai" || !rowIDs["zai"] || len(out) == 32 {
			continue
		}
		if peak, ok := advise.ProviderPeaks(published, "zai", now, cockpitPeakHorizon); ok {
			out = append(out, wire.CockpitPeak{RowID: "zai", StartsAt: peak.StartsAt, EndsAt: peak.EndsAt, Status: "tentative"})
		}
		break
	}
	return out
}

// The calendar uses the verified publication's expanded windows. The original
// capability above still uses the 32-entry contract for older desktop builds.
func cockpitPeakCalendar(published *digest.Digest, view appserver.View, now time.Time) []wire.CockpitPeak {
	out := []wire.CockpitPeak{}
	if published == nil || published.Source != digest.ComponentClient {
		return out
	}
	rowIDs := map[string]bool{}
	for _, row := range view.Projection.Rows {
		rowIDs[row.ID] = true
	}
	appendPeak := func(id string, peak advise.Peak) {
		if rowIDs[id] {
			out = append(out, wire.CockpitPeak{RowID: id, StartsAt: peak.StartsAt, EndsAt: peak.EndsAt, Status: strings.ToLower(peak.Status)})
		}
	}
	for _, peak := range advise.CalendarPeaks(published, view.QuotaReport, now, cockpitPeakCalendarHorizon) {
		appendPeak("declared:"+url.PathEscape(peak.Plan), peak)
	}
	if rowIDs["zai"] {
		for _, account := range view.QuotaReport.Accounts {
			if account.Source != "user" && rows.CanonicalTool(account.Source) == "zai" {
				for _, peak := range advise.ProviderCalendarPeaks(published, "zai", now, cockpitPeakCalendarHorizon) {
					appendPeak("zai", peak)
				}
				break
			}
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		if !out[i].StartsAt.Equal(out[j].StartsAt) {
			return out[i].StartsAt.Before(out[j].StartsAt)
		}
		return out[i].RowID < out[j].RowID
	})
	if len(out) > wire.CockpitPeakCalendarLimit {
		out = out[:wire.CockpitPeakCalendarLimit]
	}
	return out
}
