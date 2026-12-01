// SPDX-License-Identifier: MIT
package advise

import (
	"sort"
	"time"

	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

// Peak is a declared plan's current or next time-of-day window in which a model's published rate is higher than
// outside it, within the multiplier horizon. EndsAt is nil when the window does not end within the horizon.
type Peak struct {
	Plan     string
	Model    string
	StartsAt time.Time
	EndsAt   *time.Time
	Status   string // CONFIRMED | TENTATIVE
}

// Peaks reads the same published multiplier windows the advice does, for explicitly declared plans only, and
// reports one peak per plan: the first model whose rate rises within `horizon`, or is raised now. A rate that is
// unknown at any step ends the search for that model; nothing is inferred.
func Peaks(d *digest.Digest, report quota.Report, now time.Time, horizon time.Duration) []Peak {
	out := []Peak{}
	if d == nil {
		return out
	}
	seen := map[string]bool{}
	for i := range report.Accounts {
		a := &report.Accounts[i]
		p := planForAccount(a, d)
		if p == nil || seen[p.ID] {
			continue
		}
		seen[p.ID] = true
		var models []string
		named := map[string]bool{}
		planWide := false
		for j := range d.Multipliers {
			w := &d.Multipliers[j]
			if !p.appliesTo(w) {
				continue
			}
			if len(w.Models) == 0 {
				planWide = true
			}
			for _, m := range w.Models {
				if !named[m] {
					named[m] = true
					models = append(models, m)
				}
			}
		}
		if planWide {
			models = append([]string{""}, models...)
		}
		for _, model := range models {
			match := func(w *digest.MultiplierWindow) bool {
				return p.appliesTo(w) && (len(w.Models) == 0 || model != "" && contains(w.Models, model))
			}
			if peak, ok := peakIn(rateTimeline(p.timeDigest(), match, now), now, horizon); ok {
				peak.Plan, peak.Model = p.ID, model
				out = append(out, peak)
				break
			}
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].StartsAt.Before(out[j].StartsAt) })
	return out
}

func peakIn(t WindowSeries, now time.Time, horizon time.Duration) (Peak, bool) {
	if t.Now.Multiplier == nil {
		return Peak{}, false
	}
	until := now.Add(horizon)
	points := []RatePoint{t.Now}
	for _, c := range t.Changes {
		if c.At.After(until) {
			break
		}
		if c.Multiplier == nil {
			break // unknown from here on
		}
		points = append(points, c)
	}
	base := *t.Now.Multiplier
	for _, pt := range points {
		if *pt.Multiplier < base {
			base = *pt.Multiplier
		}
	}
	status := func(list []RatePoint) string {
		for _, pt := range list {
			if pt.Status != "CONFIRMED" {
				return "TENTATIVE"
			}
		}
		return "CONFIRMED"
	}
	start := -1
	for i, pt := range points {
		if *pt.Multiplier > base {
			start = i
			break
		}
	}
	if start < 0 {
		return Peak{}, false
	}
	peak := Peak{StartsAt: points[start].At.UTC()}
	if start == 0 {
		peak.StartsAt = now.UTC()
	}
	end := len(points)
	for i := start + 1; i < len(points); i++ {
		if *points[i].Multiplier <= base {
			at := points[i].At.UTC()
			peak.EndsAt, end = &at, i+1
			break
		}
	}
	peak.Status = status(points[start:end])
	return peak, true
}

// ProviderPeak is the raised-rate window of a provider's plan-wide time rules, for a subscription the tool read
// itself (no declared plan to match). It is always tentative: the plan and generation are not known.
type ProviderPeak struct {
	StartsAt time.Time
	EndsAt   *time.Time
}

