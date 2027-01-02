// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/modelplan/modelplan/cli/internal/idlework"
	"log"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/logindex"
	"github.com/modelplan/modelplan/cli/internal/publication"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/resetevents"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/snapshot"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/store"
)

// SharedConfig adapts the existing production constructors. It owns no parallel
// consent store, route catalogue, reader implementation or publication policy.
type SharedConfig struct {
	now func() time.Time
	// Reported receives the report the rows were just built from, at most once a minute, so
	// quota history is kept without a second read.
	Reported func(quota.Report, time.Time)
	// Activity is an admitted, cache-only observer, independent of quota refresh/rate.
	Activity         func(context.Context, consent.Admission, logindex.Ticket, time.Time) []rows.ActivityInput
	ResetPublication func() (*digest.Digest, store.State, error)
	// ResetFallback returns publication-shaped AIhot records while the publication is stale or
	// failing, nil otherwise, and never blocks (D559). Optional.
	ResetFallback func(d *digest.Digest, state store.State, err error, has func(row string) bool) []json.RawMessage
	// ResetFallbackWake reports the next instant the fallback needs a view built (the
	// publication turning stale, a feed's retry coming due) so an idle engine is woken for it,
	// once per distinct instant (A05). ok is false when there is none. Optional; cheap.
	ResetFallbackWake func() (at time.Time, ok bool)
	Detect            func() detect.Report
	// LaterInstalled records each detection report and returns the tools detected now that
	// were absent when this Mac's engine first looked (D238). Optional.
	LaterInstalled func(detect.Report) map[string]bool
	Paths          func(consent.Admission) quota.Paths
	WatchPaths     func(consent.Admission) quota.Paths // metadata-only watcher paths, if supplied
	// Ticket takes the history inventory's withdrawal ticket. Every caller takes exactly one
	// before it captures an admission and hands it to the paths, the Codex stamps and the
	// activity observer built for that admission (macrev2-1261-2). Nil: none (tests).
	Ticket func() logindex.Ticket
	// Cleanup is the fenced erasure hook: retries pass a guard (macrevb-1218-5); a foreground
	// commit calls it with a nil guard under the consent lock.
	Cleanup consent.Eraser
	// Granted runs after each committed, not replayed, consent change (optional); the history
	// import retry hangs off it (G3-112).
	Granted func()
	// ManualKeyPresent reports whether the user saved a manual key for a provider (D90). Optional.
	ManualKeyPresent  func(provider string) bool
	Offline, ReadOnly bool
}

// SetPublicationChanged registers fn to run when the watcher sees the shared publication state file change
// (another client synced or cleared a backoff). It must not block.
func (b *SharedBackend) SetPublicationChanged(fn func()) { b.publicationChanged.Store(&fn) }

func (b *SharedBackend) now() time.Time {
	if b.config.now != nil {
		return b.config.now()
	}
	return time.Now()
}

type SharedBackend struct {
	scheduler     atomic.Pointer[RefreshScheduler]
	quotaHolds    rows.QuotaWindowHolds
	widgetRefills widgetRefills
	activityMu    sync.Mutex
	activity      []rows.ActivityInput
	activityStamp Stamp
	activityBusy  atomic.Bool
	reportBusy    atomic.Bool
	cleanupBusy   atomic.Bool
	cleanupMu     sync.Mutex
	cleanupStop   atomic.Bool
	cleanupNext   atomic.Int64
	cleanupDelay  atomic.Int64
	reportMu      sync.Mutex // guards reportStopped, reportedAt and the start of a write
	reportStopped bool
	reports       sync.WaitGroup
	reportedAt    time.Time
	config        SharedConfig
	resetMemo     *resetevents.Memo
	fallbackMemo  *resetevents.Memo
	perfMemo      speed.PerfReadMemo
	todayDeadline atomic.Pointer[time.Time]
	changes       chan struct{}
	watchWake     chan struct{}
	// changeSeq counts every change notification; a view built under one count is not reused
	// after the next (WP-17).
	changeSeq atomic.Uint64
	once      sync.Once
	// Bound by the constructor before Serve. Credentials remain in the
	// scheduler's one-use memory callback and are never persisted here.
	CredentialSink  CredentialReceiver
	RefreshDeadline func(string) (time.Time, bool, bool)
	// WithholdFailures is the read schedule's say on which failures the rows show (spec #13).
	WithholdFailures func(*rows.Input, string)

	// publicationChanged wakes the app's publication scheduler (see SetPublicationChanged).
	publicationChanged atomic.Pointer[func()]
}

func NewSharedBackend(config SharedConfig) (*SharedBackend, error) {
	if config.Detect == nil || config.Paths == nil || config.Cleanup == nil {
		return nil, errors.New("backend_unavailable")
	}
	// Review 11-24 #9 (macrevb-1218-3): the read-only mode covers every consent read and lock
	// in this process (stamp, view, watcher, readers and publication), not only this constructor.
	consent.SetReadOnlyProcess(config.ReadOnly)
	var state consent.State
	var err error
	if config.ReadOnly {
		// Review 11-24 #9: a read-only client never migrates, backs up or locks the store. A
		// legacy store has no authoritative epoch yet, so it stays unavailable until a
		// writable launch migrates it.
		state, err = consent.ReadOnly(consent.Path())
		if err == nil && state.StoreEpoch == "" {
			err = errors.New("consent_unavailable")
		}
	} else {
		state, err = consent.EnsureStore(consent.Path())
	}
	if err != nil {
		return nil, err
	}
	b := &SharedBackend{config: config, resetMemo: resetevents.NewMemo(), fallbackMemo: resetevents.NewMemo(),
		changes: make(chan struct{}, 1), watchWake: make(chan struct{}, 1)}
	if !config.ReadOnly {
		// The watch loop retries owed erasures as soon as Serve starts. Waiting for
		// them here would add a separate lock deadline for each scope to initialize.
		// Engine-start migration: apply D240 (and close what v0.5.60's grant left open) before
		// any view or automatic refresh can admit a later-installed tool's runtime reader.
		b.allowLaterLocalLogs(context.Background())
	}
	return b, nil
}
func (b *SharedBackend) Capabilities() []string {
	caps := []string{"rows", "consent", "credentials", "diagnostics", "refreshDecisionsV1", CapabilityWindowSources, CapabilityCockpitDetailsV1, CapabilityAccountTodayV1, CapabilityLiveSpeedV1, CapabilityCockpitForecastV1, CapabilityForecastProducerV1, CapabilityCockpitHistoryV1, CapabilityCockpitDisplayCoverageV1, CapabilityCockpitLocalCountsV1, CapabilityCockpitModelsV1, CapabilityCockpitSessionsV1, CapabilityCockpitPeaksV1, CapabilityCockpitPeakCalendarV1, CapabilityCockpitPublicationStateV1, CapabilityCockpitVisibleScopeV1, CapabilityAPIAccountsV1, CapabilityWindowDeadlinesV1, CapabilityQuotaDisplayV1, CapabilityWidgetRefillV1, CapabilityWindowExpiryV1, CapabilityLocalUsageV1, CapabilityLastCauseV1, CapabilityCredentialRecoveryV1, CapabilityPartialGrantV1, CapabilityKeySaveUnconfirmedV1, CapabilityKeyRemovalUnfinishedV1}
	caps = append(caps, CapabilityCauseFactsV1, CapabilityDisplayMessagesV1, CapabilityDisplayEventsV1, CapabilityQuotaConclusionV1, CapabilityCockpitQuotaDaysV1)
	if b.config.ResetPublication != nil {
		caps = append(caps, CapabilityResetEvents, CapabilityResetEventLinksV1, CapabilityResetArrivalsV1)
	}
	if b.config.ResetFallback != nil {
		caps = append(caps, CapabilityResetEventFallbackV1)
	}
	return caps
}
func (b *SharedBackend) notify() {
	b.changeSeq.Add(1)
	select {
	case b.changes <- struct{}{}:
	default:
	}
}
func stampOf(f consent.Fence) Stamp { return Stamp{Epoch: f.StoreEpoch, Generation: f.Generation} }
func fenceOf(s Stamp) consent.Fence {
	return consent.Fence{StoreEpoch: s.Epoch, Generation: s.Generation}
}

