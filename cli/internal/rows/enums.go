// SPDX-License-Identifier: MIT
package rows

type TodayBindingBasis string

const (
	TodaySourceWideCurrentBinding TodayBindingBasis = "source-wide-current-binding"
	TodaySessionBinding           TodayBindingBasis = "session-binding"
)

// LiveSpeedState says whether there is a live output speed: idle has no value, missing is a running
// session or account without a figure (too few tokens or no timing).
type LiveSpeedState string

const (
	LiveSpeedIdle     LiveSpeedState = "idle"
	LiveSpeedMissing  LiveSpeedState = "missing"
	LiveSpeedMeasured LiveSpeedState = "measured"
)

type ActivityPhase string

const (
	ActivityPhaseModel    ActivityPhase = "model"
	ActivityPhaseTool     ActivityPhase = "tool"
	ActivityPhaseFinished ActivityPhase = "finished"
	ActivityPhaseFallback ActivityPhase = "fallback"
)

type Kind string

const (
	KindTool     Kind = "tool"
	KindDeclared Kind = "declared"
)

type Surface string

const (
	SurfaceDock     Surface = "dock"
	SurfaceMenu     Surface = "menu"
	SurfaceSettings Surface = "settings"
)

type Consent string

const (
	ConsentAllowed     Consent = "allowed"
	ConsentImplicit    Consent = "implicit"
	ConsentDenied      Consent = "denied"
	ConsentUnset       Consent = "unset"
	ConsentNotRequired Consent = "not_required"
	ConsentRetired     Consent = "retired"
)

type State string

const (
	StateOff           State = "off"
	StateNeedsAction   State = "needs_action"
	StateNeedsConsent  State = "needs_consent"
	StatePending       State = "pending"
	StateUnsupported   State = "unsupported"
	StateNeedsKeychain State = "needs_keychain"
	StateFailed        State = "failed"
	StateEmpty         State = "empty"
	StateStale         State = "stale"
	StateFresh         State = "fresh"
)

type Action string

const (
	ActionOpenSettingsConsent  Action = "open_settings_consent"
	ActionOpenSettingsKeychain Action = "open_settings_keychain"
	ActionOpenTool             Action = "open_tool"
	ActionInstallRuntime       Action = "install_runtime"
	ActionRefresh              Action = "refresh"
	ActionUpdateCLI            Action = "update_cli"
	ActionNone                 Action = "none"
)

type DisabledReason string

const (
	DisabledReasonCooldown DisabledReason = "cooldown"
	DisabledReasonReadOnly DisabledReason = "read_only"
	DisabledReasonOffline  DisabledReason = "offline"
)

type ValueState string

const (
	ValueStateCurrent  ValueState = "current"
	ValueStateRetained ValueState = "retained"
	ValueStateNone     ValueState = "none"
)

type Role string

const (
	RoleSession Role = "session"
	RoleDaily   Role = "daily"
	RoleWeekly  Role = "weekly"
	RoleMonthly Role = "monthly"
	RoleOther   Role = "other"
)

type ResetMode string

const (
	ResetModeFixed   ResetMode = "fixed"
	ResetModeRolling ResetMode = "rolling"
	ResetModeUnknown ResetMode = "unknown"
)

type SummaryState string

const (
	SummaryStateOK         SummaryState = "ok"
	SummaryStateReadersOff SummaryState = "readers_off"
	SummaryStateNoConsent  SummaryState = "no_consent"
	SummaryStateEmpty      SummaryState = "empty"
	SummaryStatePending    SummaryState = "pending"
)

type SummaryMessageKey string

const (
	SummaryReady          SummaryMessageKey = "summary.ready"
	SummaryConsentChanged SummaryMessageKey = "summary.consentChanged"
	SummaryReadersOff     SummaryMessageKey = "summary.readersOff"
	SummaryNoConsent      SummaryMessageKey = "summary.noConsent"
	SummaryNoQuota        SummaryMessageKey = "summary.noQuota"
	SummaryReading        SummaryMessageKey = "summary.reading"
	SummaryAction         SummaryMessageKey = "summary.action"
)

type Code string

