// SPDX-License-Identifier: MIT
package main

import (
	"sort"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// cockpitModelGroup is the one answer to which published models the model key, the small screen, the tier lamps, the
// stars and the knob may use (spec section 15). It reads the row's consent, not eligibleCockpitVendors: a provider with
// consent but no reading yet is in the group, because its models are known even though its numbers are not.
// A tool row whose subscriptions are all hidden is out (the rule AUD-05 uses for the "all" scope: a reference the App hides).
// Consenting or revoking one provider changes that provider's entry only.
func cockpitModelGroup(projection rows.Projection, published []wire.CockpitPublicationModel, hidden []string) *wire.CockpitModelGroup {
	hiddenSet := map[string]bool{}
	for _, ref := range hidden {
		hiddenSet[ref] = true
	}
	group := &wire.CockpitModelGroup{State: wire.ModelGroupNoConsent, Providers: []wire.CockpitModelGroupProvider{}}
	consented := false
	for _, row := range projection.Rows {
		vendor := cockpitToolVendors[row.ID]
		if row.Kind != rows.KindTool || vendor == "" || (row.Consent != rows.ConsentAllowed && row.Consent != rows.ConsentImplicit) {
			continue
		}
		refs, shown := 0, 0
		for _, account := range row.Accounts {
			if account.SubscriptionRef == nil {
				continue
			}
			refs++
			if !hiddenSet[*account.SubscriptionRef] {
				shown++
			}
		}
		if refs > 0 && shown == 0 {
			continue
		}
		consented = true
		models := []string{}
		for _, model := range published {
			if model.DeveloperID == vendor {
				models = append(models, model.ID)
			}
		}
		if len(models) == 0 {
			continue
		}
		group.Providers = append(group.Providers, wire.CockpitModelGroupProvider{RowID: row.ID, Models: models})
	}
	sort.Slice(group.Providers, func(i, j int) bool { return group.Providers[i].RowID < group.Providers[j].RowID })
	if len(group.Providers) > 0 {
		group.State = wire.ModelGroupReady
	} else if consented {
		group.State = wire.ModelGroupNoModels
	}
	return group
}
