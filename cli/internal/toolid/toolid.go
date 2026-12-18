// SPDX-License-Identifier: MIT
// Package toolid maps engine source names to stable tool IDs.
package toolid

import (
	"slices"
	"strings"
)

// ZCodeSource is the key stored by the ZCode history ledger.
const ZCodeSource = "zcode"

var aliases = map[string]struct {
	tool   string
	ledger bool
}{
	"codex":       {"codex", true},
	"claude-code": {"claude", true},
	"opencode":    {"opencodego", true},
	ZCodeSource:   {"zai", true},
	"glm":         {"zai", false},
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

// ID names a canonical provider in the static catalogue.
type ID string

// Aliases returns a copy of the exact engine alias inventory. Canonical and
// LedgerTool remain the authority for resolving aliases and persisted sources.
func Aliases() map[string]ID {
	result := make(map[string]ID, len(aliases))
	for source, alias := range aliases {
		result[source] = ID(alias.tool)
	}
	return result
}
