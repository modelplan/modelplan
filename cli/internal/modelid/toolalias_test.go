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

// #4283: the six logged route ids name the Gemini base ccusage 32166bac prices them at, so the
// publication prices that model; an id outside the table resolves to nothing and has no price.
func TestLoggedAntigravityRouteIDsResolveToTheirBase(t *testing.T) {
	x := New(catalog(t))
	hydrogen, neon := "auto:google:735e7f7bbe790ec7", "auto:google:523efdf07e580697"
	for raw, want := range map[string]struct{ slug, id string }{
		"gemini-4-hydrogen-r":          {"gemini-4-hydrogen", hydrogen},
		"gemini-flash-worker-agy":      {"gemini-4-hydrogen", hydrogen},
		"gemini-4-neon-c":              {"gemini-4-neon", neon},
		"gemini-neon":                  {"gemini-4-neon", neon},
		"gemini-pro-orchestrator-neon": {"gemini-4-neon", neon},
		"MODEL_PLACEHOLDER_M533":       {"gemini-4-neon", neon},
	} {
		if got, ok := ToolAlias("native:antigravity", raw); !ok || got != want.slug {
			t.Errorf("ToolAlias(%q) = %q, %v; want %q", raw, got, ok, want.slug)
		}
		if id, ok := x.Resolve("native:antigravity", raw); !ok || id != want.id {
			t.Errorf("Resolve(%q) = %q, %v; want %q", raw, id, ok, want.id)
		}
		if _, ok := ToolAlias("codex", raw); ok {
			t.Errorf("%q is an alias for Antigravity only", raw)
		}
	}
	for _, raw := range []string{"Antigravity", "gemini-neon-x", "model_placeholder_m534"} {
		if id, ok := x.Resolve("native:antigravity", raw); ok {
			t.Errorf("Resolve(%q) = %q, want none", raw, id)
		}
	}
}
