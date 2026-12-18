// SPDX-License-Identifier: MIT
// Package toolid maps engine source names to stable tool IDs.
package toolid

import (
	"github.com/modelplan/modelplan/cli/internal/historysource"
	"slices"
	"strings"
)

// ZCodeSource is the key stored by the ZCode history ledger.
const ZCodeSource = "zcode"

var aliases = map[string]string{
	"codex":       "codex",
	"claude-code": "claude",
	"opencode":    "opencodego",
	ZCodeSource:   "zai",
	"glm":         "zai",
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
		return alias
	}
	return source
}

// LedgerTool resolves an exact stored ledger source. Unknown sources return empty.
func LedgerTool(source string) string {
	owner, _ := historysource.LedgerIdentity(source)
	return owner
}

// LedgerSource returns the stored ledger source for a canonical tool ID, or empty.
func LedgerSource(tool string) string {
	for _, spec := range historysource.All() {
		if spec.Storage == "ledger" && spec.Owner == tool {
			return spec.ID
		}
	}
	return ""
}

// LedgerSources returns the exact source names recognized by the history ledgers.
func LedgerSources() []string {
	var sources []string
	for _, spec := range historysource.All() {
		if spec.Storage == "ledger" {
			sources = append(sources, spec.ID)
		}
	}
	slices.Sort(sources)
	return sources
}

// LocalHistoryScope returns the consent scope for an exact ledger source, or empty.
func LocalHistoryScope(source string) string {
	_, scope := historysource.LedgerIdentity(source)
	return scope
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