func (b *SharedBackend) Publish(ctx context.Context, stamp Stamp, enqueue func() error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	called := false
	err := consent.PublishContext(ctx, fenceOf(stamp), func() error {
		called = true
		if err := ctx.Err(); err != nil {
			return err
		}
		return enqueue()
	})
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if called {
			return err
		}
		switch {
		case errors.Is(err, consent.ErrBusy):
			return ProtocolError{wire.CodeBusy}
		case errors.Is(err, consent.ErrChanged):
			return ProtocolError{wire.CodeConsentChanged}
		default:
			return err
		}
	}
	return nil
}

// CurrentStamp is the consent fence as it is now; no view is built (WP-17).
func (b *SharedBackend) CurrentStamp(ctx context.Context) (Stamp, error) {
	if err := ctx.Err(); err != nil {
		return Stamp{}, err
	}
	stamp := stampOf(consent.Capture().Fence())
	if stamp.Epoch == "" {
		return Stamp{}, ProtocolError{wire.CodeInternal}
	}
	return stamp, nil
}

func (b *SharedBackend) Get(ctx context.Context) (View, error) {
	if err := ctx.Err(); err != nil {
		return View{}, err
	}
	// The migration must finish before the view takes its ticket and admission.
	// Reuse its detection only for this Get and only under the same fence.
	before := consent.Capture().Fence()
	seq := b.changeSeq.Load()
	checked := b.allowLaterLocalLogs(ctx)
	ticket := takeTicket(b.config.Ticket) // before BuildStable captures the admission
	result := consent.BuildStable(func(admission consent.Admission) View {
		if admission.Fence() != before || b.changeSeq.Load() != seq {
			checked = nil
		}
		return b.buildView(admission, ticket, false, checked)
	}, func(admission consent.Admission) View {
		return b.buildView(admission, ticket, true, nil)
	})
	if ctx.Err() != nil {
		return View{}, ctx.Err()
	}
	if result.Stamp.Epoch == "" {
		return View{}, ProtocolError{wire.CodeInternal}
	}
	b.settleDisplay(&result)
	return result, nil
}

// settleDisplay applies the window hold first: the refill reads the window the held display object names.
func (b *SharedBackend) settleDisplay(view *View) {
	b.quotaHolds.Apply(&view.Projection, view.Stamp.Epoch, view.Stamp.Generation, view.quotaProjectedAt)
	b.widgetRefills.apply(&view.Projection, view.Stamp, view.quotaProjectedAt)
	view.quotaProjectedAt = time.Time{}
}

// allowLaterLocalLogs applies D240 (owner 2026-11-13): a tool installed after the first run
// has its local-log scopes allowed without a prompt, through the same grant path Settings
// uses, once, while the user has made no decision for that tool. Anything that needs the
// tool's saved login, its runtime or a network call stays opt-in (offered in the menu, D238):
// the same grant records those scopes as off when they would otherwise pass while undecided
// (#924), because the local-log grant's tool record would admit their readers.
// A failed or stale attempt is retried on the next view; until then buildView keeps the
// scopes it would close out of the refreshable list.
func (b *SharedBackend) allowLaterLocalLogs(ctx context.Context) *detect.Report {
	if b.config.LaterInstalled == nil || b.config.ReadOnly {
		return nil
	}
	report := b.config.Detect()
	later := b.config.LaterInstalled(report)
	if len(later) == 0 {
		return &report
	}
	// A later install can result in a grant. Recheck detection after it.
	admission := consent.Capture()
	if admission.Mode() == consent.Off {
		return nil
	}
	state := admission.State()
	if state.StoreEpoch == "" {
		return nil
	}
	scopes := consent.AutoLocalLogScopes(state, later)
	// Upgrade repair (sampling P1 on #955): CLI v0.5.60 allowed the local logs without the
	// denies below, so the tool record it wrote still admits that tool's runtime/account
	// readers. Close those for every later-installed tool whose local logs are already allowed.
	// Only undecided scopes are denied: every user choice (allow or deny) is a scope record,
	// which AutoLaterClosedScopes skips, and v0.5.60 never wrote one for these scopes. Once
	// recorded, the list is empty, so a second run writes nothing.
	deny := consent.AutoLaterClosedScopes(state, append(append([]string{}, scopes...), consent.LaterLocalLogScopes(state, later)...))
	if len(scopes) == 0 && len(deny) == 0 {
		return nil
	}
	request := "d240-local-logs-%d"
	if len(scopes) == 0 {
		request = "d240-close-later-%d"
	}
	// Persist the scope changes before exposing the view. Any erasure they owe is
	// picked up by the watch loop, alongside cleanup owed from earlier launches.
	_, _ = b.grant(ctx, wire.ConsentGrantParams{RequestID: fmt.Sprintf(request, state.Generation), ExpectStoreEpoch: state.StoreEpoch,
		ExpectGeneration: state.Generation, TextVersion: consent.TextVersion, Allow: scopes, Deny: deny}, nil)
	return nil
}

// withSavedKeys adds what an older key file without an index says (#4291): a tool with a saved key, or with one
// that may be there, is detected like one with a key in the environment, so its row and its choice are not hidden.
// waiting holds the providers whose reading waits for the user's decision, each with the scope that decides.
func withSavedKeys(report detect.Report, p quota.Paths, admission consent.Admission) (detect.Report, map[string]string) {
	waiting := quota.SavedKeysWaiting(p, admission)
	report.Tools = append([]detect.Tool{}, report.Tools...)
	for i := range report.Tools {
		tool := &report.Tools[i]
		tool.Detected = tool.Detected || waiting[rows.CanonicalTool(tool.ProviderID)] != "" || quota.OlderManualKeyHeld(p.Cache, tool.ProviderID)
	}
	return report, waiting
}

