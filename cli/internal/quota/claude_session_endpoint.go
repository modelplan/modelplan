// SPDX-License-Identifier: MIT
package quota

import (
	"os"
	"path/filepath"
	"slices"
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

// ClaudeSessionEndpoint is where the status line saw the session of a transcript run, unknown when the
// snapshot holds no verdict on it. It reads the snapshot ClaudeSubscription reads and no other file.
func ClaudeSessionEndpoint(cache, transcript string) speed.ClaudeEndpoint {
	id := strings.TrimSuffix(filepath.Base(transcript), ".jsonl")
	return readClaudeSnapshot(cache).ranOn[SessionKey(id)]
}

// ClaudeReadEndpoint is what the status line and the prompt hook, which run inside the session, can say
// about the turns they read now. A session seen elsewhere stays elsewhere, also after it was resumed on
// Claude's own endpoint: a turn from then may still be unread.
func ClaudeReadEndpoint(cache, transcript string) speed.ClaudeEndpoint {
	if ClaudeSessionEndpoint(cache, transcript) == speed.ClaudeEndpointOther {
		return speed.ClaudeEndpointOther
	}
	return ClaudeProcessEndpoint()
}

// sessionsRanOn is the verdict on each session the snapshot names. Any custom endpoint decides, also
// when the session ran on Claude's own at another time. Only the recorded verdict proves Claude's own:
// an empty endpoint does not.
func (s ccSnapshot) sessionsRanOn() map[string]speed.ClaudeEndpoint {
	out := map[string]speed.ClaudeEndpoint{}
	dropped := strings.Fields(s.Elsewhere)
	for _, x := range s.Sessions {
		out[x.Key] = x.RanOn
		if x.Harness.Endpoint != "" || slices.Contains(dropped, elsewhereKey(x.Key)) {
			out[x.Key] = speed.ClaudeEndpointOther
		}
	}
	for _, r := range s.Readings {
		if r.Endpoint != "" {
			out[r.Key] = speed.ClaudeEndpointOther
		}
	}
	return out
}
