// SPDX-License-Identifier: MIT
package quota

import (
	"testing"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

func TestMiniMaxScopeRefreshAuthorisesOnlyItsOwnGrant(t *testing.T) {
	const scope = consent.ScopeMiniMaxAccountUsageAPIKey
	const other = consent.ScopeDeepSeekAccountUsageAPIKey
	for _, tc := range []struct {
		name    string
		granted string
		want    bool
	}{
		{"MiniMax alone", scope, true},
		{"another API key alone", other, false},
		{"no grant", "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			state := consent.Empty()
			state.RequireConsent = true
			if tc.granted != "" {
				state.Scopes[tc.granted] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
			}
			if got := adapterAllowsScopeRefresh(Paths{}, "minimax", scope, state, consent.Automatic); got != tc.want {
				t.Errorf("minimax.api_key refresh = %v, want %v", got, tc.want)
			}
			if adapterAllowsScopeRefresh(Paths{}, "minimax", other, state, consent.Automatic) {
				t.Error("MiniMax accepted a refresh for another provider's scope")
			}
		})
	}
}
