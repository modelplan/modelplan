// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// After a confirmed consent reset every permission must be given again (docs/cli-consent.md), for
// every tool with a local scope. The list of later-installed tools outlives the reset, so the D240
// grant must not allow their local logs again: neither one it had allowed before, nor one the user
// had refused. A tool of the first-run baseline and a scope that is off by default (OpenCode V2
// history) hold as well, also when the user had allowed them.
func TestD240ConfirmedResetIsNotFollowedByAnAutomaticGrant(t *testing.T) {
	const later, baseline = "later", "baseline"
	for _, d := range consent.Definitions() {
		if d.Class != consent.Local {
			continue
		}
		for _, installed := range []string{later, baseline} {
			for _, choice := range []string{"undecided", "allowed", "refused"} {
				t.Run(d.Tool+"/"+installed+"/"+choice, func(t *testing.T) {
					cache := t.TempDir()
					paths := func(a consent.Admission) quota.Paths { return quota.ProductionPathsWithAdmission(cache, "1.0.0", a) }
					other := "cursor"
					if d.Tool == other {
						other = "claude"
					}
					var b *SharedBackend
					var install func()
					if installed == later {
						b, install = laterToolBackendWith(t, other, d.Tool, paths)
					} else {
						b, install = laterToolBackendWith(t, d.Tool, other, paths)
					}
					install()
					before := consent.Capture().State()
					if granted := before.Scopes[d.ID].Allowed; granted != (installed == later && d.DefaultCheck) {
						t.Fatalf("setup: automatic grant = %v: %+v", granted, before.Scopes)
					}
					if choice != "undecided" {
						grant := consent.Grant{RequestID: "user-choice", ExpectStoreEpoch: before.StoreEpoch, ExpectGeneration: before.Generation, ConsentTextVersion: consent.TextVersion}
						hooks := consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) { return consent.Record{}, nil }}
						if choice == "allowed" {
							grant.Allow = []string{d.ID}
						} else {
							grant.Deny = []string{d.ID}
						}
						if _, err := consent.ApplyGrant(consent.Path(), grant, hooks); err != nil {
							t.Fatal(err)
						}
						if r := consent.Capture().State().Scopes[d.ID]; r.Allowed != (choice == "allowed") {
							t.Fatalf("setup: the user's choice was not recorded: %+v", r)
						}
					}
					if _, err := consent.Reset(consent.Path()); err != nil {
						t.Fatal(err)
					}
					if _, err := b.Get(context.Background()); err != nil {
						t.Fatal(err)
					}
					admission := consent.Capture()
					state := admission.State()
					if len(state.Scopes) != 0 {
						t.Fatalf("a reset store got a permission the user did not give: %+v", state.Scopes)
					}
					for _, local := range consent.Definitions() {
						if local.Class == consent.Local && state.AllowsScope(local.ID, admission.Mode()) {
							t.Errorf("%s is allowed after the reset", local.ID)
						}
					}
					// The tool is offered instead, like any other undecided later install (D238). OpenCode V2
					// history belongs to the OpenCode row and has none of its own.
					if row := laterRow(t, b, d.Tool); installed == later && d.DefaultCheck && (row == nil || row.Consent != rows.ConsentUnset) {
						t.Fatalf("the later-installed tool is not offered after the reset: %+v", row)
					}
				})
			}
		}
	}
}
