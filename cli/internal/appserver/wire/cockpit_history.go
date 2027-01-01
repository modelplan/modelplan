// SPDX-License-Identifier: MIT
package wire

import (
	"time"
)

// CockpitHistory is present only for a client that negotiated cockpitHistoryV1. Windows and
// rankings describe observations on this device only; a subscription row carries one source's
// current binding, never historic account ownership. Unknown sums stay null, never zero.
type CockpitHistory struct {
	Version        int                          `json:"version" schema:"minimum=1,maximum=1"`
	Sources        []string                     `json:"sources" schema:"maxItems=4,uniqueItems=true"`
	Coverage       string                       `json:"coverage"` // local-history | recording-off | unavailable
	RecordingSince *time.Time                   `json:"recordingSince" null:"coalesced"`
	Subscriptions  []CockpitSubscriptionHistory `json:"subscriptions" schema:"maxItems=128"`
	Models         CockpitEntityRanking         `json:"models"`
	Tools          CockpitEntityRanking         `json:"tools"`
	// Daily holds local days with observed output, per source, for the last 182 days from
	// DailyFrom on (the earliest day of live or imported data); Hourly the same for the last 30 local days (D402). A day or hour that is not
	// listed has no observation, which is not the same as a known zero.
	DailyFrom *string               `json:"dailyFrom" null:"coalesced"`
	Daily     []CockpitSourceBucket `json:"daily" schema:"maxItems=728"`
	Hourly    []CockpitSourceBucket `json:"hourly" schema:"maxItems=2884"`
	Projects  CockpitProjectRanking `json:"projects"`
	// Cycles holds up to ten newest closed cycles per window, oldest first, under a subscription only through the
	// source's one current binding. Points are observed on this device and unattributed.
	Cycles []CockpitCycleGroup `json:"cycles" schema:"maxItems=64"`
	// Cost is ≈cost at public API list prices (WP-06), present only when the verified
	// publication carries prices (client-v1.6). See CockpitCost.
	Cost *CockpitCost `json:"cost,omitempty" null:"forbidden"`
	// Usage ranks every project and session by total tokens over today, 7 and 30 days (owner decision D470).
	// Present whenever local history is. Titles and labels cross only while project labels are on.
	Usage *CockpitUsage `json:"usage,omitempty" null:"forbidden"`
	// Provider status is independent of quota consent and subscription totals.
	ProviderHistory []CockpitProviderHistory `json:"providerHistory,omitempty" null:"forbidden" schema:"maxItems=128"`
	// LocalCounts contains device-wide observations from count readers. The optional
	// subscription reference is a current source-wide display binding, never session ownership.
	LocalCounts []CockpitLocalCountSource `json:"localCounts,omitempty" null:"forbidden" schema:"maxItems=16"`
	// QuotaDays (cockpitQuotaDaysV1, #4253) holds, per subscription with a weekly or monthly quota, how much of it the
	// present cycle has used and how much each local date of that cycle.
	QuotaDays []CockpitQuotaDays `json:"quotaDays,omitempty" null:"forbidden" schema:"maxItems=128"`
}

// CockpitQuotaDays is one subscription's used quota. UsedPercent is of the present cycle, from the present reading,
// never a sum of days. Days is empty where no daily value exists: any tool but
// Codex and Claude Code, no local history scope, recording off or an unknown reset.
type CockpitQuotaDays struct {
	SubscriptionRef string            `json:"subscriptionRef" schema:"pattern=^[a-f0-9]{16}$,maxLength=16"`
	Kind            CockpitQuotaKind  `json:"kind"`
	WindowID        string            `json:"windowId" schema:"maxLength=160"`
	UsedPercent     float64           `json:"usedPercent" schema:"minimum=0,maximum=100"`
	Days            []CockpitQuotaDay `json:"days" schema:"maxItems=32"`
}

