// SPDX-License-Identifier: MIT
package modeldisplay

import (
	"strings"
	"testing"
)

// D541: an unlisted model is shown by its own provider name, passed through; nothing is prettified or renamed.
func TestDisplayPassesTheProviderNameThrough(t *testing.T) {
	for raw, want := range map[string]string{
		"gpt-6.2-sol":          "gpt-6.2-sol",
		"claude-opus-5-6":      "claude-opus-5-6",
		"Gemini 4 Hydrogen":    "Gemini 4 Hydrogen",
		"Gemini  4   Hydrogen": "Gemini 4 Hydrogen",
		"GLM-5.4 (Preview)":    "GLM-5.4 (Preview)",
		" glm-5.2 ":            "glm-5.2",
	} {
		got, ok := Display(raw)
		if !ok || got != want {
			t.Errorf("Display(%q) = %q, %v; want %q", raw, got, ok, want)
		}
	}
}

// Free text with other punctuation, paths, e-mails, keys, control characters and long strings are never shown.
func TestDisplayRefusesWhatIsNotAModelName(t *testing.T) {
	for _, raw := range []string{"", " ", "unknown", "Unknown", "...", "()", "../../etc", "vendor/model", "anthropic/claude-opus-5-6", "kimi_k3",
		"me@example.com", "x\ny", "model\xe2\x80\xaetxt", "<b>x</b>", "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789", "my token abc", "C:\\Users\\me",
		"hello, this is a note", strings.Repeat("a", MaxDisplay+1)} {
		if got, ok := Display(raw); ok {
			t.Errorf("Display(%q) = %q, true; want refused", raw, got)
		}
	}
	if got, ok := Display(strings.Repeat("a", MaxDisplay)); !ok || len(got) != MaxDisplay {
		t.Errorf("a name at the cap is kept: %q %v", got, ok)
	}
}
