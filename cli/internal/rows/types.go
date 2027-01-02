// SPDX-License-Identifier: MIT
package rows

import "time"

const Version = 1

type Text struct {
	EN string `json:"en"`
	ZH string `json:"zh"`
}

// Name marks user-declared text at the name itself; compiled titles omit the flag.
type Name struct {
	EN           string `json:"en"`
	ZH           string `json:"zh"`
	UserAuthored bool   `json:"userAuthored,omitempty" null:"coalesced"`
}

type Reason struct {
	Code Code `json:"code"`
	// Class (causeFactsV1, #3313) is what the cause asks of the user; the client keeps no list of its own.
	Class Class `json:"class,omitempty" null:"forbidden"`
	Text  Text  `json:"text"`
	// LastCause (lastCauseV1, #3001) is how the last read of a paused never_read row ended: the client
	// keeps that cause's own words and button. Absent on every other row.
	LastCause Code `json:"lastCause,omitempty" null:"forbidden"`
}

type NextStep struct {
	Action         Action          `json:"action"`
	Text           Text            `json:"text"`
	AvailableAt    *time.Time      `json:"availableAt,omitempty" null:"coalesced"`
	DisabledReason *DisabledReason `json:"disabledReason,omitempty" null:"coalesced"`
	// Hint is the tool's own sign-in or install command (D232), for a copy control.
	Hint *Hint `json:"hint,omitempty" null:"forbidden"`
}

// Hint carries compiled per-tool commands only, never provider text. The app shows the
// command in monospace with a Copy control; ModelPlan never runs it.
type Hint struct {
	SignInCommand  string `json:"signInCommand,omitempty" null:"forbidden" schema:"maxLength=64"`
	InstallCommand string `json:"installCommand,omitempty" null:"forbidden" schema:"maxLength=128"`
	InstallURL     string `json:"installUrl,omitempty" null:"forbidden" schema:"pattern=^https://,maxLength=128"`
	Text           Text   `json:"text"`
}

type Row struct {
	RefreshNotBefore **time.Time  `json:"refreshNotBefore,omitempty" null:"coalesced"`
	ID               string       `json:"id"`
	Kind             Kind         `json:"kind"`
	Order            int          `json:"order"`
	Name             Name         `json:"name"`
	VendorKey        *string      `json:"vendorKey" null:"coalesced"`
	Surfaces         []Surface    `json:"surfaces"`
	Consent          Consent      `json:"consent"`
	State            State        `json:"state"`
	Reason           Reason       `json:"reason"`
	NextStep         *NextStep    `json:"nextStep" null:"coalesced"`
	Accounts         []Account    `json:"accounts"`
	ExpiresAt        *time.Time   `json:"expiresAt" null:"coalesced"`
	StateAfterExpiry *ExpiryState `json:"stateAfterExpiry" null:"coalesced"`
	// QuotaDisplay (Q2, quotaDisplayV1) is the tool verdict for a row without accounts or one waiting for consent.
	QuotaDisplay []QuotaDisplay `json:"quotaDisplay,omitempty" null:"forbidden" schema:"maxItems=24"`
	// LocalUsage (localUsageV1, #2991) is what is known of the tool's local usage records, the same code the cockpit's
	// provider history carries: not_offered, consent_required, empty, not_counted or the reader's own failure code.
	LocalUsage string `json:"localUsage,omitempty" null:"forbidden" schema:"maxLength=32"`
}

// ExpiryState is a conservative, non-fresh latch, never another full row.
type ExpiryState struct {
	State    State     `json:"state"`
	Reason   Reason    `json:"reason"`
	NextStep *NextStep `json:"nextStep" null:"coalesced"`
}

type ResetCardState string

const (
	ResetCardUnknown  ResetCardState = "unknown"
	ResetCardPartial  ResetCardState = "partial"
	ResetCardComplete ResetCardState = "complete"
)

type ResetCardSourceKind string

const (
	ResetCardCodexAccount  ResetCardSourceKind = "codex-account"
	ResetCardCodexBar      ResetCardSourceKind = "codexbar"
	ResetCardClaudeAccount ResetCardSourceKind = "claude-account"
	// ResetCardZCodeAccount: ZCode's Coding Plan reset opportunities (zcode_reset.go).
	ResetCardZCodeAccount ResetCardSourceKind = "zcode-account"
)

