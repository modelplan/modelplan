// SPDX-License-Identifier: MIT
package quota

import (
	"testing"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

func TestDeepSeekScopeRefreshAuthorisesOnlyAPIKey(t *testing.T) {
	const route = "deepseek.api_key"
	const scope = consent.ScopeDeepSeekAccountUsageAPIKey
	if owner, ok := providers.Owner(route); !ok || owner != deepseekVendor {
		t.Errorf("%s owner = %q, want %q", route, owner, deepseekVendor)
	}
	for _, granted := range []string{scope, "", consent.ScopeZaiAccountUsageAPIKey} {
		state := consent.Empty()
		state.RequireConsent = true
		if granted != "" {
			state.Scopes[granted] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		}
		want := granted == scope
		if got := adapterAllowsScopeRefresh(Paths{}, deepseekVendor, scope, state, consent.Automatic); got != want {
			t.Errorf("%s refresh with grant %q = %v, want %v", route, granted, got, want)
		}
	}
}
