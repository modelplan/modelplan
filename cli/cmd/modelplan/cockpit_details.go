// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"math"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/queries"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/modeldisplay"
	"github.com/modelplan/modelplan/cli/internal/modelid"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

var cockpitSubscriptionRef = regexp.MustCompile(`^[a-f0-9]{16}$`)

func (s sharedCockpit) cockpitDetails(ctx context.Context, view appserver.View, admission queries.CockpitAdmission, groups map[string][]wire.CockpitAccount) (result wire.CockpitDetails, readErr error) {
	result = wire.CockpitDetails{Version: 1, Sources: []string{"quota-reserve", "quota-thresholds"}, Subscriptions: []wire.CockpitSubscriptionDetails{}, Sessions: []wire.CockpitSession{}, SessionCoverage: "unavailable", ResetEvents: []rows.ResetEvent{}, Alerts: []wire.CockpitAlert{}}
	current := consent.Capture()
	f := current.Fence()
	if f.StoreEpoch != admission.Stamp.Epoch || f.Generation != admission.Stamp.Generation {
		return result, appserver.ProtocolError{Code: wire.CodeConsentChanged}
	}
	// Publication is public but still comes from the verified local cache. The
	// enclosing cockpit query rechecks the consent fence before delivery.
	published := view.Publication
	if appserver.CockpitPublicationStateEnabled(ctx) {
		result.PublicationState = view.PublicationState
	}
	if err := ctx.Err(); err != nil {
		return result, err
	}
	result.Publication = selectCockpitPublication(published, view.Projection, nil)
	if appserver.CockpitModelsEnabled(ctx) {
		result.PublishedModels = allCockpitModels(published)
		result.PlanModels = cockpitPlanModels(published, result.PublishedModels)
	}
	now := time.Now()
	redBelow := admission.RedBelow
	if redBelow == 0 {
		redBelow = 25
	}
	byRef := map[string]*wire.CockpitSubscriptionDetails{}
	refs := make([]string, 0, len(groups))
	for ref := range groups {
		if cockpitSubscriptionRef.MatchString(ref) {
			refs = append(refs, ref)
		}
	}
	sort.Strings(refs)
	if len(refs) > 128 {
		refs = refs[:128]
	}
	for _, ref := range refs {
		result.Subscriptions = append(result.Subscriptions, wire.CockpitSubscriptionDetails{SubscriptionRef: ref, ResetCounts: []wire.CockpitResetCount{}, Today: []wire.CockpitToday{}})
		byRef[ref] = &result.Subscriptions[len(result.Subscriptions)-1]
	}
	// Pointers into a growing slice can be invalidated; rebuild after allocation.
	for i := range result.Subscriptions {
		byRef[result.Subscriptions[i].SubscriptionRef] = &result.Subscriptions[i]
	}
	// Reuse the exact consent-fenced row facts; do not re-aggregate raw cache
	// entries or infer availability from the legacy resetCounts array.
	for _, row := range view.Projection.Rows {
		for _, account := range row.Accounts {
			if account.SubscriptionRef != nil && byRef[*account.SubscriptionRef] != nil {
				byRef[*account.SubscriptionRef].ResetCards = account.ResetCards
			}
		}
	}
	for _, account := range view.QuotaReport.Accounts {
		if account.Stale || account.Subscription == nil || account.Subscription.Status != "verified" {
			continue
		}
		out := byRef[account.Subscription.Ref]
		if out == nil {
			continue
		}
		if len(account.ReportedModels) > 0 && len(result.PublishedModels) > 0 {
			out.ReportedModels = reportedPublishedModels(published, reportedHarnessKey(account.Source), account.ReportedModels, result.PublishedModels)
		}
		for _, card := range account.Cards {
			if card.ExpiresAt != nil && !now.Before(*card.ExpiresAt) {
				continue
			}
			if card.Kind != "full" && card.Kind != "five_hour" && card.Kind != "weekly" {
				continue
			}
			if card.Count != nil && (*card.Count < 0 || *card.Count > 100000) {
				continue
			}
			out.ResetCounts = append(out.ResetCounts, wire.CockpitResetCount{Kind: card.Kind, Count: card.Count, ExpiresAt: card.ExpiresAt})
		}
		if c := account.Credits; c != nil && !c.ObservedAt.IsZero() && !c.ObservedAt.After(now) && (c.Balance == nil || !math.IsNaN(*c.Balance) && !math.IsInf(*c.Balance, 0) && *c.Balance >= 0) {
			if out.Credits == nil || c.ObservedAt.After(out.Credits.ObservedAt) {
				out.Credits = &wire.CockpitCredits{Balance: c.Balance, ObservedAt: c.ObservedAt}
			}
		}
	}
	for i := range result.Subscriptions {
		sort.Slice(result.Subscriptions[i].ResetCounts, func(a, b int) bool {
			x, y := result.Subscriptions[i].ResetCounts[a], result.Subscriptions[i].ResetCounts[b]
			if x.Kind != y.Kind {
				return x.Kind < y.Kind
			}
			if x.ExpiresAt == nil && y.ExpiresAt != nil {
				return true
			}
			if x.ExpiresAt != nil && y.ExpiresAt == nil {
				return false
			}
			if x.ExpiresAt != nil && !x.ExpiresAt.Equal(*y.ExpiresAt) {
				return x.ExpiresAt.Before(*y.ExpiresAt)
			}
			if x.Count == nil {
				return y.Count != nil
			}
			if y.Count == nil {
				return false
			}
			return *x.Count < *y.Count
		})
		if len(result.Subscriptions[i].ResetCounts) > 64 {
			out := &result.Subscriptions[i]
			out.ResetCounts = out.ResetCounts[:64]
			out.ResetCountsTruncated = true
			facts := rows.ResetCards{State: rows.ResetCardPartial, Sources: []rows.ResetCardSource{}}
			if out.ResetCards != nil {
				facts = *out.ResetCards
			}
			facts.State, facts.Truncated = rows.ResetCardPartial, true
			out.ResetCards = &facts
		}
	}
	if view.ResetEvents != nil {
		result.Sources = append(result.Sources, "reset-events")
		result.ResetEvents = append(result.ResetEvents, wire.WithoutFallbackEvents(wire.ProjectResetEventLinks(*view.ResetEvents, appserver.ResetEventLinksEnabled(ctx)))...)
		sort.Slice(result.ResetEvents, func(i, j int) bool { return result.ResetEvents[i].ID < result.ResetEvents[j].ID })
		if len(result.ResetEvents) > 64 {
			result.ResetEvents = result.ResetEvents[:64]
		}
	}
	for _, row := range view.Projection.Rows {
		for _, account := range row.Accounts {
			if account.SubscriptionRef == nil || byRef[*account.SubscriptionRef] == nil || account.ValueState != rows.ValueStateCurrent {
				continue
			}
			for _, window := range account.Windows {
				if !window.Current || window.ValidUntil == nil || !now.Before(*window.ValidUntil) || window.RemainingPercent == nil {
					continue
				}
				v := *window.RemainingPercent
				if v < 0 || v > 50 || math.IsNaN(v) {
					continue
				}
				severity := "warning"
				if v <= float64(redBelow) {
					severity = "critical"
				}
				result.Alerts = append(result.Alerts, wire.CockpitAlert{Source: row.ID, SubscriptionRef: *account.SubscriptionRef, WindowID: window.ID, Severity: severity, RemainingPercent: v})
			}
		}
	}
	if appserver.CockpitPeakCalendarEnabled(ctx) {
		peaks := cockpitPeakCalendar(published, view, now)
		result.Peaks = &peaks
	} else if appserver.CockpitPeaksEnabled(ctx) {
		base := published
		if published != nil {
			copy := *published
			copy.CalendarIntervals = nil
			copy.CalendarFrom, copy.CalendarTo = time.Time{}, time.Time{}
			base = &copy
		}
		peaks := cockpitPeaks(base, view, now)
		result.Peaks = &peaks
	}
	if appserver.CockpitForecastEnabled(ctx) {
		result.Forecasts = wire.ProjectForecasts(view.Projection, func(ref string) bool { return byRef[ref] != nil }, now)
	}
	sort.Slice(result.Alerts, func(i, j int) bool {
		a, b := result.Alerts[i], result.Alerts[j]
		if a.Source != b.Source {
			return a.Source < b.Source
		}
		if a.SubscriptionRef != b.SubscriptionRef {
			return a.SubscriptionRef < b.SubscriptionRef
		}
		return a.WindowID < b.WindowID
	})
	if len(result.Alerts) > 128 {
		result.Alerts = result.Alerts[:128]
	}
	if speed.Off() {
		result.SessionCoverage = "recording-off"
		return result, ctx.Err()
	}
	allowed := map[string]bool{}
	for _, scope := range admission.Scopes {
		allowed[scope] = true
	}
	sourceScope := map[string]string{}
	any := false
	for _, source := range toolid.LedgerSources() {
		scope := toolid.LocalHistoryScope(source)
		sourceScope[source] = scope
		any = any || allowed[scope]
	}
	if !any {
		return result, ctx.Err()
	}
	defer func() {
		if readErr == nil {
			applyCockpitActivity(&result, view, allowed, sourceScope, now)
		}
	}()
	if s.cache == "" {
		return result, ctx.Err()
	}
	ledger, ok := speed.LoadPerf(s.cache)
	perf := (speed.PerfView{Ledger: ledger, OK: ok, Recording: true, Now: now}).Admitted(current)
	if !ok || ledger.Since.IsZero() {
		return result, ctx.Err()
	}
	result.SessionCoverage = "local-last-seen"
	result.Sources = append(result.Sources, "local-history")
	sort.Strings(result.Sources)
	for _, today := range appserver.CockpitTodayTotals(view.QuotaReport.Accounts, perf) {
		out := byRef[today.SubscriptionRef]
		if out != nil && allowed[sourceScope[today.Source]] && len(out.Today) < 4 {
			out.Today = append(out.Today, wire.CockpitToday{Source: today.Source, ObservedTotalTokens: today.TotalTokens, ObservedOutputTokens: today.OutputTokens, GenerationTps: today.GenerationTPS, BindingBasis: today.BindingBasis})
		}
	}
	labels := projectLabels()
	for _, session := range perf.LiveSessions() {
		if len(result.Sessions) == 64 {
			break
		}
		if !allowed[sourceScope[session.Source]] || !cockpitSubscriptionRef.MatchString(session.Ref) {
			continue
		}
		model := cockpitModelID(session.Model, session.Source, view.PublicModels)
		var effort, label *string
		switch session.Effort {
		case "low", "medium", "high", "xhigh", "max", "ultra":
			v := session.Effort
			effort = &v
		}
		if labels && session.ProjectRef != nil && safeCockpitLabel(session.ProjectLabel) {
			v := session.ProjectLabel
			label = &v
		} else if labels && session.ProjectRef != nil {
			for _, saved := range perf.Ledger.Sessions {
				if saved.Ref == session.Ref && saved.Source == session.Source && saved.ProjectRef == *session.ProjectRef && safeCockpitLabel(saved.ProjectLabel) {
					v := saved.ProjectLabel
					label = &v
					break
				}
			}
		}
		// G3-100: a real project whose records hold no readable name is not "no project"; glm-909-1: neither is
		// one whose name `project-labels off` withholds. The state says which, so the strip never guesses. D470:
		// a bucket kind (independent chat, home, none) is "no project" whatever its reference.
		title, kindName, _ := perf.SessionInfo(session.Ref, session.Source)
		kind := usageKind(kindName)
		state, label := cockpitProjectState(session.ProjectRef, label, kind, labels)
		// The live record's account is the same evidence the working signal binds on. A reference
		// outside this cockpit's subscriptions stays unbound; never substitute a source-wide one.
		var subscription *string
		if session.SubscriptionRef != nil && byRef[*session.SubscriptionRef] != nil {
			subscription = session.SubscriptionRef
		}
		// CKP-FAD-11 / CKP-MFD-19: a recorded Fast session compares as Fast; any other mode stays unreported.
		var fast *bool
		if session.Speed == "fast" {
			v := true
			fast = &v
		}
		// CKP-STRIP-16 (owner D277): the strip shows how long the session has run and what it has produced.
		started, tokens := cockpitSessionExtent(session, perf.Ledger.Sessions)
		result.Sessions = append(result.Sessions, wire.CockpitSession{SessionRef: session.Ref, Source: session.Source, SubscriptionRef: subscription, Model: model, Effort: effort, ProjectLabel: label, ProjectState: state, LastObservedAt: session.LastAt, State: session.Status, Rate: session.Rate.Value, Fast: fast, StartedAt: started, ObservedTotalTokens: tokens, ModelDisplay: cockpitUnlistedModelDisplay(model, session.Model), ProjectKind: kind})
		if labels && safeCockpitTitle(title) {
			result.Sessions[len(result.Sessions)-1].Title = &title
		}
	}
	if appserver.CockpitModelsEnabled(ctx) {
		// arch K2: the knob's comparison reads the same verified publication the public fields were converted from.
		sources, verified := map[string]bool{}, map[string]bool{}
		for source, scope := range sourceScope {
			sources[source] = allowed[scope] && cockpitReadGranted(view.Projection, source)
		}
		for ref := range byRef {
			verified[ref] = true
		}
		result.EffortComparisons = cockpitComparisons(perf, published, sources, verified, cockpitSubscriptionOrder(view.Projection)...)
	}
	if appserver.CockpitSessionsEnabled(ctx) {
		result.RecentSessions = cockpitRecentSessions(perf.Ledger.Sessions, allowed, sourceScope, byRef, labels, view.PublicModels, now)
		var pricer speed.Pricer
		if publishesPrices(view.PublicModels) {
			pricer = newPublicationPricer(view.PublicModels, view.PublicSpeedTiers, view.PublicMultipliers...)
		}
		enrichRecentSessions(result.RecentSessions, perf, pricer)
	}
	inUse := map[string]bool{}
	for _, session := range result.Sessions {
		inUse[session.Model] = true
	}
	if len(inUse) > 0 {
		result.Publication = selectCockpitPublication(published, view.Projection, inUse)
	}
	return result, ctx.Err()
}

