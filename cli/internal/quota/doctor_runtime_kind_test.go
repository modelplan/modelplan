// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/toolcli"
)

// #2985: doctor says what kind of file each tool program is, so a report from a real Mac names the
// one that runs from another app's bundle. It never says where the program is.
func TestDoctorReadersRuntimeKind(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("#! wrappers are not run on Windows")
	}
	isolateHome(t)
	home := os.Getenv("HOME")
	bin := t.TempDir()
	t.Setenv("PATH", bin)
	t.Setenv("MODELPLAN_HISTORY", "off")
	for _, key := range []string{"MODELPLAN_CODEX", "CODEX_CLI_PATH", "MODELPLAN_KIRO", "MODELPLAN_COPILOT"} {
		t.Setenv(key, "")
	}
	oldApps, oldDirs, oldAgy := codexAppPaths, codexSearchDirs, antigravityAgyLookup
	t.Cleanup(func() { codexAppPaths, codexSearchDirs, antigravityAgyLookup = oldApps, oldDirs, oldAgy })
	codexAppPaths = func(string) []string { return nil }
	codexSearchDirs = func(string) []string { return nil }
	antigravityAgyLookup = func() string { return "" }
	put := func(path, body string) {
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	inner := filepath.Join(home, "Applications", "Kiro.app", "Contents", "MacOS", "kiro-cli")
	put(inner, "\x7fELF\x00")
	put(filepath.Join(bin, "kiro-cli"), "#!/bin/sh\nexec \""+inner+"\" \"$@\"\n")
	put(filepath.Join(bin, "copilot"), "#!/usr/bin/env node\n")
	put(filepath.Join(bin, "codex"), "\x7fELF\x00")

	paths := ProductionPaths(t.TempDir(), "1.0.0")
	kinds := func() map[string]string {
		rows := ReaderDiagnostics(paths, claudeTestNow)
		out := map[string]string{}
		for _, r := range rows {
			if r.RuntimeKind != "" {
				out[r.Provider] = r.RuntimeKind
			}
		}
		raw, err := json.Marshal(rows)
		if err != nil {
			t.Fatal(err)
		}
		if s := string(raw); strings.Contains(s, home) || strings.Contains(s, bin) || strings.Contains(s, "Kiro.app") {
			t.Fatalf("a path reached doctor: %s", s)
		}
		return out
	}
	got := kinds()
	// kiro-cli on a runner's own install folders would win over the refused wrapper, as it would in a read.
	wantKiro := toolcli.KindBundle
	if p := kiroBin(); p != "" {
		wantKiro = toolcli.RuntimeKind(p)
	}
	for id, want := range map[string]string{"kiro": wantKiro, "copilot": toolcli.KindScript, "codex": toolcli.KindStandalone, "antigravity": ""} {
		if got[id] != want {
			t.Errorf("%s runtimeKind = %q, want %q (%v)", id, got[id], want, got)
		}
	}
	// The desktop app's Codex CLI is what a read runs first; it runs from a bundle.
	app := filepath.Join(home, "Applications", "Codex.app", "Contents", "Resources", "codex")
	put(app, "\x7fELF\x00")
	codexAppPaths = func(string) []string { return []string{app} }
	antigravityAgyLookup = func() string { return filepath.Join(bin, "codex") }
	got = kinds()
	if got["codex"] != toolcli.KindBundle || got["antigravity"] != toolcli.KindStandalone {
		t.Errorf("runtimeKind = %v", got)
	}
}

// A refresh the user asked for may start a launch script that an automatic one leaves alone.
func TestManualRefreshMayStartAnUnjudgedScript(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("#! wrappers are not run on Windows")
	}
	script := filepath.Join(t.TempDir(), "kiro-cli")
	if err := os.WriteFile(script, []byte("#!/bin/sh\nexec \"$APP/Contents/MacOS/kiro\"\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	if _, err := toolcli.CommandContext(context.Background(), script); err == nil {
		t.Fatal("an automatic read started it")
	}
	if _, err := toolcli.CommandContext(WithManualRefresh(context.Background()), script); err != nil {
		t.Fatalf("manual refresh: %v", err)
	}
}
