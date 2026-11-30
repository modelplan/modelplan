// SPDX-License-Identifier: MIT
package main

import (
	"archive/zip"
	"context"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/shapecapture"
	"github.com/modelplan/modelplan/cli/internal/store"
)

// shapesReadme is written into the output folder so whoever receives the zip knows what it is.
const shapesReadme = `ModelPlan shape samples (modelplan doctor shapes)

These files show the structure of the local files and responses ModelPlan's readers use:
key names, value types, model ids, relative times and vendor endpoint hosts.
They never contain prompts, message text, file paths, project names, account names,
emails, tokens, keys or other credential values. manifest.json lists every kept field.
`

// shapesLive is the Antigravity reader's in-memory responses, fetched at most once per run and
// only when that reader is admitted (quota.AntigravityRawResponses).
var shapesLive = func(cache string) func(string) ([]byte, bool) {
	var once sync.Once
	var got map[string][]byte
	return func(name string) ([]byte, bool) {
		once.Do(func() {
			if cache == "" {
				return
			}
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			got, _ = quota.AntigravityRawResponses(ctx, quota.ProductionPaths(cache, version), time.Now().UTC())
		})
		b, ok := got[name]
		return b, ok
	}
}

// defaultShapesOut: a new folder on the Desktop (or in the home folder without one).
func defaultShapesOut(home string, now time.Time) string {
	base := filepath.Join(home, "Desktop")
	if fi, err := os.Stat(base); err != nil || !fi.IsDir() {
		base = home
	}
	return filepath.Join(base, "modelplan-shapes-"+now.Local().Format("20060102-1504"))
}

// doctorShapes writes structure-only samples (keys, value types, model ids, relative times) of
// what the readers consume into one folder, and the same folder as a zip beside it. Files are
// read locally; the only connection is the admitted Antigravity reader's own loopback call.
func doctorShapes(stdout, stderr io.Writer, tool, out string) int {
	if tool == "" {
		tool = "all"
	}
	if tool != "all" && !slices.Contains(shapecapture.ToolNames(), tool) {
		fmt.Fprintln(stderr, "doctor shapes: unknown tool; one of "+fmt.Sprint(shapecapture.ToolNames())+" or all")
		return exitUsage
	}
	home, err := os.UserHomeDir()
	if err != nil {
		fmt.Fprintln(stderr, "doctor shapes: home_unavailable")
		return exitErr
	}
	now := time.Now().UTC()
	if out == "" {
		out = defaultShapesOut(home, now)
	}
	if ents, err := os.ReadDir(out); err == nil && len(ents) > 0 {
		fmt.Fprintln(stderr, "doctor shapes: output directory must be empty")
		return exitUsage
	}
	env := shapecapture.Env{Home: home}
	if st, err := store.Locate(); err == nil {
		env.CacheDir = st.Dir
	}
	env.Live = shapesLive(env.CacheDir)
	var ms []shapecapture.Manifest
	for _, t := range shapecapture.Tools() {
		if tool != "all" && t.Name != tool {
			continue
		}
		m, err := shapecapture.Capture(t, env, out, now)
		if err != nil {
			fmt.Fprintln(stderr, "doctor shapes: write_failed")
			return exitErr
		}
		ms = append(ms, m)
		written := 0
		for _, f := range m.Files {
			if f.Output != "" {
				written++
			}
		}
		fmt.Fprintf(stdout, "%s  samples=%d  files=%d\n", t.Name, written, len(m.Files))
	}
	if err := shapecapture.WriteManifest(out, ms); err != nil {
		fmt.Fprintln(stderr, "doctor shapes: write_failed")
		return exitErr
	}
	if err := os.WriteFile(filepath.Join(out, "README.txt"), []byte(shapesReadme), 0o600); err != nil {
		fmt.Fprintln(stderr, "doctor shapes: write_failed")
		return exitErr
	}
	zipPath := filepath.Clean(out) + ".zip"
	if err := zipFolder(out, zipPath); err != nil {
		fmt.Fprintln(stderr, "doctor shapes: zip_failed")
		return exitErr
	}
	fmt.Fprintln(stdout, "Folder: "+out)
	fmt.Fprintln(stdout, "Zip:    "+zipPath)
	fmt.Fprintln(stdout, "Structure only (no prompts, paths, accounts or credentials). Review manifest.json before sharing.")
	return 0
}

// zipFolder writes dir's regular files into a new zip at dst, under the folder's own name.
func zipFolder(dir, dst string) error {
	f, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	zw := zip.NewWriter(f)
	top := filepath.Base(filepath.Clean(dir))
	werr := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || !d.Type().IsRegular() {
			return err
		}
		rel, err := filepath.Rel(dir, path)
		if err != nil {
			return err
		}
		w, err := zw.Create(filepath.ToSlash(filepath.Join(top, rel)))
		if err != nil {
			return err
		}
		src, err := os.Open(path)
		if err != nil {
			return err
		}
		defer src.Close()
		_, err = io.Copy(w, src)
		return err
	})
	cerr := zw.Close()
	ferr := f.Close()
	for _, e := range []error{werr, cerr, ferr} {
		if e != nil {
			os.Remove(dst)
			return e
		}
	}
	return nil
}
