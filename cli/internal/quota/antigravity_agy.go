// SPDX-License-Identifier: MIT

// Antigravity standalone CLI fallback (owner decision D563, 2026-12-04; coordinator ruling 12-04:
// only on a refresh the user asked for, never from the background poll).
//
// Ported from (MIT, Copyright (c) Javis603):
//   - TokenMonitor@9c63e554 src/shared/providers/antigravity/cliQuota.js:readAntigravityCliQuota
//     (version gate, `agy usage --json` on 1.5.22+, AGY_CLI_DISABLE_AUTO_UPDATE, 3 s / 20 s, kill)
//     and :parseCliUsage (status SUCCESS, num_turns 0, no conversation id) -> fetchAntigravityAgy,
//     parseAntigravityAgy.
//   - TokenMonitor@9c63e554 cliQuota.js:findAgy -> antigravityAgyLookup.
// Matched (behaviour, own code):
//   - Pulse@7e248229 Sources/Pulse/Providers/AntigravityCLIUsage.swift:weigh (Apache-2.0): asked only
//     when no language server produced figures; a CLI failure keeps the language server's reason.
//   - CodexBar@a26ca57b AntigravityProviderDescriptor.swift:runPrintUsage (MIT): `open`/`xdg-open`
//     stubs that exit 1 in a private 0700 directory first on PATH, BROWSER pointed at the stub; no run
//     when the stubs cannot be written; version cached per executable identity (AgyVersionCache).
//
// Deviations: no legacy `-p /usage` route for agy < 1.5.22 (D563); no Gemini.app bundled copy
// (ModelPlan never runs a program inside another app, toolcli.ErrInsideAppBundle); no offline
// check (coordinator ruling C, the browser stubs cover the visible effect).

package quota

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/modelplan/modelplan/cli/internal/toolcli"
)

// antigravityAgyMinVersion: `agy usage` was added in 1.5.22 (vendor release notes 2026-12-02).
var antigravityAgyMinVersion = [3]int{1, 5, 22}

// antigravityAgyArgs is the whole usage command line. The log-file flag is pending a V1 check of
// which form `agy usage` accepts (coordinator ruling A); tests pin this exact argv.
var antigravityAgyArgs = []string{"usage", "--json"}

var (
	antigravityAgyVersionTimeout = 3 * time.Second
	antigravityAgyUsageTimeout   = 20 * time.Second
)

const antigravityAgyMaxOutput = 256 << 10

// antigravityAgyLookup finds the standalone `agy`: PATH, then the usual install folders and
// ~/.gemini/bin. Never `antigravity` (the editor's own command), never a copy inside an app bundle.
var antigravityAgyLookup = func() string {
	if runtime.GOOS == "windows" {
		return ""
	}
	home, _ := os.UserHomeDir()
	extra := []string{"/opt/homebrew/bin/agy", "/usr/local/bin/agy"}
	if home != "" {
		extra = append([]string{filepath.Join(home, ".local", "bin", "agy")}, append(extra, filepath.Join(home, ".gemini", "bin", "agy"))...)
	}
	p, _ := toolcli.Lookup(home, "agy", extra...)
	return p
}

// antigravityAgyIdentity identifies one executable file, so a version or a block follows the file.
type antigravityAgyIdentity struct {
	path  string
	size  int64
	mtime int64
	inode uint64
}

func antigravityAgyIdentityOf(path string) (antigravityAgyIdentity, bool) {
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		return antigravityAgyIdentity{}, false
	}
	st, err := os.Stat(resolved)
	if err != nil || !st.Mode().IsRegular() {
		return antigravityAgyIdentity{}, false
	}
	return antigravityAgyIdentity{path: resolved, size: st.Size(), mtime: st.ModTime().UnixNano(), inode: fileInode(st)}, true
}

var (
	antigravityAgyMu       sync.Mutex
	antigravityAgyVersions = map[antigravityAgyIdentity][3]int{}
	// antigravityAgyBlocked: a binary whose report showed a turn or a conversation is never asked again
	// until the file changes.
	antigravityAgyBlocked = map[antigravityAgyIdentity]bool{}
)

var antigravityAgyVersionRE = regexp.MustCompile(`^(\d+)\.(\d+)\.(\d+)$`)

