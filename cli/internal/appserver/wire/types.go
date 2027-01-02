// SPDX-License-Identifier: MIT
package wire

import (
	"encoding/json"
	"slices"
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

const ProtocolVersion = "1.0"
const JSONRPC = "2.0"
const MaxRefreshScopes = 128
const PluginInstallTimeout = 2 * time.Minute

// Limits bound admission and memory independently of provider implementations.
const (
	MaxFrameBytes             = 8 << 20
	MaxRequests               = 16
	MaxQueries                = 2
	MaxCredentialsPerProvider = 1
	MaxDataMessages           = 64
	MaxControlMessages        = 256
	MaxControlBytes           = 4 << 20
	WriteTimeout              = 10 * time.Second
	RequestTimeout            = 30 * time.Second
)

// ID preserves a caller's integer or string without a float64 round trip.
type ID = json.RawMessage

type Request struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      ID              `json:"id,omitempty" null:"forbidden"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty" null:"distinct"`
}

type Envelope[T any] struct {
	SessionID         string   `json:"sessionId"`
	StoreEpoch        string   `json:"storeEpoch"`
	ConsentGeneration uint64   `json:"consentGeneration"`
	Scopes            []string `json:"scopes,omitempty" null:"coalesced"`
	Data              T        `json:"data"`
}

type Success[T any] struct {
	JSONRPC string      `json:"jsonrpc"`
	ID      ID          `json:"id"`
	Result  Envelope[T] `json:"result"`
}

type Notification[T any] struct {
	JSONRPC string      `json:"jsonrpc"`
	Method  string      `json:"method"`
	Params  Envelope[T] `json:"params"`
}

type ErrorContext struct {
	SessionID         string  `json:"sessionId"`
	StoreEpoch        *string `json:"storeEpoch,omitempty" null:"coalesced"`
	ConsentGeneration *uint64 `json:"consentGeneration,omitempty" null:"coalesced"`
}

type RPCError struct {
	Code    int          `json:"code"`
	Message string       `json:"message"`
	Data    ErrorContext `json:"data"`
}

type Failure struct {
	JSONRPC string   `json:"jsonrpc"`
	ID      ID       `json:"id" null:"coalesced"`
	Error   RPCError `json:"error"`
}

type InitializeParams struct {
	SessionID       string   `json:"sessionId"`
	ProtocolVersion string   `json:"protocolVersion"`
	AppVersion      string   `json:"appVersion"`
	Capabilities    []string `json:"capabilities"`
	// Signals: what the app saw before this engine started, a wake or a lost network.
	Signals []SystemSignal `json:"signals,omitempty" schema:"maxItems=4" null:"forbidden"`
	// DoNotRead: the subscriptions hidden in the app, known before the first automatic read. Absent: read as usual.
	DoNotRead *ReadExclusions `json:"doNotRead,omitempty" null:"forbidden"`
}

// MaxReadExclusions is as many hidden subscriptions as the app's settings can hold.
const MaxReadExclusions = 1000

// ReadExclusions names the subscriptions the engine starts no account read for, by the app's member id. It replaces
// the earlier list, lasts for this session and never changes a row.
type ReadExclusions struct {
	Members []string `json:"members" schema:"maxItems=1000"`
}

// SystemSignal is a fact the app observed. The engine decides what it means for reads (D791).
type SystemSignal struct {
	Kind  SystemSignalKind `json:"kind"`
	AgoMs int64            `json:"agoMs"`
}

type InitializeResult struct {
	ProtocolVersion string   `json:"protocolVersion"`
	ServerVersion   string   `json:"serverVersion"`
	Capabilities    []string `json:"capabilities"`
}

type Empty struct{}

type CancelParams struct {
	ID ID `json:"id"`
}

type RowsSnapshot struct {
	Sequence   uint64         `json:"sequence"`
	Projection RowsProjection `json:"projection"`
}

// RowsProjection excludes consent context, which belongs only in Envelope.
// The standalone desktop projection retains its independent legacy contract.
type RowsProjection struct {
	DesktopNotices   *[]DesktopNotice      `json:"desktopNotices,omitempty" schema:"maxItems=128" null:"forbidden"`
	PublicationState PublicationCacheState `json:"publicationState,omitempty" null:"forbidden"`
	ResetEvents      *[]rows.ResetEvent    `json:"resetEvents,omitempty" null:"forbidden"`
	Unread           *UnreadState          `json:"unread,omitempty" null:"forbidden"`
	// Forecasts is present only for a client that negotiated cockpitForecastV1, so the App can
	// notify while the cockpit is closed.
	Forecasts   *[]CockpitForecast `json:"forecasts,omitempty" schema:"maxItems=128" null:"forbidden"`
	RowsVersion int                `json:"rowsVersion"`
	Rows        []rows.Row         `json:"rows"`
	RowsSummary rows.RowsSummary   `json:"rowsSummary"`
}

