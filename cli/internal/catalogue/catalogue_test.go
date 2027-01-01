// SPDX-License-Identifier: MIT
package catalogue

import "testing"

func TestReadersOffFallsBackToItsLanguageThenEnglish(t *testing.T) {
	for locale, want := range map[string]string{
		"en": "Reading is off", "en-GB": "Reading is off", "zh-CN": "读取已关闭", "zh-cn": "读取已关闭",
		"fr-CA": "Reading is off", "": "Reading is off",
	} {
		if got, ok := (Message{Key: "summary.readersOff"}).Text(locale); !ok || got != want {
			t.Errorf("%q: %q, %v", locale, got, ok)
		}
	}
	if got, ok := (Message{Key: "summary.unknown"}).Text("en"); ok || got != "" {
		t.Errorf("an unknown key gave %q", got)
	}
}