const (
	CodeOK        Code = "ok"
	CodeEstimated Code = "estimated"
	// CodeUsageNotReported: a current reading with a balance but no usage percentage (D228).
	CodeUsageNotReported               Code = "usage_not_reported"
	CodeStaleReading                   Code = "stale_reading"
	CodeObservationTimeUnknown         Code = "observation_time_unknown"
	CodeNotReadYet                     Code = "not_read_yet"
	CodeReaderBusy                     Code = "reader_busy"
	CodeConsentChanged                 Code = "consent_changed"
	CodeNoManualReading                Code = "no_manual_reading"
	CodeNoUsageWindows                 Code = "no_usage_windows"
	CodeNeverRead                      Code = "never_read"
	CodeConsentRequired                Code = "consent_required"
	CodeConsentDenied                  Code = "consent_denied"
	CodeConsentOutdated                Code = "consent_outdated"
	CodeKeychainUnset                  Code = "keychain_unset"
	CodeKeychainDenied                 Code = "keychain_denied"
	CodeKeychainCanceled               Code = "keychain_canceled"
	CodeKeychainNotFound               Code = "keychain_not_found"
	CodeKeychainUnavailable            Code = "keychain_unavailable"
	CodeKeychainTemporarilyUnavailable Code = "keychain_temporarily_unavailable" // issue #2157: macOS says the Keychain is unavailable for now
	CodeKeychainConfirmationNeeded     Code = "keychain_confirmation_needed"
	CodeLoginExpired                   Code = "login_expired"
	CodeRuntimeMissing                 Code = "runtime_missing"
	CodeUpdateRequired                 Code = "update_required"
	CodeKeyMissing                     Code = "key_missing"
	CodeToolNotFound                   Code = "tool_not_found"
	CodeCatalogueRetired               Code = "catalogue_retired"
	CodeHTTP401                        Code = "http_401"
	CodeSavedKeyRefused                Code = "saved_key_refused"    // #2986: the provider refused the key the user saved in Settings
	CodeKeySaveUnconfirmed             Code = "key_save_unconfirmed" // #4292: two pasted keys and no record of which one counts
	CodeKeyRemovalUnfinished           Code = "key_removal_unfinished"
	CodeUnsupportedLogin               Code = "unsupported_login"
	CodeNotSignedIn                    Code = "not_signed_in"
	CodePrivacyBlocked                 Code = "privacy_blocked"
	CodeCatalogueOff                   Code = "catalogue_off"
	CodeNotAdmitted                    Code = "not_admitted"
	CodePolicyPending                  Code = "policy_pending"
	CodeCodexBarNotAudited             Code = "codexbar_not_audited"
	CodeCodexBarNotRead                Code = "codexbar_not_read"
	CodeCodexBarAccessUnknown          Code = "codexbar_access_unknown"
	CodeBrowserSessionConsentRequired  Code = "browser_session_consent_required"
	CodeNoReader                       Code = "no_reader"
	CodeCleanupPending                 Code = "cleanup_pending"
	CodeFileMissing                    Code = "file_missing"
	CodeFileUnreadable                 Code = "file_unreadable"
	CodeSavedKeyWaits                  Code = "saved_key_waits" // #4291: an older saved key may be there and only the user's decision allows looking
	CodeFileLinked                     Code = "file_linked" // #3081: the file is reached through a link and is refused
	CodeParseError                     Code = "parse_error"
	CodeSchemaChanged                  Code = "schema_changed"
	CodeHTTP403                        Code = "http_403"
	CodeHTTP429                        Code = "http_429"
	CodeHTTP5xx                        Code = "http_5xx"
	CodeNetwork                        Code = "network"
	CodeTimeout                        Code = "timeout"
	CodeNotFound                       Code = "not_found"
	CodeRPCError                       Code = "rpc_error"
	CodeClosed                         Code = "closed"
	CodeRegionRefused                  Code = "region_refused"
	CodeCodexCustomProvider            Code = "codex_custom_provider" // D232: Codex uses Bedrock or a custom provider
	CodeTeamUnsupported                Code = "team_unsupported"      // D232: team/enterprise usage not on this endpoint
	CodeNoPlan                         Code = "no_plan"
	CodeUnsupportedClient              Code = "unsupported_client" // owner 50: the provider retired this tool for the account (Gemini CLI consumer tiers)
	CodeOptionRejected                 Code = "option_rejected"    // A24: the installed tool rejected an option the reader passes (Kiro --agent-engine)
	CodeOther                          Code = "other"
	CodeReadersOff                     Code = "readers_off"
	CodeNoConsent                      Code = "no_consent"
	CodeNoDockRows                     Code = "no_dock_rows"
)

// AttemptResult is input-only; it is not a rows wire enum.
type AttemptResult string

const (
	AttemptResultNever     AttemptResult = "never"
	AttemptResultSucceeded AttemptResult = "succeeded"
	AttemptResultFailed    AttemptResult = "failed"
)

// Route identifies the read path without exporting raw source strings.
type Route string

const (
	RouteSavedLoginAPI  Route = "saved_login_api"
	RouteRuntimeRPC     Route = "runtime_rpc"
	RouteLocalLog       Route = "local_log"
	RouteAPIKeyAPI      Route = "api_key_api"
	RouteLocalSQLite    Route = "local_sqlite"
	RouteStatusLine     Route = "status_line"
	RouteBrowserSession Route = "browser_session"
	RouteManual         Route = "manual"
	RouteUnknown        Route = "unknown"
)

// SourceDetail is the finer lane inside a route, for the label only (Token Monitor@9c63e554
// connectionPresentation.js:sourceForReading: `source` plus `sourceDetail`). It never takes part in an
// account's identity: members stay keyed by row and route.
type SourceDetail string