func ProjectWithEvents(value rows.Projection, events *[]rows.ResetEvent, enabled bool, sourceEnabled ...bool) RowsProjection {
	expose := len(sourceEnabled) > 0 && sourceEnabled[0]
	members := len(sourceEnabled) > 1 && sourceEnabled[1]
	today := len(sourceEnabled) > 3 && sourceEnabled[3]
	api := len(sourceEnabled) > 6 && sourceEnabled[6]       // after the fallback flag (D544 follows resetEventFallbackV1)
	deadlines := len(sourceEnabled) > 7 && sourceEnabled[7] // Q1 windowDeadlinesV1 follows apiAccountsV1
	display := len(sourceEnabled) > 8 && sourceEnabled[8]   // Q2 quotaDisplayV1 follows windowDeadlinesV1
	refill := len(sourceEnabled) > 9 && sourceEnabled[9]
	expiry := len(sourceEnabled) > 10 && sourceEnabled[10]     // windowExpiryV1 follows widgetRefillV1
	localUsage := len(sourceEnabled) > 11 && sourceEnabled[11] // localUsageV1 follows windowExpiryV1
	lastCause := len(sourceEnabled) > 12 && sourceEnabled[12]  // lastCauseV1 follows localUsageV1
	causes := len(sourceEnabled) > 14 && sourceEnabled[14]     // causeFactsV1 follows resetArrivalsV1
	speeds := len(sourceEnabled) > 15 && sourceEnabled[15]     // liveSpeedV1 follows causeFactsV1
	conclusion := len(sourceEnabled) > 16 && sourceEnabled[16] // quotaConclusionV1 follows liveSpeedV1
	result := project(value, expose, members, today, api, deadlines, display, refill, expiry, localUsage, lastCause, causes, speeds, conclusion)
	if len(sourceEnabled) > 4 && sourceEnabled[4] {
		forecasts := ProjectForecasts(value, func(string) bool { return true }, time.Now())
		result.Forecasts = &forecasts
	}
	if enabled {
		if events != nil {
			// A negotiated client always gets an array: an empty list is [], never null
			// (the schema and the Swift decoder reject null; macrev2-1484-2).
			base := *events
			if base == nil {
				base = []rows.ResetEvent{}
			}
			projected := ProjectResetEvents(base, len(sourceEnabled) > 2 && sourceEnabled[2], len(sourceEnabled) > 13 && sourceEnabled[13])
			if !(len(sourceEnabled) > 5 && sourceEnabled[5]) {
				projected = WithoutFallbackEvents(projected)
			}
			result.ResetEvents = &projected
		}
	}
	return result
}

// WithoutFallbackEvents drops AIhot-reported events for a client that did not declare
// resetEventFallbackV1; they are never sent as publication events.
func WithoutFallbackEvents(events []rows.ResetEvent) []rows.ResetEvent {
	out := make([]rows.ResetEvent, 0, len(events))
	for _, e := range events {
		if e.Source.Kind != "aihot-fallback" {
			out = append(out, e)
		}
	}
	return out
}

// ProjectResetEvents gates the two additive fields independently. Never edit
// the shared view, which can also serve a client with different capabilities.
func ProjectResetEvents(events []rows.ResetEvent, links, arrivals bool) []rows.ResetEvent {
	if links && arrivals {
		return events
	}
	out := append([]rows.ResetEvent{}, events...)
	for i := range out {
		if !links {
			out[i].Source.Links = nil
		}
		if !arrivals {
			out[i].Arrivals = nil
		}
	}
	return out
}

func Project(value rows.Projection) RowsProjection {
	return project(value, false, false, false, false, false, false, false, false, false, false, false, false, false)
}