// CockpitQuotaDay is one local date of the present cycle. UsedPercent, the share of the quota used on it, is present
// for complete, since and nothing_used; Since, the time of the first reading, for since alone.
type CockpitQuotaDay struct {
	Day         string               `json:"day" schema:"maxLength=10"`
	Today       bool                 `json:"today,omitempty" null:"forbidden"`
	State       CockpitQuotaDayState `json:"state"`
	UsedPercent *float64             `json:"usedPercent,omitempty" null:"forbidden" schema:"minimum=0,maximum=100"`
	Since       *time.Time           `json:"since,omitempty" null:"forbidden"`
}

// CockpitLocalCountSource keeps count-native observations outside the performance ledger.
type CockpitLocalCountSource struct {
	Source          string                  `json:"source"`
	SubscriptionRef *string                 `json:"subscriptionRef" null:"coalesced" schema:"pattern=^[a-f0-9]{16}$,maxLength=16"`
	Availability    string                  `json:"availability"`
	Today           CockpitLocalCountWindow `json:"today"`
	Recent7d        CockpitLocalCountWindow `json:"recent7d"`
	Recent30d       CockpitLocalCountWindow `json:"recent30d"`
}

// A window reports observed counts, without claiming complete range coverage.
// Measure is reader-total, input-output or output. Native buckets are not added
// to a reported total, and unknown counters cannot become zero.
type CockpitLocalCountWindow struct {
	Measure string                   `json:"measure"`
	Tokens  *int64                   `json:"tokens" null:"coalesced" schema:"minimum=0"`
	Models  []CockpitLocalCountModel `json:"models" schema:"maxItems=64"`
}

type CockpitLocalCountModel struct {
	Model  string `json:"model" schema:"minLength=1,maxLength=128"`
	Tokens int64  `json:"tokens" schema:"minimum=0"`
}

// CockpitProviderHistory carries only closed reader availability codes.
type CockpitProviderHistory struct {
	Tool         string `json:"tool"`
	Availability string `json:"availability"`
}

// CockpitCycleGroup is one window kind of one subscription.
type CockpitCycleGroup struct {
	SubscriptionRef string                 `json:"subscriptionRef" schema:"pattern=^[a-f0-9]{16}$,maxLength=16"`
	Kind            string                 `json:"kind"`
	Attribution     string                 `json:"attribution"`
	Cycles          []CockpitCycle         `json:"cycles" schema:"maxItems=10"`
	PastQuotaWeeks  *CockpitPastQuotaWeeks `json:"pastQuotaWeeks,omitempty" null:"forbidden"`
}

// CockpitPastQuotaWeeks is the engine's verdict for a weekly percentage quota.
// AverageLeft is a whole percentage over the weeks that lasted.
type CockpitPastQuotaWeeks struct {
	State       string `json:"state" schema:"pattern=^(some_ran_out|none_ran_out|all_ran_out|insufficient|unavailable)$"`
	Counted     int    `json:"counted" schema:"minimum=0,maximum=10"`
	RanOut      int    `json:"ranOut" schema:"minimum=0,maximum=10"`
	Lasted      int    `json:"lasted" schema:"minimum=0,maximum=10"`
	AverageLeft *int   `json:"averageLeft,omitempty" null:"forbidden" schema:"minimum=1,maximum=100"`
}

// CockpitCycle is a closed cycle. HadDrop means the meter fell inside it: a banked reset or a
// correction, which the readings cannot tell apart.
type CockpitCycle struct {
	StartedAt time.Time           `json:"startedAt"`
	ResetsAt  time.Time           `json:"resetsAt"`
	Points    float64             `json:"points"`
	HadDrop   bool                `json:"hadDrop"`
	Spent     []CockpitCycleShare `json:"spent" schema:"maxItems=16"`
}
type CockpitCycleShare struct {
	Model  *string `json:"model" null:"coalesced"`
	Effort *string `json:"effort" null:"coalesced"`
	Fast   bool    `json:"fast"`
	Points float64 `json:"points"`
}

// CockpitSourceBucket is one source's observed output in one local day or hour. Sources are
// this device's tools, not subscriptions: the page may show them only as locally observed.
// Origin is "live" (read while the engine recorded) or "import" (older history the user imported;
// never a day a live bucket covers); the page may draw the two differently.
type CockpitSourceBucket struct {
	At                   string `json:"at" schema:"maxLength=32"`
	Source               string `json:"source"`
	Origin               string `json:"origin"`
	ObservedOutputTokens int64  `json:"observedOutputTokens"`
}