func (b *SharedBackend) buildView(admission consent.Admission, ticket logindex.Ticket, changed bool, checked *detect.Report) View {
	idlework.View()
	p := withTicket(b.paths(admission), ticket)
	var installed detect.Report
	later := map[string]bool{}
	if checked != nil {
		installed = *checked
	} else {
		installed = b.config.Detect()
		if b.config.LaterInstalled != nil {
			later = b.config.LaterInstalled(installed)
		}
	}
	detection, waiting := withSavedKeys(installed, p, admission)
	detected := map[string]bool{}
	in := admission.RowsInput(b.now())
	in.ReadOnly = b.config.ReadOnly
	in.Offline = b.config.Offline
	in.IdentityOff = quota.IdentityOff()
	if !changed {
		in.Activities = b.activityFor(stampOf(admission.Fence()))
	}
	for _, tool := range detection.Tools {
		id := rows.CanonicalTool(tool.ProviderID)
		detected[id] = tool.Detected
		for _, scope := range tool.UndetectedScopes() {
			detected[scope] = false
		}
		if scope := waiting[id]; scope != "" {
			detected[scope] = true
		}
		_, _, native := quota.NativeReader(id)
		exists := native || id == "codex"
		in.Catalogue = append(in.Catalogue, rows.CatalogueEntry{ToolID: id, ReaderID: tool.ReaderID, Backend: tool.Preferred, Detected: tool.Detected, ReaderExists: exists, Status: tool.Status, InstalledLater: later[tool.ProviderID]})
	}
	if changed {
		in = admission.ChangedRowsInput(in.Now)
		in.ReadOnly = b.config.ReadOnly
		in.Offline = b.config.Offline
		in.IdentityOff = quota.IdentityOff()
	}
	var report quota.Report
	if !changed && admission.Mode() != consent.Off {
		if scheduler := b.scheduler.Load(); scheduler != nil {
			p.ProjectionHidden = scheduler.HiddenMember
		}
		quota.AppendManagedRows(&in, p)
		report = quota.ReadPermitted(p, in.Now)
		in.Established = report.Established
		b.reported(report, in.Now)
		projectionReport := report
		if admission.Allows("codex", consent.Local) {
			// The generic native adapter can report the ungranted runtime
			// route as off even when local history is independently allowed.
			// Do not turn that route-specific status into a tool-wide veto.
			sources := make([]quota.SourceStatus, 0, len(report.Sources))
			for _, source := range report.Sources {
				if source.Source == "native:codex" && source.Status == "off" && source.Reason == "reader-consent-or-privacy" {
					continue
				}
				sources = append(sources, source)
			}
			projectionReport.Sources = sources
		}
		appendReportRows(&in, projectionReport, false)
	} else {
		appendReportRows(&in, quota.ReadDeclared(p, in.Now), true)
	}
	// U2's managed adapter supplies measurements; the reviewed read path supplies
	// the route. Raw Source strings never become display route codes.
	for i := range in.Accounts {
		a := &in.Accounts[i]
		if a.DeclaredPlanID == "" && (a.Route == "" || a.Route == rows.RouteUnknown) {
			a.Route = routeForSource(a.Source)
		}
		if a.DeclaredPlanID == "" && a.ToolID == "kimi" && admission.State().Tools["kimi"].KeyEnv != "" {
			a.Route = rows.RouteAPIKeyAPI
		}
	}
	if !changed {
		if selections, err := quota.SelectionsWithAdmission(p, admission); err == nil {
			for _, selected := range selections {
				// A disabled connection can coexist with an outstanding legacy
				// erasure. Let the row report that obligation ahead of the route veto.
				if admission.CleanupPending(selected.Provider) || waiting[selected.Provider] != "" {
					continue
				}
				// Codex has a dedicated runtime reader outside the generic native
				// reader registry. Its absence from that registry is not a veto of
				// the separately admitted runtime or local-history routes.
				if selected.Provider == "codex" && selected.Backend == quota.BackendNative && selected.Blocked == "no-native-reader" {
					continue
				}
				// A denied or undecided runtime/account route must not veto the
				// independently admitted local-history route, for any tool (#924:
				// a later-installed tool's history is allowed, its account is not).
				// ReadPermitted still checks each scope and the row builder enforces
				// tool denial and cleanup.
				if selected.Backend == quota.BackendNative && selected.Blocked == "reader-consent-or-privacy" && admission.Allows(selected.Provider, consent.Local) {
					continue
				}
				// b8-owner-37/38: ZCode's own sign-in is the route and waits for its permission or Keychain
				// choice, or ZCode keeps nothing readable. "No key" is not the cause there: as a veto it hid
				// that state behind "No GLM key found" and the key form. The source's fixed cause stands.
				// #3081: nor is it the cause when a file GLM could be read from is refused because of a link.
				// A sign-in that still waits for its permission or Keychain choice keeps its own cause, and
				// a subscription read before keeps its retained reading beside the skipped route's cause.
				veto := selected.Blocked
				if selected.Provider == "zai" && veto == "no-key" {
					signIn := quota.ZCodeSignInIsTheCause(p)
					waits := p.ZCodeLoginConsent || p.ZCodeLoginDenied || p.ZCodeKeychainPending != ""
					if p.ZaiSourceLinked && !waits && !(signIn && report.ZaiSubscriptionEstablished) {
						veto = "file-linked"
					} else if signIn {
						continue
					}
				}
				in.Admissions = append(in.Admissions, rows.Admission{ToolID: selected.Provider, Veto: veto})
			}
		}
	}
	for provider := range waiting { // #4291: the user can end this state, so the row says how
		if !changed && !admission.CleanupPending(provider) {
			in.Admissions = append(in.Admissions, rows.Admission{ToolID: provider, Veto: "saved-key-waits"})
		}
	}
	if !changed && admission.Mode() != consent.Off {
		quota.AddReadBefore(&in, p.Cache)
		for i, tool := range in.Catalogue {
			if b.config.ManualKeyPresent == nil || !quota.ManualKeyProvider(tool.ToolID) || !slices.ContainsFunc(in.Consents, func(record rows.ConsentRecord) bool {
				return record.ToolID == tool.ToolID && record.State == rows.ConsentAllowed
			}) {
				continue
			}
			// Only an unfinished removal can need a place before the first successful read.
			unfinished := slices.ContainsFunc(in.Profiles, func(profile rows.ProfileState) bool {
				return profile.ToolID == tool.ToolID && profile.LastFailure != nil && profile.LastFailure.Code == string(rows.CodeKeyRemovalUnfinished)
			}) || slices.ContainsFunc(in.Sources, func(source rows.SourceState) bool {
				return source.ToolID == tool.ToolID && source.ErrorCode == string(rows.CodeKeyRemovalUnfinished)
			})
			if unfinished {
				in.Catalogue[i].SavedKey = b.config.ManualKeyPresent(tool.ToolID)
			}
		}
	}
	// Implicit local permission becomes a candidate only when a real tool/source
	// establishes it. A blank home must not acquire phantom Claude/Codex cards.
	consents := in.Consents[:0]
	for _, record := range in.Consents {
		_, established := in.Established[record.ToolID]
		if record.State != rows.ConsentImplicit || detected[record.ToolID] || established {
			consents = append(consents, record)
		}
	}
	in.Consents = consents
	if b.WithholdFailures != nil && !changed {
		b.WithholdFailures(&in, p.Cache)
	}
	if !changed {
		for i := range in.Catalogue {
			in.Catalogue[i].NeverRead = quota.FirstReadPaused(p, in.Catalogue[i].ToolID)
		}
	}
	projection := rows.Build(in)
	if !changed && !b.config.ReadOnly && admission.Mode() != consent.Off {
		quota.RememberReadBefore(p.Cache, projection, admission.Fence())
	}
	var resetEvents *[]rows.ResetEvent
	var resetRecords []json.RawMessage
	var publicModels []digest.Model
	var publicCheckedAt time.Time
	var publicSpeedTiers []digest.SpeedTier
	var publicMultipliers []digest.MultiplierWindow
	droppedResetConfirmations := 0
	var publicationAt time.Time
	var published *digest.Digest
	var publishedState store.State
	var publicationErr error
	publicationStatus := wire.PublicationCacheAbsent
	if !changed && b.config.ResetPublication != nil {
		published, publishedState, publicationErr = b.config.ResetPublication()
		if publicationErr != nil || published == nil {
			if !errors.Is(publicationErr, publication.ErrNoData) || publishedState.PublicationID != "" || publishedState.ComponentHash != "" || publishedState.ManifestHash != "" {
				publicationStatus = wire.PublicationCacheRejected
			}
			published = nil
		} else {
			publicationStatus = wire.PublicationCacheCurrent
			if snapshot.PublicationStaleAt(published.CheckedAt, in.Now) {
				publicationStatus = wire.PublicationCacheStale
			}
		}
		if d := published; d != nil {
			publicModels = d.Models
			publicCheckedAt = d.CheckedAt
			publicSpeedTiers = d.Speed
			publicMultipliers = d.Multipliers
			resetRecords = d.Resets
			events, dropped := resetevents.ProjectWithMemo(d, projection, in.Now, b.resetMemo)
			droppedResetConfirmations = dropped
			resetEvents = &events
			publicationAt, _ = time.Parse(time.RFC3339, d.PublishedAt)
		}
	}
	// D559: while the publication is stale or failing, AIhot-reported events are added; the
	// publication's own events and times always win (MergeFallback).
	if !changed && b.config.ResetFallback != nil {
		if records := b.config.ResetFallback(published, publishedState, publicationErr, func(row string) bool {
			for _, r := range projection.Rows {
				if r.ID == row && r.Kind == rows.KindTool {
					return true
				}
			}
			return false
		}); len(records) > 0 {
			own := resetevents.Reports{Records: resetRecords}
			if resetEvents != nil {
				own.Events = *resetEvents
			}
			feed := resetevents.Reports{Events: resetevents.ProjectFallback(records, projection, in.Now, b.fallbackMemo), Records: records}
			merged := resetevents.MergeFallback(own, feed, publicationAt)
			resetEvents, resetRecords = &merged.Events, merged.Records
		}
	}
	if resetEvents != nil {
		resetevents.AttachArrivals(*resetEvents, resetRecords, projection, report, in.Now)
	}
	facts := wire.ConsentFacts{TextVersion: consent.TextVersion, Scopes: []wire.ConsentScope{}}
	if !changed && detected["opencodego"] {
		for _, route := range quota.OpenCodeGoRouteDiagnostics(p) {
			facts.ReaderRoutes = append(facts.ReaderRoutes, wire.ReaderRouteFact{Route: route.Route, Scope: route.Scope, Consent: route.Consent, Presence: route.Presence, Admitted: route.Admitted, Reason: route.Reason})
		}
	}
	if !changed && detected["zai"] {
		for _, route := range quota.ZCodeRouteDiagnostics(p) {
			facts.ReaderRoutes = append(facts.ReaderRoutes, wire.ReaderRouteFact{Route: route.Route, Scope: route.Scope, Consent: route.Consent, Presence: route.Presence, Admitted: route.Admitted, Reason: route.Reason})
		}
	}
	scopes := []string{}
	diagnostics := []wire.ScopeDiag{}
	state := admission.State()
	// Until the D240 upgrade repair commits (a stale or failed grant is retried on the next
	// view), the runtime/account scopes that CLI v0.5.60's grant left open stay out of the
	// refreshable list, so neither the automatic scheduler nor a request admits them (#971).
	unrepaired := map[string]bool{}
	for _, id := range consent.AutoLaterClosedScopes(state, consent.LaterLocalLogScopes(state, later)) {
		unrepaired[id] = true
	}
	for _, fact := range admission.ScopeFacts(detected) {
		if id, pending := quota.PolicyPending(fact.Tool); pending && id == fact.Scope {
			reason := "policy_pending"
			fact.Disabled = &reason
		}
		route := wireRoute(fact.Route)
		scope := wire.ConsentScope{Scope: fact.Scope, Tool: fact.Tool, Route: route, Detected: fact.Detected, Retired: fact.Retired, State: wire.ConsentState(fact.State), DefaultCheck: fact.DefaultCheck, CleanupPending: fact.CleanupPending}
		if fact.Keychain != nil {
			choice := wire.KeychainUnset
			switch *fact.Keychain {
			case "allowed":
				choice = wire.KeychainAllow
			case "denied":
				choice = wire.KeychainDeny
			}
			scope.Keychain = &choice
		}
		if fact.Disabled != nil {
			reason := wire.ScopeDisabledReason(*fact.Disabled)
			scope.Disabled = &reason
		}
		facts.Scopes = append(facts.Scopes, scope)
		if state.AllowsScope(fact.Scope, admission.Mode()) && scope.Disabled == nil && !scope.CleanupPending && !unrepaired[fact.Scope] {
			scopes = append(scopes, fact.Scope)
		}
		diag := wire.ScopeDiag{Scope: fact.Scope, State: rows.StatePending, Code: rows.CodeNotReadYet}
		for _, row := range projection.Rows {
			if row.ID == fact.Tool {
				diag.State, diag.Code = row.State, row.Reason.Code
				for _, account := range row.Accounts {
					if account.Route == route && account.ObservedAt != nil && (diag.LastRead == nil || account.ObservedAt.After(*diag.LastRead)) {
						diag.LastRead = account.ObservedAt
					}
				}
			}
		}
		if fact.State == "denied" {
			diag.State, diag.Code = rows.StateNeedsConsent, rows.CodeConsentDenied
		}
		if scope.Disabled != nil {
			diag.State, diag.Code = rows.StateOff, rows.CodeNotAdmitted
		}
		for _, profile := range in.Profiles {
			if profile.ToolID == fact.Tool && profile.NextAttemptAt != nil && (diag.NextDueAt == nil || profile.NextAttemptAt.After(*diag.NextDueAt)) {
				diag.NextDueAt = profile.NextAttemptAt
			}
		}
		diagnostics = append(diagnostics, diag)
	}
	var todayDeadline, liveSpeedDeadline time.Time
	if !changed {
		b.populateRefreshDeadlines(&projection, p, admission, scopes, in.Now)
		for i := range projection.Rows {
			if row := &projection.Rows[i]; row.Kind == rows.KindTool {
				row.LocalUsage = localusage.UsageState(p.Cache, row.ID, scopes, admission, in.Now)
			}
		}
		perf, saved := b.perfMemo.ReadWithHistory(p.Cache, admission, in.Now)
		counts := localusage.SavedUsage(p.Cache, admission)
		for i := range facts.Scopes {
			scope := &facts.Scopes[i]
			scope.HistoryKept = saved[scope.Scope] || counts[scope.Scope]
		}
		if perf.OK && !perf.Ledger.Since.IsZero() {
			attachAccountToday(&projection, report.Accounts, perf)
			todayDeadline = nextAccountTodayDeadline(report.Accounts, perf, in.Now)
			attachLiveSpeeds(&projection, perf)
			liveSpeedDeadline = nextLiveSpeedDeadline(perf, in.Now)
		}
	}
	health := wire.Health{State: wire.HealthReady, Code: "ok"}
	for _, fact := range facts.Scopes {
		if fact.CleanupPending {
			health = wire.Health{State: wire.HealthDegraded, Code: "cleanup_pending"}
			break
		}
	}
	if admission.Mode() == consent.Off {
		health.Code = "readers_off"
	}
	if changed {
		health = wire.Health{State: wire.HealthDegraded, Code: "consent_changed"}
	}
	// Evaluation time is not a displayed fact; keeping it would make every
	// otherwise identical backend view look changed to rows subscribers.
	report.EvaluatedAt = time.Time{}
	facts.FirstRunUsage = firstRunUsage(facts.Scopes)
	var unreadCache string
	if !b.config.ReadOnly {
		unreadCache = p.Cache
	}
	return View{unreadCache: unreadCache, Publication: published, PublicationState: publicationStatus, QuotaReport: report, PublicModels: publicModels, PublicCheckedAt: publicCheckedAt, PublicSpeedTiers: publicSpeedTiers, PublicMultipliers: publicMultipliers, Stamp: stampOf(admission.Fence()), Projection: projection, ActivityObserved: b.config.Activity != nil, ResetEvents: resetEvents, DroppedResetConfirmations: droppedResetConfirmations, Consent: facts, Scopes: scopes, Diagnostics: diagnostics, Health: health, accountTodayDeadline: todayDeadline, liveSpeedDeadline: liveSpeedDeadline, quotaProjectedAt: in.Now}
}

