package snapshot

// The v1.1 history projection: the performance ledger's recent 7- and 30-day windows per
// subscription and its model/tool rankings. It joins the personal snapshot only when the caller
// asked for it, and crosses the app-server only behind the negotiated cockpitHistoryV1
// capability.

import (
	"math"
	"regexp"
	"sort"
	"time"

	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// BindingSourceWideCurrent names the only binding basis the local ledgers support: the totals
// describe a source's traffic while one verified account is bound to it now; they are not proof
// of historic subscription ownership.
const BindingSourceWideCurrent = "source-wide-current-binding"

var subscriptionRef = regexp.MustCompile(`^[a-f0-9]{16}$`)

// LedgerSource maps a quota account's source name to the name the local ledgers record its
// traffic under. Most names agree (codex, claude-code); ZCode's account is native:zai while its
// ledger rows use zcode. OpenCode Go is deliberately not mapped: the generic opencode ledger also
// holds requests OpenCode sent to other providers (Anthropic, ...), so it cannot be shown as the
// Go subscription's usage until rows record their provider.
func LedgerSource(accountSource string) string {
	if accountSource == "native:zai" {
		return toolid.LedgerSource(toolid.Canonical(accountSource))
	}
	return accountSource
}

// SourceBindings names, for every source with exactly one fresh verified binding, the
// subscription its locally observed traffic may be shown under. A source missing from the map is
// ambiguous or unverified: its figures then stay source-wide and are never copied to a
// subscription. The caller must pass every account of the source, not a filtered subset.
func SourceBindings(accounts []quota.Account, now time.Time) map[string]string {
	type candidate struct {
		ref       string
		ambiguous bool
	}
	bySource := map[string]candidate{}
	for _, account := range accounts {
		if account.Source == "" {
			continue
		}
		key := LedgerSource(account.Source)
		c := bySource[key]
		b := account.Subscription
		if account.Stale || b == nil || b.Status != "verified" || !subscriptionRef.MatchString(b.Ref) || b.ObservedAt.IsZero() || b.ObservedAt.After(now) || now.Sub(b.ObservedAt) > time.Hour {
			c.ambiguous = true
		} else if c.ref != "" && c.ref != b.Ref {
			c.ambiguous = true
		} else {
			c.ref = b.Ref
		}
		bySource[key] = c
	}
	out := map[string]string{}
	for source, c := range bySource {
		if !c.ambiguous && c.ref != "" {
			out[source] = c.ref
		}
	}
	return out
}

// PerfHistory sums what the CLI observed over the recent 7 and 30 local days. Coverage:
// local-history (readable, recording on), recording-off or unavailable. RecordingSince says
// when the ledger started, so a 30-day window that opens before it is known to be partial.
type PerfHistory struct {
	Coverage       string                    `json:"coverage"`
	RecordingSince *time.Time                `json:"recordingSince"`
	Subscriptions  []PerfSubscriptionHistory `json:"subscriptions"`
	Models         speed.EntityRanking       `json:"models"`
	Tools          speed.EntityRanking       `json:"tools"`
}

// PerfSubscriptionHistory is one subscription's source-wide windows under the current binding.
type PerfSubscriptionHistory struct {
	SubscriptionRef string              `json:"subscriptionRef"`
	Sources         []PerfSourceHistory `json:"sources"`
}

// PerfSourceHistory is one source's contribution to a subscription.
type PerfSourceHistory struct {
	Source       string         `json:"source"`
	BindingBasis string         `json:"bindingBasis"`
	Recent7d     PerfWindowSums `json:"recent7d"`
	Recent30d    PerfWindowSums `json:"recent30d"`
}

// PerfWindowSums: observed token sums of one window. The nullable token kinds and derived
// figures stay null when unknown, never zero.
type PerfWindowSums struct {
	TotalTokens      *int64   `json:"totalTokens,omitempty" null:"forbidden"`
	ReasoningTokens  *int64   `json:"reasoningTokens,omitempty" null:"forbidden"`
	InputTokens      *int64   `json:"inputTokens"`
	OutputTokens     int64    `json:"outputTokens"`
	CacheReadTokens  *int64   `json:"cacheReadTokens"`
	CacheWriteTokens *int64   `json:"cacheWriteTokens"`
	CacheHitRatio    *float64 `json:"cacheHitRatio"`
	GenerationTps    *float64 `json:"generationTps"`
	ObservedRequests int      `json:"observedRequests"`
	EligibleRequests int      `json:"eligibleRequests"`
}

// BuildPerfHistory projects an already admitted performance ledger. allowed names the sources
// whose local history may be read; a source without it contributes nowhere, in the windows or
// the rankings. perf nil leaves an unavailable section with empty, non-nil lists.
func BuildPerfHistory(perf *speed.PerfView, accounts []quota.Account, allowed map[string]bool, now time.Time) *PerfHistory {
	h := &PerfHistory{Coverage: "unavailable", Subscriptions: []PerfSubscriptionHistory{},
		Models: speed.EntityRanking{Measure: "observed-output-tokens", Attribution: "unattributed", Recent7d: speed.EntityWindow{Top: []speed.RankedEntity{}}, Recent30d: speed.EntityWindow{Top: []speed.RankedEntity{}}},
		Tools:  speed.EntityRanking{Measure: "observed-output-tokens", Attribution: "unattributed", Recent7d: speed.EntityWindow{Top: []speed.RankedEntity{}}, Recent30d: speed.EntityWindow{Top: []speed.RankedEntity{}}}}
	if perf == nil || !perf.OK || len(allowed) == 0 {
		return h
	}
	if !perf.Recording {
		h.Coverage = "recording-off"
		return h
	}
	since := perf.Ledger.Since.UTC()
	h.RecordingSince = &since
	h.Coverage = "local-history"
	rankings := perf.HistoryRankings(allowed)
	h.Models, h.Tools = rankings.Models, rankings.Tools
	h.Subscriptions = sessionHistories(perf, accounts, allowed, now)
	return h
}

func windowSums(s speed.PerfSums) PerfWindowSums {
	out := PerfWindowSums{TotalTokens: s.TotalTokens, ReasoningTokens: s.ReasoningTokens, InputTokens: s.InputTokens, CacheReadTokens: s.CacheReadTokens, CacheWriteTokens: s.CacheWriteTokens,
		OutputTokens: s.ObservedOutputTokens, ObservedRequests: s.ObservedRequests, EligibleRequests: s.EligibleRequests}
	out.CacheHitRatio = cacheHitRatio(s.CacheReadTokens, s.InputTokens)
	if s.EligibleRequests >= speed.MinSamples && s.GenMs > 0 && s.EligibleOutputTokens >= 0 {
		v := math.Round(float64(s.EligibleOutputTokens)/(float64(s.GenMs)/1000)*10) / 10
		out.GenerationTps = &v
	}
	return out
}

// cacheHitRatio: the share of read tokens among read and uncached input, the definition the
// parsers normalize to; nil unless both sums are known and the denominator is positive.
func cacheHitRatio(read, input *int64) *float64 {
	if read == nil || input == nil || *read < 0 || *input < 0 || *read+*input <= 0 {
		return nil
	}
	v := math.Round(float64(*read)/float64(*read+*input)*10000) / 10000
	return &v
}

// sessionHistories uses only the observed days of sessions for each verified account.
// Timing availability is independent: a source-wide timing sample cannot be assigned to a session.
func sessionHistories(perf *speed.PerfView, accounts []quota.Account, allowed map[string]bool, now time.Time) []PerfSubscriptionHistory {
	verified := map[string]bool{}
	for _, account := range accounts {
		b := account.Subscription
		if b != nil && b.Status == "verified" && subscriptionRef.MatchString(b.Ref) {
			verified[b.Ref] = true
		}
	}
	rows := map[string][]speed.PerfRow{}
	for _, session := range perf.Ledger.Sessions {
		if !allowed[session.Source] || !verified[session.SubscriptionRef] || session.Unbound {
			continue
		}
		for _, d := range session.Days {
			if d.Day > now.Local().Format(time.DateOnly) {
				continue
			}
			r := speed.PerfRow{Source: session.Source, Day: d.Day, ObservedRequests: d.ObservedRequests, ObservedOutputTokens: d.ObservedOutputTokens}
			if d.Kinds != nil {
				r.TokenKinds = *d.Kinds
			}
			rows[session.SubscriptionRef] = append(rows[session.SubscriptionRef], r)
		}
	}
	out := []PerfSubscriptionHistory{}
	for ref, rs := range rows {
		entry := PerfSubscriptionHistory{SubscriptionRef: ref, Sources: []PerfSourceHistory{}}
		local := speed.PerfView{OK: true, Now: now, Ledger: speed.PerfLedger{Rows: rs}}
		for _, source := range local.HistoryWindows() {
			if source.Recent30d.ObservedRequests == 0 {
				continue
			}
			entry.Sources = append(entry.Sources, PerfSourceHistory{Source: source.Source, BindingBasis: "session-binding", Recent7d: windowSums(source.Recent7d), Recent30d: windowSums(source.Recent30d)})
		}
		if len(entry.Sources) > 0 {
			out = append(out, entry)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].SubscriptionRef < out[j].SubscriptionRef })
	// Include a current source only as coverage metadata when observations exist.
	// Its source-wide counts never become subscription history.
	observed := map[string]bool{}
	for _, window := range perf.HistoryWindows() {
		observed[window.Source] = window.Recent30d.ObservedRequests > 0
	}
	for source, ref := range SourceBindings(accounts, now) {
		if !allowed[source] || !observed[source] {
			continue
		}
		index := -1
		for i := range out {
			if out[i].SubscriptionRef == ref {
				index = i
				break
			}
		}
		if index < 0 {
			index = len(out)
			out = append(out, PerfSubscriptionHistory{SubscriptionRef: ref, Sources: []PerfSourceHistory{}})
		}
		found := false
		for _, entry := range out[index].Sources {
			if entry.Source == source {
				found = true
				break
			}
		}
		if !found {
			out[index].Sources = append(out[index].Sources, PerfSourceHistory{Source: source, BindingBasis: "session-binding"})
		}
	}
	for i := range out {
		sort.Slice(out[i].Sources, func(a, b int) bool { return out[i].Sources[a].Source < out[i].Sources[b].Source })
	}
	sort.Slice(out, func(i, j int) bool { return out[i].SubscriptionRef < out[j].SubscriptionRef })
	if len(out) > 128 {
		out = out[:128]
	}

	return out
}