// ResetCards is a consent-fenced observation; count is nil when unknown.
type ResetCards struct {
	State             ResetCardState    `json:"state"`
	Count             *int              `json:"count" schema:"minimum=0,maximum=10000" null:"coalesced"`
	EarliestExpiresAt *time.Time        `json:"earliestExpiresAt,omitempty" null:"forbidden"`
	Items             []ResetCardItem   `json:"items,omitempty" schema:"maxItems=64" null:"forbidden"`
	Truncated         bool              `json:"truncated"`
	Sources           []ResetCardSource `json:"sources" schema:"maxItems=16"`
}
type ResetCardItem struct {
	ID        string     `json:"id" schema:"pattern=^[a-f0-9]{64}$,maxLength=64"`
	ExpiresAt *time.Time `json:"expiresAt" null:"coalesced"`
}
type ResetCardSource struct {
	Source     ResetCardSourceKind `json:"source"`
	ObservedAt time.Time           `json:"observedAt"`
}

type Account struct {
	// Kind is "api" for a pay-as-you-go API account (D544); absent for a subscription.
	Kind  AccountKind   `json:"kind,omitempty" null:"forbidden"`
	Today *AccountToday `json:"today,omitempty" null:"forbidden"`
	// LiveSpeed (liveSpeedV1, #4254): the measured output speed over all answers of the last minute.
	LiveSpeed        *LiveSpeed        `json:"liveSpeed,omitempty" null:"forbidden"`
	Activity         []AccountActivity `json:"activity,omitempty" null:"coalesced"`
	ResetCards       *ResetCards       `json:"resetCards,omitempty" null:"forbidden"`
	RefreshNotBefore **time.Time       `json:"refreshNotBefore,omitempty" null:"coalesced"`
	Route            Route             `json:"route"`
	SourceDetail     SourceDetail      `json:"sourceDetail,omitempty" null:"forbidden"`
	SubscriptionRef  *string           `json:"subscriptionRef" null:"coalesced"`
	AccountLocator   *string           `json:"accountLocator" null:"coalesced"`
	Plan             Plan              `json:"plan"`
	Beta             bool              `json:"beta"`
	Credits          *Credits          `json:"credits" null:"coalesced"`
	ValueState       ValueState        `json:"valueState"`
	ObservedAt       *time.Time        `json:"observedAt" null:"coalesced"`
	FreshUntil       *time.Time        `json:"freshUntil" null:"coalesced"`
	LastFailure      *Failure          `json:"lastFailure" null:"coalesced"`
	Windows          []Window          `json:"windows"`
	// NextChangeAt (Q1, windowDeadlinesV1): the earliest instant after the snapshot at which a value of
	// this account changes meaning from the clock alone (a window's stale hint, validity or display
	// deadline, the wallet's display deadline, the fresh account going stale, an activity lamp going
	// out). A client asks for a new snapshot then. Absent when nothing is scheduled.
	NextChangeAt *time.Time `json:"nextChangeAt,omitempty" null:"forbidden"`
	// QuotaDisplay (Q2, quotaDisplayV1) is the one verdict every surface draws, as a timeline: the first entry holds at
	// the snapshot, each later one from its From on (quota_display.go).
	QuotaDisplay []QuotaDisplay `json:"quotaDisplay,omitempty" null:"forbidden" schema:"maxItems=24"`
	// QuotaConclusionPreview (quotaConclusionV1) is the conclusion at later preview moments, projected from this reading:
	// each entry holds from From on, and before the first the conclusion of the first timeline entry holds. It does not
	// follow the clock as the timeline does (quota_conclusion.go).
	QuotaConclusionPreview []QuotaConclusionAt `json:"quotaConclusionPreview,omitempty" null:"forbidden" schema:"maxItems=16"`

	WidgetRefill *WidgetRefill `json:"widgetRefill,omitempty" null:"forbidden"`

	expiredQuotaReading bool `json:"-"` // The builder discarded a quota value at its display deadline.
	keepsPlace          bool `json:"-"` // The placeholder of a subscription that was read before and needs the user (D943).
}

// WidgetRefill identifies a confirmed new reading for one quota window. Consumers
// use the same observation timestamp at most once, on an already displayed window.
type WidgetRefill struct {
	WindowID string    `json:"windowId" schema:"maxLength=160"`
	At       time.Time `json:"at"`
	// FromEmpty: the window that reset is the one shown before; the display has moved to WindowID, so the fill starts
	// from an empty bar, whatever the bar last drew.
	FromEmpty bool `json:"fromEmpty,omitempty" null:"forbidden"`
}