// CockpitProjectRanking ranks project references by observed output. Label is present only
// while the project-labels preference is on.
type CockpitProjectRanking struct {
	Recent7d  []CockpitRankedProject `json:"recent7d" schema:"maxItems=10"`
	Recent30d []CockpitRankedProject `json:"recent30d" schema:"maxItems=10"`
}
type CockpitRankedProject struct {
	Ref                  string  `json:"ref" schema:"maxLength=64"`
	Label                *string `json:"label" null:"coalesced"`
	Model                *string `json:"model" null:"coalesced"`
	Effort               *string `json:"effort" null:"coalesced"`
	ObservedOutputTokens int64   `json:"observedOutputTokens"`
	Share                float64 `json:"share"`
}
type CockpitSubscriptionHistory struct {
	SubscriptionRef string                 `json:"subscriptionRef" schema:"pattern=^[a-f0-9]{16}$,maxLength=16"`
	Sources         []CockpitSourceHistory `json:"sources" schema:"maxItems=4"`
	// Usage is the subscription's usage sum per cockpit range, with an explicit state (D794). Present whenever
	// the history is local-history; the page only displays it.
	Usage *CockpitSubscriptionUsage `json:"usage,omitempty" null:"forbidden"`
}

// CockpitSubscriptionUsage holds one CockpitRangeUsage for each cockpit range (today, 7 days, 30 days).
type CockpitSubscriptionUsage struct {
	Today     CockpitRangeUsage `json:"today"`
	Recent7d  CockpitRangeUsage `json:"recent7d"`
	Recent30d CockpitRangeUsage `json:"recent30d"`
}

// CockpitRangeUsage is one subscription's usage in one range. State is "measured" when the history covers the whole
// range for a source bound to only this subscription (Tokens may then be 0: covered, no use) and "not-reported"
// otherwise (Tokens is 0 and means nothing). Unit is "total" (priced plus unpriced tokens, with EstimatedUsd when any
// were priced) or "output" (observed output tokens, when no cost buckets exist).
type CockpitRangeUsage struct {
	State        string   `json:"state"`
	Tokens       int64    `json:"tokens" schema:"minimum=0"`
	Unit         string   `json:"unit"`
	EstimatedUsd *float64 `json:"estimatedUsd,omitempty" null:"forbidden"`
}
type CockpitSourceHistory struct {
	Source       string             `json:"source"`
	BindingBasis string             `json:"bindingBasis"`
	Recent7d     CockpitHistorySums `json:"recent7d"`
	Recent30d    CockpitHistorySums `json:"recent30d"`
}
type CockpitHistorySums struct {
	TotalTokens      *int64   `json:"totalTokens,omitempty" null:"forbidden"`
	ReasoningTokens  *int64   `json:"reasoningTokens,omitempty" null:"forbidden"`
	InputTokens      *int64   `json:"inputTokens" null:"coalesced"`
	OutputTokens     int64    `json:"outputTokens"`
	CacheReadTokens  *int64   `json:"cacheReadTokens" null:"coalesced"`
	CacheWriteTokens *int64   `json:"cacheWriteTokens" null:"coalesced"`
	CacheHitRatio    *float64 `json:"cacheHitRatio" null:"coalesced"`
	GenerationTps    *float64 `json:"generationTps" null:"coalesced"`
	ObservedRequests int      `json:"observedRequests"`
	EligibleRequests int      `json:"eligibleRequests"`
}

// CockpitEntityRanking: models or tools this device observed, ranked by observed output tokens.
type CockpitEntityRanking struct {
	Measure     string              `json:"measure"` // observed-output-tokens
	Attribution string              `json:"attribution"`
	Recent7d    CockpitEntityWindow `json:"recent7d"`
	Recent30d   CockpitEntityWindow `json:"recent30d"`
}
type CockpitEntityWindow struct {
	Entities                  int                   `json:"entities"`
	TotalObservedOutputTokens int64                 `json:"totalObservedOutputTokens"`
	Top                       []CockpitRankedEntity `json:"top" schema:"maxItems=10"`
}
type CockpitRankedEntity struct {
	Name                 string  `json:"name"`
	ObservedRequests     int     `json:"observedRequests"`
	ObservedOutputTokens int64   `json:"observedOutputTokens"`
	Share                float64 `json:"share"`
}

