// SPDX-License-Identifier: MIT

// Package readers provides the admission boundary for compiled read scopes.
// Callers must separately enforce consent, revocation and the shared read budget.
package readers

import (
	"errors"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

var (
	ErrPolicyPending    = errors.New("policy_pending")
	ErrUnsupportedScope = errors.New("unsupported_scope")
)

// CheckAdmission applies the first-batch policy before credential or source I/O.
// A saved-login grant cannot approve a vendor's POST request. Approval requires a
// reviewed policy change; the exact request set and body schema are compiled here.
// Gemini Code Assist and Cursor were approved as pinned on 2026-10-29; the opt-in
// Gemini token refresh (one POST to Google's OAuth token endpoint) by D232, 2026-11-13.
// Local history is independent and remains eligible under its own consent.
func CheckAdmission(scope string) error {
	switch scope {
	case consent.ScopeGeminiAccountUsageSavedLogin, consent.ScopeCursorAccountUsageSavedLogin,
		consent.ScopeGeminiLocalHistory, consent.ScopeCursorLocalHistory,
		consent.ScopeMiniMaxAccountUsageAPIKey, consent.ScopeDeepSeekAccountUsageAPIKey, consent.ScopeClaudeAccountUsageSavedLogin,
		consent.ScopeKimiAccountUsageAPIKey, consent.ScopeKimiAccountUsageSavedLogin,
		consent.ScopeZaiAccountUsageAPIKey, consent.ScopeOpenCodeGoAccountUsageAPIKey,
		consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, // D529: same single GET as the key scope
		consent.ScopeGrokAccountUsageSavedLogin, consent.ScopeZaiAccountUsageSavedLogin,
		consent.ScopeGeminiAccountUsageTokenRefresh,
		// b9-owner-105 (owner 2026-12-04, revising D35): Codex's saved ChatGPT sign-in, one GET to
		// chatgpt.com (wham/usage, then the reset cards) before the runtime fallback, under its own
		// opt-in extension scope (quota/codex_oauth.go).
		consent.ScopeCodexAccountUsageSavedLogin:
		return nil
	default:
		return ErrUnsupportedScope
	}
}