func (b *SharedBackend) paths(admission consent.Admission) quota.Paths {
	p := b.config.Paths(admission)
	// The constructor binds the broker callback before Serve. Retain that
	// capability; an absent callback stays closed instead of opening a helper.
	if p.ReaderAccess != nil {
		grants := map[string]quota.ReaderGrant{}
		for provider, grant := range p.ReaderAccess.Grants {
			if provider == "claude" && grant.Credential == nil {
				grant.Credential = func(context.Context) ([]byte, string) { return nil, "confirmation-needed" }
			}
			grants[provider] = grant
		}
		p.ReaderAccess = &quota.ReaderAccess{Grants: grants}
	}
	return p
}

func (b *SharedBackend) Grant(ctx context.Context, p wire.ConsentGrantParams) (GrantResult, error) {
	return b.grant(ctx, p, func(scope string, forget bool) error {
		return b.config.Cleanup(scope, forget, nil)
	})
}

func (b *SharedBackend) grant(ctx context.Context, p wire.ConsentGrantParams, cleanup func(string, bool) error) (GrantResult, error) {
	if err := ctx.Err(); err != nil {
		return GrantResult{}, err
	}
	if b.config.ReadOnly {
		return GrantResult{}, ProtocolError{wire.CodeConsentRejected}
	}
	keychain := map[string]string{}
	for scope, choice := range p.Keychain {
		keychain[scope] = string(choice)
	}
	tools := map[string]detect.Tool{}
	admission := consent.Capture()
	detection, _ := withSavedKeys(b.config.Detect(), b.paths(admission), admission)
	for _, tool := range detection.Tools {
		if tool.Detected {
			tools[tool.ProviderID] = tool
		}
	}
	grant := consent.Grant{RequestID: p.RequestID, ExpectStoreEpoch: p.ExpectStoreEpoch, ExpectGeneration: p.ExpectGeneration, ConsentTextVersion: p.TextVersion, Allow: p.Allow, Deny: p.Deny, Forget: p.Forget, StopHistory: p.StopHistory, Keychain: keychain, Partial: p.Partial}
	receipt, err := consent.ApplyGrant(consent.Path(), grant, consent.GrantHooks{Admit: func(definition consent.ScopeDefinition) (consent.Record, error) {
		tool, ok := tools[definition.Tool]
		if !ok {
			return consent.Record{}, errors.New("unknown_tool")
		}
		if scope, pending := quota.PolicyPending(definition.Tool); pending && scope == definition.ID {
			return consent.Record{}, errors.New("policy_pending")
		}
		if definition.Class != consent.Local && (tool.Preferred != "native" || tool.Status == "update-required") {
			return consent.Record{}, errors.New("reader_unavailable")
		}
		record := consent.Record{ReaderID: tool.ReaderID, Backend: tool.Preferred}
		if definition.Class == consent.ExplicitKey {
			_, record.KeyEnv, _ = quota.NativeReader(definition.Tool)
			if record.KeyEnv == "" {
				return consent.Record{}, errors.New("reader_unavailable")
			}
			if definition.ID == consent.ScopeKimiAccountUsageAPIKey {
				record.KeyEnv = quota.KimiKeyEnv()
			}
			// D90: saving a manual GLM key allows this scope too. Where ZCode's own provider file is the detected
			// source, the record must not name an environment key: that would count as a chosen source and switch ZCode's
			// default route off, so removing the manual key would leave GLM unread. The manual key still wins first.
			// An existing explicit choice (an environment key, a profile or another backend) is never replaced: file
			// presence is not evidence that ZCode was the selected source.
			// G3-127: the first-run Done grant (no manual key) must not either. Before Done the page reads ZCode's
			// provider file; recording an environment key that is not set (the app has none) switched that route off and
			// left GLM unread after Done. An environment key that is actually set stays an explicit source (macrev2-993-2).
			// macrevd-1037-1: only the GLM grant may consult ZCode's file or the GLM manual-key store; another
			// provider's key grant never reaches either.
			if definition.Tool == "zai" && b.zcodeKeepsDetectedSource(record.KeyEnv) {
				record.KeyEnv = ""
			}
		}
		return record, nil
	}, Cleanup: cleanup, HistoryOnly: func(id string) bool { return tools[id].HistoryOnly() }})
	if err != nil && !receipt.Committed {
		return GrantResult{}, grantError(err)
	}
	result := GrantResult{Stamp: Stamp{Epoch: receipt.StoreEpoch}, Receipt: wire.ConsentReceipt{RequestID: receipt.RequestID, Committed: receipt.Committed, CommittedGeneration: receipt.CommittedGeneration, CleanupPending: receipt.CleanupPending, Code: wire.ReceiptCode(receipt.Code)}}
	for _, refusal := range receipt.Refused {
		result.Receipt.Refused = append(result.Receipt.Refused, wire.ConsentRefusal{Tool: refusal.Tool, Reason: refusal.Reason})
		// Nothing is read for a refused tool, its Keychain item included.
		for scope := range keychain {
			if definition, known := consent.Definition(scope); known && definition.Tool == refusal.Tool {
				delete(keychain, scope)
			}
		}
	}
	if !receipt.Committed {
		// Every choice was refused: the store is unchanged at the generation the grant named.
		result.Stamp.Generation = p.ExpectGeneration
		return result, nil
	}
	if receipt.CommittedGeneration != nil {
		result.Stamp.Generation = *receipt.CommittedGeneration
	}
	if !b.config.Offline && receipt.Committed && !receipt.Replayed && keychain[consent.ScopeClaudeAccountUsageSavedLogin] == "allow" {
		result.Credentials = []CredentialNeed{{Provider: "claude", Scope: consent.ScopeClaudeAccountUsageSavedLogin, Interactive: true}}
	}
	if !b.config.Offline && receipt.Committed && !receipt.Replayed && keychain[consent.ScopeZaiAccountUsageSavedLogin] == "allow" {
		result.Credentials = append(result.Credentials, CredentialNeed{Provider: "zai", Scope: consent.ScopeZaiAccountUsageSavedLogin, Interactive: true})
	}
	if receipt.Committed && !receipt.Replayed && len(grant.Allow) > 0 {
		admission := consent.Capture()
		for _, scope := range grant.Allow {
			if definition, known := consent.Definition(scope); known && admission.CleanupPending(definition.Tool) {
				deadline := b.now()
				if scheduled := time.Unix(0, b.cleanupNext.Load()); scheduled.After(deadline) {
					deadline = scheduled
				}
				log.Printf("consent cleanup pending; reader retry scheduled for %s", deadline.UTC().Format(time.RFC3339))
				break
			}
		}
	}
	if receipt.Committed && !receipt.Replayed && b.config.Granted != nil {
		b.config.Granted()
	}
	b.notify()
	return result, nil
}

