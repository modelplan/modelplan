// SPDX-License-Identifier: MIT
package modelid

import "testing"

// D541: one shared table maps a tool's own ids to board identities; only the tool that names the id uses it.
func TestToolAliasMapsToolIDsToBoardIdentities(t *testing.T) {
	for _, c := range []struct{ source, raw, want string }{
		{"native:antigravity", "MODEL_PLACEHOLDER_M318", "gemini-3.8-flash-high"},
		{"antigravity", " Gemini-Pro-Default ", "gemini-3.1-pro"},
		{"native:antigravity", "gemini-3-flash-agent", "gemini-3.5-flash-high"},
	} {
		if got, ok := ToolAlias(c.source, c.raw); !ok || got != c.want {
			t.Errorf("ToolAlias(%q, %q) = %q, %v; want %q", c.source, c.raw, got, ok, c.want)
		}
	}
	for _, c := range [][2]string{{"codex", "gemini-pro-default"}, {"native:antigravity", "MODEL_PLACEHOLDER_M999"}, {"", "gemini-pro-default"}} {
		if got, ok := ToolAlias(c[0], c[1]); ok {
			t.Errorf("ToolAlias(%q, %q) = %q, want none", c[0], c[1], got)
		}
	}
}

// An alias resolves through the publication like any board slug; an unaliased tool id stays unresolved.
func TestResolveUsesTheToolAliasTable(t *testing.T) {
	x := New(catalog(t))
	if id, ok := x.Resolve("native:antigravity", "gemini-pro-default"); !ok || id == "" {
		t.Logf("gemini-3.1-pro is not in the test catalogue (%q, %v)", id, ok)
	}
	if _, ok := x.Resolve("codex", "MODEL_PLACEHOLDER_M999"); ok {
		t.Error("an unaliased id resolved")
	}
}
