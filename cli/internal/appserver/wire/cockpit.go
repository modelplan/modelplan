// SPDX-License-Identifier: MIT
package wire

import (
	"sort"
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

// CockpitQueryParams carries the App's committed display threshold.
// Omission uses the documented default. Explicit null is not a threshold.
type CockpitQueryParams struct {
	RedBelow int `json:"redBelow,omitempty" schema:"minimum=10,maximum=40" null:"forbidden"`
	// HiddenSubscriptions (cockpitVisibleScopeV1) are the subscriptions the App does not show: the comparison's "all"
	// scope leaves them out, and the reply echoes the ones applied.
	HiddenSubscriptions []string `json:"hiddenSubscriptions,omitempty" schema:"maxItems=128,uniqueItems=true" null:"forbidden"`
}

// CockpitData contains display DTOs only. Consent context belongs in Envelope.
// Go groups verified bindings so the page never interprets accounts as plans.
type CockpitData struct {
	// SummaryMessage accompanies projection.rowsSummary.text for displayMessagesV1 clients.
	SummaryMessage *DisplayMessage `json:"summaryMessage,omitempty" null:"forbidden"`
	// CalculatedOn is this device's local calendar day ("2026-12-15") that "today" and every range of details and
	// history were counted against. A client that shows a kept reply on another day, or a reply without it (an older
	// engine), does not know these numbers as today's.
	CalculatedOn  string                `json:"calculatedOn,omitempty" schema:"pattern=^[0-9]{4}-[0-9]{2}-[0-9]{2}$,maxLength=10" null:"forbidden"`
	Details       *CockpitDetails       `json:"details,omitempty" null:"coalesced"`
	History       *CockpitHistory       `json:"history,omitempty" null:"coalesced"`
	Projection    RowsProjection        `json:"projection"`
	Subscriptions []CockpitSubscription `json:"subscriptions"`
}

// DisplayMessage is a domain key with named semantic arguments. Text is supplied only by
// the existing display-name and next-step projections.
type DisplayMessage struct {
	Key  rows.SummaryMessageKey `json:"key"`
	Args DisplayMessageArgs     `json:"args"`
}

type DisplayMessageArgs struct {
	Tools  *rows.Text `json:"tools,omitempty" null:"forbidden"`
	Action *rows.Text `json:"action,omitempty" null:"forbidden"`
}

type CockpitSubscription struct {
	SubscriptionRef string           `json:"subscriptionRef" schema:"pattern=^[a-f0-9]{16}$,maxLength=16"`
	Accounts        []CockpitAccount `json:"accounts"`
}
type CockpitAccount struct {
	Tool    string       `json:"tool"`
	Account rows.Account `json:"account"`
}

// CockpitDetails is present only for a client that negotiated cockpitDetailsV1.
// Performance and sessions describe observations on this device only.
const CockpitPeakCalendarLimit = 256

type CockpitDetails struct {
	PublicationState PublicationCacheState        `json:"publicationState,omitempty" null:"forbidden"`
	Publication      *CockpitPublication          `json:"publication,omitempty" null:"forbidden"`
	Version          int                          `json:"version" schema:"minimum=1,maximum=1"`
	Sources          []string                     `json:"sources" schema:"maxItems=4,uniqueItems=true"`
	Subscriptions    []CockpitSubscriptionDetails `json:"subscriptions" schema:"maxItems=128"`
	Sessions         []CockpitSession             `json:"sessions" schema:"maxItems=64"`
	SessionCoverage  string                       `json:"sessionCoverage"`
	ResetEvents      []rows.ResetEvent            `json:"resetEvents" schema:"maxItems=64"`
	Alerts           []CockpitAlert               `json:"alerts" schema:"maxItems=128"`
	// PublishedModels is present only for a client that negotiated cockpitModelsV1: public
	// data of every published model, in publication order, with no personal selection.
	PublishedModels []CockpitPublicationModel `json:"publishedModels,omitempty" schema:"maxItems=256" null:"forbidden"`
	// PlanModels is the published client data.planModels (D86), present with PublishedModels: which published
	// models each published plan lets its subscriber use. A plan without an entry is unknown, not empty.
	PlanModels []CockpitPlanModels `json:"planModels,omitempty" schema:"maxItems=128" null:"forbidden"`
	// Forecasts is present only for a client that negotiated cockpitForecastV1.
	Forecasts []CockpitForecast `json:"forecasts,omitempty" schema:"maxItems=128" null:"forbidden"`
	// RecentSessions is present only for a client that negotiated cockpitSessionsV1: the sessions this
	// device last observed within the past seven days, newest first. LastObservedAt is a last sighting,
	// never an end time. A title, total tokens and ≈cost appear when known (D470).
	RecentSessions []CockpitRecentSession `json:"recentSessions,omitempty" schema:"maxItems=200" null:"forbidden"`
	// The extended calendar requires cockpitPeakCalendarV1. Older clients get
	// at most 32 windows. The pointer preserves an explicitly empty feed.
	Peaks *[]CockpitPeak `json:"peaks,omitempty" schema:"maxItems=256" null:"forbidden"`
	// EffortComparisons (arch K2) is present with PublishedModels when this device has local history: each range's
	// personal model list with its current effort, and what every published effort of that model buys against it.
	// Personal, so separate from the public publication fields above. Absent: the client shows no comparison.
	EffortComparisons *CockpitEffortComparisons `json:"effortComparisons,omitempty" null:"forbidden"`
}

// CockpitEffortComparisons is the knob's comparison, computed once in Go (arch K2). Each range lists the "all" scope
// first, then each verified subscription with local usage. A scope's models are ranked by total tokens over the range
// (deduplicated per thread before ranking). A model's current effort is that of its newest exactly dated request in the
// scope, whatever its age, when the publication lists that effort for the model; otherwise null. Day totals only rank,
// and the ★ recommendation and approximate (dated fallback) models are never a current effort. Ladders hold the values
// per model and current effort. FallbackLadders can be used in a scope without a known current effort.
type CockpitEffortComparisons struct {
	PublicationID string                   `json:"publicationId" schema:"minLength=1,maxLength=128"`
	Today         []CockpitComparisonScope `json:"today" schema:"maxItems=129"`
	Recent7d      []CockpitComparisonScope `json:"recent7d" schema:"maxItems=129"`
	Recent30d     []CockpitComparisonScope `json:"recent30d" schema:"maxItems=129"`
	Ladders       []CockpitEffortLadder    `json:"ladders" schema:"maxItems=1024"`
	// FallbackLadders has one scope-independent ladder per listed model with published efforts. Current is
	// empty and Baseline, when present, is the publication's recommendation.
	FallbackLadders []CockpitEffortLadder `json:"fallbackLadders,omitempty" schema:"maxItems=256" null:"forbidden"`
	// Truncated: subscription scopes were left out to keep the field within its budget ("all" never is), or a scope's
	// live models were cut to the per-scope cap. A missing scope has no comparison; the client shows none for it.
	Truncated bool `json:"truncated"`
	// HiddenSubscriptions: the requested hidden subscriptions that are verified, so "all" leaves them out. Absent: "all"
	// holds every verified subscription. A client uses "all" only when this is exactly the set it hides.
	HiddenSubscriptions []string `json:"hiddenSubscriptions,omitempty" schema:"maxItems=128,uniqueItems=true" null:"forbidden"`
}

// CockpitComparisonScope is one range's model list for "all" or one verified subscription. "all" holds the verified
// subscriptions (except HiddenSubscriptions) and the sessions bound to none; a session bound to an unverified
// subscription is in no scope.
type CockpitComparisonScope struct {
	Scope       string                   `json:"scope" schema:"pattern=^(all|[a-f0-9]{16})$,maxLength=16"`
	Models      []CockpitComparisonModel `json:"models" schema:"maxItems=32"`
	OtherModels int                      `json:"otherModels" schema:"minimum=0"`
	// LiveModels: models with a live record in the range and no recorded usage there yet (the first minutes after a
	// grant), the newest first. They follow Models for the knob, have no tokens and are no part of the ranking.
	LiveModels []CockpitComparisonModel `json:"liveModels,omitempty" schema:"maxItems=32" null:"forbidden"`
}

// CockpitComparisonModel is a published model ID, or "unknown" with ModelDisplay for a model the publication does
// not list. Current is null when no reliable current effort is known: the model is still listed and may use a fallback ladder.
type CockpitComparisonModel struct {
	Model        string                `json:"model" schema:"minLength=1,maxLength=128"`
	ModelDisplay *string               `json:"modelDisplay,omitempty" null:"forbidden" schema:"minLength=1,maxLength=48"`
	Tokens       int64                 `json:"tokens" schema:"minimum=0"`
	Current      *CockpitCurrentEffort `json:"current" null:"coalesced"`
}

// CockpitCurrentEffort is the baseline's evidence: the effort, its basis ("live": a live session record; "history": the
// newest recorded request, when that is newer), which tool, and when (legacy history can be rounded to the minute).
type CockpitCurrentEffort struct {
	Effort     string    `json:"effort" schema:"minLength=1,maxLength=64"`
	Basis      string    `json:"basis"` // live | history
	Source     string    `json:"source" schema:"maxLength=32"`
	ObservedAt time.Time `json:"observedAt"`
}

// CockpitEffortLadder: Efforts is the model's published effort order (the knob's stops); Targets has one comparison
// per effort in that order, each against Current. With no known current effort Current is empty and each is against
// Baseline, which a client must not show as current. With neither, Targets is empty.
type CockpitEffortLadder struct {
	Model    string                    `json:"model" schema:"minLength=1,maxLength=128"`
	Current  string                    `json:"current" schema:"maxLength=64"`
	Baseline *CockpitLadderBaseline    `json:"baseline,omitempty" null:"forbidden"`
	Efforts  []string                  `json:"efforts" schema:"maxItems=32"`
	Targets  []CockpitEffortComparison `json:"targets" schema:"maxItems=32"`
}

// CockpitLadderBaseline is the effort Go chose to compare against in place of a current one, and why.
type CockpitLadderBaseline struct {
	Effort string `json:"effort" schema:"minLength=1,maxLength=64"`
	Basis  string `json:"basis"` // recommended | fallback (a model with no recommendation: the effort its page shows)
}

// CockpitEffortComparison is digest.EffortComparison (arch K1) for one target effort. A value that cannot be stated
// honestly is null, never zero: a missing bridge nulls the ability values, a zero denominator its ratio. The bar and
// the number share AbilityBaseline/AbilityTarget, so they cannot disagree in direction.
type CockpitEffortComparison struct {
	Effort          string   `json:"effort" schema:"minLength=1,maxLength=64"`
	AbilityBaseline *float64 `json:"abilityBaseline" null:"coalesced"`
	AbilityTarget   *float64 `json:"abilityTarget" null:"coalesced"`
	AbilityDelta    *float64 `json:"abilityDelta" null:"coalesced"`
	AbilityRelative *float64 `json:"abilityRelative" null:"coalesced"`
	AbilityRatio    *float64 `json:"abilityRatio,omitempty" null:"forbidden"`
	AbilityPercent  *int     `json:"abilityPercent" null:"coalesced"`
	CostCurrent     *float64 `json:"costCurrent" null:"coalesced"`
	CostTarget      *float64 `json:"costTarget" null:"coalesced"`
	CostRatio       *float64 `json:"costRatio" null:"coalesced"`
	TimeCurrent     *float64 `json:"timeCurrent" null:"coalesced"`
	TimeTarget      *float64 `json:"timeTarget" null:"coalesced"`
	SpeedRatio      *float64 `json:"speedRatio" null:"coalesced"`
}

// CockpitPeak is one declared plan's peak-rate window from the publication's multiplier windows.
type CockpitPeak struct {
	RowID    string     `json:"rowId" schema:"minLength=1,maxLength=128"`
	StartsAt time.Time  `json:"startsAt"`
	EndsAt   *time.Time `json:"endsAt" null:"coalesced"`
	Status   string     `json:"status"` // confirmed | tentative
}

// CockpitRecentSession is one recorded session. Model is a published model ID or "unknown";
// SubscriptionRef is set only under a binding the cockpit already verified.
type CockpitRecentSession struct {
	SessionRef      string  `json:"sessionRef" schema:"pattern=^[a-f0-9]{16}$,maxLength=16"`
	Source          string  `json:"source"`
	SubscriptionRef *string `json:"subscriptionRef" schema:"pattern=^[a-f0-9]{16}$,maxLength=16" null:"coalesced"`
	Model           string  `json:"model"`
	Effort          *string `json:"effort" null:"coalesced"`
	ProjectLabel    *string `json:"projectLabel" null:"coalesced"`
	// ProjectState tells "no project" apart from a name that is hidden or not stored (glm-909-1). The CLI always
	// sends it; a reader treats an absent state as before (a null label reads as no project).
	ProjectState   CockpitProjectState `json:"projectState,omitempty" null:"forbidden"`
	LastObservedAt time.Time           `json:"lastObservedAt"`
	// ProjectKind is where the session's work lives (D470); absent for a session recorded before kinds were kept.
	ProjectKind CockpitProjectKind `json:"projectKind,omitempty" null:"forbidden"`
	// Title is the tool's own generated or user-set title (a Codex thread with no name: its first message, one bounded line), only while project labels are on.
	Title *string `json:"title,omitempty" null:"forbidden" schema:"minLength=1,maxLength=96"`
	// TotalTokens is the session's total tokens over its recorded days (input, output, cache; D470), and CostUsd its
	// ≈cost. Both are absent while unknown, never zero. ModelApprox marks a dated fallback model.
	TotalTokens  *int64   `json:"totalTokens,omitempty" null:"forbidden" schema:"minimum=0"`
	CostUsd      *float64 `json:"costUsd,omitempty" null:"forbidden"`
	ModelApprox  bool     `json:"modelApprox,omitempty" null:"forbidden"`
	ModelDisplay *string  `json:"modelDisplay,omitempty" null:"forbidden" schema:"minLength=1,maxLength=48"`
}

// CockpitForecast is the engine's outlook for one current window. RunsOutAt is
// present only when the window is forecast to run out before its reset.
type CockpitForecast struct {
	Source          string        `json:"source"`
	SubscriptionRef string        `json:"subscriptionRef" schema:"pattern=^[a-f0-9]{16}$,maxLength=16"`
	WindowID        string        `json:"windowId"`
	RunsOutAt       *time.Time    `json:"runsOutAt" null:"coalesced"`
	Pace            ForecastPace  `json:"pace"`
	Basis           ForecastBasis `json:"basis"`
	ObservedAt      time.Time     `json:"observedAt"`
}

// ProjectForecasts reports only windows the alert rule could also see: a current reading of a
// verified subscription the caller admits, still inside its validity.
func ProjectForecasts(projection rows.Projection, admit func(string) bool, now time.Time) []CockpitForecast {
	out := []CockpitForecast{}
	for _, row := range projection.Rows {
		for _, account := range row.Accounts {
			if account.SubscriptionRef == nil || !admit(*account.SubscriptionRef) || account.ValueState != rows.ValueStateCurrent {
				continue
			}
			for _, window := range account.Windows {
				f := window.Forecast
				if f == nil || !window.Current || window.ValidUntil == nil || !now.Before(*window.ValidUntil) || window.ObservedAt == nil {
					continue
				}
				out = append(out, CockpitForecast{Source: row.ID, SubscriptionRef: *account.SubscriptionRef, WindowID: window.ID, RunsOutAt: f.RunsOutAt, Pace: ForecastPace(f.Pace), Basis: ForecastBasis(f.Basis), ObservedAt: *window.ObservedAt})
			}
		}
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.Source != b.Source {
			return a.Source < b.Source
		}
		if a.SubscriptionRef != b.SubscriptionRef {
			return a.SubscriptionRef < b.SubscriptionRef
		}
		return a.WindowID < b.WindowID
	})
	if len(out) > 128 {
		out = out[:128]
	}
	return out
}

