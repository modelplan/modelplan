// SPDX-License-Identifier: MIT
package wire

type ConsentState string

const (
	ConsentAllowed ConsentState = "allowed"
	ConsentDenied  ConsentState = "denied"
	ConsentUnset   ConsentState = "unset"
)

type KeychainChoice string

const (
	KeychainAllow KeychainChoice = "allow"
	KeychainDeny  KeychainChoice = "deny"
	KeychainUnset KeychainChoice = "unset"
)

type ReceiptCode string

const (
	ReceiptOK              ReceiptCode = "ok"
	ReceiptCleanupPending  ReceiptCode = "cleanup_pending"
	ReceiptStaleGeneration ReceiptCode = "stale_generation"
	ReceiptStaleText       ReceiptCode = "stale_consent_text"
	ReceiptRejected        ReceiptCode = "rejected"
)

type CredentialOutcome string

const (
	OutcomeOK                  CredentialOutcome = "ok"
	OutcomeCanceled            CredentialOutcome = "canceled"
	OutcomeDenied              CredentialOutcome = "denied"
	OutcomeNotFound            CredentialOutcome = "not_found"
	OutcomeInteractionRequired CredentialOutcome = "interaction_required"
	OutcomeTimeout             CredentialOutcome = "timeout"
	OutcomeError               CredentialOutcome = "error"
	OutcomeLoginExpired        CredentialOutcome = "login_expired"
	// OutcomeTemporarilyUnavailable: macOS named a passing state of the credential store itself, not a
	// refusal, a missing item or an unknown failure. Sent only after credentialRecoveryV1 is negotiated.
	OutcomeTemporarilyUnavailable CredentialOutcome = "temporarily_unavailable"
	// OutcomeSaveUnconfirmed: the app holds two pasted keys of one provider and cannot tell which of them the
	// engine recorded, so it gives neither. Sent only for a pasted key, after keySaveUnconfirmedV1 is negotiated.
	OutcomeSaveUnconfirmed CredentialOutcome = "save_unconfirmed"
	OutcomeRemovalUnfinished CredentialOutcome = "removal_unfinished"
)

type HealthState string

const (
	HealthReady    HealthState = "ready"
	HealthDegraded HealthState = "degraded"
	HealthStopping HealthState = "stopping"
)
const (
	CodeParseError         = -32700
	CodeInvalidRequest     = -32600
	CodeMethodNotFound     = -32601
	CodeInvalidParams      = -32602
	CodeCanceled           = -32800
	CodeProtocolMismatch   = -32010
	CodeNotInitialized     = -32011
	CodeWrongSession       = -32012
	CodeBusy               = -32013
	CodeConsentStale       = -32020
	CodeConsentRejected    = -32021
	CodeRequestMismatch    = -32022
	CodeConsentChanged     = -32023
	CodeCredentialRejected = -32030
	CodeHistoryUnavailable = -32050
	CodeCursorStale        = -32051
	CodeInternal           = -32099
)

// ErrorName is an allow-list, never derived from an implementation error.
func ErrorName(code int) string {
	switch code {
	case CodeParseError:
		return "parse_error"
	case CodeInvalidRequest:
		return "invalid_request"
	case CodeMethodNotFound:
		return "method_not_found"
	case CodeInvalidParams:
		return "invalid_params"
	case CodeCanceled:
		return "canceled"
	case CodeProtocolMismatch:
		return "protocol_mismatch"
	case CodeNotInitialized:
		return "not_initialized"
	case CodeWrongSession:
		return "wrong_session"
	case CodeBusy:
		return "busy"
	case CodeConsentStale:
		return "consent_stale"
	case CodeConsentRejected:
		return "consent_rejected"
	case CodeRequestMismatch:
		return "request_mismatch"
	case CodeConsentChanged:
		return "consent_changed"
	case CodeCredentialRejected:
		return "credential_rejected"
	case CodeHistoryUnavailable:
		return "history_unavailable"
	case CodeCursorStale:
		return "cursor_stale"
	default:
		return "internal"
	}
}

type HistoryKind string

const (
	HistoryTokens      HistoryKind = "tokens"
	HistoryQuotaCycles HistoryKind = "quota_cycles"
	HistorySessions    HistoryKind = "sessions"
)

type ScopeDisabledReason string

