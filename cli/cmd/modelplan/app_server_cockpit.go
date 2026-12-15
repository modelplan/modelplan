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
	"github.com/modelplan/modelplan/cli/internal/store"
)

type sharedCockpit struct {
	backend          appserver.Backend
	cache            string
	publicationStore *store.Store
}

func (s sharedCockpit) AdmitCockpit(ctx context.Context, stamp appserver.Stamp) (queries.CockpitAdmission, error) {
	view, err := s.backend.Get(ctx)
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
	data := wire.CockpitData{Projection: wire.ProjectWithEvents(view.Projection, view.ResetEvents, appserver.ResetEventsEnabled(ctx), appserver.WindowSourcesEnabled(ctx), appserver.MemberRefreshEnabled(ctx), appserver.ResetEventLinksEnabled(ctx), appserver.AccountTodayEnabled(ctx), false, appserver.APIAccountsEnabled(ctx)), Subscriptions: []wire.CockpitSubscription{}}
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
	if !appserver.CockpitDetailsEnabled(ctx) && !appserver.CockpitHistoryEnabled(ctx) {
		return data, nil
	}
	day := cockpitDay()
	for {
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
		// Midnight passed in between: count again, so that one reply holds one day (AUD-02).
		if after := cockpitDay(); after != day {
			day = after
			continue
		}
		data.CalculatedOn = day
		return data, nil
	}
}

// cockpitDay is the local calendar day the details and the history count "today" by.
func cockpitDay() string { return cockpitHistoryNow().Local().Format(time.DateOnly) }
