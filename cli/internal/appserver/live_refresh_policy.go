// SPDX-License-Identifier: MIT
package appserver

import (
	"github.com/modelplan/modelplan/cli/internal/consent"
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
func liveRefreshScopes(state consent.State, mode string) []string {
	// Both Kimi permissions can be granted together. Only the selected route
	// should claim the provider's shared refresh slot.
	kimiScope := consent.ScopeKimiAccountUsageSavedLogin
	if state.AllowsScope(consent.ScopeKimiAccountUsageAPIKey, mode) {
		kimiScope = consent.ScopeKimiAccountUsageAPIKey
		if state.AllowsScope(consent.ScopeKimiAccountUsageSavedLogin, mode) {
			kimiScope = state.ScopeFor(toolid.Kimi, consent.Credential)
		}
	}
	// Both OpenCode Go keys share one reader. Keep its usual slot when both
	// are allowed, but a store-only grant must schedule under its own scope.
	openCodeScope := consent.ScopeOpenCodeGoAccountUsageAPIKey
	if !state.AllowsScope(openCodeScope, mode) {
		openCodeScope = consent.ScopeOpenCodeGoAccountUsageOpenCodeStore
	}
	candidates := []string{
		consent.ScopeCodexRuntimeUsage,
		consent.ScopeClaudeAccountUsageSavedLogin,
		consent.ScopeGeminiAccountUsageSavedLogin,
		consent.ScopeCursorAccountUsageSavedLogin,
		consent.ScopeCopilotRuntimeUsage,
		kimiScope,
		consent.ScopeGrokAccountUsageSavedLogin,
		consent.ScopeKiroRuntimeUsage,
		consent.ScopeAntigravityRuntimeUsage,
		consent.ScopeZaiAccountUsageAPIKey,
		consent.ScopeZaiAccountUsageSavedLogin,
		consent.ScopeMiniMaxAccountUsageAPIKey,
		consent.ScopeDeepSeekAccountUsageAPIKey,
		openCodeScope,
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