// cockpitReadGranted reports whether the user has allowed reading the source's tool. The knob's comparison names models on
// the Deck keys, and a default-on read with no recorded grant (implicit) must not (#2856). Retired follows permitted in
// the rows package.
func cockpitReadGranted(projection rows.Projection, source string) bool {
	return slices.ContainsFunc(projection.Rows, func(row rows.Row) bool {
		return row.ID == toolid.Canonical(source) && row.State != rows.StateNeedsConsent &&
			(row.Consent == rows.ConsentAllowed || row.Consent == rows.ConsentNotRequired || row.Consent == rows.ConsentRetired)
	})
}

// cockpitUnlistedModelDisplay is the one place a raw model ID the publication does not list becomes a readable name
// (G3-134). It applies only to a model that read as "unknown" and only when the raw ID is a readable model name.
func cockpitUnlistedModelDisplay(id, raw string) *string {
	if id != "unknown" {
		return nil
	}
	if name, ok := modeldisplay.Display(raw); ok {
		return &name
	}
	return nil
}

// cockpitSessionExtent returns a live session's start and its total tokens over the recorded days of the same
// session. A start that is missing or later than the last reading is withheld; tokens are absent until the session
// has a recorded turn with every part known, and a sum that would overflow is withheld rather than wrapped.
func cockpitSessionExtent(session speed.LiveSession, recorded []speed.PerfSession) (*time.Time, *int64) {
	var started *time.Time
	if !session.StartedAt.IsZero() && !session.StartedAt.After(session.LastAt) {
		v := session.StartedAt.UTC()
		started = &v
	}
	// The ledger holds completed turns only (a turn's usage is recorded when it completes). While a turn is open
	// (speed.LiveSession.InProgress, the live projection's own predicate, not the display status) a total would
	// undercount, so none is shown until the turn is recorded (macrevb-1024-1).
	if session.InProgress {
		return started, nil
	}
	for _, saved := range recorded {
		if saved.Ref != session.Ref || saved.Source != session.Source {
			continue
		}
		if len(saved.Days) == 0 {
			return started, nil
		}
		const maxInt64 = int64(^uint64(0) >> 1)
		var sum int64
		for _, day := range saved.Days {
			total, ok := day.CompleteTotal()
			if !ok || total > maxInt64-sum {
				return started, nil
			}
			sum += total
		}
		return started, &sum
	}
	return started, nil
}