// CockpitPublication contains only facts from a verified public publication.
type CockpitPublication struct {
	ContractVersion int                       `json:"contractVersion" schema:"minimum=1,maximum=1"`
	PublicationID   string                    `json:"publicationId" schema:"minLength=1,maxLength=128"`
	PublishedAt     time.Time                 `json:"publishedAt"`
	Source          string                    `json:"source" schema:"minLength=1,maxLength=32"`
	Models          []CockpitPublicationModel `json:"models" schema:"maxItems=3"`
	// SpeedTiers is the published client data.speedTiers, unchanged in shape; absent when none are published.
	SpeedTiers []CockpitSpeedTier `json:"speedTiers,omitempty" schema:"maxItems=32" null:"forbidden"`
	Truncated  bool               `json:"truncated"`
}
type CockpitSpeedTier struct {
	ID          string                  `json:"id" schema:"maxLength=128"`
	Harness     string                  `json:"harness" schema:"maxLength=64"`
	Tier        string                  `json:"tier" schema:"maxLength=64"`
	Label       string                  `json:"label" schema:"maxLength=128"`
	Toggle      string                  `json:"toggle" schema:"maxLength=128"`
	Eligibility CockpitSpeedEligibility `json:"eligibility"`
	Models      []CockpitSpeedTierModel `json:"models" schema:"maxItems=256"`
	Billing     []CockpitSpeedBilling   `json:"billing" schema:"maxItems=8"`
	Caveats     []string                `json:"caveats" schema:"maxItems=16"`
	Sources     []string                `json:"sources" schema:"maxItems=16"`
}
type CockpitSpeedEligibility struct {
	Plans []string `json:"plans" schema:"maxItems=32"`
	Note  string   `json:"note" schema:"maxLength=500"`
}
type CockpitSpeedTierModel struct {
	VendorModelID string            `json:"vendorModelId" schema:"maxLength=128"`
	ModelID       *string           `json:"modelId" null:"coalesced" schema:"maxLength=128"`
	Speed         CockpitSpeedRatio `json:"speed"`
}
type CockpitSpeedRatio struct {
	Ratio     *float64 `json:"ratio" null:"coalesced"`
	Qualifier string   `json:"qualifier" schema:"maxLength=32"`
}
type CockpitSpeedBilling struct {
	Account string  `json:"account" schema:"maxLength=32"`
	BillsTo string  `json:"billsTo" schema:"maxLength=32"`
	Basis   string  `json:"basis" schema:"maxLength=32"`
	Ratio   float64 `json:"ratio"`
}
type CockpitPublicationModel struct {
	ID          string                     `json:"id" schema:"minLength=1,maxLength=128"`
	Name        string                     `json:"name" schema:"minLength=1,maxLength=200"`
	DeveloperID string                     `json:"developerId" schema:"minLength=1,maxLength=128"`
	Recommended string                     `json:"recommended" schema:"maxLength=64"`
	Efforts     []CockpitPublicationEffort `json:"efforts" schema:"maxItems=32"`
	// The published line of the model, for naming a newer one of the same line. Each is absent when the publication
	// has no value.
	LineageID       *string `json:"lineageId,omitempty" null:"forbidden" schema:"minLength=1,maxLength=128"`
	LineageStatus   *string `json:"lineageStatus,omitempty" null:"forbidden" schema:"maxLength=16"`
	DefaultSelected *bool   `json:"defaultSelected,omitempty" null:"forbidden"`
	// EarlierScore is the published client data.earlierScores record of this model; absent when there is none.
	EarlierScore *CockpitEarlierScore `json:"earlierScore,omitempty" null:"forbidden"`
}