// ProviderPeaks reads the provider's published windows that name no model and no client, whatever the plan or
// generation, and reports the current or next raised-rate window within `horizon`. Per-model windows (the legacy
// generation) are left out: without a declared plan nothing says which model the user runs.
func ProviderPeaks(d *digest.Digest, provider string, now time.Time, horizon time.Duration) (ProviderPeak, bool) {
	if d == nil {
		return ProviderPeak{}, false
	}
	// Like Plan.timeDigest, a rate that depends on a region, client version, quota or condition stays unknown;
	// the generation is the one thing not asked (the tool does not say which generation the plan is on).
	pack := *d
	pack.Multipliers = append([]digest.MultiplierWindow(nil), d.Multipliers...)
	for i := range pack.Multipliers {
		w := &pack.Multipliers[i]
		if w.Region != "" || len(w.MinClientVersions) > 0 || w.RequiresQuotaAvailable || len(w.Conditions) > 0 {
			w.Multiplier = nil
		}
	}
	match := func(w *digest.MultiplierWindow) bool {
		return w.Provider == provider && len(w.Models) == 0 && len(w.Clients) == 0
	}
	peak, ok := peakIn(rateTimeline(&pack, match, now), now, horizon)
	return ProviderPeak{StartsAt: peak.StartsAt, EndsAt: peak.EndsAt}, ok
}

// CalendarPeaks takes the publication's explicit, expanded peak events. The
// short multiplier horizon remains billing's source and a fallback for a plan
// whose cache has no expanded calendar. It never extrapolates recurrence.
func CalendarPeaks(d *digest.Digest, report quota.Report, now time.Time, horizon time.Duration) []Peak {
	var out []Peak
	seen := map[string]bool{}
	for i := range report.Accounts {
		a := &report.Accounts[i]
		p := planForAccount(a, d)
		if p == nil || seen[p.ID] {
			continue
		}
		seen[p.ID] = true
		matches := p.appliesTo
		tentative := func(w *digest.MultiplierWindow) bool {
			return w.Region != "" && p.Region == "" || len(w.Generations) > 0 && p.Generation == ""
		}
		out = append(out, calendarPeaks(d, p.ID, matches, tentative, now, horizon)...)
	}
	return out
}

// ProviderCalendarPeaks reports only provider-wide events for a tool read,
// with tentative applicability because the tool has not established its plan.
func ProviderCalendarPeaks(d *digest.Digest, provider string, now time.Time, horizon time.Duration) []Peak {
	return calendarPeaks(d, "", func(w *digest.MultiplierWindow) bool {
		return w.Provider == provider && len(w.Models) == 0 && len(w.Clients) == 0
	}, func(*digest.MultiplierWindow) bool { return true }, now, horizon)
}

func calendarPeaks(d *digest.Digest, plan string, matches, tentative func(*digest.MultiplierWindow) bool, now time.Time, horizon time.Duration) []Peak {
	from, until := now.Add(-24*time.Hour), now.Add(horizon)
	type interval struct{ start, end time.Time }
	byTime := map[interval]Peak{}
	add := func(w *digest.MultiplierWindow, supplement bool) {
		if w.Kind != "peak" || w.Multiplier == nil || !matches(w) {
			return
		}
		start, startErr := time.Parse(time.RFC3339, w.StartsAt)
		end, endErr := time.Parse(time.RFC3339, w.EndsAt)
		if startErr != nil || endErr != nil || !end.After(start) || !end.After(from) || !start.Before(until) {
			return
		}
		key := interval{start.UTC(), end.UTC()}
		status := "CONFIRMED"
		if w.Status != "CONFIRMED" || tentative(w) || len(w.Conditions) > 0 || len(w.MinClientVersions) > 0 || w.RequiresQuotaAvailable {
			status = "TENTATIVE"
		}
		if prior, ok := byTime[key]; ok && (!supplement || prior.Status == "TENTATIVE") {
			return
		}
		byTime[key] = Peak{Plan: plan, StartsAt: key.start, EndsAt: &key.end, Status: status}
	}
	for i := range d.CalendarIntervals {
		add(&d.CalendarIntervals[i], true)
	}
	// The expanded feed is authoritative when it covers this scope. A short
	// multiplier interval can be split across the publication's date boundary.
	if len(byTime) == 0 {
		for i := range d.Multipliers {
			add(&d.Multipliers[i], false)
		}
	}
	out := make([]Peak, 0, len(byTime))
	for _, peak := range byTime {
		out = append(out, peak)
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].StartsAt.Equal(out[j].StartsAt) {
			return out[i].StartsAt.Before(out[j].StartsAt)
		}
		return out[i].EndsAt.Before(*out[j].EndsAt)
	})
	return out
}