// project removes the additive fields a client did not negotiate. Without apiAccountsV1 (D544) an API
// account loses its kind and baseline, so an older app (whose decoders refuse unknown keys) reads it as
// the plain balance-only account it showed before. Without windowDeadlinesV1 (Q1) the per-window and
// per-wallet display deadlines and next-change instants are removed, for the same reason. Without
// quotaDisplayV1 (Q2) the rows and accounts lose their display object. Without windowExpiryV1 a one-time grant
// loses its expiry and reads as a window with no known reset, never as one that resets on that date.
// Without localUsageV1 a row loses its local usage state. Without lastCauseV1 a paused row loses the
// code of its last cause; its sentence still names it. Without causeFactsV1 (#3313) a reason loses its class and a
// failure keeps its code and time only. Without liveSpeedV1 (#4254) an account loses its live speed.
// Without quotaConclusionV1 (#4253) accounts and their display entries lose the conclusion.
func project(value rows.Projection, expose, members, today, api, deadlines, display, refill, expiry, localUsage, lastCause, causes, speeds, conclusion bool) RowsProjection {
	result := RowsProjection{RowsVersion: value.RowsVersion, Rows: append([]rows.Row{}, value.Rows...), RowsSummary: value.RowsSummary}
	if expose && members && today && api && deadlines && display && refill && expiry && localUsage && lastCause && causes && speeds && conclusion {
		return result
	}
	if !causes {
		result.RowsSummary.Reason.Class = ""
	}
	for i := range result.Rows {
		if !members {
			result.Rows[i].RefreshNotBefore = nil
		}
		if !display {
			result.Rows[i].QuotaDisplay = nil
		}
		if !localUsage {
			result.Rows[i].LocalUsage = ""
		}
		if !lastCause {
			result.Rows[i].Reason.LastCause = ""
		}
		if !causes {
			result.Rows[i].Reason.Class = ""
			if after := result.Rows[i].StateAfterExpiry; after != nil {
				state := *after
				state.Reason.Class = ""
				result.Rows[i].StateAfterExpiry = &state
			}
		}
		result.Rows[i].Accounts = append([]rows.Account{}, result.Rows[i].Accounts...)
		for j := range result.Rows[i].Accounts {
			account := &result.Rows[i].Accounts[j]
			if !today {
				account.Today = nil
			}
			if !speeds {
				account.LiveSpeed = nil
			}
			if last := account.LastFailure; !causes && last != nil {
				account.LastFailure = &rows.Failure{Code: last.Code, At: last.At}
			}
			if !refill {
				account.WidgetRefill = nil
			}
			if !display {
				account.QuotaDisplay = nil
			}
			if !display || !conclusion {
				account.QuotaConclusionPreview = nil
				account.QuotaDisplay = withoutConclusions(account.QuotaDisplay)
			}
			if !api {
				account.Kind = ""
				if account.Credits != nil && (account.Credits.Baseline != nil || account.Credits.BaselineSince != nil) {
					credits := *account.Credits
					credits.Baseline, credits.BaselineSince = nil, nil
					account.Credits = &credits
				}
			}
			if !members {
				account.RefreshNotBefore = nil
			}
			if !deadlines {
				account.NextChangeAt = nil
				if account.Credits != nil && (account.Credits.ObservedAt != nil || account.Credits.DisplayUntil != nil) {
					credits := *account.Credits
					credits.ObservedAt, credits.DisplayUntil = nil, nil
					account.Credits = &credits
				}
			}
			if !expose || !deadlines || !expiry {
				account.Windows = append([]rows.Window{}, account.Windows...)
				for k := range account.Windows {
					if !expose {
						account.Windows[k].Source = nil
					}
					if !expiry {
						account.Windows[k].ExpiresAt = nil
					}
					if !deadlines {
						account.Windows[k].DisplayUntil, account.Windows[k].DisplayEnds, account.Windows[k].NextChangeAt = nil, "", nil
					}
				}
			}
		}
	}
	return result
}

// withoutConclusions copies a timeline, so the shared snapshot keeps its conclusions for other clients.
func withoutConclusions(timeline []rows.QuotaDisplay) []rows.QuotaDisplay {
	out := slices.Clone(timeline)
	for i := range out {
		out[i].Conclusion = nil
		out[i].Windows = slices.Clone(out[i].Windows)
		for j := range out[i].Windows {
			out[i].Windows[j].Conclusion = nil
		}
	}
	return out
}

