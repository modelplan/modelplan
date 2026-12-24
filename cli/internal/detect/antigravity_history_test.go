// SPDX-License-Identifier: MIT
package detect

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

const agRuntimeScope = "antigravity.runtime_usage"

func antigravityIn(t *testing.T, home, bin string) Tool {
	t.Helper()
	for _, tool := range Run(Fallback(), Env{Home: home, Path: bin, OS: "linux"}, "1.0.0", "built-in").Tools {
		if tool.ProviderID == "antigravity" {
			return tool
		}
	}
	t.Fatal("no antigravity entry")
	return Tool{}
}

// #2893: a conversation folder of Orca or T3 Code, with no Antigravity program, detects the tool
// for its history only; its quota scope stays reported as not detected.
func TestAntigravityConversationFolderAloneDetectsHistoryOnly(t *testing.T) {
	for _, tc := range []struct {
		name, dir string
		want      bool
	}{
		{"Orca only", ".config/orca/agy-sessions/p1/conversations", true},
		{"Orca macOS only", "Library/Application Support/orca/antigravity-chat/p1/conversations", true},
		{"T3 Code only", ".t3/userdata/providers/antigravity/p1/antigravity-acp/conversations", true},
		{"Antigravity CLI conversations only", ".gemini/antigravity-cli/conversations", true},
		{"neither", "", false},
		{"Orca without a conversation folder", ".config/orca/logs", false},
		{"T3 Code without Antigravity", ".t3/userdata/logs", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			home := t.TempDir()
			if tc.dir != "" {
				if err := os.MkdirAll(filepath.Join(home, filepath.FromSlash(tc.dir)), 0o700); err != nil {
					t.Fatal(err)
				}
			}
			tool := antigravityIn(t, home, t.TempDir())
			if tool.Detected != tc.want {
				t.Fatalf("detected = %v, want %v", tool.Detected, tc.want)
			}
			if got := slices.Contains(tool.UndetectedScopes(), agRuntimeScope); got != tc.want {
				t.Fatalf("quota scope withheld = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestAntigravityProgramKeepsItsQuotaScopeBesideConversationFolders(t *testing.T) {
	home, bin := t.TempDir(), t.TempDir()
	write(t, bin, "antigravity", 0o700)
	if err := os.MkdirAll(filepath.Join(home, ".config/orca/agy-sessions"), 0o700); err != nil {
		t.Fatal(err)
	}
	if tool := antigravityIn(t, home, bin); !tool.Detected || tool.UndetectedScopes() != nil {
		t.Fatalf("tool = %+v", tool)
	}
}

// The reader refuses a symlinked folder, so detection does not offer its history either.
func TestAntigravitySymlinkedConversationFolderIsNotDetected(t *testing.T) {
	home, other := t.TempDir(), t.TempDir()
	if err := os.MkdirAll(filepath.Join(home, ".config/orca"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(other, filepath.Join(home, ".config/orca/agy-sessions")); err != nil {
		t.Skip(err)
	}
	if antigravityIn(t, home, t.TempDir()).Detected {
		t.Fatal("symlinked folder detected")
	}
}

// D240 allows the local logs of a tool installed later without asking. A folder that was there
// before this detection existed is not an installation: it is offered, never granted.
func TestConversationFolderIsNotAToolInstalledLater(t *testing.T) {
	home, bin := t.TempDir(), t.TempDir()
	ledger := NewSeenLedger(filepath.Join(t.TempDir(), "seen.json"), false)
	report := func() Report {
		return Run(Fallback(), Env{Home: home, Path: bin, OS: "linux"}, "1.0.0", "built-in")
	}
	ledger.Observe(report())
	if err := os.MkdirAll(filepath.Join(home, ".config/orca/agy-sessions"), 0o700); err != nil {
		t.Fatal(err)
	}
	if ledger.Observe(report())["antigravity"] {
		t.Fatal("a conversation folder counted as installed later")
	}
	write(t, bin, "antigravity", 0o700)
	if !ledger.Observe(report())["antigravity"] {
		t.Fatal("the installed program did not count as installed later")
	}
}

func write(t *testing.T, dir, name string, mode os.FileMode) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, name), []byte("synthetic\n"), mode); err != nil {
		t.Fatal(err)
	}
}