// CockpitEarlierScore is a model's last published score on a former benchmark version. It is not a current score.
type CockpitEarlierScore struct {
	Version string  `json:"version" schema:"minLength=1,maxLength=64"`
	AsOf    string  `json:"asOf" schema:"minLength=10,maxLength=10"`
	Ability float64 `json:"ability"`
	Effort  *string `json:"effort" null:"coalesced" schema:"maxLength=64"`
}
type CockpitPlanModels struct {
	PlanID     string   `json:"planId" schema:"minLength=1,maxLength=128"`
	Generation string   `json:"generation,omitempty" null:"forbidden" schema:"maxLength=128"`
	Basis      string   `json:"basis" schema:"maxLength=16"`
	ModelIDs   []string `json:"modelIds" schema:"minItems=1,maxItems=256"`
}
type CockpitPublicationEffort struct {
	Effort      string   `json:"effort" schema:"minLength=1,maxLength=64"`
	Label       string   `json:"label" schema:"maxLength=64"`
	Star        bool     `json:"star"`
	Multiplier  *float64 `json:"multiplier,omitempty" null:"forbidden"`
	Ability     *float64 `json:"ability" null:"coalesced"`
	Cost        *float64 `json:"cost" null:"coalesced"`
	Time        *float64 `json:"time" null:"coalesced"`
	Provisional bool     `json:"provisional,omitempty" null:"forbidden"`
	// AAScore (D292, client-v1.5): the published AA Intelligence Index score, a reference beside Ability ("AA official"
	// in a detail or tooltip). The effort page's ability share always reads Ability. Absent when unscored.
	AAScore *float64 `json:"aaScore,omitempty" null:"forbidden"`
}