func parseAntigravityAgyVersion(out []byte) ([3]int, bool) {
	m := antigravityAgyVersionRE.FindStringSubmatch(strings.TrimSpace(string(out)))
	if m == nil {
		return [3]int{}, false
	}
	var v [3]int
	for i := range v {
		n, err := strconv.Atoi(m[i+1])
		if err != nil {
			return [3]int{}, false
		}
		v[i] = n
	}
	return v, true
}

func antigravityAgyNewEnough(v [3]int) bool {
	for i := range v {
		if v[i] != antigravityAgyMinVersion[i] {
			return v[i] > antigravityAgyMinVersion[i]
		}
	}
	return true
}

// antigravityAgyEnv is the inherited environment with the guards set: no self-update, and a PATH and
// BROWSER whose openers open nothing.
func antigravityAgyEnv(stubDir string) []string {
	env := make([]string, 0, len(os.Environ())+3)
	path := "/usr/bin:/bin"
	for _, kv := range os.Environ() {
		k, v, _ := strings.Cut(kv, "=")
		switch k {
		case "PATH":
			if v != "" {
				path = v
			}
			continue
		case "BROWSER", "AGY_CLI_DISABLE_AUTO_UPDATE":
			continue
		}
		env = append(env, kv)
	}
	return append(env,
		"PATH="+stubDir+string(os.PathListSeparator)+path,
		"BROWSER="+filepath.Join(stubDir, "open"),
		"AGY_CLI_DISABLE_AUTO_UPDATE=true", // agy ignores "1" (CodexBar docs/antigravity.md)
	)
}

// antigravityAgyStubs makes the private run folder: cwd for agy (it looks for project files around
// it) and home of the do-nothing openers.
func antigravityAgyStubs() (string, error) {
	dir, err := os.MkdirTemp("", "modelplan-agy-")
	if err != nil {
		return "", err
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		os.RemoveAll(dir)
		return "", err
	}
	for _, name := range []string{"open", "xdg-open"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("#!/bin/sh\nexit 1\n"), 0o700); err != nil {
			os.RemoveAll(dir)
			return "", err
		}
	}
	return dir, nil
}

var errAntigravityAgyOutput = errors.New("agy output too large")

func runAntigravityAgy(ctx context.Context, bin, dir string, env []string, timeout time.Duration, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd, err := toolcli.Command(ctx, bin, args...)
	if err != nil {
		return nil, err
	}
	cmd.Dir, cmd.Env = dir, env
	cmd.Stdin = nil // /dev/null
	cmd.Stderr = io.Discard
	var b bytes.Buffer
	cmd.Stdout = &limited{w: &b, n: antigravityAgyMaxOutput + 1}
	err = toolcli.Run(cmd)
	if ctx.Err() != nil {
		return nil, ctx.Err() // a deadline is a timeout, whatever the killed child exited with
	}
	if err != nil {
		return nil, err
	}
	if b.Len() > antigravityAgyMaxOutput {
		return nil, errAntigravityAgyOutput
	}
	return b.Bytes(), nil
}

