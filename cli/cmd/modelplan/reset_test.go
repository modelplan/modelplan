// SPDX-License-Identifier: MIT
package main

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/profile"
)

func resetSeams(t *testing.T, running bool, runErr error, interactive bool) {
	t.Helper()
	r, c, i, k := resetAppRunning, resetClearDefaults, resetInteractive, resetKeychain
	resetKeychain = false // on every system; TestResetIsTruthfulAboutKeychainKeys covers macOS
	resetAppRunning = func() (bool, error) { return running, runErr }
	resetClearDefaults = func(string) error { return nil }
	resetInteractive = func(io.Reader) bool { return interactive }
	t.Cleanup(func() { resetAppRunning, resetClearDefaults, resetInteractive, resetKeychain = r, c, i, k })
}

func present(path string) bool { _, err := os.Lstat(path); return err == nil }

// Without a confirmation, or with another answer, or beside an open app, the reset only names
// what it would remove.
func TestResetNamesEverythingAndNeedsConfirmation(t *testing.T) {
	for name, tc := range map[string]struct {
		args                 []string
		input                string
		running, interactive bool
		runErr               error
		code                 int
	}{
		"no confirmation":        {args: []string{"reset", "--lang", "en"}},
		"piped word":             {args: []string{"reset", "--lang", "en"}, input: "reset\n"},
		"other answer":           {args: []string{"reset", "--lang", "en"}, input: "y\n", interactive: true, code: exitErr},
		"end of input":           {args: []string{"reset", "--lang", "en"}, interactive: true, code: exitErr},
		"app open":               {args: []string{"reset", "--lang", "en", "--confirm"}, running: true, code: exitBusy},
		"app state unknown":      {args: []string{"reset", "--lang", "en", "--confirm"}, runErr: errors.New("ps"), code: exitBusy},
		"unknown argument":       {args: []string{"reset", "confirmed"}, code: exitUsage},
		"json never asks":        {args: []string{"reset", "--json"}, input: "reset\n", interactive: true},
		"json beside an app":     {args: []string{"reset", "--json", "--confirm"}, running: true, code: exitBusy},
		"unknown flag, no value": {args: []string{"reset", "--yes"}, code: exitUsage},
	} {
		t.Run(name, func(t *testing.T) {
			config, cache := releasedState(t, nil)
			resetSeams(t, tc.running, tc.runErr, tc.interactive)
			code, out, errOut := consentRun(tc.args, tc.input)
			if code != tc.code {
				t.Fatalf("exit %d, want %d: %s %s", code, tc.code, out, errOut)
			}
			for _, f := range []string{filepath.Join(config, "consent.json"), filepath.Join(cache, "observed", "cycles.json")} {
				if !present(f) {
					t.Errorf("removed %s without a confirmation", f)
				}
			}
			if code == exitUsage || tc.args[1] == "--json" && code != 0 {
				return
			}
			for _, want := range []string{config, cache, "consent.json", "local.json", "observed"} {
				if !strings.Contains(out, want) {
					t.Errorf("the list does not name %s:\n%s", want, out)
				}
			}
		})
	}
}