// CockpitCost is ≈cost (WP-06, D291): tokens this device counted × each model's public API
// list price from the verified publication (client-v1.6). It estimates what the same use
// would cost at API list prices; it is not what a subscription charges. It is computed on
// this device and present only when the publication carries prices. Usage of a model
// without a public price counts in UnpricedTokens and never in EstimatedUsd.
type CockpitCost struct {
	Basis    string `json:"basis"`    // api-list-price
	Currency string `json:"currency"` // USD
	// PricesAsOf is the newest asOf date among the prices used, null when none was used.
	PricesAsOf *string `json:"pricesAsOf" null:"coalesced" schema:"maxLength=10"`
	// PublicationStale describes the check time of the publication used for this estimate.
	PublicationStale *bool `json:"publicationStale,omitempty" null:"forbidden"`
	// Daily holds the last 30 local days per source; Hourly the last 48 local hours per source.
	// A day or hour without usage is not listed.
	Daily  []CockpitCostBucket `json:"daily" schema:"maxItems=480"`
	Hourly []CockpitCostBucket `json:"hourly" schema:"maxItems=384"`
	// Models ranks the published models used in each range by ≈cost; usage the publication
	// cannot name is one "unknown" entry per source.
	Models CockpitCostModels `json:"models"`
}

// CockpitCostBucket is one source's ≈cost in one local day ("2006-01-02") or hour (RFC 3339).
// Approximate: part of it came from day totals of a model with a long-context price, so the
// long-context rate could not be chosen per request; the page keeps "≈" and says why.
type CockpitCostBucket struct {
	At             string  `json:"at" schema:"maxLength=32"`
	Source         string  `json:"source"`
	EstimatedUsd   float64 `json:"estimatedUsd" schema:"minimum=0"`
	PricedTokens   int64   `json:"pricedTokens" schema:"minimum=0"`
	UnpricedTokens int64   `json:"unpricedTokens" schema:"minimum=0"`
	Approximate    bool    `json:"approximate,omitempty" null:"forbidden"`
}

type CockpitCostModels struct {
	Today     []CockpitModelCost `json:"today" schema:"maxItems=64"`
	Recent7d  []CockpitModelCost `json:"recent7d" schema:"maxItems=64"`
	Recent30d []CockpitModelCost `json:"recent30d" schema:"maxItems=64"`
}

// CockpitModelCost is one model's use from one source in a range. Model is a published model
// ID or "unknown". EstimatedUsd is null when none of its tokens had a price.
type CockpitModelCost struct {
	// Trend holds observed tokens at hourly (today) or daily (7 and 30 days) resolution.
	Trend          []int64  `json:"trend,omitempty" null:"forbidden" schema:"maxItems=30"`
	Model          string   `json:"model" schema:"minLength=1,maxLength=128"`
	Source         string   `json:"source"`
	EstimatedUsd   *float64 `json:"estimatedUsd" null:"coalesced" schema:"minimum=0"`
	PricedTokens   int64    `json:"pricedTokens" schema:"minimum=0"`
	UnpricedTokens int64    `json:"unpricedTokens" schema:"minimum=0"`
	Approximate    bool     `json:"approximate,omitempty" null:"forbidden"`
}

// CockpitUsage: sessions and projects ranked by one measure, total tokens (input + output + cache, each once).
type CockpitUsage struct {
	// The ledger accounting revision and verified publication behind the window costs.
	// Older history replies carry neither. No price reference means no verified prices.
	AccountingVersion    int                `json:"accountingVersion,omitempty" schema:"minimum=1" null:"forbidden"`
	PricingPublicationID string             `json:"pricingPublicationId,omitempty" schema:"minLength=1,maxLength=128" null:"forbidden"`
	Measure              string             `json:"measure"` // total-tokens
	Today                CockpitUsageWindow `json:"today"`
	Recent7d             CockpitUsageWindow `json:"recent7d"`
	Recent30d            CockpitUsageWindow `json:"recent30d"`
}

