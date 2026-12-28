// SPDX-License-Identifier: MIT
package toolcli

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// #2985: a wrapper script in PATH that runs a program inside another app's bundle is refused like a
// link into it, by Find and by Command, however the script spells the path.
func TestWrapperScriptIntoAppBundleIsRefused(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("#! wrappers are not run on Windows")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	apps := filepath.Join(home, "Applications")
	inner := fakeAppTool(t, apps, "Kiro.app", "Contents/Resources/app/bin/kiro-cli")
	linked := filepath.Join(home, "opt", "kiro")
	if err := os.MkdirAll(filepath.Dir(linked), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(inner, linked); err != nil {
		t.Fatal(err)
	}
	// An ordinary macOS path holds a space: the word must stay whole to be followed.
	spaced := filepath.Join(home, "Library", "Application Support", "kiro")
	if err := os.MkdirAll(filepath.Dir(spaced), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(inner, spaced); err != nil {
		t.Fatal(err)
	}
	escaped := strings.ReplaceAll(spaced, " ", `\ `)
	rest := "/Applications/Kiro.app/Contents/Resources/app/bin/kiro-cli"
	for name, body := range map[string]string{
		"absolute":                       "#!/bin/sh\nexec \"" + inner + "\" \"$@\"\n",
		"$HOME":                          "#!/bin/sh\nexec \"$HOME" + rest + "\" \"$@\"\n",
		"${HOME}":                        "#!/bin/bash\nexec \"${HOME}" + rest + "\" \"$@\"\n",
		"tilde":                          "#!/bin/sh\nexec ~" + rest + " \"$@\"\n",
		"quoted bundle":                  "#!/bin/sh\nexec \"/Applications/Kiro.app\"/Contents/MacOS/kiro \"$@\"\n",
		"cd into Contents":               "#!/bin/sh\ncd /Applications/Kiro.app/Contents && exec ./MacOS/kiro \"$@\"\n",
		"letter case":                    "#!/bin/sh\nexec /applications/kiro.APP/contents/MacOS/kiro \"$@\"\n",
		"through a link":                 "#!/bin/sh\nexec " + linked + " \"$@\"\n",
		"beside the wrapper":             "#!/bin/sh\nexec \"$(dirname \"$0\")/kiro-real\" \"$@\"\n",
		"unquoted sibling":               "#!/bin/sh\nexec $(dirname \"$0\")/kiro-real \"$@\"\n",
		"through a $HOME link":           "#!/bin/sh\nexec \"$HOME/opt/kiro\" \"$@\"\n",
		"spaced link in double quotes":   "#!/bin/sh\nexec \"" + spaced + "\" \"$@\"\n",
		"spaced link in single quotes":   "#!/bin/sh\nexec '" + spaced + "' \"$@\"\n",
		"spaced link with escaped space": "#!/bin/sh\nexec " + escaped + " \"$@\"\n",
		"spaced link under $HOME":        "#!/bin/bash\n# the user's copy\nexec \"${HOME}/Library/Application Support/kiro\" \"$@\"\n",
		"spaced link after =":            "#!/bin/sh\nKIRO=\"$HOME/Library/Application Support/kiro\"\nexec \"$KIRO\"\n",
		"interpreter":                    "#!/Applications/Kiro.app/Contents/MacOS/Electron\nprocess.exit(0)\n",
		"interpreter link":               "#!" + linked + "\n",
		"node launcher":                  "#!/usr/bin/env node\nrequire('child_process').spawn('/Applications/Kiro.app/Contents/MacOS/kiro')\n",
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			wrapper := filepath.Join(dir, "kiro-cli")
			if err := os.Symlink(inner, filepath.Join(dir, "kiro-real")); err != nil {
				t.Fatal(err)
			}
			putExecutable(t, wrapper, body)
			t.Setenv("PATH", dir)
			if p, err := Lookup(home, "kiro-cli"); p != "" || !errors.Is(err, ErrInsideAppBundle) {
				t.Errorf("Lookup = %q, %v; want refusal", p, err)
			}
			if p := Find(home, "kiro-cli"); p != "" {
				t.Errorf("Find = %q, want nothing", p)
			}
			for _, bin := range []string{wrapper, "kiro-cli"} {
				if _, err := Command(context.Background(), bin, "acp"); !errors.Is(err, ErrInsideAppBundle) {
					t.Errorf("Command(%s) err = %v", bin, err)
				}
				// A read the user asked for does not run it either.
				if _, err := Command(WithUserAsked(context.Background()), bin, "acp"); !errors.Is(err, ErrInsideAppBundle) {
					t.Errorf("user-asked Command(%s) err = %v", bin, err)
				}
			}
			if _, err := CommandContext(context.Background(), wrapper, "acp"); !errors.Is(err, ErrInsideAppBundle) {
				t.Errorf("CommandContext err = %v", err)
			}
		})
	}
}