// A confirmed reset of the last release's state leaves what a first run finds, touches no other
// tool's file, and prints its list before the first removal.
func TestResetReturnsTheProfileToFirstRun(t *testing.T) {
	first := func(t *testing.T) string {
		_, out, _ := consentRun([]string{"consent", "--json"}, "")
		return out
	}
	consentFixtureHome(t)
	fresh := first(t)

	for name, input := range map[string]string{"flag": "", "typed": "reset\n"} {
		t.Run(name, func(t *testing.T) {
			config, cache := releasedState(t, nil)
			home, _ := os.UserHomeDir()
			foreign := []string{".claude/.credentials.json", ".claude/settings.json", ".codex/auth.json", ".config/other/keep", ".cache/modelplan-cli/0.5.92/modelplan", ".local/bin/modelplan"}
			for _, f := range append(foreign, ".cache/modelplan-claude-code/hook-ran", ".cache/modelplan-codex/hook-ran") {
				path := filepath.Join(home, f)
				if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, []byte("{}"), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			if first(t) == fresh {
				t.Fatal("the fixture is already a first run")
			}
			resetSeams(t, false, nil, input != "")
			args := []string{"reset", "--lang", "en"}
			if input == "" {
				args = append(args, "--confirm")
			}
			code, out, errOut := consentRun(args, input)
			if code != 0 || !strings.Contains(out, resetTexts["en"].done) || strings.Index(out, config) > strings.Index(out, resetTexts["en"].done) {
				t.Fatalf("exit %d: %s %s", code, out, errOut)
			}
			// Only consent's two lock files stay: every client finds them by path.
			left, _ := os.ReadDir(config)
			for _, e := range left {
				if e.Name() != "consent.json.lock" && e.Name() != "consent.json.readers.lock" {
					t.Errorf("left %s in the settings folder", e.Name())
				}
			}
			for _, gone := range []string{cache, filepath.Join(home, ".cache/modelplan-claude-code"), filepath.Join(home, ".cache/modelplan-codex")} {
				if present(gone) {
					t.Errorf("left %s", gone)
				}
			}
			for _, f := range foreign {
				if b, err := os.ReadFile(filepath.Join(home, f)); err != nil || string(b) != "{}" {
					t.Errorf("touched %s: %v", f, err)
				}
			}
			if got := first(t); got != fresh {
				t.Errorf("not a first run:\n%s\nwant\n%s", got, fresh)
			}
			code, out, _ = consentRun([]string{"reset", "--json", "--confirm"}, "")
			var report struct{ Status string }
			if code != 0 || json.Unmarshal([]byte(out), &report) != nil || report.Status != "first_run" {
				t.Errorf("a second reset: %d %s", code, out)
			}
		})
	}
}

// Under a profile root only that profile is reset; the real one and the root itself stay.
func TestResetStaysInsideAProfileRoot(t *testing.T) {
	config, _ := releasedState(t, nil)
	root := t.TempDir()
	t.Setenv(profile.RootEnv, root)
	places := []string{"engine/config/consent.json", "engine/cache/state.json", "app/Application Support/ModelPlan/settings.json", "app/Caches/x/y", "app/Logs/ModelPlan/ModelPlan.log"}
	for _, f := range append(places, "notes.txt") {
		path := filepath.Join(root, f)
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("{}"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	resetSeams(t, false, nil, false)
	if code, out, errOut := consentRun([]string{"reset", "--confirm"}, ""); code != 0 {
		t.Fatal(code, out, errOut)
	}
	for _, f := range places {
		if present(filepath.Join(root, f)) {
			t.Errorf("left %s", f)
		}
	}
	if !present(filepath.Join(root, "notes.txt")) || !present(filepath.Join(config, "consent.json")) {
		t.Error("reset reached outside the selected profile")
	}
}

// On macOS the signed app may keep pasted keys in its Keychain items, which the command neither sees
// nor removes. It says so before and after the removal, and never reports a complete reset.
func TestResetIsTruthfulAboutKeychainKeys(t *testing.T) {
	status := func(t *testing.T, args ...string) (string, bool) {
		t.Helper()
		code, out, errOut := consentRun(append([]string{"reset", "--json"}, args...), "")
		var report struct {
			Status                string
			KeychainKeysMayRemain *bool
		}
		if err := json.Unmarshal([]byte(out), &report); code != 0 || err != nil || report.KeychainKeysMayRemain == nil {
			t.Fatalf("%d %v %s %s", code, err, out, errOut)
		}
		return report.Status, *report.KeychainKeysMayRemain
	}
	must := map[string][]string{
		"en": {"Keychain are not removed", "cannot tell whether there are any", "after the reset", "signed ModelPlan app", "Subscriptions", "GLM Coding Plan (z.ai)", "OpenCode Go", "choose Remove"},
		"zh": {"钥匙串中的 API 密钥不会被删除", "无法判断是否存在", "重置后", "已签名的 ModelPlan 应用", "订阅", "GLM 编程套餐（z.ai）", "OpenCode Go", "移除"},
	}
	for lang, words := range must {
		t.Run(lang, func(t *testing.T) {
			text := resetTexts[lang]
			for _, w := range words {
				if !strings.Contains(text.keychain, w) {
					t.Errorf("the Keychain text does not say %q", w)
				}
			}
			_, cache := releasedState(t, nil)
			if err := os.WriteFile(filepath.Join(cache, "reader-keys-v1.json"), []byte(`{"schemaVersion":1,"providers":{"zai":{"keychain":true}}}`), 0o600); err != nil {
				t.Fatal(err)
			}
			resetSeams(t, false, nil, false)
			resetKeychain = true
			complete := func(out string) bool { return strings.Contains(out, text.done) || strings.Contains(out, text.nothing) }

			_, out, _ := consentRun([]string{"reset", "--lang", lang}, "")
			if !strings.Contains(out, text.keychain) || !strings.Contains(out, text.keys) || strings.Index(out, text.keychain) > strings.Index(out, text.howTo) {
				t.Errorf("the list does not name the Keychain keys:\n%s", out)
			}
			code, out, _ := consentRun([]string{"reset", "--lang", lang, "--confirm"}, "")
			if code != 0 || strings.Count(out, text.keychain) != 2 || !strings.HasSuffix(out, text.macDone+"\n"+text.keychain+"\n") || complete(out) {
				t.Errorf("exit %d:\n%s", code, out)
			}
			_, out, _ = consentRun([]string{"reset", "--lang", lang}, "")
			if !strings.Contains(out, text.keychain) || complete(out) {
				t.Errorf("a second reset:\n%s", out)
			}
		})
	}
	t.Run("json", func(t *testing.T) {
		releasedState(t, nil)
		resetSeams(t, false, nil, false)
		resetKeychain = true
		for _, step := range []struct {
			want string
			args []string
		}{{"preview", nil}, {"files_removed", []string{"--confirm"}}, {"no_files", []string{"--confirm"}}} {
			if got, remain := status(t, step.args...); got != step.want || !remain {
				t.Errorf("status %q, keys may remain %v; want %q", got, remain, step.want)
			}
		}
		resetKeychain = false
		if got, remain := status(t); got != "first_run" || remain {
			t.Errorf("without a Keychain: %q %v", got, remain)
		}
	})
}

func TestResetFindsTheOpenMacApp(t *testing.T) {
	for list, want := range map[string]bool{
		"/sbin/launchd\n/Applications/ModelPlan.app/Contents/MacOS/ModelPlan\n":  true,
		"/Users/a b/Apps/ModelPlan 2.app/Contents/MacOS/ModelPlan":               true,
		"/Applications/Old.app/Contents/MacOS/ModelPlanCommunity\n":              true,
		"/usr/local/bin/modelplan\n/Applications/Other.app/Contents/MacOS/Other": false,
		"/Users/a/build/ModelPlan\n":                                             true,
		"/Users/a/.cache/modelplan-cli/0.5.92/modelplan\n/Users/a/ModelPlan/bin/tool\n/Applications/ModelPlan Notes.app/Contents/MacOS/ModelPlan Notes\n": false,
		"": false,
	} {
		if got := listsMacApp(list); got != want {
			t.Errorf("%q: %v", list, got)
		}
	}
}
