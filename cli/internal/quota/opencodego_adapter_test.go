// SPDX-License-Identifier: MIT
package quota

import (
	"testing"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

func TestOpenCodeGoScopeRefreshAuthorisesTheSelectedRoute(t *testing.T) {
	const key = consent.ScopeOpenCodeGoAccountUsageAPIKey
	const store = consent.ScopeOpenCodeGoAccountUsageOpenCodeStore
	for _, tc := range []struct {
		name, env      string
		grants         []string
		pasted         bool
		route, allowed string
	}{
		{"key alone", "synthetic", []string{key}, false, "opencodego.api_key", key},
		{"store alone", "synthetic", []string{store}, false, "opencodego.opencode_store", store},
		{"neither", "", nil, false, "", ""},
		{"both with key", "synthetic", []string{key, store}, false, "opencodego.api_key", key},
		{"both without key", "", []string{key, store}, false, "opencodego.opencode_store", store},
		{"pasted key", "", []string{key}, true, "opencodego.api_key", key},
		{"pasted key blocks store fallback", "", []string{store}, true, "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			isolateHome(t)
			t.Setenv("OPENCODE_API_KEY", tc.env)
			// Route selection checks the live grants against the captured admission.
			if err := consent.Change(consent.Path(), func(state *consent.State) error {
				state.RequireConsent = true
				for _, scope := range tc.grants {
					state.Scopes[scope] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
				}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			admission := consent.Capture()
			state := admission.State()
			p := Paths{Cache: t.TempDir(), Admission: &admission}
			if tc.pasted {
				if err := SetManualKey(p.Cache, toolid.OpenCodeGo, fakeGoKey, ""); err != nil {
					t.Fatal(err)
				}
			}
			selector, ok := readerAdapters[toolid.OpenCodeGo].(routeSelector)
			if !ok {
				t.Fatal("OpenCode Go has no registered route selector")
			}
			if got := selector.SelectedRoute(p); got != tc.route {
				t.Errorf("selected route %q, want %q", got, tc.route)
			}
			for _, scope := range []string{key, store} {
				if got := adapterAllowsScopeRefresh(p, toolid.OpenCodeGo, scope, state, consent.Automatic); got != (scope == tc.allowed) {
					t.Errorf("refresh for %s = %v, want %v", scope, got, scope == tc.allowed)
				}
			}
		})
	}
}