type ConsentScope struct {
	Scope          string               `json:"scope"`
	Tool           string               `json:"tool"`
	Route          rows.Route           `json:"route"`
	Detected       bool                 `json:"detected"`
	Retired        bool                 `json:"retired"`
	State          ConsentState         `json:"state"`
	DefaultCheck   bool                 `json:"defaultCheck"`
	Keychain       *KeychainChoice      `json:"keychain" null:"coalesced"`
	CleanupPending bool                 `json:"cleanupPending"`
	Disabled       *ScopeDisabledReason `json:"disabledReason,omitempty" null:"coalesced"`
	// HistoryKept reports recorded local usage that Remove would keep on this Mac.
	HistoryKept bool `json:"historyKept,omitempty" null:"coalesced"`
}

type FirstRunUsage struct {
	Title       rows.Text            `json:"title"`
	Quota       rows.Text            `json:"quota"`
	Usage       rows.Text            `json:"usage"`
	ToolHistory map[string]rows.Text `json:"toolHistory"`
	AfterDone   *rows.Text           `json:"afterDone,omitempty" null:"coalesced"`
}

// ReaderRouteFact contains only reviewed route and permission metadata.
type ReaderRouteFact struct {
	Route    string `json:"route" schema:"pattern=^(pasted-key|saved-login|history|api-key|stored-key)$"`
	Scope    string `json:"scope" schema:"pattern=^[a-z0-9_.]+$,maxLength=96"`
	Consent  string `json:"consent" schema:"pattern=^(unset|granted|denied|outdated)$"`
	Presence string `json:"presence" schema:"pattern=^(present|absent|unknown)$"`
	Admitted bool   `json:"admitted"`
	Reason   string `json:"reason" schema:"pattern=^(ready|not_detected|not_selected|last_login_expired|consent_required|consent_denied|consent_outdated|keychain_required|native_off|privacy_off|privacy_passive|history_off|cleanup_pending|file_unreadable|no_key|not_admitted|not_verified)$"`
}

type ConsentFacts struct {
	ReaderRoutes  []ReaderRouteFact `json:"readerRoutes,omitempty" schema:"maxItems=8" null:"coalesced"`
	TextVersion   int               `json:"consentTextVersion"`
	Scopes        []ConsentScope    `json:"scopes"`
	FirstRunUsage *FirstRunUsage    `json:"firstRunUsage,omitempty" null:"coalesced"`
}

type ConsentGrantParams struct {
	RequestID        string                    `json:"requestId"`
	ExpectStoreEpoch string                    `json:"expectStoreEpoch"`
	ExpectGeneration uint64                    `json:"expectGeneration"`
	TextVersion      int                       `json:"consentTextVersion"`
	Allow            []string                  `json:"allow"`
	Deny             []string                  `json:"deny"`
	StopHistory      []string                  `json:"stopHistory,omitempty" null:"coalesced"`
	Forget           []string                  `json:"forget,omitempty" null:"coalesced"`
	Keychain         map[string]KeychainChoice `json:"keychain,omitempty" null:"coalesced"`
	// Partial (partialGrantV1) saves every tool that can be admitted; the receipt names the others.
	Partial bool `json:"partial,omitempty" null:"coalesced"`
}

// ConsentRefusal is one tool whose allowed scopes a partial grant did not save.
type ConsentRefusal struct {
	Tool   string `json:"tool" schema:"pattern=^[a-z0-9_-]+$,maxLength=64"`
	Reason string `json:"reason" schema:"pattern=^(unknown_tool|unknown_scope|reader_unavailable|policy_pending|keychain_not_supported)$"`
}

// ConsentReceipt's response envelope carries the transaction's committed
// (storeEpoch,consentGeneration). CommittedGeneration equals that envelope's
// generation, including cleanup_pending and replay, even if the store advances.
type ConsentReceipt struct {
	RequestID           string      `json:"requestId"`
	Committed           bool        `json:"committed"`
	CommittedGeneration *uint64     `json:"committedGeneration" null:"coalesced"`
	CleanupPending      []string    `json:"cleanupPending,omitempty" null:"coalesced"`
	Code                ReceiptCode `json:"code"`
	// Refused is set only for a partial grant. With nothing left to save, Committed is false and Code is "rejected".
	Refused []ConsentRefusal `json:"refused,omitempty" null:"coalesced"`
}

type CredentialRequest struct {
	OperationID string `json:"operationId"`
	Provider    string `json:"provider"`
	Scope       string `json:"scope"`
	Interactive bool   `json:"interactive"`
}

