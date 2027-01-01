// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"slices"
	"sort"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/queries"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

type sharedCockpit struct {
	backend appserver.Backend
	cache   string
}

func (s sharedCockpit) AdmitCockpit(ctx context.Context, stamp appserver.Stamp) (queries.CockpitAdmission, error) {
	view, err := appserver.BoundView(ctx, s.backend)
	if err != nil {
		return queries.CockpitAdmission{}, err
	}
	if view.Stamp != stamp {
		return queries.CockpitAdmission{}, appserver.ProtocolError{Code: wire.CodeConsentChanged}
	}
	if len(view.Scopes) == 0 {
		return queries.CockpitAdmission{}, appserver.ProtocolError{Code: wire.CodeConsentRejected}
	}
	scopes := append([]string{}, view.Scopes...)
	sort.Strings(scopes)
	// WP-17: the view the admission was decided on is the one the read uses.
	return queries.CockpitAdmission{Stamp: stamp, Scopes: scopes, View: &view}, nil
}
func (s sharedCockpit) ReadCockpit(ctx context.Context, a queries.CockpitAdmission) (wire.CockpitData, error) {
	var view appserver.View
	if a.View != nil {
		view = *a.View
	} else {
		v, err := s.backend.Get(ctx)
		if err != nil {
			return wire.CockpitData{}, err
		}
		view = v
	}
	scopes := append([]string{}, view.Scopes...)
	sort.Strings(scopes)
	if view.Stamp != a.Stamp || !slices.Equal(scopes, a.Scopes) {
		return wire.CockpitData{}, appserver.ProtocolError{Code: wire.CodeConsentChanged}
	}
	data := wire.CockpitData{
		Projection: wire.ProjectWithEvents(view.Projection, view.ResetEvents,
			appserver.ResetEventsEnabled(ctx), appserver.WindowSourcesEnabled(ctx), appserver.MemberRefreshEnabled(ctx),
			appserver.ResetEventLinksEnabled(ctx), appserver.AccountTodayEnabled(ctx),
			false, // cockpit forecasts are delivered by the rows subscription
			false, // the cockpit projection contains publication reset events
			appserver.APIAccountsEnabled(ctx), appserver.WindowDeadlinesEnabled(ctx), appserver.QuotaDisplayEnabled(ctx),
			false, // the refill cue belongs to the widget's rows stream
			appserver.WindowExpiryEnabled(ctx), appserver.LocalUsageEnabled(ctx), appserver.LastCauseEnabled(ctx), appserver.ResetArrivalsEnabled(ctx), appserver.CauseFactsEnabled(ctx), appserver.LiveSpeedEnabled(ctx), appserver.QuotaConclusionEnabled(ctx)),
		Subscriptions: []wire.CockpitSubscription{},
	}
	if appserver.CockpitPublicationStateEnabled(ctx) {
		data.Projection.PublicationState = view.PublicationState
	}
	if appserver.DisplayMessagesEnabled(ctx) {
		key, tools, action := rows.SummaryMessage(data.Projection.RowsSummary, data.Projection.Rows)
		if key != "" {
			data.SummaryMessage = &wire.DisplayMessage{Key: key, Args: wire.DisplayMessageArgs{Tools: tools, Action: action}}
		}
	}
	groups := map[string][]wire.CockpitAccount{}
	for _, row := range data.Projection.Rows {
		for _, account := range row.Accounts {
			if account.SubscriptionRef != nil {
				ref := *account.SubscriptionRef
				groups[ref] = append(groups[ref], wire.CockpitAccount{Tool: row.ID, Account: account})
			}
		}
	}
	refs := []string{}
	for ref := range groups {
		refs = append(refs, ref)
	}
	sort.Strings(refs)
	for _, ref := range refs {
		data.Subscriptions = append(data.Subscriptions, wire.CockpitSubscription{SubscriptionRef: ref, Accounts: groups[ref]})
	}
	// One reply holds one day: when midnight passes while it is built, it is counted again (AUD-02).
	for (appserver.CockpitDetailsEnabled(ctx) || appserver.CockpitHistoryEnabled(ctx)) && data.CalculatedOn != cockpitDay() {
		data.CalculatedOn = cockpitDay()
		if appserver.CockpitDetailsEnabled(ctx) {
			details, err := s.cockpitDetails(ctx, view, a, groups)
			if err != nil {
				return wire.CockpitData{}, err
			}
			data.Details = &details
		}
		if appserver.CockpitHistoryEnabled(ctx) {
			history, err := s.cockpitHistory(ctx, view, a, groups)
			if err != nil {
				return wire.CockpitData{}, err
			}
			data.History = &history
		}
	}
	if appserver.DisplayEventsEnabled(ctx) {
		var notices []rows.ResetEvent
		if data.Details != nil {
			notices = data.Details.ResetEvents
		}
		data.Projection.Rows = rows.WithDisplayEvents(data.Projection.Rows, notices, cockpitHistoryNow().Local())
	}
	return data, nil
}

// cockpitDay is the local calendar day the details and the history count "today" by.
func cockpitDay() string { return cockpitHistoryNow().Local().Format(time.DateOnly) }
