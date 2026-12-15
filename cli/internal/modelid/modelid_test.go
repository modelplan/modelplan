// SPDX-License-Identifier: MIT
package modelid

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/digest"
)

func catalog(t *testing.T) []digest.Model {
	t.Helper()
	b, err := os.ReadFile("testdata/catalog.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Models []digest.Model `json:"models"`
	}
	if err := json.Unmarshal(b, &f); err != nil || len(f.Models) == 0 {
		t.Fatalf("catalog fixture: %v", err)
	}
	return f.Models
}

// The corpus: every raw model id format the readers record or the reference apps document, per vendor, with the
// published id it must resolve to ("" = unknown on purpose). testdata/catalog.json is the published client
// component's model list (ids, names, harness aliases) on 2026-11-30.
var corpus = []struct{ source, raw, want string }{
	// Codex rollouts and model/list (ccusage rust/adapters/codex, CodexBar Codex provider).
	{"codex", "gpt-6.2-sol", "sol-6.2"},
	{"codex", "gpt-6.1-sol", "sol-6.1"},
	{"codex", "gpt-6-astra", "astra"},
	{"codex", "gpt-6.2-astra", "astra-6.2"},
	{"codex", "gpt-6-luna", "luna"},
	{"codex", "gpt-6.1-terra", "auto:openai:51617927bdb7d656"},
	{"codex", "gpt-5.6-sol", "sol-5.6"}, // no reviewed alias: the display name "GPT-5.6 Sol" decides
	{"codex", "codex-auto-review", ""},
	{"codex", "gpt-5.2", ""},
	// Claude Code JSONL (ccusage rust/adapters/claude): dated ids, context tags, Bedrock and routed forms.
	{"claude-code", "claude-opus-5-5", "opus"},
	{"claude-code", "claude-opus-5-5[1m]", "opus"},
	{"claude-code", "claude-sonnet-5-5-20261001", "sonnet-5.5"},
	{"claude-code", "claude-fable-5-2", "auto:anthropic:a24a93ceda35e3ae"},
	{"claude-code", "claude-haiku-5-5", "auto:anthropic:ccb37fec2677f068"},
	{"claude-code", "claude-opus-5", "auto:anthropic:2a365f1cb3bef456"},
	{"claude-code", "us.anthropic.claude-opus-5-5-v1:0", "opus"},
	{"claude-code", "anthropic/claude-sonnet-5-5", "sonnet-5.5"},
	{"claude-code", "glm-5.3[1m]", "glm"}, // Claude Code through Z.ai
	{"claude-code", "claude-sonnet-4-5-20250929", ""},
	{"claude-code", "claude-opus-5-6", ""},
	// ZCode model_usage.model_id, written as provider/model (Pulse EditorLogSupport.modelID).
	{"zcode", "GLM-5.3-Flash", "glm-5.3-flash"}, // b8-owner-16
	{"zcode", "zai/glm-5.3-flash", "glm-5.3-flash"},
	{"zcode", "glm-5.3-flash", "glm-5.3-flash"},
	{"zcode", "GLM-5.3", "glm"},
	{"zcode", "zai/glm-5.3", "glm"},
	{"zcode", "glm-5.4", ""},
	{"zcode", "glm-5.3-air", ""}, // never attached to GLM-5.3
	// OpenCode provider/model ids.
	{"opencode", "opencode/glm-5.3", "glm"},
	{"opencode", "anthropic/claude-haiku-5-5", "auto:anthropic:ccb37fec2677f068"},
	{"opencode", "deepseek/deepseek-v4.1-flash", "auto:deepseek:b75e488c1a8d0e9d"},
	{"opencode", "deepseek/deepseek-v4.1-flash-1017", "auto:deepseek:6fce99c1f52e55db"},
	{"opencode", "minimax/MiniMax-M3", "auto:minimax:9250ce592a868329"},
	{"opencode", "qwen3-coder-plus", ""},
	// Antigravity: picker labels and their slugs (ccusage normalize_antigravity_model), routing variants
	// (CodexBar routingVariantSuffixes) and the unresolved model enums.
	{"native:antigravity", "gemini-4-hydrogen", "auto:google:735e7f7bbe790ec7"}, // b8-owner-15
	{"native:antigravity", "Gemini 4 Hydrogen (Medium)", "auto:google:735e7f7bbe790ec7"},
	{"native:antigravity", "gemini-4-hydrogen-medium", "auto:google:735e7f7bbe790ec7"},
	{"native:antigravity", "gemini-4-neon", "auto:google:523efdf07e580697"},
	{"native:antigravity", "gemini-4-argon", "auto:google:f83b6872695c3bdd"},
	{"native:antigravity", "gemini-3.8-flash-high", "auto:google:0bb591b009df2469"},
	{"native:antigravity", "Gemini 3.8 Flash (Thinking)", "auto:google:0bb591b009df2469"},
	{"native:antigravity", "claude-opus-5.5-thinking", "opus"},
	{"native:antigravity", "claude-sonnet-5.5-tiered", "sonnet-5.5"},
	{"native:antigravity", "MODEL_PLACEHOLDER_M318", "auto:google:0bb591b009df2469"},
	{"native:antigravity", "gemini-4-hydrogen-lite", ""},
	{"native:antigravity", "gpt-oss-120b-medium", ""},
	// Copilot model ids (dotted Claude versions).
	{"native:copilot", "claude-opus-5.5", "opus"},
	{"native:copilot", "claude-sonnet-5.5", "sonnet-5.5"},
	{"native:copilot", "gemini-3.8-flash", "auto:google:0bb591b009df2469"},
	{"native:copilot", "gpt-6.1-terra", "auto:openai:51617927bdb7d656"},
	// Cursor (old vendor-first ordering is not guessed).
	{"cursor", "claude-4.5-sonnet", ""},
	// Gemini CLI buckets.
	{"native:gemini", "gemini-3.8-flash", "auto:google:0bb591b009df2469"},
	{"native:gemini", "models/gemini-3.8-flash", "auto:google:0bb591b009df2469"},
	{"native:gemini", "gemini-2.5-pro", ""},
	// Kimi, Grok, Qwen, MiniMax.
	{"native:kimi", "k3", "auto:kimi:d59a3fc7d1ed2d19"},
	{"native:kimi", "kimi-k3.1-pro", "auto:kimi:fc39b0c41b4c29e2"},
	{"native:kimi", "moonshotai/kimi-k3.1-pro", "auto:kimi:fc39b0c41b4c29e2"},
	{"native:grok", "grok-4.6", "auto:xai:a58a94661bb3544a"},
	{"native:grok", "xai/grok-4.7", "auto:xai:208666a1a50e881a"},
	{"qwen", "qwen4-max", "auto:alibaba:2f22e488216b7356"},
	{"qwen", "qwen3.8-flash-next", "auto:alibaba:d3a69ebbb2a99c05"},
	{"native:minimax", "MiniMax-M3", "auto:minimax:9250ce592a868329"},
	// Never a model.
	{"codex", "unknown", ""},
	{"codex", "auto", ""},
	{"codex", "default", ""},
	{"codex", "", ""},
	{"codex", "   ", ""},
}