// CredentialResult is the sole token-bearing DTO. Never format it in an error,
// log, diagnostic or persisted receipt. A token is legal only for OutcomeOK.
type CredentialResult struct {
	OperationID string            `json:"operationId"`
	Outcome     CredentialOutcome `json:"outcome"`
	AccessToken *string           `json:"accessToken,omitempty" null:"forbidden"`
	ExpiresAt   *time.Time        `json:"expiresAt,omitempty" null:"coalesced"`
}

type RefreshMember struct {
	RowID           string     `json:"rowId"`
	Route           rows.Route `json:"route"`
	SubscriptionRef string     `json:"subscriptionRef,omitempty" schema:"pattern=^[a-f0-9]{16}$,maxLength=16" null:"forbidden"`
	AccountLocator  string     `json:"accountLocator,omitempty" schema:"pattern=^[a-f0-9]{16}$,maxLength=16" null:"forbidden"`
}

type MemberRefreshResult struct {
	Outcome   MemberRefreshOutcome `json:"outcome"`
	NotBefore *time.Time           `json:"notBefore,omitempty" null:"forbidden"`
	Reason    *MemberRefreshReason `json:"reason,omitempty" null:"forbidden"`
}

type RefreshRequestParams struct {
	Member *RefreshMember `json:"member,omitempty" null:"forbidden"`
	Scopes []string       `json:"scopes,omitempty" schema:"maxItems=128,uniqueItems=true" null:"coalesced"`
}

type RefreshScheduled struct {
	Scope          string                 `json:"scope"`
	At             time.Time              `json:"at"`
	DisabledReason *RefreshDisabledReason `json:"disabledReason,omitempty" null:"coalesced"`
}

type HistoryQueryParams struct {
	Kind   HistoryKind `json:"kind"`
	Tool   string      `json:"tool"`
	Ref    string      `json:"ref,omitempty" schema:"pattern=^[a-f0-9]{16}$,maxLength=16" null:"forbidden"`
	Cursor string      `json:"cursor,omitempty" null:"forbidden"`
	Limit  int         `json:"limit" schema:"minimum=1,maximum=500"`
}

type HistoryItem struct {
	At     time.Time `json:"at"`
	Model  *string   `json:"model" null:"coalesced"`
	Tokens *int64    `json:"tokens" null:"coalesced"`
	Window *string   `json:"window" null:"coalesced"`
	Value  *float64  `json:"value" null:"coalesced"`
}

type HistoryPage struct {
	Items      []HistoryItem `json:"items"`
	NextCursor string        `json:"nextCursor,omitempty" null:"coalesced"`
}

type RefreshDecision struct {
	AgoSeconds int64                  `json:"agoSeconds" schema:"minimum=0"`
	Scope      RefreshDecisionScope   `json:"scope"`
	Outcome    RefreshDecisionOutcome `json:"outcome"`
	Reason     RefreshDecisionReason  `json:"reason"`
}

type Diagnostics struct {
	RefreshDecisions *[]RefreshDecision `json:"refreshDecisions,omitempty" schema:"maxItems=20" null:"forbidden"`
	ProtocolVersion  string             `json:"protocolVersion"`
	ServerVersion    string             `json:"serverVersion"`
	UptimeSeconds    int64              `json:"uptimeSeconds"`
	Scopes           []ScopeDiag        `json:"scopes"`
	LastErrorClass   string             `json:"lastErrorClass,omitempty" null:"coalesced"`
}

type ScopeDiag struct {
	Scope     string     `json:"scope"`
	State     rows.State `json:"state"`
	Code      rows.Code  `json:"code"`
	LastRead  *time.Time `json:"lastRead" null:"coalesced"`
	NextDueAt *time.Time `json:"nextDueAt" null:"coalesced"`
}

// Health contains codes only; provider error strings and credentials are excluded.
type Health struct {
	State HealthState `json:"state"`
	Code  string      `json:"code"`
}

// PluginInstallParams selects one fixed host integration. Offline plans the
// same commands without process lookup or execution.
type PluginInstallParams struct {
	Tool    PluginTool `json:"tool"`
	Offline bool       `json:"offline,omitempty" null:"coalesced"`
}

// ReaderKeyParams is the input of every readerkey/* method (D90). Key is a secret on the wire, like
// credentials/result and ReaderKeyHandoff: empty means "the stored key" for test and is ignored by
// the methods that need none (remove, status, handoff, moved, kept); set needs it. Region is "none" for providers without a choice. The key is
// never echoed: see ReaderKeyParams.String and LogValue.
type ReaderKeyParams struct {
	Provider ReaderKeyProvider `json:"provider"`
	Region   ReaderKeyRegion   `json:"region"`
	Key      string            `json:"key" schema:"maxLength=4096"`
}

