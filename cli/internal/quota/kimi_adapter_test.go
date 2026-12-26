// SPDX-License-Identifier: MIT
package quota

import (
	"testing"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

func TestKimiScopeRefreshAuthorisesTheSelectedRoute(t *testing.T) {
	key, login := consent.ScopeKimiAccountUsageAPIKey, consent.ScopeKimiAccountUsageSavedLogin
	for _, tc := range []struct {
		route, scope string
		access       *ReaderAccess
	}{
		{"kimi.api_key", key, nil},
		{"kimi.saved_login", login, &ReaderAccess{Grants: map[string]ReaderGrant{
			toolid.Kimi: {SavedLogin: true, Generation: "synthetic-grant"},
		}}},
	} {
		t.Run(tc.route, func(t *testing.T) {
			p := Paths{Cache: t.TempDir(), ReaderAccess: tc.access}
			for _, granted := range []string{key, login, ""} {
				state := consent.Empty()
				state.RequireConsent = true
				if granted != "" {
					state.Scopes[granted] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
				}
				for _, asked := range []string{key, login} {
					want := granted == tc.scope && asked == tc.scope
					if got := adapterAllowsScopeRefresh(p, toolid.Kimi, asked, state, consent.Automatic); got != want {
						t.Errorf("refresh %s with grant %q = %v, want %v", asked, granted, got, want)
					}
				}
			}
		})
	}
}
