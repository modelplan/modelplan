// SPDX-License-Identifier: MIT
package quota

import (
	"strings"
	"testing"
)

// b8-owner-15 (build 7): Antigravity reports its models as opaque enums (MODEL_PLACEHOLDER_M…), so "Gemini 4 Hydrogen"
// never matched the catalog. The picker label names the model; its slug is reported beside the enum, the way ccusage
// reads it (normalize_antigravity_model: the part before "(", spaces to hyphens, provider names that pass modeldisplay).
// Since D541 any provider name that passes the display sanitiser is kept; paths, e-mails and the like are never kept.
func TestB8AntigravityReportsLabelSlugs(t *testing.T) {
	body := `{"userStatus":{"cascadeModelConfigData":{"clientModelConfigs":[
{"label":"Gemini 4 Hydrogen (Medium)","modelOrAlias":{"model":"MODEL_PLACEHOLDER_M501"},"quotaInfo":{"remainingFraction":0.5,"resetTime":"2026-12-01T00:00:00Z"}},
{"label":"Claude Opus 5.5 (Thinking)","modelOrAlias":{"model":"MODEL_PLACEHOLDER_M402"}},
{"label":"GPT-OSS 120B (Medium)","modelOrAlias":{"model":"MODEL_OPENAI_GPT_OSS_120B_MEDIUM"}},
{"label":"Acme Quantum 2 (High)","modelOrAlias":{"model":"MODEL_Y"}},
{"label":"private/label@canary.example","modelOrAlias":{"model":"MODEL_X"}}]}}}`
	e := parseAntigravity([]byte(body), now)
	got := strings.Join(e.ReportedModels, ",")
	want := "MODEL_OPENAI_GPT_OSS_120B_MEDIUM,MODEL_PLACEHOLDER_M402,MODEL_PLACEHOLDER_M501,MODEL_X,MODEL_Y,acme-quantum-2,claude-opus-5-5,claude-opus-5.5,gemini-4-hydrogen,gpt-oss-120b,gpt-oss-120b-medium"
	if got != want {
		t.Fatalf("reportedModels = %q, want %q", got, want)
	}
	if len(e.Windows) != 1 || e.Windows[0].Limit != "MODEL_PLACEHOLDER_M501" {
		t.Fatalf("quota windows changed: %+v", e.Windows)
	}
}

// D541 privacy: a label that is not a plain model name (a path, an e-mail, free text with other punctuation, a key,
// a long string) is never stored, and neither is its text beside the opaque enum.
func TestAntigravityLabelPrivacyNeverStoresFreeText(t *testing.T) {
	long := strings.Repeat("a", 60)
	body := `{"userStatus":{"cascadeModelConfigData":{"clientModelConfigs":[
{"label":"/Users/me/secret-project","modelOrAlias":{"model":"MODEL_A"},"quotaInfo":{"remainingFraction":0.5,"resetTime":"2026-12-01T00:00:00Z"}},
{"label":"me@example.com","modelOrAlias":{"model":"MODEL_B"}},
{"label":"Notes: call the bank, then email Sam","modelOrAlias":{"model":"MODEL_C"}},
{"label":"sk-ant-api03-abcdefghijklmnop","modelOrAlias":{"model":"MODEL_D"}},
{"label":"` + long + `","modelOrAlias":{"model":"MODEL_E"}}]}}}`
	e := parseAntigravity([]byte(body), now)
	if got := strings.Join(e.ReportedModels, ","); got != "MODEL_A,MODEL_B,MODEL_C,MODEL_D,MODEL_E" {
		t.Fatalf("reportedModels = %q", got)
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