const ScopePolicyPending ScopeDisabledReason = "policy_pending"

type RefreshDisabledReason string

const (
	RefreshCooldown      RefreshDisabledReason = "cooldown"
	RefreshReadOnly      RefreshDisabledReason = "read_only"
	RefreshOffline       RefreshDisabledReason = "offline"
	RefreshPolicyPending RefreshDisabledReason = "policy_pending"
	// RefreshWithheld: every account of the scope is on the app's do-not-read list.
	RefreshWithheld RefreshDisabledReason = "withheld"
	// RefreshBudgetUnknown: the reader's own limits cannot be read, so nothing was read or queued.
	RefreshBudgetUnknown RefreshDisabledReason = "budget_unknown"
)

type PluginTool string

const (
	PluginClaudeCode PluginTool = "claude-code"
	PluginCodex      PluginTool = "codex"
)

// PluginInstallStatus is shared by the CLI installer and the engine receipt.
type PluginInstallStatus string

const (
	PluginInstalled    PluginInstallStatus = "installed"
	PluginInstructions PluginInstallStatus = "instructions"
	PluginPlanned      PluginInstallStatus = "planned"
	PluginFailed       PluginInstallStatus = "failed"
)

type RefreshDecisionScope string

const (
	DecisionCodexRuntime RefreshDecisionScope = "codex.runtime_usage"
	DecisionCodexLocal   RefreshDecisionScope = "codex.local_history"
	DecisionClaude       RefreshDecisionScope = "claude.account_usage.saved_login"
	DecisionGemini       RefreshDecisionScope = "gemini.account_usage.saved_login"
	DecisionCursor       RefreshDecisionScope = "cursor.account_usage.saved_login"
	DecisionCopilot      RefreshDecisionScope = "copilot.runtime_usage"
	DecisionKimi         RefreshDecisionScope = "kimi.account_usage.saved_login"
	DecisionKimiKey      RefreshDecisionScope = "kimi.account_usage.api_key"
	DecisionGrok         RefreshDecisionScope = "grok.account_usage.saved_login"
	DecisionKiro         RefreshDecisionScope = "kiro.runtime_usage"
	DecisionAntigravity  RefreshDecisionScope = "antigravity.runtime_usage"
	DecisionZai          RefreshDecisionScope = "zai.account_usage.api_key"
	DecisionMiniMax      RefreshDecisionScope = "minimax.account_usage.api_key"
	DecisionDeepSeek     RefreshDecisionScope = "deepseek.account_usage.api_key"
	DecisionOpenCodeGo   RefreshDecisionScope = "opencodego.account_usage.api_key"
	DecisionZaiLogin     RefreshDecisionScope = "zai.account_usage.saved_login"
)

type RefreshDecisionOutcome string

const (
	DecisionNotAttempted RefreshDecisionOutcome = "not_attempted"
	DecisionDeferred     RefreshDecisionOutcome = "deferred"
	DecisionFailed       RefreshDecisionOutcome = "failed"
	DecisionSucceeded    RefreshDecisionOutcome = "succeeded"
)

type RefreshDecisionReason string

const (
	DecisionStartup     RefreshDecisionReason = "startup"
	DecisionWake        RefreshDecisionReason = "wake"
	DecisionDue         RefreshDecisionReason = "due"
	DecisionNotGranted  RefreshDecisionReason = "not_granted"
	DecisionOffline     RefreshDecisionReason = "offline"
	DecisionReadOnly    RefreshDecisionReason = "read_only"
	DecisionBudget      RefreshDecisionReason = "budget"
	DecisionInFlight    RefreshDecisionReason = "in_flight"
	DecisionUnavailable RefreshDecisionReason = "unavailable"
	DecisionCompleted   RefreshDecisionReason = "completed"
	DecisionWithheld    RefreshDecisionReason = "withheld"
)

type SystemSignalKind string

const (
	SignalWake            SystemSignalKind = "wake"
	SignalNetworkLost     SystemSignalKind = "network_lost"
	SignalNetworkReturned SystemSignalKind = "network_returned"
	// SignalUnlock travels only in system/signal, and only to an engine that advertises
	// credentialRecoveryV1: an older one rejects a handshake that carries a kind it does not know.
	SignalUnlock SystemSignalKind = "unlock"
)