func safeCockpitLabel(s string) bool {
	if s == "" || utf8.RuneCountInString(s) > 64 || strings.ContainsAny(s, "/\\") {
		return false
	}
	for _, r := range s {
		if unicode.IsControl(r) {
			return false
		}
	}
	return true
}

// Only model IDs from the verified publication cross the cache boundary. Every raw id resolves through the one
// identity layer (modelid, b8-owner-14/15/16); an id it cannot resolve is "unknown", never another model.
func cockpitModelID(raw, source string, models []digest.Model) string {
	if id, ok := modelIndex(models).Resolve(source, raw); ok {
		return id
	}
	return "unknown"
}

// modelIndex keeps the index of the last publication model list it was asked for; the cockpit resolves many ids
// against one list per refresh.
var modelIndexCache struct {
	sync.Mutex
	first *digest.Model
	n     int
	index *modelid.Index
}

func modelIndex(models []digest.Model) *modelid.Index {
	if len(models) == 0 {
		return nil
	}
	c := &modelIndexCache
	c.Lock()
	defer c.Unlock()
	if c.index == nil || c.first != &models[0] || c.n != len(models) {
		c.first, c.n, c.index = &models[0], len(models), modelid.New(models)
	}
	return c.index
}

// unnamedProjectLabel: the label of a project that has a reference but no readable name. The page shows it
// in the viewer's language (prototype-tape.ts matches this exact text).
func unnamedProjectLabel(string) *string {
	v := "Unnamed project"
	return &v
}
