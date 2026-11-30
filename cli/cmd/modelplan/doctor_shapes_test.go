// SPDX-License-Identifier: MIT
package main

import (
	"archive/zip"
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDoctorShapesRefusesUnknownToolAndNonEmptyOut(t *testing.T) {
	var o, e bytes.Buffer
	if doctorShapes(nil, &o, &e, "nope", t.TempDir(), false) != exitUsage {
		t.Fatal("unknown tool accepted")
	}
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, "x"), []byte("x"), 0o600)
	if doctorShapes(nil, &o, &e, "codex", dir, false) != exitUsage || !strings.Contains(e.String(), "empty") {
		t.Fatal("non-empty output accepted")
	}
}

func TestDoctorShapesWritesManifestOnly(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("MODELPLAN_CACHE", filepath.Join(home, "cache"))
	out := filepath.Join(t.TempDir(), "out")
	var o, e bytes.Buffer
	if rc := doctorShapes(nil, &o, &e, "all", out, false); rc != 0 {
		t.Fatal(rc, e.String())
	}
	for _, p := range []string{filepath.Join(out, "manifest.json"), filepath.Join(out, "README.txt"), out + ".zip"} {
		if _, err := os.Stat(p); err != nil {
			t.Fatal(err)
		}
	}
}

// D506: with no flags the owner gets one new folder on the Desktop and a zip of it beside it.
func TestDoctorShapesDefaultFolderAndZip(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("MODELPLAN_CACHE", filepath.Join(home, "cache"))
	if err := os.MkdirAll(filepath.Join(home, "Desktop"), 0o700); err != nil {
		t.Fatal(err)
	}
	var o, e bytes.Buffer
	if rc := doctorShapes(nil, &o, &e, "", "", false); rc != 0 {
		t.Fatal(rc, e.String())
	}
	zips, _ := filepath.Glob(filepath.Join(home, "Desktop", "modelplan-shapes-*.zip"))
	if len(zips) != 1 {
		t.Fatalf("zips %v; out %s", zips, o.String())
	}
	zr, err := zip.OpenReader(zips[0])
	if err != nil {
		t.Fatal(err)
	}
	defer zr.Close()
	names := map[string]bool{}
	for _, f := range zr.File {
		names[filepath.Base(f.Name)] = true
		if !strings.HasPrefix(f.Name, "modelplan-shapes-") {
			t.Errorf("entry outside the folder: %s", f.Name)
		}
	}
	if !names["manifest.json"] || !names["README.txt"] {
		t.Fatalf("zip entries %v", names)
	}
}

func shapesPromptHome(t *testing.T) string {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("MODELPLAN_CACHE", filepath.Join(home, "cache"))
	t.Setenv("CODEX_HOME", "")
	v2 := filepath.Join(home, ".zcode", "v2")
	if err := os.MkdirAll(v2, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(v2, "credentials.json"), []byte(`{"zcodejwttoken":"enc:v1:CANARY"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	return home
}

func shapesManifest(t *testing.T, out string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(out, "manifest.json"))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// Owner 11-30: the banner is printed, and a source the app reads only after consent is read only
// after an explicit y; no answer, n or anything else skips it unread and the manifest says so.
func TestDoctorShapesPromptsDefaultNo(t *testing.T) {
	for _, answer := range []string{"", "\n", "n\n", "maybe\n"} {
		shapesPromptHome(t)
		out := filepath.Join(t.TempDir(), "out")
		var o, e bytes.Buffer
		if rc := doctorShapes(strings.NewReader(answer), &o, &e, "zcode", out, false); rc != 0 {
			t.Fatal(rc, e.String())
		}
		if !strings.Contains(o.String(), "debugging tool / 调试工具") || !strings.Contains(o.String(), "绝不收集") {
			t.Fatalf("no banner: %s", o.String())
		}
		if !strings.Contains(o.String(), "[zcode] credential-store") || !strings.Contains(o.String(), "[y/N]") {
			t.Fatalf("no prompt: %s", o.String())
		}
		if _, err := os.Stat(filepath.Join(out, "zcode", "credential-store-1.shape.json")); err == nil {
			t.Fatalf("answer %q read the store", answer)
		}
		if m := shapesManifest(t, out); !strings.Contains(m, `"skipped": "skipped by user"`) || !strings.Contains(m, `"nothingCaptured"`) {
			t.Fatalf("manifest: %s", m)
		}
	}
}

func TestDoctorShapesPromptYesAndFlag(t *testing.T) {
	for _, c := range []struct {
		in  string
		yes bool
	}{{"y\n", false}, {"YES\n", false}, {"", true}} {
		shapesPromptHome(t)
		out := filepath.Join(t.TempDir(), "out")
		var o, e bytes.Buffer
		if rc := doctorShapes(strings.NewReader(c.in), &o, &e, "zcode", out, c.yes); rc != 0 {
			t.Fatal(rc, e.String())
		}
		if c.yes && strings.Contains(o.String(), "[y/N]") {
			t.Fatal("--yes still prompted")
		}
		b, err := os.ReadFile(filepath.Join(out, "zcode", "credential-store-1.shape.json"))
		if err != nil {
			t.Fatalf("%+v: store not read: %s", c, shapesManifest(t, out))
		}
		if strings.Contains(string(b), "CANARY") || !strings.Contains(string(b), "enc:v1:<sealed>") {
			t.Fatalf("store sample %s", b)
		}
	}
}