type MemberRefreshOutcome string

const (
	MemberRefreshStarted  MemberRefreshOutcome = "started"
	MemberRefreshDeferred MemberRefreshOutcome = "deferred"
)

type MemberRefreshReason string

const (
	MemberRefreshFloor      MemberRefreshReason = "floor"
	MemberRefreshBackoff    MemberRefreshReason = "backoff"
	MemberRefreshBudget     MemberRefreshReason = "budget"
	MemberRefreshNotGranted MemberRefreshReason = "not_granted"
	MemberRefreshOffline    MemberRefreshReason = "offline"
)

type UnreadSeverity string

const (
	UnreadWarning  UnreadSeverity = "warning"
	UnreadCritical UnreadSeverity = "critical"
)

type ForecastPace string

const (
	ForecastTight     ForecastPace = "tight"
	ForecastOnTrack   ForecastPace = "on_track"
	ForecastSurplus   ForecastPace = "surplus"
	ForecastExhausted ForecastPace = "exhausted"
	ForecastFull      ForecastPace = "full" // may run over: 100% is full, not spent (D507)
)

type ForecastBasis string

const (
	ForecastRecentRate   ForecastBasis = "recent-rate"
	ForecastCycleAverage ForecastBasis = "cycle-average"
	ForecastNoBasis      ForecastBasis = "none"
)

// ReaderKeyProvider names a provider that takes a user-entered key (D90). The schema lists every one of them from
// the provider descriptor (wireschema).
type ReaderKeyProvider string

const (
	ReaderKeyZai        ReaderKeyProvider = "zai"
	ReaderKeyOpenCodeGo ReaderKeyProvider = "opencodego"
)

// ReaderKeyRegion is the site the key belongs to. "none" is for providers without a choice.
type ReaderKeyRegion string

const (
	ReaderKeyRegionNone   ReaderKeyRegion = "none"
	ReaderKeyRegionGlobal ReaderKeyRegion = "global"
	ReaderKeyRegionChina  ReaderKeyRegion = "china"
)

// ReaderKeyOutcome is the one fixed word a readerkey/* call answers with.
type ReaderKeyOutcome string

const (
	ReaderKeySaved       ReaderKeyOutcome = "saved"
	ReaderKeyRemoved     ReaderKeyOutcome = "removed"
	ReaderKeyOK          ReaderKeyOutcome = "ok"
	ReaderKeyRefused     ReaderKeyOutcome = "key_refused"
	ReaderKeyPlanLapsed  ReaderKeyOutcome = "plan_lapsed"
	ReaderKeyNoKey       ReaderKeyOutcome = "no_key"
	ReaderKeyUnreachable ReaderKeyOutcome = "unreachable"
	ReaderKeyFailed      ReaderKeyOutcome = "failed"
	ReaderKeyNotAccepted ReaderKeyOutcome = "not_accepted"
	ReaderKeyFileUnsafe  ReaderKeyOutcome = "file_unsafe"
	ReaderKeyNotAllowed  ReaderKeyOutcome = "not_allowed"
	ReaderKeyKeychain    ReaderKeyOutcome = "keychain_unavailable"
)

// HistoryImportPhase is the importer's state as the app shows it.
type HistoryImportPhase string

const (
	ImportIdle      HistoryImportPhase = "idle"
	ImportRunning   HistoryImportPhase = "running"
	ImportDone      HistoryImportPhase = "done"
	ImportCancelled HistoryImportPhase = "cancelled"
	ImportFailed    HistoryImportPhase = "failed"
)

// HistoryImportSourceStatus is one source's outcome in a finished import.
type HistoryImportSourceStatus string

const (
	ImportSourceImported   HistoryImportSourceStatus = "imported"
	ImportSourceNoConsent  HistoryImportSourceStatus = "skipped_no_consent"
	ImportSourceNothing    HistoryImportSourceStatus = "nothing_found"
	ImportSourceIncomplete HistoryImportSourceStatus = "incomplete"
	ImportSourceOff        HistoryImportSourceStatus = "off"
)

// CockpitProjectKind is where a session's work lives (owner decision D470): a git repository (worktrees merged into
// it), a workspace the tool names, an independent Codex chat, the home folder, or no project. The last three are
// buckets with no label; the page words them.
type CockpitProjectKind string