// AccountToday contains only observed values; omission means unknown.
type AccountToday struct {
	ObservedTotalTokens  *int64            `json:"observedTotalTokens,omitempty" null:"forbidden" schema:"minimum=0"`
	ObservedOutputTokens *int64            `json:"observedOutputTokens,omitempty" null:"forbidden" schema:"minimum=1"`
	GenerationTps        *float64          `json:"generationTps,omitempty" null:"forbidden" schema:"minimum=0"`
	RunningSessions      *int              `json:"runningSessions,omitempty" null:"forbidden" schema:"minimum=1"`
	BindingBasis         TodayBindingBasis `json:"bindingBasis"`
}

// AccountActivity contains no path, transcript, raw session ID or credential.
// SubscriptionRef must match its parent account; SessionRef is an opaque local ref.
type AccountActivity struct {
	SessionRef      string        `json:"sessionRef"`
	SubscriptionRef string        `json:"subscriptionRef"`
	BindingVerified bool          `json:"bindingVerified"`
	Phase           ActivityPhase `json:"phase"`
	RecordAt        time.Time     `json:"recordAt"`
	ExpiresAt       time.Time     `json:"expiresAt"`
	SubagentAt      *time.Time    `json:"subagentAt,omitempty" null:"forbidden"`
}

type Plan struct {
	ID string `json:"id"`
	// Unknown harness plans are exactly {"id":"unknown"}.
	Name *Name `json:"name,omitempty" null:"coalesced"`
}

type Credits struct {
	Balance *float64 `json:"balance" null:"coalesced"`
	Unit    string   `json:"unit"`
	// Currency is the ISO 4217 code of a money balance, when the reader reports one.
	Currency string `json:"currency,omitempty" null:"forbidden" schema:"pattern=^[A-Z]{3}$"`
	// Baseline (D544, Pulse BalanceBasis.sinceTopUp): the highest balance this Mac has watched since the
	// balance last rose, in the same currency; the ring's default denominator ("observed baseline").
	// BaselineSince is when that peak was seen. Both absent when unknown or not positive; API accounts only.
	Baseline      *float64   `json:"baseline,omitempty" null:"forbidden" schema:"minimum=0"`
	BaselineSince *time.Time `json:"baselineSince,omitempty" null:"forbidden"`
	// ObservedAt/DisplayUntil (Q1, windowDeadlinesV1): when this balance was read, and the instant after
	// which it is no longer shown (its own retention ceiling, independent of every window). Absent when unknown.
	ObservedAt   *time.Time `json:"observedAt,omitempty" null:"forbidden"`
	DisplayUntil *time.Time `json:"displayUntil,omitempty" null:"forbidden"`
}

// Failure is how the last read of one account ended. Class, Action, Text and NextStep (causeFactsV1, #3313) describe its
// cause for this tool, the same as on a row without a reading.
type Failure struct {
	Code     Code      `json:"code"`
	At       time.Time `json:"at"`
	Class    Class     `json:"class,omitempty" null:"forbidden"`
	Text     *Text     `json:"text,omitempty" null:"forbidden"`
	Action   Action    `json:"action,omitempty" null:"forbidden"`
	NextStep *Text     `json:"nextStep,omitempty" null:"forbidden"`
}

type ModelScope struct {
	Models []string `json:"models"`
}

type Window struct {
	Source           *WindowSource `json:"source,omitempty" null:"forbidden"`
	ModelScope       *ModelScope   `json:"modelScope,omitempty" null:"forbidden"`
	ID               string        `json:"id"`
	Role             Role          `json:"role"`
	DurationSeconds  *int64        `json:"durationSeconds" null:"coalesced"`
	Label            Text          `json:"label"`
	LimitKey         string        `json:"limitKey"`
	PoolKey          string        `json:"poolKey"`
	ResetMode        ResetMode     `json:"resetMode"`
	MCPRemaining     *int64        `json:"mcpRemaining,omitempty" null:"coalesced" schema:"minimum=0"`
	UsedCredits      *float64      `json:"usedCredits,omitempty" null:"coalesced" schema:"minimum=0"`
	RemainingPercent *float64      `json:"remainingPercent" null:"coalesced"`
	ResetsAt         *time.Time    `json:"resetsAt" null:"coalesced"`
	// ExpiresAt (windowExpiryV1) is when a one-time grant lapses with what is left of it. It is not a reset:
	// ResetsAt is null and ResetMode "unknown" beside it. Absent for every window that refills.
	ExpiresAt  *time.Time `json:"expiresAt,omitempty" null:"forbidden"`
	ObservedAt *time.Time `json:"observedAt" null:"coalesced"`
	Current    bool       `json:"current"`
	ValidUntil *time.Time `json:"validUntil" null:"coalesced"`
	// Full marks a limit that may run over (Copilot overage): 100% used is full, not used up (D507). It rides on the window
	// because an unbound reading has no subscription ref for the per-subscription forecast list to key on. Absent otherwise.
	Full bool `json:"full,omitempty" null:"forbidden"`
	// DisplayUntil (Q1, windowDeadlinesV1): after this instant the window's value is no longer shown;
	// a client drops RemainingPercent then and asks for a new snapshot. It is the earlier of the window's
	// reset and the retention ceiling after this window's own observation, never renewed by a failed or
	// partial refresh. DisplayEnds names which clock set it. Both absent when no deadline is known.
	DisplayUntil *time.Time `json:"displayUntil,omitempty" null:"forbidden"`
	DisplayEnds  DisplayEnd `json:"displayEnds,omitempty" null:"forbidden"`
	// NextChangeAt (Q1): the earliest instant after the snapshot at which this window changes meaning from
	// the clock alone: its stale hint (StaleHintAfter after observation), ValidUntil, or DisplayUntil.
	NextChangeAt *time.Time `json:"nextChangeAt,omitempty" null:"forbidden"`
	// Forecast stays out of the rows contract; the cockpit details project it when negotiated.
	Forecast *WindowForecast `json:"-"`

	// OneTime: a grant that never refills, with or without a known expiry. It is never the plan's limit.
	OneTime bool `json:"-"`

	expiredValue bool `json:"-"` // A known percentage was dropped at DisplayUntil.
	// ReadScope is the consent scope of this reading, "" when unknown. What is derived from the reading
	// (the reminder acknowledgements) is erased with that scope. It never leaves the engine.
	ReadScope string `json:"-"`

	limitName string `json:"-"` // The reader's own name for the limit: orders unnamed limits, never leaves the engine.
}