func TestCorpusResolvesEveryKnownFormat(t *testing.T) {
	x := New(catalog(t))
	for _, c := range corpus {
		got, ok := x.Resolve(c.source, c.raw)
		if ok != (c.want != "") || got != c.want {
			t.Errorf("Resolve(%q, %q) = %q, %v; want %q", c.source, c.raw, got, ok, c.want)
		}
	}
}

// A key two published models share decides nothing: the id stays unknown rather than attaching to either.
func TestSharedKeyIsNeverGuessed(t *testing.T) {
	x := New([]digest.Model{{ID: "a", Name: "Model X 1.0"}, {ID: "b", Name: "model-x-1-0"}})
	if id, ok := x.Resolve("codex", "model-x-1.0"); ok {
		t.Fatalf("an ambiguous key resolved to %q", id)
	}
	if id, ok := x.Resolve("codex", "a"); !ok || id != "a" {
		t.Fatalf("the published id itself must still resolve, got %q", id)
	}
}

// macrevb-1352-3: a key two models share stops resolution; it never falls through to a distinct model at the base
// key. A key no model has may still fall back to the base.
func TestAmbiguousKeyNeverFallsToBase(t *testing.T) {
	x := New([]digest.Model{{ID: "a", Name: "Foo 1 High"}, {ID: "b", Name: "foo-1-high"}, {ID: "base", Name: "Foo 1"}})
	for i := 0; i < 20; i++ {
		if id, ok := x.Resolve("codex", "foo-1-high"); ok {
			t.Fatalf("ambiguous key resolved to %q", id)
		}
	}
	if id, ok := x.Resolve("codex", "foo-1-medium"); !ok || id != "base" {
		t.Fatalf("absent key must fall back to the base model, got %q", id)
	}
}

