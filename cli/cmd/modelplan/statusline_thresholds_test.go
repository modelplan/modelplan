// SPDX-License-Identifier: MIT
package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/profile"
)

func TestD539StatusLineReadsCommittedDesktopThresholds(t *testing.T) {
	root := t.TempDir()
	t.Setenv(profile.RootEnv, root)
	dir := filepath.Join(root, "app", "Application Support", "ModelPlan")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	data := []byte(`{"schemaVersion":1,"settings":{"redBelow":20,"yellowBelow":40,"showDock":true},"core":{}}`)
	if err := os.WriteFile(filepath.Join(dir, "settings.json"), data, 0o600); err != nil {
		t.Fatal(err)
	}
	if red, yellow := statuslineThresholds(); red != 20 || yellow != 40 {
		t.Fatalf("settings red=%d, yellow=%d", red, yellow)
	}
}