// CockpitUsageWindow: one window. Tokens and CostUsd are the window's total, background reviews included; every
// share is a part of Tokens.Total, so the listed rows, Other and BackgroundReview add up to 1. Rows are the
// largest first, at most 200 each; the rest are summed in Other.
type CockpitUsageWindow struct {
	// Bindings are the complete session attribution before the row cap. Omitted by older engines.
	Bindings         *[]CockpitUsageBinding   `json:"bindings,omitempty" null:"forbidden"`
	Tokens           CockpitUsageTokens       `json:"tokens"`
	CostUsd          *float64                 `json:"costUsd" null:"coalesced"`
	CostState        CockpitCostState         `json:"costState"`
	SessionCount     int                      `json:"sessionCount"`
	ProjectCount     int                      `json:"projectCount"`
	Projects         []CockpitUsageProject    `json:"projects" schema:"maxItems=200"`
	Sessions         []CockpitUsageSession    `json:"sessions" schema:"maxItems=200"`
	OtherProjects    CockpitUsageOther        `json:"otherProjects"`
	OtherSessions    CockpitUsageOther        `json:"otherSessions"`
	BackgroundReview *CockpitBackgroundReview `json:"backgroundReview" null:"coalesced"`
	// SubscriptionProjects is omitted by older engines and empty when no subscriptions have attributable usage.
	SubscriptionProjects *[]CockpitUsageProjectScope `json:"subscriptionProjects,omitempty" schema:"maxItems=128" null:"forbidden"`
	// UnboundModels lists admitted observations with no subscription attribution before the session cap.
	UnboundModels []CockpitUsageScopedModel `json:"unboundModels,omitempty" schema:"maxItems=128" null:"forbidden"`
	// Counts omitted by the independent scope and model caps, before any display filtering.
	OtherSubscriptionProjects int `json:"otherSubscriptionProjects,omitempty" schema:"minimum=0" null:"forbidden"`
	OtherUnboundModels        int `json:"otherUnboundModels,omitempty" schema:"minimum=0" null:"forbidden"`
}

type CockpitUsageBinding struct {
	// Oldest first. Today has 24 local hours, 7d has seven days and 30d has five groups of up to seven days.
	// Omitted when the time evidence cannot account for the full binding. Uses output for incomplete totals.
	Slots           []int64              `json:"slots,omitempty" schema:"maxItems=24" null:"forbidden"`
	Source          string               `json:"source"`
	SubscriptionRef *string              `json:"subscriptionRef" null:"coalesced" schema:"pattern=^[a-f0-9]{16}$,maxLength=16"`
	State           CockpitBindingState  `json:"state"`
	Reason          CockpitBindingReason `json:"reason,omitempty" null:"forbidden"`
	Sessions        int                  `json:"sessions" schema:"minimum=0"`
	Tokens          CockpitUsageTokens   `json:"tokens"`
	CostUsd         *float64             `json:"costUsd" null:"coalesced"`
	PricedTokens    int64                `json:"pricedTokens" schema:"minimum=0"`
	Approximate     bool                 `json:"approximate,omitempty" null:"forbidden"`
}

// CockpitUsageProjectScope ranks projects within one verified subscription using its full session history for this window.
type CockpitUsageProjectScope struct {
	SubscriptionRef string                      `json:"subscriptionRef" schema:"pattern=^[a-f0-9]{16}$,maxLength=16"`
	SessionCount    int                         `json:"sessionCount" schema:"minimum=0"`
	Projects        []CockpitUsageScopedProject `json:"projects" schema:"maxItems=200"`
	OtherProjects   int                         `json:"otherProjects" schema:"minimum=0"`
	// Models is omitted by older engines. It uses the subscription's sessions before the shared cap.
	Models      *[]CockpitUsageScopedModel `json:"models,omitempty" schema:"maxItems=128" null:"forbidden"`
	OtherModels int                        `json:"otherModels,omitempty" schema:"minimum=0" null:"forbidden"`
}