// WindowForecast is the quota engine's outlook for one window. RunsOutAt is set only
// when the window is forecast to be used up before its reset (or, with no reset time
// known, from its recent burn rate).
type WindowForecast struct {
	RunsOutAt *time.Time `null:"coalesced"`
	Pace      string     // tight | on_track | surplus | exhausted | full
	Basis     string     // recent-rate | cycle-average | none
}

type RowsSummary struct {
	State    SummaryState `json:"state"`
	Reason   Reason       `json:"reason"`
	Text     Text         `json:"text"`
	NextStep *NextStep    `json:"nextStep" null:"coalesced"`
}

// Projection is the additive desktop-v1 payload, not a quota Report.
type Projection struct {
	RowsVersion       int         `json:"rowsVersion"`
	ConsentGeneration uint64      `json:"consentGeneration"`
	Rows              []Row       `json:"rows"`
	RowsSummary       RowsSummary `json:"rowsSummary"`
}

// QuotaDisplay is the verdict from From on; the first entry of a timeline has no From and holds at the snapshot.
type QuotaDisplay struct {
	From  *time.Time `json:"from,omitempty" null:"forbidden"`
	State QuotaState `json:"state"`
	// Available: this subscription can be used now. PayAsYouGo: what is left of it is billed per use.
	// ReadingUsable: the reading is fresh, or kept for at most an hour, whatever is left of it.
	Available     bool `json:"available"`
	PayAsYouGo    bool `json:"payAsYouGo"`
	ReadingUsable bool `json:"readingUsable"`
	// Order sorts available subscriptions: ascending by text, the one that lasts longest first, pay-as-you-go last.
	Order string `json:"order" schema:"maxLength=24"`
	// LimitingWindowID is the displayed plan-wide window after the D661 hold. TightestWindowID is the tighter of the two cells.
	LimitingWindowID string `json:"limitingWindowId,omitempty" null:"forbidden"`
	TightestWindowID string `json:"tightestWindowId,omitempty" null:"forbidden"`
	// Cells (D794) are the overview's short and long cell, always two.
	Cells []QuotaCell `json:"cells" schema:"minItems=2,maxItems=2"`
	// Windows holds the windows whose value is shown; any other window has no reading to draw.
	Windows []QuotaWindowDisplay `json:"windows"`
	// AvailabilityNotice is the contribution to the All conclusion when this account has no usable quota.
	AvailabilityNotice *QuotaAvailabilityNotice `json:"availabilityNotice,omitempty" null:"forbidden"`
	// Headline is what a card says when it shows no five-hour, weekly or monthly window of the whole plan. Absent on any
	// other card, and on one without a value to show.
	Headline *QuotaHeadline `json:"headline,omitempty" null:"forbidden"`
	// Balance is the wallet of a pay-as-you-go account in finished words. Absent on any other account, and on one without
	// a money balance to show.
	Balance *QuotaBalance `json:"balance,omitempty" null:"forbidden"`
	// Conclusion (quotaConclusionV1) is the one statement over all windows at this entry's time. Absent for a
	// subscription that cannot be read, for one without a quota value and for an API account.
	Conclusion *QuotaConclusion `json:"conclusion,omitempty" null:"forbidden"`
	// Events is present only in a negotiated cockpit projection. An empty list is authoritative.
	Events *[]DisplayEventCandidate `json:"events,omitempty" null:"forbidden" schema:"maxItems=256"`
}

