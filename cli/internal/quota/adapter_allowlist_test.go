// SPDX-License-Identifier: MIT
package quota

import (
	"testing"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// routesWithoutAdapter are the routes that still wait for their provider's move onto the adapter contract
// (#2109). The list may only shrink: a migrated route is deleted here in the same change, and a new route
// starts with an adapter. Local history is host-owned (D825) and never gets a vendor adapter.
var routesWithoutAdapter = map[string]string{
	"codex.oauth":               "next slice",
	"codex.app_server":          "next slice",
	"codex.session_logs":        "host-owned local history",
	"antigravity.local_history": "host-owned local history",
	"gemini.saved_login":        "not migrated",
	"grok.saved_login":          "not migrated",
	"kimi.saved_login":          "not migrated",
	"kimi.api_key":              "not migrated",
	"cursor.saved_login":        "not migrated",
	"minimax.api_key":           "not migrated",
	"deepseek.api_key":          "not migrated",
	"opencodego.api_key":        "not migrated",
	"opencodego.opencode_store": "not migrated",
}

// The length at this commit. Lower it with every migrated route; never raise it.
const routesWithoutAdapterCount = 13

func TestEveryRouteNamesItsAdapter(t *testing.T) {
	if len(routesWithoutAdapter) != routesWithoutAdapterCount {
		t.Errorf("the allowlist has %d routes, the recorded length is %d: give a new route an adapter, lower the length for a migrated one", len(routesWithoutAdapter), routesWithoutAdapterCount)
	}
	reg := loadRouteRegistry(t)
	listed := map[string]bool{}
	for _, route := range reg.Routes {
		listed[route.ID] = true
		_, waiting := routesWithoutAdapter[route.ID]
		switch {
		case route.Adapter == "" && !waiting:
			t.Errorf("%s names no adapter in routes.registry.json", route.ID)
		case route.Adapter != "" && waiting:
			t.Errorf("%s has adapter %q: delete it from routesWithoutAdapter and lower the recorded length", route.ID, route.Adapter)
		}
	}
	for id := range routesWithoutAdapter {
		if !listed[id] {
			t.Errorf("%s is no longer a route: delete it from routesWithoutAdapter", id)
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
