// SPDX-License-Identifier: MIT
package quota

import (
	"strings"
	"testing"
)

// b8-owner-15 (build 7): Antigravity reports its models as opaque enums (MODEL_PLACEHOLDER_M…), so "Gemini 4 Hydrogen"
// never matched the catalog. The picker label names the model; its slug is reported beside the enum, the way ccusage
// reads it (normalize_antigravity_model: the part before "(", spaces to hyphens, only gemini-/claude-/gpt- names).
// Any other label is vendor text and is never kept.
func TestB8AntigravityReportsLabelSlugs(t *testing.T) {
	body := `{"userStatus":{"cascadeModelConfigData":{"clientModelConfigs":[
{"label":"Gemini 4 Hydrogen (Medium)","modelOrAlias":{"model":"MODEL_PLACEHOLDER_M501"},"quotaInfo":{"remainingFraction":0.5,"resetTime":"2026-12-01T00:00:00Z"}},
{"label":"Claude Opus 5.5 (Thinking)","modelOrAlias":{"model":"MODEL_PLACEHOLDER_M402"}},
{"label":"GPT-OSS 120B (Medium)","modelOrAlias":{"model":"MODEL_OPENAI_GPT_OSS_120B_MEDIUM"}},
{"label":"private-label-canary","modelOrAlias":{"model":"MODEL_X"}}]}}}`
	e := parseAntigravity([]byte(body), now)
	got := strings.Join(e.ReportedModels, ",")
	want := "MODEL_OPENAI_GPT_OSS_120B_MEDIUM,MODEL_PLACEHOLDER_M402,MODEL_PLACEHOLDER_M501,MODEL_X,claude-opus-5-5,claude-opus-5.5,gemini-4-hydrogen,gpt-oss-120b,gpt-oss-120b-medium"
	if got != want {
		t.Fatalf("reportedModels = %q, want %q", got, want)
	}
	if len(e.Windows) != 1 || e.Windows[0].Limit != "MODEL_PLACEHOLDER_M501" {
		t.Fatalf("quota windows changed: %+v", e.Windows)
	}
}

// macrevb-1352-6: a model enum ccusage's reviewed table names reports its slug without any label; an enum outside the
// table adds nothing.
func TestB8AntigravityReviewedEnumWithoutLabel(t *testing.T) {
	body := `{"userStatus":{"cascadeModelConfigData":{"clientModelConfigs":[
{"modelOrAlias":{"model":"MODEL_PLACEHOLDER_M318"},"quotaInfo":{"remainingFraction":0.5,"resetTime":"2026-12-01T00:00:00Z"}},
{"label":"","modelOrAlias":{"model":"MODEL_PLACEHOLDER_M999"}}]}}}`
	e := parseAntigravity([]byte(body), now)
	if got := strings.Join(e.ReportedModels, ","); got != "MODEL_PLACEHOLDER_M318,MODEL_PLACEHOLDER_M999,gemini-3.8-flash-high" {
		t.Fatalf("reportedModels = %q", got)
	}
}
