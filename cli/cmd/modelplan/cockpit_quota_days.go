// SPDX-License-Identifier: MIT
package main

import (
	"math"
	"slices"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/history"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// quotaDaySources are the tools with readings often enough to tell one local date's use (#4253), and the source the
// pace ledger records them under.
var quotaDaySources = map[string]string{toolid.Codex: toolid.Codex, toolid.Claude: toolid.ClaudeCodeSource}

// cockpitQuotaDays lists, for every verified subscription with a weekly or monthly quota, what the present cycle has
// used and, where the pace ledger can tell, what each local date of it used. The dates are under the source's local
// history scope, as the closed cycles are, and recording must be on.
func cockpitQuotaDays(cache string, toolRows []rows.Row, allowed map[string]bool, verified map[string][]wire.CockpitAccount, now time.Time) []wire.CockpitQuotaDays {
	type pick struct {
		source  string
		account rows.Account
		window  rows.Window
	}
	// One entry per subscription: an account with daily readings before one without, then the newer reading.
	better := func(a, b pick) bool {
		if (a.source != "") != (b.source != "") {
			return a.source != ""
		}
		return a.account.ObservedAt != nil && (b.account.ObservedAt == nil || a.account.ObservedAt.After(*b.account.ObservedAt))
	}
	chosen := map[string]pick{}
	for _, row := range toolRows {
		for _, account := range row.Accounts {
			if account.SubscriptionRef == nil {
				continue
			}
			ref := *account.SubscriptionRef
			window, ok := account.LongQuota(now)
			if _, known := verified[ref]; !ok || !known {
				continue
			}
			next := pick{source: quotaDaySources[toolid.Canonical(row.ID)], account: account, window: window}
			if current, taken := chosen[ref]; !taken || better(next, current) {
				chosen[ref] = next
			}
		}
	}
	var ledger history.PaceLedger
	recorded := false
	if cache != "" && !history.Off() {
		ledger, recorded = history.LoadPace(cache)
	}
	out := []wire.CockpitQuotaDays{}
	for ref, p := range chosen {
		used := math.Round((100-*p.window.RemainingPercent)*10) / 10
		entry := wire.CockpitQuotaDays{SubscriptionRef: ref, Kind: wire.CockpitQuotaKind(p.window.Role), WindowID: p.window.ID,
			UsedPercent: used, Days: []wire.CockpitQuotaDay{}}
		if recorded && allowed[p.source] && p.window.ResetsAt != nil {
			query := history.QuotaDaysQuery{SubscriptionRef: ref, Source: p.source, Kind: string(p.window.Role), ResetsAt: *p.window.ResetsAt,
				Limit: func(raw string) bool { return rows.LimitKey(raw) == p.window.LimitKey }}
			if p.window.DurationSeconds != nil {
				query.Length = time.Duration(*p.window.DurationSeconds) * time.Second
			}
			for _, d := range ledger.QuotaDays(query, now) {
				entry.Days = append(entry.Days, wire.CockpitQuotaDay{Day: d.Day, Today: d.Today, State: wire.CockpitQuotaDayState(d.State),
					UsedPercent: d.UsedPercent, Since: d.Since})
			}
		}
		out = append(out, entry)
	}
	slices.SortFunc(out, func(a, b wire.CockpitQuotaDays) int { return strings.Compare(a.SubscriptionRef, b.SubscriptionRef) })
	return out[:min(len(out), 128)]
}