const (
	// SourceDetailCLI: the tool's own command-line program answered (Antigravity: `agy usage --json`, D563).
	SourceDetailCLI SourceDetail = "cli"
)

func safeSourceDetail(detail SourceDetail) SourceDetail {
	if detail == SourceDetailCLI {
		return detail
	}
	return ""
}

func safeRoute(route Route) Route {
	switch route {
	case RouteSavedLoginAPI, RouteRuntimeRPC, RouteLocalLog, RouteAPIKeyAPI,
		RouteLocalSQLite, RouteStatusLine, RouteBrowserSession, RouteManual:
		return route
	default:
		return RouteUnknown
	}
}

// AccountKind (D544) says how an account is paid for. Absent (the engine omits it) or "subscription"
// means a subscription with quota windows (every account before D544); "api" is a prepaid pay-as-you-go API account (DeepSeek, D543):
// money only, never a quota window, a reset or reset cards. Sent only to clients that declare
// apiAccountsV1, so an older app keeps reading the account as a plain balance.
type AccountKind string

const (
	AccountKindSubscription AccountKind = "subscription"
	AccountKindAPI          AccountKind = "api"
)

// DisplayEnd (Q1, D726) names the clock that ends a window's display: the window's own reset, or the
// retention ceiling after its own observation (24 hours), whichever comes first. A tie is a reset.
type DisplayEnd string

const (
	DisplayEndReset     DisplayEnd = "reset"
	DisplayEndRetention DisplayEnd = "retention"
)

type WindowSource string

const (
	WindowSourceLocalHistory WindowSource = "local_history"
	WindowSourceRuntime      WindowSource = "runtime"
	WindowSourceSavedLogin   WindowSource = "saved_login"
	WindowSourceAPIKey       WindowSource = "api_key"
	WindowSourceOther        WindowSource = "other"
)

// Class is what the cause of a missing reading asks of the user (D943). It alone decides whether a subscription without a
// valid reading keeps its place on the widget, the Glance and the Deck; no tool or provider name takes part.
type Class string

const (
	// ClassReading: there is a reading, so there is no cause.
	ClassReading Class = "reading"
	// ClassUserMustAct: a sign-in, a key or macOS access was refused or has ended. Read before, the place stays with "?".
	ClassUserMustAct Class = "user_must_act"
	// ClassNothingToDo: the tool or its app is not open, its service closed, a timeout, no network, a provider or format
	// error. The last valid reading stays with its "old" mark; without one the place comes back with the next good reading.
	ClassNothingToDo Class = "nothing_to_do"
	// ClassNotApplicable: signed out, no key, no permission given yet, switched off, not installed or no plan to read. Settings only.
	ClassNotApplicable Class = "not_applicable"
)

// QuotaState is the verdict, in priority order. QuotaStateNone is outside §7.4: no reading yet and nothing failed.
type QuotaState string

const (
	QuotaStateConsent QuotaState = "consent"
	QuotaStateFailed  QuotaState = "failed"
	QuotaStateStale   QuotaState = "stale" // old, or an estimate that cannot be trusted
	QuotaStateUsedUp  QuotaState = "used_up"
	QuotaStateRunsOut QuotaState = "runs_out" // trusted: before its reset
	QuotaStateNormal  QuotaState = "normal"
	QuotaStateNone    QuotaState = "none"
)

// QuotaConclusionReason explains a cannot_tell statement.
type QuotaConclusionReason string

const (
	QuotaJustReset      QuotaConclusionReason = "just_reset"
	QuotaTooFewReadings QuotaConclusionReason = "too_few_readings"
)

// QuotaConclusionState is the one statement about all windows of a subscription (#4253), in priority order.
type QuotaConclusionState string

const (
	QuotaConclusionUsedUp      QuotaConclusionState = "used_up"
	QuotaConclusionModelUsedUp QuotaConclusionState = "model_used_up"
	QuotaConclusionRunsOut     QuotaConclusionState = "runs_out"
	QuotaConclusionCannotTell  QuotaConclusionState = "cannot_tell"
	QuotaConclusionLasts       QuotaConclusionState = "lasts"
)

// QuotaSpanUnit is the unit a span before a reset is told in.
type QuotaSpanUnit string

const (
	QuotaSpanHours QuotaSpanUnit = "hours"
	QuotaSpanDays  QuotaSpanUnit = "days"
)

type DisplayEventKind string

const (
	EventReset     DisplayEventKind = "reset"
	EventRestore   DisplayEventKind = "restore"
	EventOverage   DisplayEventKind = "overage"
	EventForecast  DisplayEventKind = "forecast"
	EventAnnounced DisplayEventKind = "announced"
	EventConfirmed DisplayEventKind = "confirmed"
)

type DisplayEventStatus string

const (
	EventMeasured DisplayEventStatus = "confirmed"
	EventEstimate DisplayEventStatus = "estimated"
	EventPending  DisplayEventStatus = "announced"
)