// zcodeKeepsDetectedSource: the GLM key grant leaves a detected ZCode provider or login source
// neutral when no environment key was chosen. Call it for the zai tool only. The presence
// checks use file metadata; no ZCode credential is opened here.
func (b *SharedBackend) zcodeKeepsDetectedSource(keyEnv string) bool {
	prior := consent.Capture().State().Tools["zai"]
	if prior.KeyEnv != "" || len(prior.Profiles) > 0 || (prior.Backend != "" && prior.Backend != "native") {
		return false
	}
	if os.Getenv(keyEnv) != "" && (b.config.ManualKeyPresent == nil || !b.config.ManualKeyPresent("zai")) {
		return false
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return false
	}
	fi, err := os.Lstat(quota.ZCodeProviderConfig(home))
	// b8-owner-38: ZCode present without a complete sign-in layout or provider file is still ZCode's
	// route (its row then says why nothing can be read); an absent environment key is no source.
	return err == nil && fi.Mode().IsRegular() || detect.ZCodeLoginPresent(home) || quota.ZCodePresent(home)
}

func grantError(err error) error {
	switch err.Error() {
	case "consent_stale", "stale_generation":
		return ProtocolError{wire.CodeConsentStale}
	case "request_mismatch":
		return ProtocolError{wire.CodeRequestMismatch}
	case "invalid_request":
		return ProtocolError{wire.CodeInvalidParams}
	case "stale_consent_text", "readers_off", "unknown_tool", "unknown_scope", "reader_unavailable", "keychain_not_supported", "policy_pending":
		return ProtocolError{wire.CodeConsentRejected}
	default:
		return ProtocolError{wire.CodeInternal}
	}
}

