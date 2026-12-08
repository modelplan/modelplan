// SPDX-License-Identifier: MIT
package detect

import (
	"os"
	"path/filepath"
	"testing"
)

func TestAntigravityBundledHelperDetection(t *testing.T) {
	home, systemApplications, bin := t.TempDir(), t.TempDir(), t.TempDir()
	systemHelper := filepath.Join(systemApplications, "Gemini.app", "Contents", "Helpers", "agy")
	userHelper := filepath.Join(home, "Applications", "Gemini.app", "Contents", "Helpers", "agy")
	standalone := filepath.Join(bin, "agy")
	write := func(path string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("synthetic executable"), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	e := Env{Home: home, OS: "darwin", Path: bin}
	check := func(want string) {
		t.Helper()
		if got := e.antigravityCLI(systemApplications); got != want {
			t.Fatalf("helper = %q, want %q", got, want)
		}
	}
	write(userHelper)
	// Exercise the compiled signal in both catalogue modes.
	for _, source := range []string{"fallback", "published"} {
		for _, tool := range Run(Fallback(), e, "1.0.0", source).Tools {
			if tool.ProviderID == "antigravity" && !tool.Detected {
				t.Fatalf("%s catalogue did not detect the bundled helper", source)
			}
		}
	}
	check(userHelper)
	write(systemHelper)
	check(systemHelper)
	write(standalone)
	check(standalone)

	override := filepath.Join(home, "custom", "agy")
	t.Setenv("ANTIGRAVITY_CLI_PATH", override)
	e.AntigravityCLIPath, e.AntigravityCLIPathSet = Local().AntigravityCLIPath, true
	check("")
	write(override)
	check(override)
	e.AntigravityCLIPath = ""
	check("")
}

func TestAntigravityBundledHelperRequiresExecutable(t *testing.T) {
	home := t.TempDir()
	path := filepath.Join(home, "Applications", "Gemini.app", "Contents", "Helpers", "agy")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	e := Env{Home: home, OS: "darwin", AntigravityCLIPath: path, AntigravityCLIPathSet: true}
	if got := e.antigravityCLI(t.TempDir()); got != "" {
		t.Fatalf("non-executable override was accepted: %s", got)
	}
}
