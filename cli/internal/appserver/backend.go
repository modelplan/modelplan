// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"errors"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// Stamp is the indivisible consent context. Generation is ordered only within
// Epoch. Backends capture it under the shared store's lock, never synthesize it.
type Stamp struct {
	Epoch      string
	Generation uint64
}

// View is immutable after return. The backend owns admission, reader locks,
// publication fencing and shared budgets; the server never rebuilds permission.
type View struct {
	Publication               *digest.Digest             // immutable verified revision for all view projections
	PublicationState          wire.PublicationCacheState // absent, rejected, stale or current
	QuotaReport               quota.Report
	PublicModels              []digest.Model
	PublicCheckedAt           time.Time                 // from the publication that supplied the models and prices
	PublicMultipliers         []digest.MultiplierWindow // the same publication's multiplier windows (DeepSeek off-peak, D543)
	PublicSpeedTiers          []digest.SpeedTier        // the same publication's speed tiers (API price multipliers, WP-06)
	Stamp                     Stamp
	Projection                rows.Projection
	unreadCache               string
	Unread                    *wire.UnreadState // captured with the projection by BoundView
	ActivityObserved          bool              // this view uses the engine activity observer for adapted tools
	ResetEvents               *[]rows.ResetEvent
	DroppedResetConfirmations int
	Scopes                    []string
	Consent                   wire.ConsentFacts
	Diagnostics               []wire.ScopeDiag
	Health                    wire.Health
	accountTodayDeadline      time.Time // server scheduling only, outside the wire snapshot
	liveSpeedDeadline         time.Time // the same, for the accounts' live speed
	quotaProjectedAt          time.Time
}

type GrantResult struct {
	Stamp   Stamp
	Receipt wire.ConsentReceipt
	// Interactive needs originate only in the explicit Keychain grant action.
	Credentials []CredentialNeed
}

type CredentialNeed struct {
	Provider    string
	Scope       string
	Interactive bool

	// The engine records the refresh trigger on the operation before opening it.
	manualRefresh bool
}

// Backend is U3's seam to the shared U2 consent/read-state implementation. Get
// must return a generation-fenced snapshot; Grant commits and stores receipts
// before returning, and replays by (epoch,requestId). Committed operations must
// return their receipt even when cancellation/cleanup follows the commit.
// Changes is level-triggered: coalescing is allowed because Get rereads current
// state. All methods must honor ctx and must not log raw errors or credentials.
type Backend interface {
	Get(context.Context) (View, error)
	Publish(context.Context, Stamp, func() error) error
	Grant(context.Context, wire.ConsentGrantParams) (GrantResult, error)
	Changes(context.Context) <-chan struct{}
}

// CredentialReceiver performs the U2 admission/fence and budget check again
// before using a credential. The token stays in memory and is never persisted.
type CredentialReceiver interface {
	AcceptCredential(context.Context, Stamp, CredentialNeed, wire.CredentialResult) error
}

// Capabilities lets a backend advertise only what its production wiring proves.
type Capabilities interface{ Capabilities() []string }

type ProtocolError struct{ Code int }

// StampReader is a backend that can tell its current consent fence without building a view
// (WP-17). Every committed consent change moves the fence, so a request that read under one
// stamp can confirm it still holds without reading everything again.
type StampReader interface {
	CurrentStamp(context.Context) (Stamp, error)
}

func (e ProtocolError) Error() string { return wire.ErrorName(e.Code) }
func errorCode(err error) int {
	var protocol ProtocolError
	if errors.As(err, &protocol) {
		switch protocol.Code {
		case wire.CodeInvalidParams, wire.CodeConsentStale, wire.CodeConsentRejected, wire.CodeRequestMismatch, wire.CodeConsentChanged, wire.CodeCredentialRejected, wire.CodeHistoryUnavailable, wire.CodeCursorStale, wire.CodeBusy:
			return protocol.Code
		}
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return wire.CodeCanceled
	}
	return wire.CodeInternal
}

// UnavailableBackend is the inert fallback when the shared store cannot be
// opened. It reads/writes no home, reports degraded health, advertises no consent
// or credential capability, and never substitutes a second consent store.
type UnavailableBackend struct{}