type fileStamp struct {
	path           string
	size, modified int64
	exists         bool
}

type localFileStamp struct {
	path string
	fileStamp
}

func (b *SharedBackend) watchPaths(admission consent.Admission, ticket logindex.Ticket) quota.Paths {
	if b.config.WatchPaths != nil {
		return withTicket(b.config.WatchPaths(admission), ticket)
	}
	return withTicket(b.paths(admission), ticket)
}

// capture takes the withdrawal ticket, then the admission (macrev2-1261-2).
func (b *SharedBackend) capture() (consent.Admission, logindex.Ticket) {
	ticket := takeTicket(b.config.Ticket)
	return consent.Capture(), ticket
}

// codexLocalStamps observes metadata only for the same permitted local source
// that buildView reads. It never opens rollout contents or exposes file paths.
// codexLocalStamps reuses the caller's ticket, taken before its admission; it never takes one.
func (b *SharedBackend) codexLocalStamps(admission consent.Admission, ticket logindex.Ticket) []localFileStamp {
	tool, decided := admission.State().Tools["codex"]
	if !admission.Allows("codex", consent.Local) || admission.CleanupPending("codex") || (decided && (!tool.Allowed || tool.ConsentTextVersion != consent.TextVersion)) {
		return nil
	}
	paths := b.watchPaths(admission, ticket)
	if paths.CodexHome == "" {
		return nil
	}
	files, _ := paths.RecentCodexRollouts()
	sort.Strings(files)
	stamps := make([]localFileStamp, 0, len(files))
	for _, file := range files {
		info, err := os.Lstat(file)
		if err == nil && info.Mode().IsRegular() {
			stamps = append(stamps, localFileStamp{file, fileStamp{size: info.Size(), modified: info.ModTime().UnixNano(), exists: true}})
		}
	}
	return stamps
}

// stateFileStamp is the index of the cache's state.json in watchedStamps.
const stateFileStamp = 1

func sharedWatchFiles(paths quota.Paths) [5]string {
	return [5]string{consent.Path(), filepath.Join(paths.Cache, "state.json"), paths.LocalFile,
		filepath.Join(paths.Cache, "observed"), filepath.Join(paths.Cache, "observed", "readers")}
}

// watchedStamps is the metadata of every file whose change makes a new snapshot: the consent
// store, the reader state, the local file, the observed captures and the permitted Codex rollouts.
func watchedStamps(paths quota.Paths, codexStamps []localFileStamp, admission consent.Admission) []fileStamp {
	files := sharedWatchFiles(paths)
	current := make([]fileStamp, 0, len(files)+len(codexStamps))
	for _, file := range files {
		info, err := os.Stat(file)
		stamp := fileStamp{}
		if err == nil {
			stamp = fileStamp{size: info.Size(), modified: info.ModTime().UnixNano(), exists: true}
		}
		current = append(current, stamp)
	}
	for _, stamp := range codexStamps {
		observed := stamp.fileStamp
		observed.path = stamp.path
		current = append(current, observed)
	}
	if paths.CodexHome != "" && admission.Allows("codex", consent.Runtime) {
		current = append(current, fileStamp{path: quota.CodexLoginGeneration(paths.CodexHome)})
	}
	return current
}

// viewReuseWindow independently bounds how long a view may answer requests in place of a new one.
const viewReuseWindow = 250 * time.Millisecond

// viewToken is what a view depends on that can be checked without building it (WP-17).
type viewToken struct {
	seq       uint64
	stamp     Stamp
	inputs    []fileStamp
	detection detect.Report
	at        time.Time // monotonic
}

func (b *SharedBackend) captureViewToken() viewToken {
	t := viewToken{seq: b.changeSeq.Load(), at: time.Now()}
	admission, ticket := b.capture()
	t.stamp = stampOf(admission.Fence())
	t.inputs = watchedStamps(b.watchPaths(admission, ticket), b.codexLocalStamps(admission, ticket), admission)
	t.detection = b.config.Detect()
	return t
}

// ViewToken is taken just before a Get (Server's ViewReuse).
func (b *SharedBackend) ViewToken() any { return b.captureViewToken() }

// ViewCurrent: the view built after token is what Get would build now. It holds only within
// viewReuseWindow, with no change notification since, the same consent fence, the same watched
// files (checked now, not at the watch loop's next poll) and the same detected tools.
func (b *SharedBackend) ViewCurrent(token any) bool {
	held, ok := token.(viewToken)
	if !ok || held.stamp.Epoch == "" || time.Since(held.at) >= viewReuseWindow || b.config.LaterInstalled != nil && b.laterPending(held.detection) {
		return false
	}
	now := b.captureViewToken()
	return now.seq == held.seq && now.stamp == held.stamp && reflect.DeepEqual(now.inputs, held.inputs) && reflect.DeepEqual(now.detection, held.detection)
}

// Cleanup retry delays while a committed Deny or Forget still owes erasure: 1 s doubling to 60 s.
const (
	cleanupRetryFirst = time.Second
	cleanupRetryMax   = time.Minute
)