// ReaderKeyHandoff is the output of readerkey/handoff (P2-54): the key the file holds, given to the
// app once per session so that it can move it into the Keychain. An empty key: nothing to move.
type ReaderKeyHandoff struct {
	SchemaVersion int               `json:"schemaVersion" schema:"minimum=1,maximum=1"`
	Provider      ReaderKeyProvider `json:"provider"`
	Region        ReaderKeyRegion   `json:"region"`
	Key           string            `json:"key" schema:"maxLength=4096"`
}

// ReaderKeyResult is the output of the other readerkey/* methods. It never carries the key.
type ReaderKeyResult struct {
	SchemaVersion int               `json:"schemaVersion" schema:"minimum=1,maximum=1"`
	Provider      ReaderKeyProvider `json:"provider"`
	Region        ReaderKeyRegion   `json:"region"`
	Present       bool              `json:"present"`
	// InKeychain (P2-54): the app holds the key in its Keychain item; the engine's file does not.
	InKeychain bool `json:"inKeychain"`
	// OtherKeyFound (owner 2026-11-14): the entered key is in use and a different key was also detected.
	OtherKeyFound bool `json:"otherKeyFound"`
	// Refused (#2986): the provider refused the key saved now. It stays saved until it is replaced or removed, also
	// while another source supplies the reading. Absent: not refused, or an engine that does not say.
	Refused bool `json:"refused,omitempty" null:"forbidden"`
	// Unusable (#4291): the saved entry holds no key that can be sent, so no provider refused it. Refused is set too, for
	// the same way out. Absent: the entry holds a key, or an engine that does not say.
	Unusable bool `json:"unusable,omitempty" null:"forbidden"`
	// SavedGeneration (#4292): the count of the last save the engine recorded for this entry; 0 without an entry or a
	// count. It changes with every recorded save, also of the same region, so an app that lost the reply to a save
	// compares it with the value before. Absent: the record cannot be read, or an engine that does not say.
	SavedGeneration *uint64          `json:"savedGeneration,omitempty" null:"forbidden"`
	Outcome         ReaderKeyOutcome `json:"outcome"`
}

// HistoryImportStartParams starts the local usage-history import (metadata only, from the
// harness logs on this machine). Days is 7, 30 or 90 (1..371 accepted); FirstRun marks the import
// that follows the first-run consent, which runs once.
type HistoryImportStartParams struct {
	Days     int  `json:"days" schema:"minimum=1,maximum=371"`
	FirstRun bool `json:"firstRun"`
}

// HistoryImportSource is one source's outcome; it carries no path or id.
type HistoryImportSource struct {
	Source string                    `json:"source"`
	Status HistoryImportSourceStatus `json:"status"`
	Reason string                    `json:"reason,omitempty" null:"forbidden"`
	Turns  int                       `json:"turns" schema:"minimum=0"`
}

// HistoryImportCoverage is what imported.json covers for one source, in local days.
type HistoryImportCoverage struct {
	Source  string `json:"source"`
	From    string `json:"from"`
	Through string `json:"through"`
	Rows    int    `json:"rows" schema:"minimum=0"`
}

// HistoryImportStatus is the read-only progress and state of the import. Files counts log files
// read so far of those to read; it never names one.
type HistoryImportStatus struct {
	SchemaVersion int                     `json:"schemaVersion" schema:"minimum=1,maximum=1"`
	Phase         HistoryImportPhase      `json:"phase"`
	Days          int                     `json:"days" schema:"minimum=0,maximum=371"`
	FilesDone     int                     `json:"filesDone" schema:"minimum=0"`
	FilesTotal    int                     `json:"filesTotal" schema:"minimum=0"`
	FirstRunDone  bool                    `json:"firstRunDone"`
	ImportedRows  int                     `json:"importedRows" schema:"minimum=0"`
	Coverage      []HistoryImportCoverage `json:"coverage"`
	Sources       []HistoryImportSource   `json:"sources"`
	// Revision changes exactly when an import operation that can change imported history ends: a run
	// settling (done, cancelled or failed) or a removal. It counts from 0 per engine process. A client
	// that refreshes imported-history views on a new revision never misses a fast run whose start
	// reply is already done. Older engines omit it.
	Revision *int `json:"revision,omitempty" null:"coalesced" schema:"minimum=0"`
}