// macrevb-1352-3: an unattributed observation (no source) uses a reviewed alias only when every harness listing it
// names the same model; two harnesses naming different models leave it unknown on every run (no map order).
func TestUnattributedAliasConflictStaysUnknown(t *testing.T) {
	x := New([]digest.Model{
		{ID: "a", HarnessIDs: map[string][]string{"codex": {"shared-alias"}, "api": {"only-a"}}},
		{ID: "b", HarnessIDs: map[string][]string{"claude-code": {"shared-alias"}, "copilot": {"only-a"}}},
		{ID: "c", HarnessIDs: map[string][]string{"codex": {"just-c"}, "api": {"just-c"}}},
	})
	for i := 0; i < 50; i++ {
		if id, ok := x.Resolve("", "shared-alias"); ok {
			t.Fatalf("conflicting aliases resolved to %q", id)
		}
	}
	if id, ok := x.Resolve("", "just-c"); !ok || id != "c" {
		t.Fatalf("agreeing aliases: got %q", id)
	}
	if id, _ := x.Resolve("codex", "shared-alias"); id != "a" {
		t.Fatalf("the reader's own harness alias still decides: got %q", id)
	}
}

// The reviewed alias for the reader's own harness wins over a key match.
func TestReviewedAliasFirst(t *testing.T) {
	x := New([]digest.Model{{ID: "one", Name: "Thing 2"}, {ID: "two", Name: "Other", HarnessIDs: map[string][]string{"codex": {"thing-2"}}}})
	if id, _ := x.Resolve("codex", "thing-2"); id != "two" {
		t.Fatalf("codex alias: got %q", id)
	}
}

func TestKey(t *testing.T) {
	for raw, want := range map[string]string{
		"GLM-5.3-Flash":                     "glm-5-3-flash",
		"zai/glm-5.3-flash":                 "glm-5-3-flash",
		"Claude Opus 5.5":                   "claude-opus-5-5",
		"claude-opus-5-5-20261001":          "claude-opus-5-5",
		"claude-opus-5-5@2026-10-01":        "claude-opus-5-5",
		"us.anthropic.claude-opus-5-5-v1:0": "claude-opus-5-5",
		"Gemini 4 Hydrogen (Medium)":        "gemini-4-hydrogen",
		"gpt-6-luna-latest":                 "gpt-6-luna",
		"":                                  "",
	} {
		if got := Key(raw); got != want {
			t.Errorf("Key(%q) = %q, want %q", raw, got, want)
		}
	}
	if Base("gemini-3-5-flash-extra-low") != "gemini-3-5-flash" || Base("qwen4-max") != "qwen4-max" || Base("high") != "high" {
		t.Fatal("Base strips only trailing routing variants")
	}
}