// retryPendingCleanup retries owed erasure in the running engine (review 11-24 #6). A Forget
// whose cleanup lost the bounded wait for a long read's ReaderLock used to stay pending until
// the helper restarted. One retry runs at a time, with backoff for a lock held elsewhere; the
// receipt's original response is never rewritten, and the view is told when cleanup finishes.
func (b *SharedBackend) retryPendingCleanup(admission consent.Admission, now time.Time) {
	if b.config.ReadOnly || b.config.Cleanup == nil || !admission.AnyCleanupPending() {
		b.cleanupDelay.Store(0)
		return
	}
	if now.UnixNano() < b.cleanupNext.Load() || b.cleanupStop.Load() || !b.cleanupMu.TryLock() {
		return
	}
	if b.cleanupStop.Load() {
		b.cleanupMu.Unlock()
		return
	}
	b.cleanupBusy.Store(true)
	go func() {
		defer b.cleanupMu.Unlock()
		defer func() {
			b.cleanupBusy.Store(false)
			signalWatch(b.watchWake)
		}()
		_ = consent.RetryCleanup(consent.Path(), func(scope string, forget bool, guard consent.EraseGuard) error {
			if b.cleanupStop.Load() {
				return context.Canceled
			}
			return b.config.Cleanup(scope, forget, guard)
		})
		current := consent.Capture()
		if current.AnyCleanupPending() {
			delay := 2 * time.Duration(b.cleanupDelay.Load())
			if delay < cleanupRetryFirst {
				delay = cleanupRetryFirst
			}
			if delay > cleanupRetryMax {
				delay = cleanupRetryMax
			}
			b.cleanupDelay.Store(int64(delay))
			deadline := b.now().Add(delay)
			b.cleanupNext.Store(deadline.UnixNano())
			// Report the wait for a regranted reader. Ordinary denied scopes
			// already report pending cleanup through their existing receipts.
			for tool, record := range current.State().Tools {
				if record.Allowed && current.CleanupPending(tool) {
					log.Printf("consent cleanup pending; reader retry scheduled for %s", deadline.UTC().Format(time.RFC3339))
					break
				}
			}
			return
		}
		b.cleanupDelay.Store(0)
		b.cleanupNext.Store(0)
		b.notify()
	}()
}

// stopCleanup prevents new erasures and joins the in-flight retry. Exiting while
// an eraser holds an exclusive cache marker leaves it behind for the next engine.
// Unstarted scopes remain durably owed and are retried after restart.
func (b *SharedBackend) stopCleanup() {
	b.cleanupStop.Store(true)
	b.cleanupMu.Lock()
	b.cleanupMu.Unlock()
}

// laterPending: a later-installed tool still owes its D240 grant, which only a Get applies.
func (b *SharedBackend) laterPending(detection detect.Report) bool {
	if b.config.ReadOnly {
		return false
	}
	later := b.config.LaterInstalled(detection)
	if len(later) == 0 {
		return false
	}
	state := consent.Capture().State()
	return len(consent.AutoLocalLogScopes(state, later)) > 0 || len(consent.AutoLaterClosedScopes(state, consent.LaterLocalLogScopes(state, later))) > 0
}

// armAccountTodayDeadline is called only for the server's accepted subscriber
// view. Incidental Get calls must not consume or postpone a withdrawal.
func (b *SharedBackend) armAccountTodayDeadline(deadline time.Time) {
	var next *time.Time
	if !deadline.IsZero() {
		next = &deadline
	}
	old := b.todayDeadline.Swap(next)
	if deadline.IsZero() {
		if old != nil {
			signalWatch(b.watchWake)
		}
	} else if old == nil || !old.Equal(deadline) {
		signalWatch(b.watchWake)
	}
}

func (b *SharedBackend) Changes(ctx context.Context) <-chan struct{} {
	b.once.Do(func() {
		if b.config.Activity != nil {
			go func() {
				ticker := time.NewTicker(2 * time.Second)
				defer ticker.Stop()
				launch := func(at time.Time) {
					if b.activityBusy.CompareAndSwap(false, true) {
						go func() { defer b.activityBusy.Store(false); b.observeActivity(ctx, at) }()
					}
				}
				launch(time.Now())
				for {
					select {
					case <-ctx.Done():
						return
					case at := <-ticker.C:
						launch(at)
					}
				}
			}()
		}
		go b.watchChanges(ctx)
	})
	return b.changes
}

const (
	idleWatchInterval     = 2 * time.Second
	fallbackWatchInterval = 200 * time.Millisecond // platforms without native events
)

// Native events only wake a scan. The live consent, filesystem stamps and
// deadline decisions still belong to the shared backend.
type nativeFileWatch interface {
	events() <-chan struct{}
	sync(paths map[string]struct{}, consentDir string) bool
	close()
}

func signalWatch(wake chan struct{}) {
	select {
	case wake <- struct{}{}:
	default:
	}
}

func (b *SharedBackend) watchChanges(ctx context.Context) {
	steps := b.IdleSteps()
	var events <-chan struct{}
	if watch := newNativeFileWatch(); watch != nil {
		defer watch.close()
		steps.watch.files = watch
		events = watch.events()
	}
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		case <-b.watchWake:
		case _, open := <-events:
			if !open {
				steps.watch.files = nil
				events = nil
			}
			// An append to an already selected Codex rollout is itself a
			// metadata change, even inside the ordinary one-second interval.
			steps.watch.nextCodexCheck = time.Time{}
		}
		if ctx.Err() != nil {
			return
		}
		now := b.now()
		steps.Watch(now)
		next := steps.NextWatch(now)
		if !steps.watch.consentWatched {
			next = minWatchTime(next, now.Add(fallbackWatchInterval))
		}
		timer.Reset(next.Sub(b.now()))
	}
}

type watchState struct {
	last             []fileStamp
	fence            consent.Fence
	codexStamps      []localFileStamp
	nextCodexCheck   time.Time
	fallbackWoken    bool      // a wake was signalled for fallbackAt
	fallbackAt       time.Time // the fallback deadline last signalled
	fallbackNext     time.Time
	cleanupPending   bool
	regrantedPending map[string]string // scope -> store epoch
	files            nativeFileWatch
	consentWatched   bool
}

// Watch the named files and their parent directories so atomic replacement is
// visible, including when the target did not exist at registration. Protected
// paths are taken only from the currently admitted metadata inputs.
func (w *watchState) watchFiles(paths quota.Paths, admission consent.Admission) {
	names := make(map[string]struct{})
	add := func(path string) {
		if filepath.IsAbs(path) {
			names[filepath.Clean(path)] = struct{}{}
			names[filepath.Dir(path)] = struct{}{}
		}
	}
	files := sharedWatchFiles(paths)
	for _, file := range files {
		add(file)
	}
	auth := paths.CodexHome != "" && admission.Allows("codex", consent.Runtime)
	if (auth || len(w.codexStamps) > 0) && consent.CurrentFence(admission.Fence()) {
		for _, rollout := range w.codexStamps {
			add(rollout.path)
		}
		if auth {
			add(filepath.Join(paths.CodexHome, "auth.json"))
		}
	}
	w.consentWatched = w.files.sync(names, filepath.Dir(files[0]))
}