// CockpitMainModel describes the token-ranked winner among this subscription's sessions last seen
// within seven days. Counts describe the admitted recorded window, not all account activity.
type CockpitMainModel struct {
	Model              string  `json:"model"`
	Name               string  `json:"name"`
	Effort             *string `json:"effort" null:"coalesced"`
	Recommended        bool    `json:"recommended"`
	SessionCount       int     `json:"sessionCount" schema:"minimum=1"`
	TotalTokens        int64   `json:"totalTokens" schema:"minimum=1"`
	WindowSessionCount int     `json:"windowSessionCount" schema:"minimum=1"`
	TokenSessionCount  int     `json:"tokenSessionCount" schema:"minimum=1"`
	Basis              string  `json:"basis"`
	Coverage           string  `json:"coverage"`
	// ValidUntil is the last instant the winner still ranks first as sessions age out of the window.
	ValidUntil time.Time `json:"validUntil"`
}

type CockpitSubscriptionDetails struct {
	// MainModel is available with cockpitSessionsV1 when a published, observed model has known positive tokens.
	MainModel            *CockpitMainModel   `json:"mainModel,omitempty" null:"forbidden"`
	ResetCountsTruncated bool                `json:"resetCountsTruncated,omitempty" null:"forbidden"`
	ResetCards           *rows.ResetCards    `json:"resetCards,omitempty" null:"forbidden"`
	SubscriptionRef      string              `json:"subscriptionRef" schema:"pattern=^[a-f0-9]{16}$,maxLength=16"`
	ResetCounts          []CockpitResetCount `json:"resetCounts" schema:"maxItems=64"`
	Credits              *CockpitCredits     `json:"credits" null:"coalesced"`
	Today                []CockpitToday      `json:"today" schema:"maxItems=4"`
	// ReportedModels (D98) are the published model ids the tool itself lists for this subscription's signed-in
	// account (Codex model/list), mapped through the published harnessIds. Ids only. Absent when the tool did not
	// report; the client then uses PlanModels, then the developer match. Present with PublishedModels.
	ReportedModels []string `json:"reportedModels,omitempty" schema:"maxItems=256" null:"forbidden"`
}
type CockpitResetCount struct {
	Kind      string     `json:"kind"`
	Count     *int       `json:"count" null:"coalesced"`
	ExpiresAt *time.Time `json:"expiresAt" null:"coalesced"`
}
type CockpitCredits struct {
	Balance    *float64  `json:"balance" null:"coalesced"`
	ObservedAt time.Time `json:"observedAt"`
}
type CockpitToday struct {
	ObservedTotalTokens  *int64   `json:"observedTotalTokens,omitempty" null:"forbidden" schema:"minimum=0"`
	Source               string   `json:"source"`
	ObservedOutputTokens int64    `json:"observedOutputTokens"`
	GenerationTps        *float64 `json:"generationTps" null:"coalesced"`
	BindingBasis         string   `json:"bindingBasis"`
}
type CockpitSession struct {
	SessionRef      string  `json:"sessionRef" schema:"pattern=^[a-f0-9]{16}$,maxLength=16"`
	Source          string  `json:"source"`
	SubscriptionRef *string `json:"subscriptionRef" schema:"pattern=^[a-f0-9]{16}$,maxLength=16" null:"coalesced"`
	Model           string  `json:"model"`
	Effort          *string `json:"effort" null:"coalesced"`
	ProjectLabel    *string `json:"projectLabel" null:"coalesced"`
	// ProjectState tells "no project" apart from a name that is hidden or not stored (glm-909-1). The CLI always
	// sends it; a reader treats an absent state as before (a null label reads as no project).
	ProjectState   CockpitProjectState `json:"projectState,omitempty" null:"forbidden"`
	LastObservedAt time.Time           `json:"lastObservedAt"`
	State          string              `json:"state"`
	Rate           *float64            `json:"rate" null:"coalesced"`
	// LiveSpeed (liveSpeedV1, #4254) is Rate with its usual value, state and words.
	LiveSpeed *rows.LiveSpeed `json:"liveSpeed,omitempty" null:"forbidden"`
	// Fast is present (true) only for a session whose recorded speed mode is the harness's fast
	// mode. Absent means the mode was not reported or was standard; the ledger cannot tell those apart.
	Fast *bool `json:"fast,omitempty" null:"forbidden"`
	// StartedAt is the start of the session's first recorded turn; the strip's elapsed time counts from it
	// (CKP-STRIP-16, owner D277). Absent when the producer has no start for the session.
	StartedAt *time.Time `json:"startedAt,omitempty" null:"forbidden"`
	// Title is the tool's own generated or user-set title, only while project labels are on (D470).
	Title *string `json:"title,omitempty" null:"forbidden" schema:"minLength=1,maxLength=96"`
	// ProjectKind is where the session's work lives (D470); absent for a session recorded before kinds were kept.
	ProjectKind CockpitProjectKind `json:"projectKind,omitempty" null:"forbidden"`
	// ObservedTotalTokens is the session's total tokens over its recorded days: input, cache reads, cache writes and
	// output, each counted once (CKP-STRIP-16, TOK-50). Absent while the session has no recorded turn or any part
	// of a day is unknown; output alone is never sent in its place.
	ObservedTotalTokens *int64 `json:"observedTotalTokens,omitempty" null:"forbidden" schema:"minimum=0"`
	// ModelDisplay is the readable name of a model the publication does not list (G3-134), set only while Model is
	// "unknown" and the raw ID was readable; the strip shows it with a dim "not listed" badge.
	ModelDisplay *string `json:"modelDisplay,omitempty" null:"forbidden" schema:"minLength=1,maxLength=48"`
}
type CockpitAlert struct {
	Source           string  `json:"source"`
	SubscriptionRef  string  `json:"subscriptionRef" schema:"pattern=^[a-f0-9]{16}$,maxLength=16"`
	WindowID         string  `json:"windowId"`
	Severity         string  `json:"severity"`
	RemainingPercent float64 `json:"remainingPercent"`
}