// Wrappers and programs that do not lead into another app's bundle still run.
func TestScriptsOutsideAppBundlesStillRun(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	root := t.TempDir()
	putExecutable(t, filepath.Join(root, "tool-real"), "#!/bin/sh\nexit 0\n")
	old := ownBundle
	t.Cleanup(func() { ownBundle = old })
	ownBundle = func() string {
		return bundleRoot(filepath.Join(home, "Applications", "ModelPlan.app", "Contents", "MacOS", "x"))
	}
	mention := "/Applications/Kiro.app/Contents/MacOS/kiro"
	codexApp := filepath.Join(home, "Applications", "Codex.app", "Contents", "Resources", "codex")
	putExecutable(t, codexApp, "#!/bin/sh\nexec "+mention+"\n")
	for name, p := range map[string]string{
		"plain wrapper":        "#!/bin/sh\nexec /usr/bin/true \"$@\"\n",
		"sibling wrapper":      "#!/bin/sh\nexec \"$(dirname \"$0\")/tool-real\" \"$@\"\n",
		"pnpm shim":            "#!/bin/sh\nbasedir=$(dirname \"$0\")\nexec node \"$basedir/../pkg/cli.js\" \"$@\"\n",
		"own bundle":           "#!/bin/sh\nexec \"$HOME/Applications/ModelPlan.app/Contents/MacOS/modelplan\" \"$@\"\n",
		"words, no split path": "#!/bin/sh\n# starts Kiro.app/ from Contents/MacOS\ndir=$(dirname \"$0\")\necho \"contents of $dir\"\nexec \"$dir/true\" \"$@\" 2>/dev/null || exec /usr/bin/true\n",
		"an app, no variable":  "#!/bin/sh\nexec /usr/bin/true -a Preview.app\n",
		"not a script":         "\x7fELF\x00 " + mention + "\n",
		"large program":        "#!/usr/bin/env node\n// " + mention + "\n" + strings.Repeat("//\n", scriptMax),
		"app.config use":       "#!/usr/bin/env node\nconst c = app.contents; load(\"my.app/content\")\n",
	} {
		file := filepath.Join(root, strings.ReplaceAll(name, " ", "-"))
		putExecutable(t, file, p)
		if name == "sibling wrapper" && judgeScript(file) != scriptClean {
			t.Error("standalone sibling should be clean")
		}
		if InsideOtherApp(file) {
			t.Errorf("%s refused", name)
		}
		if _, err := Command(context.Background(), file); err != nil {
			t.Errorf("%s: Command err = %v", name, err)
		}
	}
	// The D487 exact file is allowed as before, whatever it contains.
	if _, err := Command(context.Background(), codexApp); err != nil {
		t.Errorf("desktop Codex CLI refused: %v", err)
	}
}