const (
	ProjectKindRepo        CockpitProjectKind = "repo"
	ProjectKindWorkspace   CockpitProjectKind = "workspace"
	ProjectKindIndependent CockpitProjectKind = "independent"
	ProjectKindHome        CockpitProjectKind = "home"
	ProjectKindNone        CockpitProjectKind = "none"
)

// CockpitCostState says whether a row's ≈cost covers all, some or none of its tokens (never $0 for none).
type CockpitCostState string

const (
	CostStatePriced   CockpitCostState = "priced"
	CostStatePartial  CockpitCostState = "partial"
	CostStateUnpriced CockpitCostState = "unpriced"
)

// CockpitTitleOrigin says where a session's title comes from. Only a named one, given by the person or the tool, is
// ever sent as a title: a first message or a title of unknown origin leaves the engine in no field.
type CockpitTitleOrigin string

const (
	TitleOriginNamed        CockpitTitleOrigin = "named"
	TitleOriginFirstMessage CockpitTitleOrigin = "first-message"
	TitleOriginUnknown      CockpitTitleOrigin = "unknown"
)

// CockpitShareBase is what a session's share is a part of: all tokens in the range, or those of its subscription.
type CockpitShareBase string

const (
	ShareBaseAll          CockpitShareBase = "all"
	ShareBaseSubscription CockpitShareBase = "subscription"
)

// CockpitShareState says whether a share can be stated. With an incomplete total or an unknown account there is none:
// the session has its tokens only.
type CockpitShareState string

const (
	ShareStateKnown           CockpitShareState = "known"
	ShareStateUnderOnePercent CockpitShareState = "under-one-percent"
	ShareStateTotalIncomplete CockpitShareState = "total-incomplete"
	ShareStateAccountUnknown  CockpitShareState = "account-unknown"
)

// CockpitProjectState says whether a cockpit session has a project, apart from whether its name is shown:
// named (projectLabel is the name), unnamed (a project the tool stores no name for), hidden (a project
// whose name `project-labels off` withholds) or none (no project at all).
type CockpitProjectState string

const (
	ProjectNamed   CockpitProjectState = "named"
	ProjectUnnamed CockpitProjectState = "unnamed"
	ProjectHidden  CockpitProjectState = "hidden"
	ProjectNone    CockpitProjectState = "none"
)

type DesktopNoticeKind string

const (
	DesktopNoticeForecast DesktopNoticeKind = "forecast"
	DesktopNoticeExpiring DesktopNoticeKind = "expiring"
	DesktopNoticeStale    DesktopNoticeKind = "stale"
)

type DesktopNoticeKey string

const (
	DesktopPaceTooFast      DesktopNoticeKey = "quotaTooFast"
	DesktopPaceNearlyOut    DesktopNoticeKey = "quotaNearlyOut"
	DesktopPaceFiveHour     DesktopNoticeKey = "quotaFiveHourRunOut"
	DesktopExtraResetExpiry DesktopNoticeKey = "extraResetExpiring"
	DesktopDataStale        DesktopNoticeKey = "dataStale"
)

type DesktopNoticeForm string

const (
	DesktopFormDeck        DesktopNoticeForm = "deck"
	DesktopFormGlance      DesktopNoticeForm = "glance"
	DesktopFormDiagnostics DesktopNoticeForm = "diagnostics"
)

// CockpitBindingState identifies whether a session can be attributed to one account.
type CockpitBindingState string

const (
	BindingStateBound     CockpitBindingState = "bound"
	BindingStateUnbound   CockpitBindingState = "unbound"
	BindingStateAmbiguous CockpitBindingState = "ambiguous"
)

type CockpitBindingReason string

const (
	BindingSignedOutAtRead        CockpitBindingReason = "signed_out_at_read"
	BindingTwoAccounts            CockpitBindingReason = "two_accounts"
	BindingBeforeCutoff           CockpitBindingReason = "before_cutoff"
	BindingImportedWithoutSession CockpitBindingReason = "imported_without_session"
	BindingAppNotRunning          CockpitBindingReason = "app_not_running"
)

// SurfaceState names what a native form shows; its rows are drawn in every state.
type SurfaceState string