// pollWatch reconciles watched metadata, due cleanup and the subscriber's deadlines.
func (b *SharedBackend) pollWatch(w *watchState, now time.Time) {
	admission, ticket := b.capture()
	paths := b.watchPaths(admission, ticket)
	b.retryPendingCleanup(admission, now)
	w.cleanupPending = admission.AnyCleanupPending()
	state := admission.State()
	if b.config.Granted != nil && (w.cleanupPending || len(w.regrantedPending) != 0) {
		// An owed history import may have checked while its scope was blocked.
		// Keep it pending until both its own cleanup and its tool's cleanup finish.
		pending := map[string]string{}
		resumed := map[string]string{}
		for id, record := range state.Scopes {
			definition, known := consent.Definition(id)
			if !record.Allowed || !known || definition.Class != consent.Local {
				continue
			}
			if admission.CleanupPending(id) || admission.CleanupPending(definition.Tool) {
				pending[id] = state.StoreEpoch
			} else if epoch, waiting := w.regrantedPending[id]; waiting && epoch == state.StoreEpoch {
				resumed[id] = definition.Tool
			}
		}
		if len(resumed) > 0 {
			live := consent.Capture()
			if live.Fence() != admission.Fence() {
				// Keep the wake owed until a fresh poll can reconcile the newer grant.
				for id := range resumed {
					pending[id] = state.StoreEpoch
				}
				signalWatch(b.watchWake)
			} else {
				for id, tool := range resumed {
					allowed, _, _, _ := live.ScopeGrant(id)
					if allowed && !live.CleanupPending(tool) {
						b.config.Granted()
						break
					}
				}
			}
		}
		w.regrantedPending = pending
	}
	tool, decided := state.Tools["codex"]
	localAllowed := admission.Allows("codex", consent.Local) && !admission.CleanupPending("codex") && (!decided || tool.Allowed && tool.ConsentTextVersion == consent.TextVersion)
	if !localAllowed || paths.CodexHome == "" {
		w.codexStamps = nil
		w.nextCodexCheck = time.Time{}
	} else if !now.Before(w.nextCodexCheck) {
		// Match the local reader's recent files and its active thread;
		// inspect metadata only, under the same admission fence.
		w.codexStamps = b.codexLocalStamps(admission, ticket)
		w.nextCodexCheck = now.Add(time.Second)
	}
	if w.files != nil {
		w.watchFiles(paths, admission)
	} else {
		w.consentWatched = false
	}
	current := watchedStamps(paths, w.codexStamps, admission)
	fence := admission.Fence()
	changed := w.fence != fence || !reflect.DeepEqual(w.last, current)
	if changed {
		// An atomic consent replacement can land between capture and the
		// stamp scan. Retry before signalling or recording a mixed sample.
		live, _ := consent.Current()
		if live.Fence() != fence {
			w.nextCodexCheck = time.Time{}
			signalWatch(b.watchWake)
			return
		}
	}
	deadline := b.todayDeadline.Load()
	due := deadline != nil && !now.Before(*deadline) &&
		b.todayDeadline.CompareAndSwap(deadline, nil)
	w.fallbackNext = time.Time{}
	if fn := b.config.ResetFallbackWake; fn != nil {
		if at, ok := fn(); !ok {
			w.fallbackWoken = false
		} else if at.After(now) {
			w.fallbackNext = at
		} else if !w.fallbackWoken || !w.fallbackAt.Equal(at) {
			w.fallbackWoken, w.fallbackAt = true, at
			due = true
		}
	}
	// The first sample has no earlier stamp to compare: a write between the scheduler's read and this tick would
	// otherwise be taken as the baseline, so the first sample wakes once.
	if len(current) > stateFileStamp && (len(w.last) <= stateFileStamp || w.last[stateFileStamp] != current[stateFileStamp]) {
		if fn := b.publicationChanged.Load(); fn != nil {
			(*fn)()
		}
	}
	if due || changed {
		w.last = current
		w.fence = fence
		b.notify()
	}
}

// IdleSteps drives the production change watcher and activity observer under a caller's clock,
// one step at a time, without their tickers. The idle-work gates (D397) use it to count what
// unchanged inputs cost over many polls; the app-server's own loops call the same steps.
type IdleSteps struct {
	b        *SharedBackend
	watch    watchState
	consumed uint64
	rounds   uint64
}

func (b *SharedBackend) IdleSteps() *IdleSteps { return &IdleSteps{b: b, consumed: b.changeSeq.Load()} }

// Watch runs one change-watcher poll at now.
func (s *IdleSteps) Watch(now time.Time) {
	s.rounds++
	s.b.pollWatch(&s.watch, now)
}

// WatchRounds reports the number of actual metadata scans.
func (s *IdleSteps) WatchRounds() uint64 { return s.rounds }

// NextWatch reports the next idle rescan or earlier deadline after Watch.
func (s *IdleSteps) NextWatch(now time.Time) time.Time {
	b := s.b
	next := minWatchTime(now.Add(idleWatchInterval), s.watch.fallbackNext)
	if deadline := b.todayDeadline.Load(); deadline != nil {
		next = minWatchTime(next, *deadline)
	}
	if s.watch.cleanupPending && !b.cleanupBusy.Load() {
		if deadline := b.cleanupNext.Load(); deadline != 0 {
			next = minWatchTime(next, time.Unix(0, deadline))
		}
	}
	return next
}

func minWatchTime(next, deadline time.Time) time.Time {
	if !deadline.IsZero() && deadline.Before(next) {
		return deadline
	}
	return next
}

// Activity runs one activity observation at now.
func (s *IdleSteps) Activity(ctx context.Context, now time.Time) { s.b.observeActivity(ctx, now) }

// Watching reports whether the watcher's last Codex metadata check included path.
func (s *IdleSteps) Watching(path string) bool {
	for _, stamp := range s.watch.codexStamps {
		if stamp.path == path {
			return true
		}
	}
	return false
}

// Pending reports whether a change was signalled since the last call; the server would build
// a view for it.
func (s *IdleSteps) Pending() bool {
	seq := s.b.changeSeq.Load()
	pending := seq != s.consumed
	s.consumed = seq
	return pending
}

func (b *SharedBackend) observeActivity(ctx context.Context, now time.Time) {
	admission, ticket := b.capture()
	stamp := stampOf(admission.Fence())
	values := b.config.Activity(ctx, admission, ticket, now)
	if ctx.Err() != nil {
		return
	}
	current := consent.Capture()
	if current.Fence() != admission.Fence() {
		values = nil
		stamp = stampOf(current.Fence())
	}
	b.activityMu.Lock()
	changed := b.activityStamp != stamp || !reflect.DeepEqual(b.activity, values)
	b.activity = values
	b.activityStamp = stamp
	b.activityMu.Unlock()
	if changed {
		b.Notify()
	}
}
func (b *SharedBackend) reported(report quota.Report, now time.Time) {
	b.reportMu.Lock()
	defer b.reportMu.Unlock()
	if b.config.Reported == nil || b.reportStopped || !b.reportBusy.CompareAndSwap(false, true) {
		return
	}
	if !now.After(b.reportedAt.Add(time.Minute)) {
		b.reportBusy.Store(false)
		return
	}
	b.reportedAt = now
	b.reports.Add(1)
	go func() { defer b.reports.Done(); defer b.reportBusy.Store(false); b.config.Reported(report, now) }()
}

// StopWriters joins the background writers the backend started (the quota-history write and the
// cleanup retry) and starts no more, so neither touches the cache once the engine has returned.
// A view still being built by then can ask for a write; it starts none.
func (b *SharedBackend) StopWriters() {
	b.reportMu.Lock()
	b.reportStopped = true
	b.reportMu.Unlock()
	b.reports.Wait()
	b.stopCleanup()
}

func (b *SharedBackend) activityFor(stamp Stamp) []rows.ActivityInput {
	b.activityMu.Lock()
	defer b.activityMu.Unlock()
	if stamp != b.activityStamp {
		return nil
	}
	return append([]rows.ActivityInput(nil), b.activity...)
}

// Notify coalesces a completed shared reader operation into a fresh snapshot.
func (b *SharedBackend) Notify() {
	b.notify()
	signalWatch(b.watchWake)
}
func (b *SharedBackend) AcceptCredential(ctx context.Context, stamp Stamp, need CredentialNeed, result wire.CredentialResult) error {
	if b.CredentialSink == nil {
		return ProtocolError{wire.CodeCredentialRejected}
	}
	return b.CredentialSink.AcceptCredential(ctx, stamp, need, result)
}