// A script that cannot be judged is not run for an automatic read; a read the user asked for runs it.
func TestUnjudgedScriptRunsOnlyWhenTheUserAsks(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	for name, body := range map[string]string{
		"bundle in a variable":     "#!/bin/sh\nAPP=/Applications/Kiro.app\nexec \"$APP/Contents/MacOS/kiro\" \"$@\"\n",
		"braced variable":          "#!/bin/sh\nexec \"${KIRO_APP}/Contents/MacOS/kiro\" \"$@\"\n",
		"command substitution":     "#!/bin/sh\nexec \"$(mdfind kiro)/Contents/MacOS/kiro\" \"$@\"\n",
		"missing sibling":          "#!/bin/sh\nexec \"$(dirname \"$0\")/missing\" \"$@\"\n",
		"computed sibling":         "#!/bin/sh\nexec \"$(dirname \"$0\")/$target\" \"$@\"\n",
		"computed command":         "#!/bin/sh\nexec \"$(find-tool)/real\" \"$@\"\n",
		"path under the bundle":    "#!/bin/sh\nD=Contents/MacOS\nexec \"/Applications/Kiro.app/$D/kiro\" \"$@\"\n",
		"split into two variables": "#!/bin/sh\nAPP=/Applications/Kiro.app\nBIN=Contents/MacOS/kiro\nexec \"$APP/$BIN\" \"$@\"\n",
		"split with braces":        "#!/bin/bash\nAPP=\"/Applications/Kiro.app/\"\nBIN=./Contents/MacOS/kiro\nexec ${APP}${BIN}\n",
		"bundle, then any part":    "#!/bin/sh\nAPP=/Applications/Kiro.app\nexec \"$APP/$1\"\n",
		"inner part, then any app": "#!/bin/sh\nexec \"$KIRO/$(cat part)\" Contents/MacOS/kiro\n",
		"cd into the app":          "#!/bin/sh\ncd /Applications/Kiro.app && exec ./Contents/MacOS/kiro \"$@\"\n",
		"large shell script":       "#!/bin/bash\n" + strings.Repeat("# filler\n", scriptMax),
		"shell with binary data":   "#!/usr/bin/env bash\nexit 0\n\x00\x01",
	} {
		t.Run(name, func(t *testing.T) {
			file := filepath.Join(t.TempDir(), "tool")
			putExecutable(t, file, body)
			for _, start := range []func(context.Context, string, ...string) error{
				func(c context.Context, b string, a ...string) error { _, err := Command(c, b, a...); return err },
				func(c context.Context, b string, a ...string) error { _, err := CommandContext(c, b, a...); return err },
			} {
				if err := start(context.Background(), file); !errors.Is(err, ErrScriptNotJudged) || !errors.Is(err, ErrInsideAppBundle) {
					t.Errorf("automatic err = %v", err)
				}
				if err := start(WithUserAsked(context.Background()), file); err != nil {
					t.Errorf("user-asked err = %v", err)
				}
			}
		})
	}
	// The script Node is given is judged too, not only the node binary.
	dir := t.TempDir()
	script := filepath.Join(dir, "cli")
	putExecutable(t, script, "#!/usr/bin/env node\nspawn(`${root}/Contents/MacOS/x`)\n")
	putExecutable(t, filepath.Join(dir, "node"), "#!/bin/sh\nexit 0\n")
	if _, err := CommandContext(context.Background(), script); !errors.Is(err, ErrScriptNotJudged) {
		t.Errorf("node script automatic err = %v", err)
	}
	if _, err := CommandContext(WithUserAsked(context.Background()), script); err != nil {
		t.Errorf("node script user-asked err = %v", err)
	}
}

// A node wrapper that leads into a bundle is skipped like the bundled runtime itself, so a real node
// later on PATH serves the tool.
func TestNodeWrapperIntoAppBundleIsSkipped(t *testing.T) {
	home := t.TempDir()
	wrapper, real := filepath.Join(home, "wrap"), filepath.Join(home, "real")
	putExecutable(t, filepath.Join(wrapper, "node"), "#!/bin/sh\nexec /Applications/ChatGPT.app/Contents/Resources/node \"$@\"\n")
	putExecutable(t, filepath.Join(real, "node"), "#!/bin/sh\nexit 0\n")
	got := locateNode(home, filepath.Join(home, "tool", "cli"), wrapper+string(os.PathListSeparator)+real, executable)
	if want := filepath.Join(real, "node"); got != want {
		t.Fatalf("node = %q, want %q", got, want)
	}
}

// Doctor says what kind of program would run, never where it is.
func TestRuntimeKind(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	dir := t.TempDir()
	write := func(name, body string) string {
		p := filepath.Join(dir, name)
		putExecutable(t, p, body)
		return p
	}
	bundled := fakeAppTool(t, filepath.Join(home, "Applications"), "Codex.app", "Contents/Resources/codex")
	for p, want := range map[string]string{
		"":                                 "",
		filepath.Join(dir, "missing"):      "",
		write("bin", "\x7fELF\x00"):        KindStandalone,
		write("sh", "#!/bin/sh\nexit 0\n"): KindScript,
		write("wrap", "#!/bin/sh\nexec /Applications/Kiro.app/Contents/MacOS/kiro\n"): KindBundle,
		// The allowed desktop copy still runs from inside an app's bundle.
		bundled: KindBundle,
	} {
		if got := RuntimeKind(p); got != want {
			t.Errorf("RuntimeKind(%s) = %q, want %q", filepath.Base(p), got, want)
		}
	}
}