func (UnavailableBackend) Get(context.Context) (View, error) {
	return View{Stamp: Stamp{Epoch: "unavailable"}, Projection: rows.Build(rows.Input{Now: time.Now(), ReadersOff: true}), Consent: wire.ConsentFacts{TextVersion: consent.TextVersion, Scopes: []wire.ConsentScope{}}, Diagnostics: []wire.ScopeDiag{}, Health: wire.Health{State: wire.HealthDegraded, Code: "consent_unavailable"}}, nil
}
func (UnavailableBackend) Grant(context.Context, wire.ConsentGrantParams) (GrantResult, error) {
	return GrantResult{}, ProtocolError{wire.CodeInternal}
}
func (UnavailableBackend) Changes(context.Context) <-chan struct{} { return nil }
func (UnavailableBackend) Capabilities() []string                  { return []string{"rows", "diagnostics"} }

func (UnavailableBackend) Publish(ctx context.Context, stamp Stamp, write func() error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if stamp != (Stamp{Epoch: "unavailable"}) {
		return ProtocolError{wire.CodeConsentChanged}
	}
	return write()
}

// responseContextError preserves the authoritative context of a rejected
// mutation independently of the asynchronous rows/consent watcher.
type responseContextError struct {
	err   error
	stamp Stamp
}

func (e responseContextError) Error() string { return e.err.Error() }
func (e responseContextError) Unwrap() error { return e.err }

type sessionContextKey struct{}

// SessionID returns the initialized pipe session bound by the core to a handler.
// Query cursors use it without exposing mutable Server state.
func SessionID(ctx context.Context) string {
	session, _ := ctx.Value(sessionContextKey{}).(string)
	return session
}

type boundViewKey struct{}

// BoundView is backend.Get for a query whose reply carries quota rows. Inside a server request the
// reminders of that same view are captured with it and go out with the reply, whatever a refresh
// changes while the rest of the reply is built (AUD-06). Outside a server request it is Get alone.
func BoundView(ctx context.Context, backend Backend) (View, error) {
	if read, ok := ctx.Value(boundViewKey{}).(func(context.Context) (View, error)); ok {
		return read(ctx)
	}
	return backend.Get(ctx)
}

// ResetEventsEnabled reports the capability negotiated by the current session.
// CapabilityResetEvents names the opt-in for public reset event projections.
const CapabilityResetEvents = "resetEvents"

type resetEventsContextKey struct{}

func ResetEventsEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(resetEventsContextKey{}).(bool)
	return enabled
}

// CapabilityResetEventFallbackV1 opts into reset events reported by the AIhot API while the
// publication is stale or failing (D559). Their source.kind is "aihot-fallback": a report that
// ModelPlan has not confirmed. Without the capability such events are never sent.
const CapabilityResetEventFallbackV1 = "resetEventFallbackV1"

// CapabilityResetArrivalsV1 opts into account-local evidence on reset events.
const CapabilityResetArrivalsV1 = "resetArrivalsV1"

type resetArrivalsContextKey struct{}

func ResetArrivalsEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(resetArrivalsContextKey{}).(bool)
	return enabled
}

// CapabilityResetEventLinksV1 opts into typed links on reset events.
const CapabilityResetEventLinksV1 = "resetEventLinksV1"

type resetEventLinksContextKey struct{}

func ResetEventLinksEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(resetEventLinksContextKey{}).(bool)
	return enabled
}

// CapabilityCockpitDetailsV1 opts in to the versioned local details projection.
const CapabilityCockpitDetailsV1 = "cockpitDetailsV1"

const CapabilityAccountTodayV1 = "accountTodayV1"

// CapabilityLiveSpeedV1 (#4254) opts in to the measured output speed: rows.Account.LiveSpeed and
// wire.CockpitSession.LiveSpeed.
const CapabilityLiveSpeedV1 = "liveSpeedV1"

type liveSpeedContextKey struct{}

func LiveSpeedEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(liveSpeedContextKey{}).(bool)
	return enabled
}

// CapabilityAPIAccountsV1 (D544) opts in to rows.Account.Kind "api" and rows.Credits.Baseline.
const CapabilityAPIAccountsV1 = "apiAccountsV1"

type apiAccountsContextKey struct{}

