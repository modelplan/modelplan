// SPDX-License-Identifier: MIT
package appserver

import (
	"testing"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// Owner decision 2026-11-06 (G3-19/G3-20): standard routes the compiled policy checks by
// default are live without a consent click; every other route needs an explicit grant, and a
// refusal, a tool-level denial, RequireConsent or readers-off always wins.
func TestLiveRefreshScopesHonourDefaultsAndExplicitGrants(t *testing.T) {
	scopes := []string{
		consent.ScopeCodexRuntimeUsage,
		consent.ScopeClaudeAccountUsageSavedLogin,
		consent.ScopeGeminiAccountUsageSavedLogin,
		consent.ScopeCursorAccountUsageSavedLogin,
		consent.ScopeCopilotRuntimeUsage,
		consent.ScopeKimiAccountUsageSavedLogin,
		consent.ScopeKimiAccountUsageAPIKey,
		consent.ScopeGrokAccountUsageSavedLogin,
		consent.ScopeKiroRuntimeUsage,
		consent.ScopeAntigravityRuntimeUsage,
		consent.ScopeZaiAccountUsageAPIKey,
		consent.ScopeMiniMaxAccountUsageAPIKey,
		consent.ScopeOpenCodeGoAccountUsageAPIKey,
	}
	selected := func(got []string, scope string) bool {
		for _, s := range got {
			if s == scope {
				return true
			}
		}
		return false
	}
	for _, scope := range scopes {
		t.Run(scope, func(t *testing.T) {
			definition, _ := consent.Definition(scope)
			state := consent.Empty()
			if got := liveRefreshScopes(quota.Paths{}, state, consent.Automatic); selected(got, scope) != definition.DefaultCheck {
				t.Fatalf("undecided scope selected=%t, default=%t: %v", selected(got, scope), definition.DefaultCheck, got)
			}
			required := consent.Empty()
			required.RequireConsent = true
			if got := liveRefreshScopes(quota.Paths{}, required, consent.Automatic); len(got) != 0 {
				t.Fatalf("RequireConsent still scheduled defaults: %v", got)
			}
			vetoed := consent.Empty()
			vetoed.Tools[definition.Tool] = consent.Record{Allowed: false, ConsentTextVersion: consent.TextVersion}
			if got := liveRefreshScopes(quota.Paths{}, vetoed, consent.Automatic); selected(got, scope) {
				t.Fatalf("tool denial scheduled %s", scope)
			}
			state.Scopes[scope] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
			if got := liveRefreshScopes(quota.Paths{}, state, consent.Automatic); !selected(got, scope) {
				t.Fatalf("explicit grant not selected: %v", got)
			}
			if got := liveRefreshScopes(quota.Paths{}, state, consent.Off); len(got) != 0 {
				t.Fatalf("readers off selected a scope: %v", got)
			}
			state.Scopes[scope] = consent.Record{Allowed: false, ConsentTextVersion: consent.TextVersion}
			if got := liveRefreshScopes(quota.Paths{}, state, consent.Automatic); selected(got, scope) {
				t.Fatalf("denied scope selected: %v", got)
			}
			state.Scopes[scope] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion - 1}
			if got := liveRefreshScopes(quota.Paths{}, state, consent.Automatic); selected(got, scope) {
				t.Fatalf("old consent text selected: %v", got)
			}
		})
	}
}

func TestLiveRefreshScopesSelectOneKimiRoute(t *testing.T) {
	state := consent.Empty()
	state.RequireConsent = true
	login, key := consent.ScopeKimiAccountUsageSavedLogin, consent.ScopeKimiAccountUsageAPIKey
	allowed := consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
	state.Scopes[login], state.Scopes[key] = allowed, allowed
	loginAccess := &quota.ReaderAccess{Grants: map[string]quota.ReaderGrant{
		toolid.Kimi: {SavedLogin: true, Generation: "synthetic-grant"},
	}}
	paths := quota.Paths{ReaderAccess: loginAccess}
	check := func(want string) {
		t.Helper()
		admission := consent.NewAdmission(state, consent.Automatic)
		paths.Admission = &admission
		if got := liveRefreshScopes(paths, state, consent.Automatic); len(got) != 1 || got[0] != want {
			t.Fatalf("scheduled %v, want only %s", got, want)
		}
	}
	check(login)
	state.Tools[toolid.Kimi] = consent.Record{KeyEnv: "KIMI_CODE_API_KEY"}
	paths.ReaderAccess = nil
	check(key)
	state.Scopes[key] = consent.Record{Allowed: false, ConsentTextVersion: consent.TextVersion}
	paths.ReaderAccess = loginAccess
	check(login)
}

func TestLiveRefreshScopesExcludeLocalHistory(t *testing.T) {
	state := consent.Empty()
	locals := []string{consent.ScopeAmpLocalHistory, consent.ScopeDroidLocalHistory, consent.ScopeQwenLocalHistory, consent.ScopeOpenCodeV2LocalHistory, consent.ScopeCodexLocalHistory}
	for _, scope := range locals {
		state.Scopes[scope] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
	}
	for _, got := range liveRefreshScopes(quota.Paths{}, state, consent.Automatic) {
		for _, local := range locals {
			if got == local {
				t.Fatalf("local history selected as quota: %s", got)
			}
		}
	}
}