type CockpitUsageScopedModel struct {
	Model          string    `json:"model" schema:"minLength=1,maxLength=128"`
	ModelDisplay   *string   `json:"modelDisplay,omitempty" null:"forbidden" schema:"minLength=1,maxLength=48"`
	Tokens         int64     `json:"tokens" schema:"minimum=0"`
	Effort         *string   `json:"effort" null:"coalesced"`
	LastObservedAt time.Time `json:"lastObservedAt"`
}

type CockpitUsageScopedProject struct {
	Kind     CockpitProjectKind `json:"kind"`
	Label    *string            `json:"label" null:"coalesced"`
	Tokens   int64              `json:"tokens" schema:"minimum=0"`
	Sessions int                `json:"sessions" schema:"minimum=1"`
}

// CockpitUsageTokens: Total is the sum of the days whose parts are all known; Complete is false when some day was
// recorded before its input and cache sums were kept, which then adds nothing to Total (never its output alone).
type CockpitUsageTokens struct {
	Total      int64 `json:"total" schema:"minimum=0"`
	Input      int64 `json:"input" schema:"minimum=0"`
	Output     int64 `json:"output" schema:"minimum=0"`
	CacheRead  int64 `json:"cacheRead" schema:"minimum=0"`
	CacheWrite int64 `json:"cacheWrite" schema:"minimum=0"`
	Complete   bool  `json:"complete"`
}

// CockpitUsageProject: the sessions under one project reference, summed. Label is present only while project
// labels are on and only for a repo or workspace; a bucket kind has none.
type CockpitUsageProject struct {
	Ref              string             `json:"ref" schema:"maxLength=64"`
	Kind             CockpitProjectKind `json:"kind"`
	Label            *string            `json:"label" null:"coalesced"`
	Sessions         int                `json:"sessions"`
	Sources          []string           `json:"sources" schema:"maxItems=16"`
	SubscriptionRefs []string           `json:"subscriptionRefs" schema:"maxItems=16"`
	// FirstObservedAt: the first counted turn of the project's earliest session in the window's ledger (the 去向 hover's
	// first active, master spec §7.1).
	FirstObservedAt time.Time          `json:"firstObservedAt"`
	LastObservedAt  time.Time          `json:"lastObservedAt"`
	Running         bool               `json:"running"`
	Tokens          CockpitUsageTokens `json:"tokens"`
	Share           float64            `json:"share" schema:"minimum=0,maximum=1"`
	CostUsd         *float64           `json:"costUsd" null:"coalesced"`
	CostState       CockpitCostState   `json:"costState"`
	Model           *string            `json:"model" null:"coalesced"`
	ModelApprox     bool               `json:"modelApprox"`
	Effort          *string            `json:"effort" null:"coalesced"`
}

