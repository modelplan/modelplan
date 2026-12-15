// SPDX-License-Identifier: MIT
package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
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

// D692-5 (round 2): the status command physically removes expired lines and previews before it reports.
func TestD692_StatusPrunesExpiredFiles(t *testing.T) {
	home := consentAPIHome(t)
	cache := filepath.Join(home, "cache")
	t.Setenv("MODELPLAN_CACHE", cache)
	if code, _, _ := consentRun([]string{"diagnostics", "blackbox", "on"}, ""); code != 0 {
		t.Fatal("on failed")
	}
	dir := filepath.Join(cache, "observed", "blackbox")
	old := time.Now().UTC().Add(-9 * 24 * time.Hour)
	day := filepath.Join(dir, "rounds-"+old.Format("20060102")+".jsonl")
	line := `{"v":1,"id":"0123abcd","at":"` + old.Format(time.RFC3339) + `","provider":"zai","trigger":"auto","skip":"not_due","ms":0,"cardWindows":0}` + "\n"
	if err := os.WriteFile(day, []byte(line), 0o600); err != nil {
		t.Fatal(err)
	}
	preview := filepath.Join(dir, "preview-0123456789abcdef.json")
	pf := `{"schema":"modelplan-blackbox/1","previewId":"0123456789abcdef","generatedAt":"` + old.Format(time.RFC3339) + `","digest":"0123456789abcdef","recordIds":[]}`
	if err := os.WriteFile(preview, []byte(pf), 0o600); err != nil {
		t.Fatal(err)
	}
	if code, out, _ := consentRun([]string{"diagnostics", "blackbox", "status"}, ""); code != 0 {
		t.Fatalf("status: %d %s", code, out)
	}
	for _, p := range []string{day, preview} {
		if _, err := os.Stat(p); !os.IsNotExist(err) {
			t.Fatalf("status left %s on disk", filepath.Base(p))
		}
	}
}
