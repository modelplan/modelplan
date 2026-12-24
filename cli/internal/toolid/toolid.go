// SPDX-License-Identifier: MIT
// Package toolid maps engine source names to stable tool IDs.
package toolid

import (
	"slices"
	"strings"
)

// Canonical provider IDs used by the engine.
const (
	Claude  = "claude"
	Codex   = "codex"
	Copilot = "copilot"
	Cursor  = "cursor"
	Grok    = "grok"
	Kimi    = "kimi"
	Qwen    = "qwen"

	Gemini     = "gemini"
	OpenCodeGo = "opencodego"
	Zai        = "zai"
)

// Source keys stored by the history ledgers when they differ from the provider ID.
const (
	ClaudeCodeSource = "claude-code"
	OpenCodeSource   = "opencode"
	ZCodeSource      = "zcode"
)

var aliases = map[string]struct {
	tool   string
	ledger bool
}{
	Codex:            {Codex, true},
	ClaudeCodeSource: {Claude, true},
	OpenCodeSource:   {"opencodego", true},
	ZCodeSource:      {"zai", true},
	"glm":            {"zai", false},
}

// Canonical resolves an engine source or tool ID. Unknown names pass through
// after stripping at most one recognized account-source prefix.
func Canonical(source string) string {
	if strings.HasPrefix(source, "native:") {
		source = strings.TrimPrefix(source, "native:")
	} else {
		source = strings.TrimPrefix(source, "codexbar:")
	}
	if alias, ok := aliases[source]; ok {
		return alias.tool
	}
	return source
}

// LedgerTool resolves an exact stored ledger source. Unknown sources return empty.
func LedgerTool(source string) string {
	if alias := aliases[source]; alias.ledger {
		return alias.tool
	}
	return ""
}

// LedgerSource returns the stored ledger source for a canonical tool ID, or empty.
func LedgerSource(tool string) string {
	for source, alias := range aliases {
		if alias.ledger && alias.tool == tool {
			return source
		}
	}
	return ""
}

// AliasSources returns every exact source alias, including non-ledger aliases.
func AliasSources() []string {
	var sources []string
	for source := range aliases {
		sources = append(sources, source)
	}
	slices.Sort(sources)
	return sources
}

// LedgerSources returns the exact source names recognized by the history ledgers.
func LedgerSources() []string {
	var sources []string
	for source, alias := range aliases {
		if alias.ledger {
			sources = append(sources, source)
		}
	}
	slices.Sort(sources)
	return sources
}

// LocalHistoryScope returns the consent scope for an exact ledger source, or empty.
func LocalHistoryScope(source string) string {
	if tool := LedgerTool(source); tool != "" {
		return tool + ".local_history"
	}
	return ""
}

// Aliases returns the exact noncanonical aliases of a canonical tool ID.
func Aliases(tool string) []string {
	result := []string{}
	for source, alias := range aliases {
		if alias.tool == tool && source != tool {
			result = append(result, source)
		}
	}
	slices.Sort(result)
	return result
}
