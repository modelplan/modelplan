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
	if doctorShapes(&o, &e, "nope", t.TempDir()) != exitUsage {
		t.Fatal("unknown tool accepted")
	}
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, "x"), []byte("x"), 0o600)
	if doctorShapes(&o, &e, "codex", dir) != exitUsage || !strings.Contains(e.String(), "empty") {
		t.Fatal("non-empty output accepted")
	}
}

func TestDoctorShapesWritesManifestOnly(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("MODELPLAN_CACHE", filepath.Join(home, "cache"))
	out := filepath.Join(t.TempDir(), "out")
	var o, e bytes.Buffer
	if rc := doctorShapes(&o, &e, "all", out); rc != 0 {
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
	if rc := doctorShapes(&o, &e, "", ""); rc != 0 {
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
