// SPDX-License-Identifier: MIT
package main

import (
	"archive/zip"
	"bufio"
	"context"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/publication"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/shapecapture"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/store"
)

// shapesReadme is written into the output folder so whoever receives the zip knows what it is.
const shapesReadme = `ModelPlan shape samples (modelplan doctor shapes)

These files show the structure of the local files and responses ModelPlan's readers use:
key names, value types, model ids, relative times and vendor endpoint hosts.
They never contain prompts, message text, file paths, project names, account names,
emails, tokens, keys or other credential values. manifest.json lists every kept field.
`

// shapesBanner is printed when the tool starts (zh + en).
const shapesBanner = `modelplan doctor shapes: debugging tool / 调试工具
  Collects structure only: key names, value types, model ids, relative times, vendor hosts.
  只收集结构：字段名、值的类型、模型 ID、相对时间、官方服务器域名。
  Never collects prompts, message text, paths, project or account names, emails, tokens, keys or credential values.
  绝不收集：提示词和对话内容、文件路径、项目名、账号名、邮箱、token、密钥或任何凭据的值。
  Files the app reads only after your consent are read only if you answer y (default No).
  只有应用本身需要你同意后才读取的文件，会逐个询问，回答 y 才读取（默认不读）。
`

// shapesAsk prompts on stdout and reads one answer line; anything but y/yes (including no input) is No.
func shapesAsk(in *bufio.Reader, out io.Writer) func(string, shapecapture.Source) bool {
	return func(tool string, s shapecapture.Source) bool {
		fmt.Fprintf(out, "[%s] %s: %s\n  Read it? / 读取？ [y/N] ", tool, s.Label, s.Confirm)
		line, _ := in.ReadString('\n')
		a := strings.ToLower(strings.TrimSpace(line))
		if a == "y" || a == "yes" {
			return true
		}
		if line == "" || !strings.HasSuffix(line, "\n") {
			fmt.Fprintln(out)
		}
		return false
	}
}

// shapesHistoryTool: the consent tool whose Local scope covers a capture tool's default-read logs.
var shapesHistoryTool = map[string]string{"codex": "codex", "claude": "claude", "gemini": "gemini", "grok": "grok", "kimi": "kimi", "zcode": "zai"}

// shapesHistoryRefused: the app would not read this tool's local history now (a recorded
// refusal, an opt-in scope not granted, or readers off), so its logs are sampled only after an
// explicit yes (macrevb-1408-1).
func shapesHistoryRefused(tool string) bool {
	ct, ok := shapesHistoryTool[tool]
	if !ok {
		return false
	}
	if speed.Off() {
		return true // MODELPLAN_HISTORY=off: the app's history path never ingests, so sampling needs a yes
	}
	a := consent.Capture()
	return a.Mode() == consent.Off || !a.Allows(ct, consent.Local)
}

// shapesLive runs the Antigravity reader once for exactly the approved responses, and only when
// that reader is admitted (quota.AntigravityRawResponses).
var shapesLive = func(cache string) func([]string) map[string][]byte {
	return func(methods []string) map[string][]byte {
		if cache == "" || len(methods) == 0 {
			return nil
		}
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		got, _ := quota.AntigravityRawResponses(ctx, quota.ProductionPaths(cache, version), time.Now().UTC(), methods)
		return got
	}
}

// publishedModelIDs: the verified publication's model ids and harness aliases, lowercased (cache
// only; nothing is fetched). A model id in a sample is kept only on an exact match with these or
// the fixed public list.
func publishedModelIDs(st *store.Store) map[string]bool {
	d, _, err := publication.Load(st)
	if err != nil || d == nil {
		return nil
	}
	out := map[string]bool{}
	for _, m := range d.Models {
		if m.ID != "" {
			out[strings.ToLower(m.ID)] = true
		}
		for _, ids := range m.HarnessIDs {
			for _, id := range ids {
				out[strings.ToLower(id)] = true
			}
		}
	}
	return out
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
func doctorShapes(stdin io.Reader, stdout, stderr io.Writer, tool, out string, yes bool) int {
	if tool == "" {
		tool = "all"
	}
	if tool != "all" && !slices.Contains(shapecapture.ToolNames(), tool) {
		fmt.Fprintln(stderr, "doctor shapes: unknown tool; one of "+fmt.Sprint(shapecapture.ToolNames())+" or all")
		return exitUsage
	}
	fmt.Fprint(stdout, shapesBanner)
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
	fmt.Fprintln(stdout, "  Output / 输出: "+out+" (+ .zip)")
	env := shapecapture.Env{Home: home}
	if st, err := store.Locate(); err == nil {
		env.CacheDir = st.Dir
		env.ModelIDs = publishedModelIDs(st)
	}
	env.Live = shapesLive(env.CacheDir)
	env.HistoryRefused = shapesHistoryRefused
	if yes {
		env.Confirm = func(string, shapecapture.Source) bool { return true }
	} else if stdin != nil {
		env.Confirm = shapesAsk(bufio.NewReader(stdin), stdout)
	}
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
		skippedN := 0
		for _, f := range m.Files {
			if f.Skipped != "" {
				skippedN++
			}
		}
		fmt.Fprintf(stdout, "%s  samples=%d  files=%d  skipped=%d\n", t.Name, written, len(m.Files), skippedN)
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

// shapesZipRoot is the one folder name inside every zip: the local output folder's own name (which
// may name a project or an account) never reaches an archive entry (#914 review macrev2-914-2).
const shapesZipRoot = "modelplan-shapes"

// zipFolder writes dir's regular files into a new zip at dst, under shapesZipRoot.
func zipFolder(dir, dst string) error {
	f, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	zw := zip.NewWriter(f)
	werr := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || !d.Type().IsRegular() {
			return err
		}
		rel, err := filepath.Rel(dir, path)
		if err != nil {
			return err
		}
		w, err := zw.Create(shapesZipRoot + "/" + filepath.ToSlash(rel))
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