// QuotaConclusion (#4253) says whether a subscription lasts. WindowID is the window it speaks of and ReturnsAt that
// window's reset, absent when unknown. PayAsYouGo: used up, and further use is billed per use.
type QuotaConclusion struct {
	State QuotaConclusionState `json:"state"`
	// Reason is present for cannot_tell. Only just_reset names a window.
	Reason QuotaConclusionReason `json:"reason,omitempty" null:"forbidden"`
	// ModelCount counts distinct exhausted models for model_used_up.
	ModelCount int        `json:"modelCount,omitempty" null:"forbidden" schema:"minimum=1"`
	PayAsYouGo bool       `json:"payAsYouGo,omitempty" null:"forbidden"`
	WindowID   string     `json:"windowId,omitempty" null:"forbidden" schema:"maxLength=160"`
	ReturnsAt  *time.Time `json:"returnsAt,omitempty" null:"forbidden"`
	// RunsOutAt and Span are present with runs_out only: when it runs out, and how long before the reset that is.
	RunsOutAt *time.Time `json:"runsOutAt,omitempty" null:"forbidden"`
	Span      *QuotaSpan `json:"span,omitempty" null:"forbidden"`
}

// QuotaSpan is in days from 36 hours on, below that in hours.
type QuotaSpan struct {
	Count int           `json:"count" schema:"minimum=1"`
	Unit  QuotaSpanUnit `json:"unit"`
}

// QuotaConclusionAt is the conclusion from one later preview moment on.
type QuotaConclusionAt struct {
	From       time.Time       `json:"from"`
	Conclusion QuotaConclusion `json:"conclusion"`
}

// DisplayEventCandidate belongs to its parent account and timeline entry. Restore
// ends a plan-wide block, overage ends metering and forecast starts a projected block.
type DisplayEventCandidate struct {
	Kind      DisplayEventKind   `json:"kind"`
	Status    DisplayEventStatus `json:"status"`
	Priority  int                `json:"priority" schema:"minimum=0,maximum=2"`
	At        time.Time          `json:"at"`
	ExpiresAt time.Time          `json:"expiresAt"`
	WindowID  string             `json:"windowId,omitempty" null:"forbidden"`
	DateOnly  bool               `json:"dateOnly,omitempty" null:"forbidden"`
}

// QuotaBalance is a wallet, current or kept (#3289): its name, the amount with its currency and when it was read.
type QuotaBalance struct {
	Label  Text `json:"label"`
	Amount Text `json:"amount"`
	Read   Text `json:"read"`
}

// QuotaHeadline is the sentence of such a card (#3206): the window with the least share left, in the words a plan window
// has. State is that window's, so a client can add what only it can count down.
type QuotaHeadline struct {
	WindowID string     `json:"windowId"`
	State    QuotaState `json:"state"`
	Text     Text       `json:"text"`
}

// QuotaAvailabilityNotice carries ready-to-render copy and its precedence across visible accounts.
type QuotaAvailabilityNotice struct {
	Priority          int   `json:"priority"`
	ShowWithAvailable bool  `json:"showWithAvailable,omitempty" null:"forbidden"`
	Heading           Text  `json:"heading"`
	Detail            *Text `json:"detail,omitempty" null:"forbidden"`
}

// QuotaCell names the window one overview cell shows; absent when the group has no plan-wide window. Scoped marks a
// model-scoped window standing in because it is strictly tighter.
type QuotaCell struct {
	// PlanWindowID names the underlying plan column when the cell highlights a narrower scope.
	PlanWindowID string `json:"planWindowId,omitempty" null:"forbidden"`
	WindowID     string `json:"windowId,omitempty" null:"forbidden"`
	Scoped       bool   `json:"scoped,omitempty" null:"forbidden"`
}

type QuotaWindowDisplay struct {
	ID    string     `json:"id"`
	State QuotaState `json:"state"`
	// Conclusion (quotaConclusionV1) is this plan window's own statement.
	Conclusion *QuotaConclusion `json:"conclusion,omitempty" null:"forbidden"`
	// RunsOutAt is present only for a trusted early run-out.
	RunsOutAt *time.Time `json:"runsOutAt,omitempty" null:"forbidden"`
}
