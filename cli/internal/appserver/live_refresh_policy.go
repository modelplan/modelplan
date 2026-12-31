// SPDX-License-Identifier: MIT
package appserver

import (
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// liveRefreshScopes is a closed list of quota routes. In particular it does not
// infer quota from local history. Standard routes that the compiled policy turns
// on by default (consent.ScopeDefinition.DefaultCheck, owner decision 2026-11-06:
// a tool's own runtime/local sign-in is read without a consent click) are live
// until the user turns them off; a recorded refusal, a tool-level denial,
// RequireConsent and readers-off still win, through consent.AllowsScope. Every
// caller must still recheck the fence, admission and provider-wide budget at
// execution time.
func liveRefreshScopes(p quota.Paths, state consent.State, mode string) []string {
	return refreshScopes(state, mode, func(tool string) string {
		return quota.SelectedRefreshScope(p, tool)
	})
}

func refreshScopes(state consent.State, mode string, choose func(string) string) []string {
	// Each pair shares one slot. When both grants stand, only the adapter
	// knows which source the current paths select.
	selected := func(tool, key, login string) string {
		if !state.AllowsScope(key, mode) {
			return login
		}
		if !state.AllowsScope(login, mode) {
			return key
		}
		return choose(tool)
	}
	candidates := []string{
		consent.ScopeCodexRuntimeUsage,
		consent.ScopeClaudeAccountUsageSavedLogin,
		consent.ScopeGeminiAccountUsageSavedLogin,
		consent.ScopeCursorAccountUsageSavedLogin,
		consent.ScopeCopilotRuntimeUsage,
		selected(toolid.Kimi, consent.ScopeKimiAccountUsageAPIKey, consent.ScopeKimiAccountUsageSavedLogin),
		consent.ScopeGrokAccountUsageSavedLogin,
		consent.ScopeKiroRuntimeUsage,
		consent.ScopeAntigravityRuntimeUsage,
		consent.ScopeZaiAccountUsageAPIKey,
		consent.ScopeZaiAccountUsageSavedLogin,
		consent.ScopeMiniMaxAccountUsageAPIKey,
		consent.ScopeDeepSeekAccountUsageAPIKey,
		selected(toolid.OpenCodeGo, consent.ScopeOpenCodeGoAccountUsageAPIKey, consent.ScopeOpenCodeGoAccountUsageOpenCodeStore),
	}
	var scopes []string
	for _, scope := range candidates {
		if state.AllowsScope(scope, mode) {
			scopes = append(scopes, scope)
		}
	}
	return scopes
}

// OpenCode's store permission describes a credential read, but the account
// shown on the card uses the same API-key route whichever key was sent.
func memberRefreshRoute(d consent.ScopeDefinition) rows.Route {
	if d.ID == consent.ScopeOpenCodeGoAccountUsageOpenCodeStore {
		return routeForSource("native:" + d.Tool)
	}
	return rows.Route(d.Route)
}