// CapabilityWindowDeadlinesV1 (Q1) opts in to the display deadlines: rows.Window.DisplayUntil/DisplayEnds/
// NextChangeAt, rows.Credits.ObservedAt/DisplayUntil and rows.Account.NextChangeAt.
const CapabilityWindowDeadlinesV1 = "windowDeadlinesV1"

type windowDeadlinesContextKey struct{}

func WindowDeadlinesEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(windowDeadlinesContextKey{}).(bool)
	return enabled
}

// CapabilityQuotaDisplayV1 (Q2) opts in to the one display object of a quota row: rows.Account.QuotaDisplay, and
// rows.Row.QuotaDisplay for a row without an account.
const CapabilityQuotaDisplayV1 = "quotaDisplayV1"

// CapabilityQuotaConclusionV1 (#4253) opts in to the one conclusion of a subscription, along with quotaDisplayV1:
// rows.QuotaDisplay.Conclusion and rows.Account.QuotaConclusionPreview.
const CapabilityQuotaConclusionV1 = "quotaConclusionV1"

type quotaConclusionContextKey struct{}

func QuotaConclusionEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(quotaConclusionContextKey{}).(bool)
	return enabled && QuotaDisplayEnabled(ctx)
}

// CapabilityDisplayMessagesV1 opts in to domain messages alongside bilingual compatibility text.
const CapabilityDisplayMessagesV1 = "displayMessagesV1"

// CapabilityDisplayEventsV1 opts in to account-scoped candidates on the cockpit quota timeline.
const CapabilityDisplayEventsV1 = "displayEventsV1"

type displayEventsContextKey struct{}

func DisplayEventsEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(displayEventsContextKey{}).(bool)
	return enabled && QuotaDisplayEnabled(ctx)
}

type displayMessagesContextKey struct{}

func DisplayMessagesEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(displayMessagesContextKey{}).(bool)
	return enabled
}

const CapabilityWidgetRefillV1 = "widgetRefillV1"

// CapabilityWindowExpiryV1 opts in to rows.Window.ExpiresAt, the end of a one-time grant that never resets.
const CapabilityWindowExpiryV1 = "windowExpiryV1"

type windowExpiryContextKey struct{}

func WindowExpiryEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(windowExpiryContextKey{}).(bool)
	return enabled
}

// CapabilityLocalUsageV1 opts in to rows.Row.LocalUsage, what is known of a tool's local usage records (#2991).
const CapabilityLocalUsageV1 = "localUsageV1"

type localUsageContextKey struct{}

func LocalUsageEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(localUsageContextKey{}).(bool)
	return enabled
}

// CapabilityLastCauseV1 opts in to rows.Reason.LastCause, how the last try of a paused row ended (#3001).
const CapabilityLastCauseV1 = "lastCauseV1"

type lastCauseContextKey struct{}

func LastCauseEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(lastCauseContextKey{}).(bool)
	return enabled
}

// CapabilityCauseFactsV1 opts in to the engine's facts of a cause (#3313): rows.Reason.Class, and Class, Text and NextStep
// of rows.Failure.
const CapabilityCauseFactsV1 = "causeFactsV1"

type causeFactsContextKey struct{}

func CauseFactsEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(causeFactsContextKey{}).(bool)
	return enabled
}

type quotaDisplayContextKey struct{}

func QuotaDisplayEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(quotaDisplayContextKey{}).(bool)
	return enabled
}

func APIAccountsEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(apiAccountsContextKey{}).(bool)
	return enabled
}

type accountTodayContextKey struct{}

func AccountTodayEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(accountTodayContextKey{}).(bool)
	return enabled
}

type cockpitDetailsContextKey struct{}

func CockpitDetailsEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(cockpitDetailsContextKey{}).(bool)
	return enabled
}

// CapabilityCockpitModelsV1 opts in to every published model's public data in the cockpit
// details, for the Model Map and the frontier. The three-model publication field is unchanged.
const CapabilityCockpitModelsV1 = "cockpitModelsV1"

type cockpitModelsContextKey struct{}

func CockpitModelsEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(cockpitModelsContextKey{}).(bool)
	return enabled
}

