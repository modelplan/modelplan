// SPDX-License-Identifier: MIT
package quota

import (
	"testing"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

func TestEveryRouteNamesItsAdapter(t *testing.T) {
	reg := loadRouteRegistry(t)
	for _, route := range reg.Routes {
		scope, ok := consent.Definition(route.Scope)
		if !ok || (route.Adapter == "") != (scope.Class == consent.Local) {
			t.Errorf("%s: only host-owned local history may omit the adapter (scope %q, adapter %q)", route.ID, route.Scope, route.Adapter)
		}
	}
}

// A scope refresh is authorised for the selected Z.ai route only: the other scope never stands in for it.
func TestZaiScopeRefreshAuthorisesTheSelectedRoute(t *testing.T) {
	keyScope, loginScope := consent.ScopeZaiAccountUsageAPIKey, consent.ScopeZaiAccountUsageSavedLogin
	source := func(tool string) Paths {
		return Paths{Cache: t.TempDir(), ReaderAccess: &ReaderAccess{Grants: map[string]ReaderGrant{"zai": {ConfigSource: &ZaiConfigSource{Tool: tool}}}}}
	}
	only := func(scope string) consent.State {
		state := consent.Empty()
		state.RequireConsent = true
		state.Scopes = map[string]consent.Record{scope: {Allowed: true, ConsentTextVersion: consent.TextVersion}}
		return state
	}
	for _, tc := range []struct {
		p            Paths
		route, scope string
	}{
		{Paths{Cache: t.TempDir()}, "zai.env_key", keyScope},
		{source("zcode"), "zcode.provider_file_key", keyScope},
		{source("claude-code"), "zai.claude_code_settings_key", keyScope},
		{source("zcode-login"), "zcode.signin", loginScope},
	} {
		if got := (zaiAdapter{}).SelectedRoute(tc.p); got != tc.route {
			t.Errorf("selected route %q, want %q", got, tc.route)
		}
		for _, granted := range []string{keyScope, loginScope} {
			for _, asked := range []string{keyScope, loginScope} {
				want := granted == tc.scope && asked == tc.scope
				if got := adapterAllowsScopeRefresh(tc.p, "zai", asked, only(granted), consent.Automatic); got != want {
					t.Errorf("%s: %s refresh with only %s granted = %v, want %v", tc.route, asked, granted, got, want)
				}
			}
		}
	}
}
