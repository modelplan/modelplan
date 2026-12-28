// SPDX-License-Identifier: MIT
package quota

import (
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// ScopeRefreshOutcome returns a fixed code only when the persisted attempt
// belongs to this invocation; it never exposes provider data or error text.
func ScopeRefreshOutcome(p Paths, scope string, at time.Time) string {
	if scope == consent.ScopeCodexRuntimeUsage {
		s := loadAccount(p.Cache)
		if s == nil || !s.ObservedAt.Equal(at) {
			return "not_attempted"
		}
		if s.Status == "ok" {
			return "succeeded"
		}
		return "failed"
	}
	definition, ok := consent.Definition(scope)
	if !ok || definition.Class == consent.Local {
		return "not_attempted"
	}
	switch definition.Tool {
	case "copilot":
		s := loadCopilotState(p.Cache)
		return runtimeRefreshOutcome(s.AttemptAt, s.Availability, at)
	case "antigravity":
		s := loadAntigravityState(p.Cache)
		if s.Availability == "not_detected" {
			return "not_attempted" // the app is not open: nothing was asked, so no failure is counted (D943)
		}
		return runtimeRefreshOutcome(s.AttemptAt, s.Availability, at)
	}
	if state, err := loadReaderState(p.Cache, definition.Tool); err == nil && state.AttemptedAt.Equal(at) {
		for _, entry := range state.Entries {
			if entry.AttemptedAt.Equal(at) {
				if entry.Status == "ok" {
					return "succeeded"
				}
				if state.keychainRecovering() {
					return "recovering"
				}
				return "failed"
			}
		}
		return "not_attempted"
	}
	if snap := loadNative(p.Cache); snap != nil && snap.ObservedAt.Equal(at) {
		for _, entry := range snap.Providers {
			if entry.Provider == definition.Tool {
				attempted := entry.ObservedAt.Equal(at)
				n := nativeReaders[definition.Tool]
				if definition.Tool == "zai" || definition.Tool == "kiro" || (n != nil && n.AttemptRecorded) {
					budget, err := readReaderAttempt(p.Cache, definition.Tool)
					attempted = err == nil && budget.AttemptAt != nil && budget.AttemptAt.Equal(at)
				}
				if !attempted {
					return "not_attempted"
				}
				if entry.Status == "ok" {
					return "succeeded"
				}
				return "failed"
			}
		}
	}
	return "not_attempted"
}

func runtimeRefreshOutcome(last time.Time, availability string, at time.Time) string {
	if last.Equal(at) {
		switch availability {
		case "ok":
			return "succeeded"
		case "":
			return "not_attempted"
		default:
			return "failed"
		}
	}
	return "not_attempted"
}
