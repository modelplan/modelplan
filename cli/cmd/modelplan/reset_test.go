// SPDX-License-Identifier: MIT
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/profile"
	"github.com/modelplan/modelplan/cli/internal/quota"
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
			// A release may already have marked a lock when it erased that lock's data (advicestate.Forget).
			marked := map[string]int64{}
			locks, _ := filepath.Glob(filepath.Join(cache, "observed", "*lock*"))
			for _, path := range locks {
				info, err := os.Stat(path)
				if err != nil {
					t.Fatal(err)
				}
				marked[path] = info.Size()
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
			// The data folder keeps only lock files too, which the reset grows by no more than its two marks.
			_ = filepath.WalkDir(cache, func(path string, d os.DirEntry, err error) error {
				if err != nil || d.IsDir() {
					return err
				}
				if info, err := d.Info(); err != nil || info.Size() > marked[path]+2 || filepath.Dir(path) != filepath.Join(cache, "observed") || !strings.HasSuffix(path, "lock") {
					t.Errorf("left %s in the data folder: %v", path, err)
				}
				return nil
			})
			for _, gone := range []string{filepath.Join(home, ".cache/modelplan-claude-code"), filepath.Join(home, ".cache/modelplan-codex")} {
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

// The contract generator runs this test binary against a dedicated profile
// inside its synthetic home, including on Macs where the app may be open.
func TestAppResetFilesCapture(t *testing.T) {
	args := flag.Args()
	if len(args) != 2 || args[0] != "app-reset-files" {
		return
	}
	home, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(home) || filepath.Base(home) != "app-reset" {
		t.Fatal("app reset capture requires an isolated profile")
	}
	// ambient_profile_test.go clears inherited overrides before any test runs.
	t.Setenv(profile.RootEnv, filepath.Join(home, "profile"))
	os.Exit(runAppResetCapture(t, args))
}

func runAppResetCapture(t *testing.T, args []string) int {
	t.Helper()
	// Only the fixture process sees an empty process list.
	resetSeams(t, false, nil, false)
	resetKeychain = true
	return run(args, os.Stdin, os.Stdout, os.Stderr)
}

func TestAppResetCaptureWithRunningApp(t *testing.T) {
	isolateHome(t)
	root := t.TempDir()
	t.Setenv(profile.RootEnv, root)
	settings := filepath.Join(root, "app", "Application Support", "ModelPlan")
	if err := os.MkdirAll(settings, 0700); err != nil {
		t.Fatal(err)
	}
	resetSeams(t, listsMacApp("/Applications/ModelPlan.app/Contents/MacOS/ModelPlan\n"), nil, false)
	if code := runAppResetCapture(t, []string{"app-reset-files", "--confirm"}); code != 0 || present(settings) {
		t.Fatalf("capture with ModelPlan open: exit %d, settings remain: %v", code, present(settings))
	}
}

func TestAppResetFilesNothingToRemove(t *testing.T) {
	isolateHome(t)
	t.Setenv(profile.RootEnv, t.TempDir())
	resetSeams(t, false, nil, false)
	resetKeychain = true
	if code, out, errOut := consentRun([]string{"app-reset-files", "--preview"}, ""); code != 0 || out != "" || errOut != "" {
		t.Fatalf("empty preview: exit %d: %s%s", code, out, errOut)
	}
	code, out, errOut := consentRun([]string{"app-reset-files", "--confirm"}, "")
	if code != 0 || out != "No ModelPlan files to remove. / 没有可删除的 ModelPlan 文件。\n" || errOut != "" {
		t.Fatalf("empty reset: exit %d: %s%s", code, out, errOut)
	}
}

func TestAppResetFilesNamesRetainedDefaultCache(t *testing.T) {
	isolateHome(t)
	resetSeams(t, false, nil, false)
	resetKeychain = true
	standard, err := profile.DefaultCacheDir()
	if err != nil {
		t.Fatal(err)
	}
	chosen := filepath.Join(os.Getenv("HOME"), "chosen cache")
	t.Setenv("MODELPLAN_CACHE", chosen)
	for _, dir := range []string{standard, chosen} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "state.json"), []byte("{}"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	retained := filepath.Join(standard, "state.json")
	selected := filepath.Join(chosen, "state.json")
	for _, step := range []string{"--preview", "--confirm", "--confirm"} {
		code, out, errOut := consentRun([]string{"app-reset-files", step}, "")
		if code != 0 || errOut != "" || !strings.Contains(out, "Default cache stays here / 默认缓存保留在这里："+standard+"\n") {
			t.Fatalf("%s: exit %d: %s%s", step, code, out, errOut)
		}
		if step == "--preview" && !strings.Contains(out, chosen+"\n") {
			t.Fatalf("preview missing selected cache: %s", out)
		}
		if present(selected) != (step == "--preview") {
			t.Fatalf("%s: selected cache record exists: %v", step, present(selected))
		}
		if data, err := os.ReadFile(retained); err != nil || string(data) != "{}" {
			t.Fatalf("%s: default cache record: %q, %v", step, data, err)
		}
	}
}

func TestAppResetFilesPlanningError(t *testing.T) {
	isolateHome(t)
	resetSeams(t, false, nil, false)
	resetKeychain = true
	link := profile.ConfigDir(os.Getenv("HOME"))
	if err := os.MkdirAll(filepath.Dir(link), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(t.TempDir(), link); err != nil {
		t.Fatal(err)
	}
	for _, step := range []string{"--preview", "--confirm"} {
		code, out, errOut := consentRun([]string{"app-reset-files", step}, "")
		if code != exitErr || out != "" || !strings.Contains(errOut, "无法生成文件重置计划") ||
			!strings.Contains(errOut, "symbolic link") || !present(link) {
			t.Errorf("%s: exit %d: %s%s", step, code, out, errOut)
		}
	}
}

func TestAppResetFilesAfterKeychainDeletion(t *testing.T) {
	_, cache := releasedState(t, nil)
	resetSeams(t, true, nil, false)
	resetKeychain = true
	if err := quota.KeepManualKeyInKeychain(cache, "zai", "global"); err != nil {
		t.Fatal(err)
	}
	args := []string{"app-reset-files", "--confirm"}
	if code, out, _ := consentRun([]string{"app-reset-files", "--preview"}, ""); code != 0 || !strings.Contains(out, cache) || !present(quota.ManualKeyPath(cache)) {
		t.Fatal("the preview must list the data folder without removing the record")
	}
	if code, _, _ := consentRun(args, ""); code != exitBusy || !present(quota.ManualKeyPath(cache)) {
		t.Fatal("an open app must stop the file reset")
	}
	resetAppRunning = func() (bool, error) { return false, nil }
	if code, out, errOut := consentRun(args[:1], ""); code != exitUsage || out != "" ||
		!strings.Contains(errOut, "usage: modelplan app-reset-files --preview | --confirm") ||
		!strings.Contains(errOut, "用法") || !present(quota.ManualKeyPath(cache)) {
		t.Fatalf("file reset needs a mode: exit %d: %s%s", code, out, errOut)
	}
	if code, out, errOut := consentRun(args, ""); code != 0 || present(quota.ManualKeyPath(cache)) {
		t.Fatalf("file reset after app deletion: exit %d: %s%s", code, out, errOut)
	}
}

// Keys pasted in the signed Mac app stay in its Keychain items, which the command neither reads nor
// removes. It says so before and after the removal. With the engine's record of such a key the reset
// ends as incomplete; without one it still never claims to be complete on macOS.
func TestResetIsTruthfulAboutKeychainKeys(t *testing.T) {
	must := map[string][]string{
		"en": {"keys pasted in the app stay in the macOS Keychain", "after the reset", "signed ModelPlan app", "Subscriptions", "GLM Coding Plan (z.ai)", "OpenCode Go", "choose Remove"},
		"zh": {"在应用中粘贴的密钥会留在 macOS 钥匙串中", "重置后", "已签名的 ModelPlan 应用", "订阅", "GLM 编程套餐（z.ai）", "OpenCode Go", "移除"},
	}
	verdict := map[string]map[bool]string{
		"en": {true: "The reset is not complete.", false: "this may not be a complete reset"},
		"zh": {true: "重置不完整。", false: "这可能不是完整的重置"},
	}
	raw := func(text string) func(*testing.T, string) {
		return func(t *testing.T, dir string) {
			t.Helper()
			if err := os.WriteFile(quota.ManualKeyPath(dir), []byte(text), 0o600); err != nil {
				t.Fatal(err)
			}
		}
	}
	for name, tc := range map[string]struct {
		key      func(*testing.T, string)
		mac      bool
		recorded bool
	}{
		// Written by the engine itself, as when the app has saved a pasted key.
		"record": {key: func(t *testing.T, dir string) {
			t.Helper()
			if err := quota.KeepManualKeyInKeychain(dir, "zai", "global"); err != nil {
				t.Fatal(err)
			}
		}, mac: true, recorded: true},
		"record beside a file key":     {key: raw(`{"schemaVersion":1,"providers":{"opencodego":{"key":"synthetic"},"zai":{"region":"global","keychain":true}}}`), mac: true, recorded: true},
		"record of a newer provider":   {key: raw(`{"schemaVersion":1,"providers":{"later":{"keychain":true}}}`), mac: true, recorded: true},
		"record in a copied profile":   {key: raw(`{"schemaVersion":1,"providers":{"zai":{"keychain":true}}}`), recorded: true},
		"unreadable record":            {key: raw(`{"schemaVersion":1,"prov`), mac: true, recorded: true},
		"unreadable record, no Mac":    {key: raw(`{"schemaVersion":1,"prov`)},
		"no record: a key in the file": {key: raw(`{"schemaVersion":1,"providers":{"opencodego":{"key":"synthetic"}}}`), mac: true},
		"no record: no key file":       {key: func(*testing.T, string) {}, mac: true},
	} {
		t.Run(name, func(t *testing.T) {
			start := func(t *testing.T) {
				_, cache := releasedState(t, nil)
				tc.key(t, cache)
				resetSeams(t, false, nil, false)
				resetKeychain = tc.mac
			}
			named, wantCode, wantStatus, again := tc.mac || tc.recorded, 0, "done", "first_run"
			if tc.mac {
				wantStatus, again = "files_removed", "no_files"
			}
			if tc.recorded {
				wantCode, wantStatus = exitErr, "incomplete_keychain_keys"
			}
			for lang, words := range must {
				start(t)
				text := resetTexts[lang]
				complete := func(out string) bool { return strings.Contains(out, text.done) || strings.Contains(out, text.nothing) }
				says := func(when, out string, want int) {
					t.Helper()
					for _, w := range words {
						if got := strings.Count(out, w); (want == 0) != (got == 0) || got < want {
							t.Errorf("%s %s: %q is said %d times, want %d:\n%s", lang, when, w, got, want, out)
						}
					}
				}
				before, after := 0, 0
				if named {
					before, after = 1, 2
				}
				code, out, _ := consentRun([]string{"reset", "--lang", lang}, "")
				if says("list", out, before); code != 0 || complete(out) {
					t.Errorf("%s list: exit %d:\n%s", lang, code, out)
				}
				code, out, errOut := consentRun([]string{"reset", "--lang", lang, "--confirm"}, "")
				says("reset", out, after)
				if code != wantCode || complete(out) == named || named && !strings.Contains(out, verdict[lang][tc.recorded]) || named && strings.Contains(out, verdict[lang][!tc.recorded]) {
					t.Errorf("%s reset: exit %d, want %d:\n%s%s", lang, code, wantCode, out, errOut)
				}
				if _, out, _ = consentRun([]string{"reset", "--lang", lang}, ""); complete(out) == tc.mac {
					t.Errorf("%s second reset:\n%s", lang, out)
				}
			}
			start(t)
			for _, step := range []struct {
				status string
				code   int
				remain bool
				args   []string
			}{{"preview", 0, named, nil}, {wantStatus, wantCode, named, []string{"--confirm"}}, {again, 0, tc.mac, []string{"--confirm"}}} {
				code, out, errOut := consentRun(append([]string{"reset", "--json"}, step.args...), "")
				var report struct {
					Status                string
					Removed               []string
					KeychainKeysMayRemain *bool
				}
				if err := json.Unmarshal([]byte(out), &report); err != nil || report.KeychainKeysMayRemain == nil {
					t.Fatalf("%v %s %s", err, out, errOut)
				}
				if code != step.code || report.Status != step.status || *report.KeychainKeysMayRemain != step.remain {
					t.Errorf("exit %d, status %q, keys may remain %v; want %+v", code, report.Status, *report.KeychainKeysMayRemain, step)
				}
			}
		})
	}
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
