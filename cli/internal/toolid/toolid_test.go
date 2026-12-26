// SPDX-License-Identifier: MIT
package toolid

import (
	"slices"
	"testing"
)

func TestToolAliases(t *testing.T) {
	for _, tc := range []struct {
		source, tool, ledger, scope string
	}{
		{"codex", "codex", "codex", "codex.local_history"},
		{"claude-code", "claude", "claude-code", "claude.local_history"},
		{"claude", "claude", "claude-code", ""},
		{"opencode", "opencodego", "opencode", "opencodego.local_history"},
		{"opencodego", "opencodego", "opencode", ""},
		{"zcode", "zai", "zcode", "zai.local_history"},
		{"zai", "zai", "zcode", ""},
		{"glm", "zai", "zcode", ""},
		{"native:zai", "zai", "zcode", ""},
		{"native:opencodego", "opencodego", "opencode", ""},
		{"codexbar:claude-code", "claude", "claude-code", ""},
		{"native:codexbar:glm", "codexbar:glm", "", ""},
		{"native:other", "other", "", ""},
		{"Opencode", "Opencode", "", ""},
		{"", "", "", ""},
	} {
		if got := Canonical(tc.source); got != tc.tool {
			t.Errorf("Canonical(%q) = %q, want %q", tc.source, got, tc.tool)
		}
		if got := LedgerSource(tc.tool); got != tc.ledger {
			t.Errorf("LedgerSource(%q) = %q, want %q", tc.tool, got, tc.ledger)
		}
		if got := LocalHistoryScope(tc.source); got != tc.scope {
			t.Errorf("LocalHistoryScope(%q) = %q, want %q", tc.source, got, tc.scope)
		}
	}
	if got := LedgerSources(); !slices.Equal(got, []string{"claude-code", "codex", "opencode", "zcode"}) {
		t.Errorf("LedgerSources() = %v, want the four stored source names", got)
	}
}

func TestAliases(t *testing.T) {
	for _, tc := range []struct {
		tool string
		want []string
	}{
		{"zai", []string{"glm", "zcode"}},
		{"claude", []string{"claude-code"}},
		{"opencodego", []string{"opencode"}},
		{"codex", nil},
		{"zcode", nil},
	} {
		if got := Aliases(tc.tool); !slices.Equal(got, tc.want) {
			t.Errorf("Aliases(%q) = %v, want %v", tc.tool, got, tc.want)
		}
	}
}
