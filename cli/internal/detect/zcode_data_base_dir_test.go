// SPDX-License-Identifier: MIT
package detect

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

// #3346: ZCODE_DATA_BASE_DIR replaces the home directory as ZCode's data base, as in Token
// Monitor (zcodeDiscovery.js:218-231). A relative value is ignored, as for ModelPlan's other
// path overrides. Synthetic homes only; detection stats paths and never reads them.
func TestZCodeDataBaseDirHonoursEnv(t *testing.T) {
	home, base := t.TempDir(), t.TempDir()
	t.Setenv("ZCODE_DATA_BASE_DIR", "")
	if got := ZCodeDataBaseDir(home); got != home {
		t.Fatalf("unset: %q, want home %q", got, home)
	}
	t.Setenv("ZCODE_DATA_BASE_DIR", "  "+base+"  ")
	if got := ZCodeDataBaseDir(home); got != base {
		t.Fatalf("absolute: %q, want %q", got, base)
	}
	if got := ZCodeLoginDir(home); got != filepath.Join(base, ".zcode", "v2") {
		t.Fatalf("login dir %q", got)
	}
	t.Setenv("ZCODE_DATA_BASE_DIR", "relative/dir")
	if got := ZCodeDataBaseDir(home); got != home {
		t.Fatalf("relative value honoured: %q", got)
	}
}

func TestZCodeLoginPresentUnderDataBaseDir(t *testing.T) {
	home, base := t.TempDir(), t.TempDir()
	writeLogin := func(root string) {
		t.Helper()
		dir := filepath.Join(root, ".zcode", "v2")
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
		for _, name := range []string{"setting.json", "config.json", "credentials.json"} {
			if err := os.WriteFile(filepath.Join(dir, name), []byte("{}"), 0o600); err != nil {
				t.Fatal(err)
			}
		}
	}
	writeLogin(base)
	t.Setenv("ZCODE_DATA_BASE_DIR", base)
	if !ZCodeLoginPresent(home) {
		t.Fatal("sign-in under ZCODE_DATA_BASE_DIR not found")
	}
	// The env base replaces the home directory; the default folder is not a fallback.
	t.Setenv("ZCODE_DATA_BASE_DIR", t.TempDir())
	if ZCodeLoginPresent(home) {
		t.Fatal("sign-in under the home directory used while ZCODE_DATA_BASE_DIR is set")
	}
	t.Setenv("ZCODE_DATA_BASE_DIR", "")
	if ZCodeLoginPresent(home) {
		t.Fatal("sign-in found without the env base")
	}
	writeLogin(home)
	if !ZCodeLoginPresent(home) {
		t.Fatal("sign-in under the home directory not found")
	}
}

func TestZCodeDetectionUsesDataBaseDir(t *testing.T) {
	zai := func(t *testing.T, e Env) Tool {
		t.Helper()
		for _, tool := range Run(Fallback(), e, "1.0.0", "built-in").Tools {
			if tool.ProviderID == "zai" {
				return tool
			}
		}
		t.Fatal("no ZCode detector")
		return Tool{}
	}
	home, base := t.TempDir(), t.TempDir()
	bin := filepath.Join(home, "bin")
	if err := os.MkdirAll(bin, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bin, "zcode"), []byte("#!/bin/sh\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(base, ".zcode", "v2")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"setting.json", "config.json", "credentials.json"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("{}"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	e := Env{Home: home, Path: bin, OS: "darwin", ZCodeDataBaseDir: base}
	tool := zai(t, e)
	if !tool.Detected {
		t.Fatalf("ZCode not detected: %s", tool.Status)
	}
	if slices.Contains(tool.UndetectedScopes(), ZaiSavedLoginScope) {
		t.Fatalf("saved-login scope listed undetected: %v", tool.UndetectedScopes())
	}
	// Without the env base the sign-in under the home directory is absent.
	if tool := zai(t, Env{Home: home, Path: bin, OS: "darwin"}); !slices.Contains(tool.UndetectedScopes(), ZaiSavedLoginScope) {
		t.Fatalf("saved-login scope not listed undetected: %v", tool.UndetectedScopes())
	}
}

func TestLocalReadsZCodeDataBaseDir(t *testing.T) {
	home, base := t.TempDir(), t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("ZCODE_DATA_BASE_DIR", base)
	if got := Local().ZCodeDataBaseDir; got != base {
		t.Fatalf("Local().ZCodeDataBaseDir = %q, want %q", got, base)
	}
}
