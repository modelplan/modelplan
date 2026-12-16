// SPDX-License-Identifier: MIT
package main

import (
	"reflect"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

func groupFixture(consent map[string]rows.Consent) rows.Projection {
	var p rows.Projection
	for _, id := range []string{"codex", "claude", "gemini"} {
		p.Rows = append(p.Rows, rows.Row{ID: id, Kind: rows.KindTool, Consent: consent[id]})
	}
	return p
}

var groupPublished = []wire.CockpitPublicationModel{
	{ID: "gpt-x", DeveloperID: "openai"}, {ID: "gpt-y", DeveloperID: "openai"},
	{ID: "claude-a", DeveloperID: "anthropic"}, {ID: "gemini-a", DeveloperID: "google"},
}

func groupProviders(g *wire.CockpitModelGroup) map[string][]string {
	out := map[string][]string{}
	for _, p := range g.Providers {
		out[p.RowID] = p.Models
	}
	return out
}

// Section 15: no consent at all leaves the group empty and says so.
func TestModelGroupNoConsent(t *testing.T) {
	g := cockpitModelGroup(groupFixture(map[string]rows.Consent{"codex": rows.ConsentUnset, "claude": rows.ConsentDenied}), groupPublished, nil)
	if g.State != wire.ModelGroupNoConsent || len(g.Providers) != 0 {
		t.Fatalf("group = %+v", g)
	}
}

// Consent to one provider changes that one only (P2-44 acceptance): the others stay out, and a provider with consent
// but no reading yet is in (its models are known, its numbers are not).
func TestModelGroupConsentChangesOnlyThatProvider(t *testing.T) {
	none := groupFixture(map[string]rows.Consent{})
	before := cockpitModelGroup(none, groupPublished, nil)
	one := cockpitModelGroup(groupFixture(map[string]rows.Consent{"codex": rows.ConsentAllowed}), groupPublished, nil)
	if before.State != wire.ModelGroupNoConsent || one.State != wire.ModelGroupReady {
		t.Fatalf("states %v %v", before.State, one.State)
	}
	if got := groupProviders(one); !reflect.DeepEqual(got, map[string][]string{"codex": {"gpt-x", "gpt-y"}}) {
		t.Fatalf("codex consent: %+v", got)
	}
	two := cockpitModelGroup(groupFixture(map[string]rows.Consent{"codex": rows.ConsentAllowed, "claude": rows.ConsentImplicit}), groupPublished, nil)
	got := groupProviders(two)
	if !reflect.DeepEqual(got["codex"], groupProviders(one)["codex"]) || !reflect.DeepEqual(got["claude"], []string{"claude-a"}) || len(got) != 2 {
		t.Fatalf("second consent moved the first or let a third in: %+v", got)
	}
	// Revoking the second leaves the first exactly as it was.
	if back := groupProviders(cockpitModelGroup(groupFixture(map[string]rows.Consent{"codex": rows.ConsentAllowed, "claude": rows.ConsentDenied}), groupPublished, nil)); !reflect.DeepEqual(back, groupProviders(one)) {
		t.Fatalf("revoke: %+v", back)
	}
}

func TestModelGroupNoModelsAndHidden(t *testing.T) {
	if g := cockpitModelGroup(groupFixture(map[string]rows.Consent{"codex": rows.ConsentAllowed}), nil, nil); g.State != wire.ModelGroupNoModels || len(g.Providers) != 0 {
		t.Fatalf("no published models: %+v", g)
	}
	ref := "0123456789abcdef"
	p := groupFixture(map[string]rows.Consent{"codex": rows.ConsentAllowed, "claude": rows.ConsentAllowed})
	p.Rows[0].Accounts = []rows.Account{{SubscriptionRef: &ref}}
	g := cockpitModelGroup(p, groupPublished, []string{ref})
	if got := groupProviders(g); !reflect.DeepEqual(got, map[string][]string{"claude": {"claude-a"}}) {
		t.Fatalf("hidden subscription stayed in the group: %+v", got)
	}
	// Hiding the only consented provider leaves no group, not no_models: nothing visible has consent.
	p2 := groupFixture(map[string]rows.Consent{"codex": rows.ConsentAllowed})
	p2.Rows[0].Accounts = []rows.Account{{SubscriptionRef: &ref}}
	if g := cockpitModelGroup(p2, groupPublished, []string{ref}); g.State != wire.ModelGroupNoConsent {
		t.Fatalf("all hidden: %+v", g)
	}
}