const (
	SurfaceReady      SurfaceState = "ready"
	SurfaceLoading    SurfaceState = "loading"    // the first read is still running
	SurfaceUnreadable SurfaceState = "unreadable" // nothing can be read right now
	SurfaceConsent    SurfaceState = "consent"    // not sent since D943: a tool without permission is only in Settings
	SurfaceEmpty      SurfaceState = "empty"      // nothing connected
)

type SurfaceRowKind string

const (
	SurfaceRowSubscription  SurfaceRowKind = "subscription"
	SurfaceRowReading       SurfaceRowKind = "reading" // three grey squares in the number's place
	SurfaceRowRest          SurfaceRowKind = "rest"    // the others: opens the Deck
	SurfaceRowFront         SurfaceRowKind = "front"   // no longer sent: there is no second view (D925)
	SurfaceRowAdd           SurfaceRowKind = "add"
	SurfaceRowSubscriptions SurfaceRowKind = "subscriptions" // Glance opens Settings › Subscriptions directly
)

type SurfaceMark string

const (
	SurfaceMarkNone     SurfaceMark = "none"
	SurfaceMarkQuestion SurfaceMark = "question" // cannot be read; on a widget tile that keeps a number, only when the user must act
	SurfaceMarkWarning  SurfaceMark = "warning"  // "!", the Glance's mark for a trusted early run-out
	SurfaceMarkInverted SurfaceMark = "inverted" // the widget's mark for the same (D826), never with a "!"
)

// SurfaceTile is the state of one widget tile (#3272). It names the list of lines a client draws; the row holds the words.
type SurfaceTile string

const (
	SurfaceTileReading    SurfaceTile = "reading"    // the first read is still running
	SurfaceTileNormal     SurfaceTile = "normal"     // a share of a quota, its bar and its window
	SurfaceTileUsedUp     SurfaceTile = "used_up"    // the time until the quota is back, over an empty bar
	SurfaceTilePaidUse    SurfaceTile = "paid_use"   // the time until the quota is back, over the word for paid use
	SurfaceTileAmount     SurfaceTile = "amount"     // a wallet balance or today's spend: no bar
	SurfaceTileKept       SurfaceTile = "kept"       // an old reading, also one kept after a failed read
	SurfaceTileUnreadable SurfaceTile = "unreadable" // a failed read with nothing kept
	SurfaceTileNothing    SurfaceTile = "nothing"    // no reading to show, and no failure
	SurfaceTileRest       SurfaceTile = "rest"       // "+N"
	SurfaceTileAdd        SurfaceTile = "add"        // no subscription is listed, or every one is hidden
)

type SurfaceEmphasis string

const (
	SurfaceEmphasisValue  SurfaceEmphasis = "value"
	SurfaceEmphasisDetail SurfaceEmphasis = "detail"
	SurfaceEmphasisPlan   SurfaceEmphasis = "plan"
	SurfaceEmphasisNone   SurfaceEmphasis = "none"
)

type SurfaceBasis string

const (
	SurfaceBasisRemaining SurfaceBasis = "remaining"
	SurfaceBasisUsed      SurfaceBasis = "used"
)

// PublicationCacheState describes the verification and freshness of a view's cache.
type PublicationCacheState string

const (
	PublicationCacheAbsent   PublicationCacheState = "absent"
	PublicationCacheStale    PublicationCacheState = "stale"
	PublicationCacheRejected PublicationCacheState = "rejected"
	PublicationCacheCurrent  PublicationCacheState = "current"
)

// CockpitQuotaKind is the quota a subscription's used figures count on: the weekly one, else the monthly one.
type CockpitQuotaKind string

const (
	CockpitQuotaWeekly  CockpitQuotaKind = "weekly"
	CockpitQuotaMonthly CockpitQuotaKind = "monthly"
)

// CockpitQuotaDayState says what is known of the quota used on one local date (history.DayState).
type CockpitQuotaDayState string

const (
	CockpitQuotaDayComplete    CockpitQuotaDayState = "complete"
	CockpitQuotaDaySince       CockpitQuotaDayState = "since"
	CockpitQuotaDayNothingUsed CockpitQuotaDayState = "nothing_used"
	CockpitQuotaDayNoReading   CockpitQuotaDayState = "no_reading"
	CockpitQuotaDayNotEnough   CockpitQuotaDayState = "not_enough_readings"
)
