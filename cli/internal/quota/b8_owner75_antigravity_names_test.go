// SPDX-License-Identifier: MIT
package quota

import (
	"strings"
	"testing"
)

// b8-owner-75: Antigravity models were not recognised. Reference: ccusage rust/adapters/antigravity parser/model.rs
// (normalize_antigravity_model, gemini_flash_effort_variant; commit 5e5c475c). A picker label such as
// "Gemini 3.8 Flash (High)" names the effort variant, and the aliases the app logs name their model; neither may be
// left as an opaque enum.
func TestB8Owner75EffortVariantLabelNamesItsSlug(t *testing.T) {
	body := `{"userStatus":{"cascadeModelConfigData":{"clientModelConfigs":[
{"label":"Gemini 3.8 Flash (High)","modelOrAlias":{"model":"MODEL_PLACEHOLDER_M901"},"quotaInfo":{"remainingFraction":0.5,"resetTime":"2026-12-01T00:00:00Z"}},
{"label":"Gemini 3.8 Flash (Extra Low)","modelOrAlias":{"model":"MODEL_PLACEHOLDER_M902"}},
{"label":"Gemini 3.7 Pro (Thinking)","modelOrAlias":{"model":"MODEL_PLACEHOLDER_M903"}}]}}}`
	e := parseAntigravity([]byte(body), now)
	got := strings.Join(e.ReportedModels, ",")
	for _, want := range []string{"gemini-3.8-flash", "gemini-3.8-flash-high", "gemini-3.8-flash-extra-low", "gemini-3.7-pro"} {
		if !strings.Contains(","+got+",", ","+want+",") {
			t.Fatalf("reportedModels %q lacks %q", got, want)
		}
	}
	// A Pro label's parenthesis is not an effort level: no invented variant.
	if strings.Contains(got, "gemini-3.7-pro-thinking") {
		t.Fatalf("reportedModels %q invents a Pro variant", got)
	}
}

// The aliases the app logs in place of an enum resolve like ccusage's table.
func TestB8Owner75AliasIdsResolve(t *testing.T) {
	body := `{"userStatus":{"cascadeModelConfigData":{"clientModelConfigs":[
{"modelOrAlias":{"model":"gemini-pro-default"},"quotaInfo":{"remainingFraction":0.5,"resetTime":"2026-12-01T00:00:00Z"}},
{"modelOrAlias":{"model":"gemini-3-flash-agent"}},
{"modelOrAlias":{"model":"gemini-3-pro-high"}},
{"modelOrAlias":{"model":"gemini-3.5-flash-low"}}]}}}`
	e := parseAntigravity([]byte(body), now)
	got := strings.Join(e.ReportedModels, ",")
	for _, want := range []string{"gemini-3.1-pro", "gemini-3.5-flash-high", "gemini-3-pro", "gemini-3.5-flash-medium"} {
		if !strings.Contains(","+got+",", ","+want+",") {
			t.Fatalf("reportedModels %q lacks %q", got, want)
		}
	}
}

// Invariant: a used model is never reported as only an opaque enum when the reply names it by label.
func TestB8Owner75NamedModelIsNeverOnlyAnEnum(t *testing.T) {
	body := `{"userStatus":{"cascadeModelConfigData":{"clientModelConfigs":[
{"label":"Claude Sonnet 4.6 (Thinking)","modelOrAlias":{"model":"MODEL_PLACEHOLDER_M777"},"quotaInfo":{"remainingFraction":0.5,"resetTime":"2026-12-01T00:00:00Z"}}]}}}`
	e := parseAntigravity([]byte(body), now)
	if got := strings.Join(e.ReportedModels, ","); !strings.Contains(got, "claude-sonnet-4.6") {
		t.Fatalf("reportedModels = %q", got)
	}
}
