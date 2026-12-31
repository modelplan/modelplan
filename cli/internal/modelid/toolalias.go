// SPDX-License-Identifier: MIT

package modelid

import "strings"

// toolAliases is the one shared table of tool-specific model ids (D541): each tool's own spelling, keyed by lower-case
// id, names the board identity (a slug Key resolves against the publication). Antigravity's rows are ccusage's reviewed
// table (rust/adapters/antigravity/src/parser/model.rs normalize_antigravity_model, commit 5e5c475c): the placeholder
// enums the app reports in place of a model id and the aliases it logs, plus the logged ids ccusage 32166bac estimates
// at a Gemini base. Extend this table; a tool does not keep its own.
var toolAliases = map[string]map[string]string{
	"antigravity": {
		"model_placeholder_m318": "gemini-3.8-flash-high", "model_placeholder_m319": "gemini-3.8-flash-medium", "model_placeholder_m320": "gemini-3.8-flash-low",
		"model_placeholder_m298": "gemini-3.7-flash-high", "model_placeholder_m299": "gemini-3.7-flash-medium", "model_placeholder_m300": "gemini-3.7-flash-low",
		"model_placeholder_m71": "gemini-3.6-flash-high", "model_placeholder_m72": "gemini-3.6-flash-medium", "model_placeholder_m73": "gemini-3.6-flash-low",
		"model_placeholder_m417": "gemini-4-argon", "model_placeholder_m418": "gemini-4-argon", "model_placeholder_m419": "gemini-4-argon",
		"model_placeholder_m402": "claude-opus-5-5", "model_placeholder_m50": "gemini-3.1-flash-lite",
		"model_placeholder_m26": "claude-opus-4-6", "model_placeholder_m35": "claude-sonnet-4-6",
		"model_placeholder_m36": "gemini-3.1-pro", "model_placeholder_m37": "gemini-3.1-pro", "model_placeholder_m16": "gemini-3.1-pro",
		"model_placeholder_m18": "gemini-3-flash-preview", "model_placeholder_m84": "gemini-3-flash-preview", "model_placeholder_m47": "gemini-3-flash-preview",
		"model_placeholder_m132": "gemini-3.5-flash-high", "model_placeholder_m133": "gemini-3.5-flash-high",
		"model_placeholder_m187": "gemini-3.5-flash-extra-low", "model_placeholder_m20": "gemini-3.5-flash-medium",
		"model_openai_gpt_oss_120b_medium": "gpt-oss-120b-medium",
		// Logged ids ccusage 32166bac estimates at a Gemini base.
		"gemini-4-hydrogen-r": "gemini-4-hydrogen", "gemini-flash-worker-agy": "gemini-4-hydrogen",
		"gemini-4-neon-c": "gemini-4-neon", "gemini-neon": "gemini-4-neon", "gemini-pro-orchestrator-neon": "gemini-4-neon",
		"model_placeholder_m533": "gemini-4-neon",
		// Aliases the app logs in place of an enum (ccusage normalize_antigravity_model).
		"gemini-pro-default": "gemini-3.1-pro", "gemini-pro-agent": "gemini-3.1-pro",
		"gemini-3-flash-agent": "gemini-3.5-flash-high", "gemini-3-flash-agent-a": "gemini-3.5-flash-high", "gemini-3-flash-agent-b": "gemini-3.5-flash-high",
		"gemini-3-flash-a": "gemini-3.5-flash-high", "gemini-3-flash-b": "gemini-3.5-flash-high",
		"gemini-3-flash-c": "gemini-3-flash-preview", "gemini-3-flash": "gemini-3-flash-preview",
		"gemini-3.5-flash-low": "gemini-3.5-flash-medium",
		"gemini-3.1-pro-high":  "gemini-3.1-pro", "gemini-3.1-pro-low": "gemini-3.1-pro",
		"gemini-3-pro-high": "gemini-3-pro", "gemini-3-pro-low": "gemini-3-pro",
	},
}

// ToolAlias returns the board identity slug a tool names by its own id, for a reviewed alias only.
func ToolAlias(source, raw string) (string, bool) {
	slug, ok := toolAliases[Harness(source)][strings.ToLower(strings.TrimSpace(raw))]
	return slug, ok
}
