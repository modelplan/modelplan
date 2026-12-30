// SPDX-License-Identifier: MIT
package appserver

import (
	"strings"
	"time"
)

// RestartDelay is the child supervision contract for clients. A protocol
// mismatch is terminal. The fifth crash in a rolling ten minutes is terminal;
// an explicit user Retry starts a new history. A new child uses a new session.
func RestartDelay(crashes []time.Time, now time.Time, protocolMismatch bool) (time.Duration, bool) {
	if protocolMismatch {
		return 0, false
	}
	count := 0
	for _, at := range crashes {
		if !at.After(now) && now.Sub(at) < 10*time.Minute {
			count++
		}
	}
	if count >= 5 {
		return 0, false
	}
	delay := time.Second
	for i := 1; i < count; i++ {
		delay *= 2
	}
	if delay > 30*time.Second {
		delay = 30 * time.Second
	}
	return delay, true
}

// ChildEnvironmentKeys is the single launch-environment contract. Generators
// publish it for non-Go launchers; return a fresh slice so callers cannot change it.
// The MODELPLAN_* keys are restricting reader switches only (any other value reads
// as off or is ignored), so device verification can narrow what the engine reads.
// Keys that can enable a feature or name a binary are limited to disabling values.
// The one exception is MODELPLAN_PROFILE_ROOT (D164): it names no binary and only
// moves ModelPlan's own config and cache under a test build's fresh-profile folder.
// The proxy keys are here because a proxy-only user reaches nothing without them; both cases, as Unix tools use both.
// A value can hold a proxy password, so it goes to the child and to nothing else (internal/netproxy).
func ChildEnvironmentKeys() []string {
	return []string{"ALL_PROXY", "CODEXBAR_DISABLE_KEYCHAIN_ACCESS", "DEEPSEEK_API_KEY", "HOME", "HTTPS_PROXY", "HTTP_PROXY", "KIMI_CODE_API_KEY", "LANG", "LC_ALL", "LC_CTYPE", "MINIMAX_CODING_API_KEY", "MODELPLAN_CODEXBAR", "MODELPLAN_CODEX_ACCOUNT", "MODELPLAN_EFFORT_SUGGESTION", "MODELPLAN_GEMINI", "MODELPLAN_HISTORY", "MODELPLAN_IDENTITY", "MODELPLAN_NATIVE", "MODELPLAN_PROFILE_ROOT", "MODELPLAN_QWEN", "MODELPLAN_READERS", "MODELPLAN_TASK_BRIEF", "MODELPLAN_VERIFY_READERS", "NO_PROXY", "OPENCODE_API_KEY", "PATH", "TMPDIR", "ZCODE_DATA_BASE_DIR", "Z_AI_API_KEY", "all_proxy", "http_proxy", "https_proxy", "no_proxy"}
}

// ChildEnvironmentRestrictedValues lists switches whose other values must never
// be forwarded, because they can enable a feature or select an executable.
func ChildEnvironmentRestrictedValues() map[string][]string {
	return map[string][]string{"CODEXBAR_DISABLE_KEYCHAIN_ACCESS": {"1"}, "MODELPLAN_CODEXBAR": {"off", "0", "false"}, "MODELPLAN_EFFORT_SUGGESTION": {"off"}}
}

// ChildEnvironment creates an allow-listed copy without inspecting the host
// environment. Native launchers must also close unrelated FDs, drain stdout and
// stderr concurrently, and close/reap the child on exit/cancel.
func ChildEnvironment(input []string) []string {
	allowed := map[string]bool{}
	for _, key := range ChildEnvironmentKeys() {
		allowed[key] = true
	}
	restrictedValues := ChildEnvironmentRestrictedValues()
	result := []string{}
	seen := map[string]bool{}
	for _, entry := range input {
		key, value, ok := strings.Cut(entry, "=")
		if values, restricted := restrictedValues[key]; restricted {
			if key == "MODELPLAN_CODEXBAR" {
				value = strings.ToLower(value)
			}
			match := false
			for _, allowedValue := range values {
				match = match || value == allowedValue
			}
			if !match {
				continue
			}
		}
		if ok && allowed[key] && !seen[key] {
			result = append(result, entry)
			seen[key] = true
		}
	}
	return result
}