// CockpitUsageSession: one tool thread. Title is the title the person or the tool gave it, and present only while project
// labels are on; a first message is never one. A folded background review is CockpitBackgroundReview, never a session row.
// FirstObservedAt is the first record this device has of the session and LastObservedAt its last activity, both whatever
// the window. Model is its largest configuration in the window, LastModel the one it used last.
type CockpitUsageSession struct {
	SessionRef      string              `json:"sessionRef" schema:"pattern=^[a-f0-9]{16}$,maxLength=16"`
	Source          string              `json:"source"`
	SubscriptionRef *string             `json:"subscriptionRef" schema:"pattern=^[a-f0-9]{16}$,maxLength=16" null:"coalesced"`
	ProjectRef      *string             `json:"projectRef" schema:"maxLength=64" null:"coalesced"`
	ProjectKind     CockpitProjectKind  `json:"projectKind"`
	ProjectLabel    *string             `json:"projectLabel" null:"coalesced"`
	ProjectState    CockpitProjectState `json:"projectState"`
	Title           *string             `json:"title" null:"coalesced"`
	FirstObservedAt time.Time           `json:"firstObservedAt"`
	LastObservedAt  time.Time           `json:"lastObservedAt"`
	Running         bool                `json:"running"`
	Tokens          CockpitUsageTokens  `json:"tokens"`
	Share           float64             `json:"share" schema:"minimum=0,maximum=1"`
	CostUsd         *float64            `json:"costUsd" null:"coalesced"`
	CostState       CockpitCostState    `json:"costState"`
	Model           *string             `json:"model" null:"coalesced"`
	ModelDisplay    *string             `json:"modelDisplay,omitempty" null:"forbidden" schema:"minLength=1,maxLength=48"`
	// ModelApprox: the model is the dated fallback for a row that has none, to be shown with "≈".
	ModelApprox bool    `json:"modelApprox"`
	Effort      *string `json:"effort" null:"coalesced"`
	// The fields below are omitted by older engines (#4252).
	//
	// TitleOrigin says why there is or is no title; absent while project labels are off, when no title is read.
	TitleOrigin CockpitTitleOrigin `json:"titleOrigin,omitempty" null:"forbidden"`
	// TokenShares state the session's share of the tokens in this window, taken before the list is cut: of all tokens
	// (Tokens.Total of the window), and of its subscription's when the account is known. Never a share of quota.
	TokenShares []CockpitTokenShare `json:"tokenShares,omitempty" schema:"maxItems=2" null:"forbidden"`
	LastModel   *CockpitLastModel   `json:"lastModel,omitempty" null:"forbidden"`
	// SameMinuteNumber, from 1, tells apart sessions that would otherwise read the same: one project name (or none to
	// show) and one minute of first record. The same in every window; absent for a session alone in its minute.
	SameMinuteNumber int `json:"sameMinuteNumber,omitempty" schema:"minimum=1" null:"forbidden"`
}

// CockpitTokenShare: Percent is a whole number, present only when State is known.
type CockpitTokenShare struct {
	Base    CockpitShareBase  `json:"base"`
	State   CockpitShareState `json:"state"`
	Percent *int              `json:"percent,omitempty" schema:"minimum=1,maximum=100" null:"forbidden"`
}

// CockpitLastModel is the model a session used last. Exactly one of Model (a published ID) and ModelDisplay (the
// readable name of an unlisted one) is present. Approx marks a dated fallback, to be shown with "≈". Effort is absent when
// it was not reported. Fast is present (true) only for a request in the harness's fast mode.
type CockpitLastModel struct {
	Model        *string `json:"model,omitempty" null:"forbidden" schema:"minLength=1,maxLength=128"`
	ModelDisplay *string `json:"modelDisplay,omitempty" null:"forbidden" schema:"minLength=1,maxLength=48"`
	Approx       bool    `json:"approx,omitempty" null:"forbidden"`
	Effort       *string `json:"effort,omitempty" null:"forbidden"`
	Fast         *bool   `json:"fast,omitempty" null:"forbidden"`
}

// CockpitUsageOther: the rows past the 200 listed, summed.
type CockpitUsageOther struct {
	Count     int                `json:"count"`
	Tokens    CockpitUsageTokens `json:"tokens"`
	Share     float64            `json:"share" schema:"minimum=0,maximum=1"`
	CostUsd   *float64           `json:"costUsd" null:"coalesced"`
	CostState CockpitCostState   `json:"costState"`
}

// CockpitBackgroundReview folds the Codex background review runs (Auto Review) of a window into one row. It is a
// kind of session, never a model: its tokens count toward the window total and its model is the dated fallback,
// to be shown with "≈". Null when the window had none.
type CockpitBackgroundReview struct {
	Runs           int                `json:"runs"`
	Tokens         CockpitUsageTokens `json:"tokens"`
	Share          float64            `json:"share" schema:"minimum=0,maximum=1"`
	CostUsd        *float64           `json:"costUsd" null:"coalesced"`
	CostState      CockpitCostState   `json:"costState"`
	Model          *string            `json:"model" null:"coalesced"`
	ModelApprox    bool               `json:"modelApprox"`
	LastObservedAt time.Time          `json:"lastObservedAt"`
}
