// SPDX-License-Identifier: MIT
package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// D692: the owner turns the black box on, previews it, and only that preview enters the export.
func TestD692_DiagnosticsBlackboxPreviewThenExport(t *testing.T) {
	home := consentAPIHome(t)
	cache := filepath.Join(home, "cache")
	t.Setenv("MODELPLAN_CACHE", cache)
	if code, out, stderr := consentRun([]string{"diagnostics", "blackbox", "preview"}, ""); code == 0 {
		t.Fatalf("preview while off: %d %q %q", code, out, stderr)
	}
	if code, out, _ := consentRun([]string{"diagnostics", "blackbox", "on"}, ""); code != 0 || !strings.Contains(out, "is on") {
		t.Fatalf("on: %d %q", code, out)
	}
	code, out, stderr := consentRun([]string{"diagnostics", "blackbox", "preview"}, "")
	if code != 0 || !json.Valid([]byte(out)) {
		t.Fatalf("preview: %d %q %q", code, out, stderr)
	}
	id := regexp.MustCompile(`--blackbox ([0-9a-f]{16})`).FindStringSubmatch(stderr)
	if id == nil {
		t.Fatalf("preview did not name its id: %q", stderr)
	}
	code, share, _ := consentRun([]string{"diagnostics", "--share", "--blackbox", id[1]}, "")
	var f struct {
		BlackBox struct {
			PreviewID string `json:"previewId"`
		} `json:"blackBox"`
	}
	if code != 0 || json.Unmarshal([]byte(share), &f) != nil || f.BlackBox.PreviewID != id[1] {
		t.Fatalf("share with preview: %d %q", code, share)
	}
	if code, _, _ := consentRun([]string{"diagnostics", "--share", "--blackbox", "deadbeefdeadbeef"}, ""); code == 0 {
		t.Fatal("an unknown preview was exported")
	}
	if code, plain, _ := consentRun([]string{"diagnostics", "--share"}, ""); code != 0 || strings.Contains(plain, "blackBox") {
		t.Fatalf("plain share carried the black box: %q", plain)
	}
	if code, _, _ := consentRun([]string{"diagnostics", "blackbox", "off"}, ""); code != 0 {
		t.Fatal("off failed")
	}
	if _, err := os.Stat(filepath.Join(cache, "observed", "blackbox")); !os.IsNotExist(err) {
		t.Fatal("off left the black box folder")
	}
}
