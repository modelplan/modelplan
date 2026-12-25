// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// #2985: CodexBar's Kiro read starts `kiro-cli` itself, so ModelPlan's own refusal never
// sees that start. A Kiro program that runs from another app's bundle writes into that bundle (its
// self-update), which macOS App Management charges to ModelPlan. The fake program here makes that
// write, so without the refusal the file appears inside the bundle.
func TestCodexBarKiroNeverReachesAnotherAppsBundle(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("#! wrappers are not run on Windows")
	}
	// wrapper leads into the bundle without its own path or a link saying so.
	wrapper := func(inner string) string { return "#!/bin/sh\nexec \"" + inner + "\" \"$@\"\n" }
	link := func(t *testing.T, inner, path string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(inner, path); err != nil {
			t.Fatal(err)
		}
	}
	const standalone = "#!/bin/sh\nexit 0\n"
	for _, c := range []struct {
		name string
		// install places kiro-cli. path is the folder on ModelPlan's PATH, usual is ~/.local/bin (searched,
		// not on PATH) and login is a folder only the child's login shell adds.
		install func(t *testing.T, inner, path, usual, login string)
		asked   bool
	}{
		{"link in PATH into the bundle", func(t *testing.T, inner, path, _, _ string) {
			link(t, inner, filepath.Join(path, "kiro-cli"))
		}, false},
		{"wrapper script in PATH into the bundle", func(t *testing.T, inner, path, _, _ string) {
			writeProgram(t, filepath.Join(path, "kiro-cli"), wrapper(inner))
		}, false},
		{"link in a usual folder, as Kiro CLI's installer leaves it", func(t *testing.T, inner, _, usual, _ string) {
			link(t, inner, filepath.Join(usual, "kiro-cli"))
		}, false},
		// Which copy CodexBar takes is not known: a standalone one first does not clear a later one.
		{"standalone on PATH, a link into the bundle later", func(t *testing.T, inner, path, usual, _ string) {
			writeProgram(t, filepath.Join(path, "kiro-cli"), standalone)
			link(t, inner, filepath.Join(usual, "kiro-cli"))
		}, false},
		{"a launch script that cannot be judged", func(t *testing.T, _, path, _, _ string) {
			writeProgram(t, filepath.Join(path, "kiro-cli"), "#!/bin/sh\nexec \"$APP/Contents/MacOS/kiro-cli\"\n")
		}, false},
		{"nothing ModelPlan can see, a wrapper on the login shell's PATH", func(t *testing.T, inner, _, _, login string) {
			writeProgram(t, filepath.Join(login, "kiro-cli"), wrapper(inner))
		}, false},
		{"standalone on PATH", func(t *testing.T, _, path, _, _ string) {
			writeProgram(t, filepath.Join(path, "kiro-cli"), standalone)
		}, true},
		// The judged copy is put first, ahead of what the child's login shell would add.
		{"standalone in a usual folder, a wrapper on the login shell's PATH", func(t *testing.T, inner, _, usual, login string) {
			writeProgram(t, filepath.Join(usual, "kiro-cli"), standalone)
			writeProgram(t, filepath.Join(login, "kiro-cli"), wrapper(inner))
		}, true},
	} {
		t.Run(c.name, func(t *testing.T) {
			isolateHome(t)
			if p := kiroBin(); p != "" {
				t.Skip("this machine has its own kiro-cli in a fixed install folder")
			}
			contents := filepath.Join(t.TempDir(), "Kiro CLI.app", "Contents", "MacOS")
			inner, written := filepath.Join(contents, "kiro-cli"), filepath.Join(contents, "self-update")
			writeProgram(t, inner, "#!/bin/sh\n: > \""+written+"\"\n")
			path, login := t.TempDir(), t.TempDir()
			c.install(t, inner, path, filepath.Join(os.Getenv("HOME"), ".local", "bin"), login)
			t.Setenv("PATH", strings.Join([]string{path, "/usr/bin", "/bin"}, string(os.PathListSeparator)))

			p := cbPaths(t, "kiro", "zai")
			bin, log := fakeCodexBar(t)
			body, err := os.ReadFile(bin)
			if err != nil {
				t.Fatal(err)
			}
			// As CodexBar does: the Kiro provider looks kiro-cli up by name, on PATH and then on what the
			// login shell adds, and runs it.
			asKiro := strings.Replace(string(body), "\nf=\"",
				"\n[ \"$2\" != kiro ] || (PATH=\"$PATH:"+login+"\"; kiro-cli </dev/null >/dev/null 2>&1)\nf=\"", 1)
			writeProgram(t, bin, asKiro)

			if err := RefreshCodexBar(context.Background(), p, bin, cbNow); err != nil {
				t.Fatal(err)
			}
			if _, err := os.Stat(written); err == nil {
				t.Fatal("a program inside another app's bundle ran and wrote there")
			}
			calls, _ := os.ReadFile(log)
			if got := strings.Contains(string(calls), "--provider kiro "); got != c.asked {
				t.Fatalf("CodexBar asked for kiro = %v, want %v: %s", got, c.asked, calls)
			}
			// Only the provider that starts the program is held back.
			if !strings.Contains(string(calls), "--provider zai ") {
				t.Fatalf("zai was not read: %s", calls)
			}
			if c.asked {
				return
			}
			for _, e := range loadCodexBar(p.Cache).Providers {
				if e.Provider == "kiro" && (e.Status != "error" || e.ErrorCode != "runtime_missing") {
					t.Fatalf("kiro = %+v", e)
				}
			}
		})
	}
}

// standaloneKiroCLI installs the kiro-cli that CodexBar's Kiro read needs (kiro-cli installed and signed
// in), in the isolated home's ~/.local/bin. Call it after isolateHome.
func standaloneKiroCLI(t *testing.T) {
	t.Helper()
	writeProgram(t, filepath.Join(os.Getenv("HOME"), ".local", "bin", "kiro-cli"), "#!/bin/sh\nexit 0\n")
}

func writeProgram(t *testing.T, path, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o700); err != nil {
		t.Fatal(err)
	}
}