// fetchAntigravityAgy asks the standalone CLI for the signed-in account's quota. Errors carry fixed
// codes only: no stderr, no vendor text.
func fetchAntigravityAgy(ctx context.Context, now time.Time) codexbarEntry {
	fail := func(code string) codexbarEntry {
		return codexbarEntry{Status: "error", ErrorCode: code, ObservedAt: now.UTC(), Error: antigravityNext("not_detected")}
	}
	bin := antigravityAgyLookup()
	if bin == "" {
		return fail("runtime_missing")
	}
	id, ok := antigravityAgyIdentityOf(bin)
	if !ok {
		return fail("runtime_missing")
	}
	antigravityAgyMu.Lock()
	blocked := antigravityAgyBlocked[id]
	version, known := antigravityAgyVersions[id]
	antigravityAgyMu.Unlock()
	if blocked {
		return fail("other")
	}
	dir, err := antigravityAgyStubs()
	if err != nil {
		return fail("other") // without the browser guard agy is not run
	}
	defer os.RemoveAll(dir)
	env := antigravityAgyEnv(dir)
	if !known {
		out, err := runAntigravityAgy(ctx, bin, dir, env, antigravityAgyVersionTimeout, "--version")
		if err != nil {
			return fail("runtime_missing")
		}
		if version, known = parseAntigravityAgyVersion(out); !known {
			return fail("runtime_missing")
		}
		antigravityAgyMu.Lock()
		antigravityAgyVersions[id] = version
		antigravityAgyMu.Unlock()
	}
	if !antigravityAgyNewEnough(version) {
		return fail("runtime_missing") // too old: never asked (older print modes could send /usage to the model)
	}
	out, err := runAntigravityAgy(ctx, bin, dir, env, antigravityAgyUsageTimeout, antigravityAgyArgs...)
	if err != nil {
		code := "rpc_error"
		if errors.Is(err, context.DeadlineExceeded) {
			code = "timeout"
		} else if errors.Is(err, errAntigravityAgyOutput) {
			code = "schema_changed"
		}
		return fail(code)
	}
	e, turn := parseAntigravityAgy(out, now)
	if turn {
		antigravityAgyMu.Lock()
		antigravityAgyBlocked[id] = true
		antigravityAgyMu.Unlock()
	}
	return e
}

// parseAntigravityAgy reads the `agy usage --json` envelope. turn reports a reply that shows a model
// turn or a conversation: it is never used, and that binary is not asked again.
func parseAntigravityAgy(b []byte, now time.Time) (e codexbarEntry, turn bool) {
	e = codexbarEntry{Status: "error", ErrorCode: "parse_error", ObservedAt: now.UTC(), Error: antigravityNext("not_detected")}
	var r struct {
		Status         string           `json:"status"`
		NumTurns       *json.Number     `json:"num_turns"`
		ConversationID *json.RawMessage `json:"conversation_id"`
		Command        *struct {
			Name string `json:"name"`
			Data *struct {
				Groups []struct {
					Name    string `json:"name"`
					Buckets []struct {
						ID       string          `json:"id"`
						Window   string          `json:"window"`
						Fraction *float64        `json:"remaining_fraction"`
						Reset    json.RawMessage `json:"reset_time"`
						Disabled bool            `json:"disabled"`
					} `json:"buckets"`
				} `json:"groups"`
			} `json:"data"`
		} `json:"command"`
	}
	d := json.NewDecoder(bytes.NewReader(b))
	d.UseNumber()
	if d.Decode(&r) != nil {
		return e, false
	}
	if r.NumTurns == nil || r.NumTurns.String() != "0" {
		return e, r.NumTurns != nil
	}
	if r.ConversationID != nil {
		if s := strings.TrimSpace(string(*r.ConversationID)); s != "null" && s != `""` {
			return e, true
		}
	}
	if r.Status != "SUCCESS" || r.Command == nil || r.Command.Data == nil ||
		(r.Command.Name != "" && r.Command.Name != "usage" && r.Command.Name != "quota") {
		e.ErrorCode = "rpc_error"
		return e, false
	}
	// Same shape as the language server's RetrieveUserQuotaSummary, so one parser serves both.
	type bucket struct {
		BucketID  string          `json:"bucketId"`
		Window    string          `json:"window"`
		Fraction  *float64        `json:"remainingFraction"`
		ResetTime json.RawMessage `json:"resetTime,omitempty"`
		Disabled  bool            `json:"disabled"`
	}
	type group struct {
		DisplayName string   `json:"displayName"`
		Buckets     []bucket `json:"buckets"`
	}
	var summary struct {
		Groups []group `json:"groups"`
	}
	for _, g := range r.Command.Data.Groups {
		out := group{DisplayName: g.Name}
		for _, bk := range g.Buckets {
			out.Buckets = append(out.Buckets, bucket{BucketID: bk.ID, Window: bk.Window, Fraction: bk.Fraction, ResetTime: bk.Reset, Disabled: bk.Disabled})
		}
		summary.Groups = append(summary.Groups, out)
	}
	sb, _ := json.Marshal(summary)
	got := parseAntigravitySummary(sb, now)
	if got.Status != "ok" {
		return e, false
	}
	got.Source = "cli" // no plan and no account identity on this route
	return got, false
}
