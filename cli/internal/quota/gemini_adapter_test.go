// SPDX-License-Identifier: MIT
package quota

import (
	"testing"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

func TestGeminiScopeRefreshRequiresSavedLogin(t *testing.T) {
	const login = consent.ScopeGeminiAccountUsageSavedLogin
	routes := providers.Routes(toolid.Gemini)
	if len(routes) != 1 || routes[0].ID != "gemini.saved_login" || routes[0].Permission != login {
		t.Fatalf("Gemini adapter routes = %+v, want only the saved-login route", routes)
	}
	for _, tc := range []struct {
		name    string
		granted []string
		want    bool
	}{
		{"saved login alone", []string{login}, true},
		{"no grants", nil, false},
		{"other Gemini grants", []string{consent.ScopeGeminiAccountUsageTokenRefresh, consent.ScopeGeminiLocalHistory}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			state := consent.Empty()
			state.RequireConsent = true
			for _, scope := range tc.granted {
				state.Scopes[scope] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
			}
			if got := adapterAllowsScopeRefresh(Paths{}, toolid.Gemini, login, state, consent.Automatic); got != tc.want {
				t.Errorf("saved-login refresh allowed = %v, want %v", got, tc.want)
			}
			if adapterAllowsScopeRefresh(Paths{}, toolid.Gemini, consent.ScopeGeminiAccountUsageTokenRefresh, state, consent.Automatic) {
				t.Error("token refresh must not start a quota read")
			}
		})
	}
}
