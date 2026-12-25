// SPDX-License-Identifier: MIT
package quota

import (
	"os"
	"path/filepath"
	"strings"

	"github.com/modelplan/modelplan/cli/internal/speed"
)

// ClaudeProcessEndpoint is where the Claude Code process that started this command sends its
// requests, from the environment it hands to its status line and hooks.
func ClaudeProcessEndpoint() speed.ClaudeEndpoint {
	for _, name := range []string{"CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"} {
		if v := os.Getenv(name); v != "" && v != "0" && v != "false" {
			return speed.ClaudeEndpointOther
		}
	}
	base := strings.TrimRight(strings.TrimSpace(os.Getenv("ANTHROPIC_BASE_URL")), "/")
	if base == "" || strings.EqualFold(base, claudeOAuthHost) {
		return speed.ClaudeEndpointOwn
	}
	return speed.ClaudeEndpointOther
}

// ClaudeSessionEndpoint is where the status line last saw the session of a transcript run, unknown
// when the snapshot does not name it. It reads the snapshot ClaudeSubscription reads and no other file.
func ClaudeSessionEndpoint(cache, transcript string) speed.ClaudeEndpoint {
	id := strings.TrimSuffix(filepath.Base(transcript), ".jsonl")
	elsewhere, seen := readClaudeSnapshot(cache).elsewhere[SessionKey(id)]
	switch {
	case !seen:
		return speed.ClaudeEndpointUnknown
	case elsewhere:
		return speed.ClaudeEndpointOther
	}
	return speed.ClaudeEndpointOwn
}

// sessionsElsewhere names the sessions of the snapshot; true: seen on a custom endpoint, also when
// it ran on Claude's own at another time.
func (s ccSnapshot) sessionsElsewhere() map[string]bool {
	out := map[string]bool{}
	note := func(key string, custom bool) {
		if key != "" {
			out[key] = out[key] || custom
		}
	}
	note(s.SessionKey, s.Harness.Endpoint != "")
	for _, x := range s.Sessions {
		note(x.Key, x.Harness.Endpoint != "")
	}
	for _, r := range s.Readings {
		note(r.Key, r.Endpoint != "")
	}
	dropped := strings.Fields(s.Elsewhere)
	for key := range out {
		for _, short := range dropped {
			note(key, elsewhereKey(key) == short)
		}
	}
	return out
}
