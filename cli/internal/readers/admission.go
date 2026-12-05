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
// Copilot's device sign-in and quota read (one GET to api.github.com/copilot_internal/user, and the
// two user-started github.com device-flow POSTs) by D563, 2026-12-04.
// Local history is independent and remains eligible under its own consent.
func CheckAdmission(scope string) error {
	switch scope {
	case consent.ScopeGeminiAccountUsageSavedLogin, consent.ScopeCursorAccountUsageSavedLogin,
		consent.ScopeGeminiLocalHistory, consent.ScopeCursorLocalHistory,
		consent.ScopeMiniMaxAccountUsageAPIKey, consent.ScopeClaudeAccountUsageSavedLogin,
		consent.ScopeKimiAccountUsageAPIKey, consent.ScopeKimiAccountUsageSavedLogin,
		consent.ScopeZaiAccountUsageAPIKey, consent.ScopeOpenCodeGoAccountUsageAPIKey,
		consent.ScopeGrokAccountUsageSavedLogin, consent.ScopeZaiAccountUsageSavedLogin,
		consent.ScopeGeminiAccountUsageTokenRefresh,
		consent.ScopeCopilotAccountUsageDeviceLogin, CopilotDeviceCodeRoute, CopilotDeviceTokenRoute:
		return nil
	default:
		return ErrUnsupportedScope
	}
}