// CapabilityCockpitSessionsV1 opts in to the past seven days of recorded sessions in the cockpit
// details (details.recentSessions), for the Breakdown page's 7-day time view.
const CapabilityCockpitSessionsV1 = "cockpitSessionsV1"

type cockpitSessionsContextKey struct{}

func CockpitSessionsEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(cockpitSessionsContextKey{}).(bool)
	return enabled
}

// CapabilityCockpitPeaksV1 opts in to the declared plans' peak-rate windows in the cockpit details
// (details.peaks), for the alert list's peak-hours line.
const CapabilityCockpitPeaksV1 = "cockpitPeaksV1"

type cockpitPeaksContextKey struct{}

// CapabilityCockpitPublicationStateV1 opts in to publication cache status.
const CapabilityCockpitPublicationStateV1 = "cockpitPublicationStateV1"

type cockpitPublicationStateContextKey struct{}

func CockpitPublicationStateEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(cockpitPublicationStateContextKey{}).(bool)
	return enabled
}
func WithCockpitPublicationStateForTest(ctx context.Context) context.Context {
	return context.WithValue(ctx, cockpitPublicationStateContextKey{}, true)
}

const CapabilityCockpitPeakCalendarV1 = "cockpitPeakCalendarV1"

type cockpitPeakCalendarContextKey struct{}

func CockpitPeakCalendarEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(cockpitPeakCalendarContextKey{}).(bool)
	return enabled
}

// CapabilityCockpitVisibleScopeV1 opts in to CockpitQueryParams.HiddenSubscriptions: the comparison's "all" scope
// leaves out the subscriptions the App hides.
const CapabilityCockpitVisibleScopeV1 = "cockpitVisibleScopeV1"

type cockpitVisibleScopeContextKey struct{}

func CockpitVisibleScopeEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(cockpitVisibleScopeContextKey{}).(bool)
	return enabled
}

func CockpitPeaksEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(cockpitPeaksContextKey{}).(bool)
	return enabled
}

// WithCockpitSessionsForTest marks a context as negotiated for cockpitSessionsV1, for producer tests.
func WithCockpitSessionsForTest(ctx context.Context) context.Context {
	return context.WithValue(ctx, cockpitSessionsContextKey{}, true)
}

// CapabilityCockpitForecastV1 opts in to per-window forecasts in the cockpit details.
const CapabilityCockpitForecastV1 = "cockpitForecastV1"

// CapabilityForecastProducerV1 tells the App this engine produces forecasts, so
// Settings can offer the forecast notification kind.
const CapabilityForecastProducerV1 = "forecastProducerV1"

type cockpitForecastContextKey struct{}

func CockpitForecastEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(cockpitForecastContextKey{}).(bool)
	return enabled
}

// WindowSourcesEnabled reports the negotiated per-window provenance contract.
const CapabilityWindowSources = "windowSourcesV1"

type windowSourcesContextKey struct{}

func WindowSourcesEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(windowSourcesContextKey{}).(bool)
	return enabled
}

// MemberRefreshEnabled reports the negotiated member refresh contract.
const CapabilityMemberRefresh = "memberRefreshV1"

// CapabilityCredentialRecoveryV1 covers a temporary failure of the credential store (issue #2157):
// a client that declares it may answer credentials/request with temporarily_unavailable, and an
// engine that advertises it accepts that outcome and the unlock system signal.
const CapabilityCredentialRecoveryV1 = "credentialRecoveryV1"

// CapabilityKeySaveUnconfirmedV1 covers a pasted key whose save the app could not confirm (issue #4292):
// a client that declares it may answer a request for that key with save_unconfirmed, and an engine that
// advertises it accepts that outcome and gives the row its own cause.
const CapabilityKeySaveUnconfirmedV1 = "keySaveUnconfirmedV1"

// A pasted key is withheld by the app after a partial removal.
const CapabilityKeyRemovalUnfinishedV1 = "keyRemovalUnfinishedV1"

// CapabilityPartialGrantV1 says that consent/grant takes `partial` (issue #2984): the choices that can be
// admitted are saved and the receipt names each refused tool with its reason.
const CapabilityPartialGrantV1 = "partialGrantV1"

type memberRefreshContextKey struct{}

func MemberRefreshEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(memberRefreshContextKey{}).(bool)
	return enabled
}
