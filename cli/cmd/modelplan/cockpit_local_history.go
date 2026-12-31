// SPDX-License-Identifier: MIT
package main

import (
	"math"
	"os"
	"slices"
	"sort"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/historysource"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/snapshot"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// projectLocalHistory consumes the existing admitted count caches. It never
// constructs a ledger row, session identity, timing sample or account ownership.
func projectLocalHistory(out *wire.CockpitHistory, cache string, scopes []string, admission consent.Admission, models []digest.Model, accounts []quota.Account, groups map[string][]wire.CockpitAccount, perf *speed.PerfView, allowed map[string]bool, now time.Time) {
	if cache == "" {
		return
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return
	}
	today := now.Local().Format(time.DateOnly)
	from7 := now.Local().AddDate(0, 0, -6).Format(time.DateOnly)
	from30 := now.Local().AddDate(0, 0, -29).Format(time.DateOnly)
	for _, spec := range historysource.All() {
		if spec.Storage != "counts" || !slices.Contains(scopes, spec.Scope) {
			continue
		}
		_, access := localusage.ProductionHistoryAccessWithAdmission(home, spec.Owner, false, admission)
		result := localusage.ReadCockpitHistoryCache(cache, spec.ID, access, now)
		if result.Availability != "ok" && result.Availability != "partial" {
			continue
		}
		if len(result.Rows) == 0 {
			continue
		}
		source := wire.CockpitLocalCountSource{Source: spec.ID, Availability: result.Availability,
			Today:     countWindow(result.Rows, today, today, spec.Owner, models),
			Recent7d:  countWindow(result.Rows, from7, today, spec.Owner, models),
			Recent30d: countWindow(result.Rows, from30, today, spec.Owner, models)}
		if source.Today.Tokens == nil && source.Recent7d.Tokens == nil && source.Recent30d.Tokens == nil {
			continue
		}
		// A null subscriptionRef marks tool-wide use on this machine. Only a
		// verified source-wide binding can replace that mark.
		if spec.BindingPolicy == "source-wide" {
			var candidates []quota.Account
			for _, account := range accounts {
				if toolid.Canonical(account.Source) == spec.Owner {
					account.Source = spec.ID
					candidates = append(candidates, account)
				}
			}
			if ref := snapshot.SourceBindings(candidates, now)[spec.ID]; ref != "" {
				if slices.ContainsFunc(groups[ref], func(account wire.CockpitAccount) bool { return toolid.Canonical(account.Tool) == spec.Owner }) {
					source.SubscriptionRef = &ref
				}
			}
		}
		if len(out.LocalCounts) == 0 && perf != nil && out.Coverage == "local-history" {
			ranks := perf.HistoryRankingsUncapped(allowed)
			out.Models = cockpitPublishedModels(cockpitEntityRanking(ranks.Models), models)
			out.Tools = cockpitEntityRanking(ranks.Tools)
		}
		out.LocalCounts = append(out.LocalCounts, source)
		out.Coverage = "local-history"
		if !slices.Contains(out.Sources, "local-history") {
			out.Sources = append(out.Sources, "local-history")
		}
		for _, row := range result.Rows {
			if row.Day < from30 || row.Day > today || row.Output == nil || *row.Output < 0 {
				continue
			}
			model := cockpitModelID(row.Model, spec.Owner, models)
			addCountRanking(&out.Models.Recent30d, model, *row.Output)
			addCountRanking(&out.Tools.Recent30d, spec.ID, *row.Output)
			if row.Day >= from7 {
				addCountRanking(&out.Models.Recent7d, model, *row.Output)
				addCountRanking(&out.Tools.Recent7d, spec.ID, *row.Output)
			}
		}
	}
	if len(out.LocalCounts) == 0 {
		return
	}
	for _, w := range []*wire.CockpitEntityWindow{&out.Models.Recent7d, &out.Models.Recent30d, &out.Tools.Recent7d, &out.Tools.Recent30d} {
		sort.Slice(w.Top, func(i, j int) bool {
			if w.Top[i].ObservedOutputTokens != w.Top[j].ObservedOutputTokens {
				return w.Top[i].ObservedOutputTokens > w.Top[j].ObservedOutputTokens
			}
			return w.Top[i].Name < w.Top[j].Name
		})
		if len(w.Top) > 10 {
			w.Top = w.Top[:10]
		}
		for i := range w.Top {
			if w.TotalObservedOutputTokens > 0 {
				w.Top[i].Share = math.Round(float64(w.Top[i].ObservedOutputTokens)/float64(w.TotalObservedOutputTokens)*1000) / 1000
			}
		}
	}
}

func addCountRanking(w *wire.CockpitEntityWindow, name string, output int64) {
	output = min(output, math.MaxInt64-w.TotalObservedOutputTokens)
	w.TotalObservedOutputTokens += output
	if name == "unknown" {
		return
	}
	for i := range w.Top {
		if w.Top[i].Name == name {
			w.Top[i].ObservedOutputTokens += output
			return
		}
	}
	w.Entities++
	w.Top = append(w.Top, wire.CockpitRankedEntity{Name: name, ObservedOutputTokens: output})
}

// countWindow uses one measure for the entire window. When a native reported
// total is absent, input plus output is a narrower observation, explicitly
// excluding other buckets whose overlap is source-dependent. A credit-only row
// is not an observation: it neither picks the measure nor lists a model.
func countWindow(rows []localusage.HistoryRow, from, through, owner string, models []digest.Model) wire.CockpitLocalCountWindow {
	out := wire.CockpitLocalCountWindow{Models: []wire.CockpitLocalCountModel{}}
	var dated []localusage.HistoryRow
	allTotal, allIO, allOutput := true, true, true
	for _, row := range rows {
		if row.Day < from || row.Day > through || row.CreditOnly || (row.Total == nil && row.Input == nil && row.Output == nil) {
			continue
		}
		dated = append(dated, row)
		allTotal = allTotal && row.Total != nil
		allIO = allIO && row.Input != nil && row.Output != nil
		allOutput = allOutput && row.Output != nil
	}
	if len(dated) == 0 {
		return out
	}
	switch {
	case allTotal:
		out.Measure = "reader-total"
	case allIO:
		out.Measure = "input-output"
	case allOutput:
		out.Measure = "output"
	default:
		return out
	}
	var total int64
	byModel := map[string]int64{}
	for _, row := range dated {
		var n int64
		switch out.Measure {
		case "reader-total":
			n = *row.Total
		case "input-output":
			if *row.Input < 0 || *row.Output < 0 || *row.Input > math.MaxInt64-*row.Output {
				return wire.CockpitLocalCountWindow{Models: []wire.CockpitLocalCountModel{}}
			}
			n = *row.Input + *row.Output
		case "output":
			n = *row.Output
		}
		if n < 0 || n > math.MaxInt64-total {
			return wire.CockpitLocalCountWindow{Models: []wire.CockpitLocalCountModel{}}
		}
		total += n
		id := cockpitModelID(row.Model, owner, models)
		byModel[id] += n
	}
	out.Tokens = &total
	for id, n := range byModel {
		out.Models = append(out.Models, wire.CockpitLocalCountModel{Model: id, Tokens: n})
	}
	sort.Slice(out.Models, func(i, j int) bool {
		if out.Models[i].Tokens != out.Models[j].Tokens {
			return out.Models[i].Tokens > out.Models[j].Tokens
		}
		return out.Models[i].Model < out.Models[j].Model
	})
	out.Models = out.Models[:min(len(out.Models), 64)]
	return out
}
