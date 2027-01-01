// SPDX-License-Identifier: MIT

// Antigravity standalone CLI route (owner decisions D563 2026-12-04 and D628 2026-12-08): when no language server
// produced figures, the official agy is asked, like Pulse and Token Monitor do, on any refresh.
//
// Ported from (MIT, Copyright (c) Javis603):
//   - TokenMonitor@9c63e554 src/shared/providers/antigravity/cliQuota.js:readAntigravityCliQuota
//     (version gate 1.1.11, `agy usage --json` on 1.5.22+, `-p /usage --output-format json --log-file <null>` before,
//     AGY_CLI_DISABLE_AUTO_UPDATE, 3 s version, kill; Pulse's 30 s usage deadline)
//     and :parseCliUsage (status SUCCESS, num_turns 0, no conversation id) -> fetchAntigravityAgy,
//     parseAntigravityAgy.
//   - TokenMonitor@9c63e554 cliQuota.js:findAgy -> antigravityAgyLookup.
// Matched (behaviour, own code):
//   - Pulse@7e248229 Sources/Pulse/Providers/AntigravityCLIUsage.swift:weigh (Apache-2.0): asked only
//     when no language server produced figures; a CLI failure keeps the language server's reason
//     unless agy reports a sign-out (#4453).
//   - CodexBar@a26ca57b AntigravityProviderDescriptor.swift:runPrintUsage (MIT): `open`/`xdg-open`
//     stubs that exit 1 in a private 0700 directory first on PATH, BROWSER pointed at the stub; no run
//     when the stubs cannot be written; version cached per executable identity (AgyVersionCache).
//
//   - Pulse@e66568f AntigravityCLIUsage.swift: no launch without a network (#134), version minimum 1.1.11,
//     ~/.gemini/bin/agy after the usual folders (locateCLI).
//
// Gemini.app: its bundled agy (Contents/Helpers/agy) is found after ~/.gemini/bin/agy and run from the bundle
// (owner decision D634, 2026-12-08; toolcli.GeminiAppAgyPaths, CodexBar PathEnvironment.swift, Pulse locateCLI).

package quota

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/modelplan/modelplan/cli/internal/blackbox"
	"github.com/modelplan/modelplan/cli/internal/toolcli"
)

// antigravityAgyMinVersion: before 1.1.11 a slash command in print mode is sent to the model (Pulse, Token Monitor).
// antigravityAgyUsageCommandVersion: `agy usage` was added in 1.5.22 (vendor release notes 2026-12-02).
var (
	antigravityAgyMinVersion          = [3]int{1, 1, 11}
	antigravityAgyUsageCommandVersion = [3]int{1, 5, 22}
)

// The two usage command lines (Token Monitor cliQuota.js usageArgs); tests pin them exactly.
var (
	antigravityAgyArgs       = []string{"usage", "--json"}
	antigravityAgyLegacyArgs = []string{"-p", "/usage", "--output-format", "json", "--log-file", os.DevNull}
)

var (
	antigravityAgyVersionTimeout = 3 * time.Second
	antigravityAgyUsageTimeout   = 30 * time.Second // Pulse: the run is about 8.5 s, most of it agy's own network check
)

// antigravityOffline reports a machine with no usable network interface. agy takes a token renewal that cannot
// reach Google for a missing login and starts signing in again (Pulse #134), so it is not started then. An
// interface list that cannot be read counts as online.
var antigravityOffline = func() bool {
	ifaces, err := net.Interfaces()
	list := make([]antigravityIface, 0, len(ifaces))
	for _, ifc := range ifaces {
		addrs, _ := ifc.Addrs()
		list = append(list, antigravityIface{flags: ifc.Flags, addrs: addrs})
	}
	return antigravityOfflineFrom(list, err)
}

// antigravityIface is the part of one network interface the offline decision reads.
type antigravityIface struct {
	flags net.Flags
	addrs []net.Addr
}

// antigravityOfflineFrom is the offline decision: offline unless an up, non-loopback interface holds an address
// that is neither loopback nor link-local. A failed interface list counts as online.
func antigravityOfflineFrom(ifaces []antigravityIface, err error) bool {
	if err != nil {
		return false
	}
	for _, ifc := range ifaces {
		if ifc.flags&net.FlagUp == 0 || ifc.flags&net.FlagLoopback != 0 {
			continue
		}
		for _, a := range ifc.addrs {
			if ipn, ok := a.(*net.IPNet); ok && !ipn.IP.IsLoopback() && !ipn.IP.IsLinkLocalUnicast() {
				return false
			}
		}
	}
	return true
}

const antigravityAgyMaxOutput = 256 << 10

// antigravityAgyLookup finds the standalone `agy`: PATH, then the usual install folders, ~/.gemini/bin, and last
// the copy inside Gemini.app (D634). Never `antigravity` (the editor's own command), and no other app bundle copy.
var antigravityAgyLookup = antigravityAgyDefaultLookup

func antigravityAgyDefaultLookup() string {
	if runtime.GOOS == "windows" {
		return ""
	}
	home, _ := os.UserHomeDir()
	extra := []string{"/opt/homebrew/bin/agy", "/usr/local/bin/agy"}
	if home != "" {
		extra = append([]string{filepath.Join(home, ".local", "bin", "agy")}, append(extra, filepath.Join(home, ".gemini", "bin", "agy"))...)
		// Last: the copy inside Gemini.app (D634), which is older than the one the app's updater installs above.
		extra = append(extra, toolcli.GeminiAppAgyPaths(home)...)
	}
	p, _ := toolcli.Lookup(home, "agy", extra...)
	return p
}

func (antigravityAdapter) programKind() string {
	home, _ := os.UserHomeDir()
	return installedKind(antigravityAgyLookup(), "agy", filepath.Join(home, ".gemini", "bin", "agy"))
}

// antigravityAgyIdentity identifies one executable file (resolved path, size, mtime), so a version or a block
// follows the file.
type antigravityAgyIdentity struct {
	path  string
	size  int64
	mtime int64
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
	return antigravityAgyIdentity{path: resolved, size: st.Size(), mtime: st.ModTime().UnixNano()}, true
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

func antigravityAgyAtLeast(v, min [3]int) bool {
	for i := range v {
		if v[i] != min[i] {
			return v[i] > min[i]
		}
	}
	return true
}

// antigravityAgyEnv is the inherited environment with the guards set: no self-update, and a PATH and
// BROWSER whose openers open nothing.
func antigravityAgyEnv(stubDir string) []string {
	env := make([]string, 0, len(os.Environ())+3)
	path := "/usr/bin:/bin"
	for _, kv := range toolcli.Environment(os.Environ()) {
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

var (
	errAntigravityAgyOutput    = errors.New("agy output too large")
	errAntigravityAgyRevoked   = errors.New("agy consent no longer admitted")
	errAntigravityAgySignedOut = errors.New("agy signed out")
)

// Match CodexBar@7c8d56de6 AntigravityCLIPrintFailure.swift:nonZeroExitError,
// including AntigravityCLIAuthenticationPrompt.contains and CLIUsageCommand.requiresSignIn.
var agyAuthPrompt = regexp.MustCompile(`(?i)select\s+login\s+method|you\s+are\s+not\s+logged\s+into\s+antigravity|keyring\s*auth\s*:\s*timed\s+out\b`)

func agySignedOut(output []byte) bool {
	ascii := bytes.Map(func(r rune) rune {
		if r >= 128 {
			return ' '
		}
		return r
	}, output)
	if agyAuthPrompt.Match(ascii) {
		return true
	}
	// This notice can precede automatic recovery. A separate blocking marker still counts.
	text := strings.ReplaceAll(strings.ToLower(string(output)), "you are currently not signed in", "")
	for _, marker := range []string{
		"not logged in", "not signed in", "unauthenticated", "authentication required",
		"login required", "please log in", "please sign in", "no credential is configured",
		"invalid_grant", "token has been expired or revoked",
	} {
		if strings.Contains(text, marker) {
			return true
		}
	}
	return false
}

// runAntigravityAgy starts one agy process. Consent admission is re-checked immediately before every launch: a
// Deny, revoke or privacy downgrade committed by another process after the refresh was admitted (the reader lock
// does not hold the consent lock) launches nothing.
func runAntigravityAgy(ctx context.Context, bin, dir string, env []string, timeout time.Duration, usage bool, args ...string) ([]byte, error) {
	if _, blocked := antigravityAdmission(ctx); blocked != "" {
		return nil, errAntigravityAgyRevoked
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd, err := toolcli.Command(ctx, bin, args...)
	if err != nil {
		return nil, err
	}
	cmd.Dir, cmd.Env = dir, env
	cmd.Stdin = nil // /dev/null
	var b, stderr bytes.Buffer
	cmd.Stderr = &limited{w: &stderr, n: antigravityAgyMaxOutput}
	cmd.Stdout = &limited{w: &b, n: antigravityAgyMaxOutput + 1}
	err = toolcli.Run(cmd)
	// Starting a usage subprocess spends the quota attempt even if it exits
	// without a reply. The local version probe only checks compatibility.
	if usage && cmd.Process != nil {
		markReadingDispatched(ctx)
	}
	if ctx.Err() != nil {
		return nil, ctx.Err() // a deadline is a timeout, whatever the killed child exited with
	}
	if err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) && (agySignedOut(stderr.Bytes()) || agySignedOut(b.Bytes())) {
			return nil, errAntigravityAgySignedOut
		}
		return nil, err
	}
	if b.Len() > antigravityAgyMaxOutput {
		return nil, errAntigravityAgyOutput
	}
	return b.Bytes(), nil
}

// fetchAntigravityAgy asks the standalone CLI for the signed-in account's quota. Errors carry fixed
// codes only: no stderr, no vendor text.
func fetchAntigravityAgy(ctx context.Context, now time.Time) nativeCacheEntry {
	fail := func(code string) nativeCacheEntry {
		state := "not_detected"
		if code == "not_signed_in" {
			state = code
		}
		return nativeCacheEntry{Status: "error", ErrorCode: code, ObservedAt: now.UTC(), Error: antigravityNext(state)}
	}
	revoked := nativeCacheEntry{Status: "error", ObservedAt: now.UTC(), Error: antigravityNext("consent_required")}
	if _, blocked := antigravityAdmission(ctx); blocked != "" {
		return revoked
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
	if antigravityOffline() {
		return fail("network") // keeps the language server's reason and the last reading
	}
	dir, err := antigravityAgyStubs()
	if err != nil {
		return fail("other") // without the browser guard agy is not run
	}
	defer os.RemoveAll(dir)
	env := antigravityAgyEnv(dir)
	if !known {
		out, err := runAntigravityAgy(ctx, bin, dir, env, antigravityAgyVersionTimeout, false, "--version")
		if errors.Is(err, errAntigravityAgyRevoked) {
			return revoked
		}
		if errors.Is(err, errAntigravityAgySignedOut) {
			return fail("not_signed_in")
		}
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
	if !antigravityAgyAtLeast(version, antigravityAgyMinVersion) {
		return fail("runtime_missing") // too old: never asked (older print modes could send /usage to the model)
	}
	args := antigravityAgyLegacyArgs
	if antigravityAgyAtLeast(version, antigravityAgyUsageCommandVersion) {
		args = antigravityAgyArgs
	}
	out, err := runAntigravityAgy(ctx, bin, dir, env, antigravityAgyUsageTimeout, true, args...)
	if errors.Is(err, errAntigravityAgyRevoked) {
		return revoked
	}
	if err != nil {
		code := "rpc_error"
		if errors.Is(err, errAntigravityAgySignedOut) {
			code = "not_signed_in"
		} else if errors.Is(err, context.DeadlineExceeded) {
			code = "timeout"
		} else if errors.Is(err, errAntigravityAgyOutput) {
			code = "schema_changed"
		}
		return fail(code)
	}
	blackbox.From(ctx).Route("cli")
	blackboxAnswer(ctx, "antigravity.quota", 0, "application/json", out)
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
func parseAntigravityAgy(b []byte, now time.Time) (e nativeCacheEntry, turn bool) {
	e = nativeCacheEntry{Status: "error", ErrorCode: "parse_error", ObservedAt: now.UTC(), Error: antigravityNext("not_detected")}
	var r struct {
		Status         string           `json:"status"`
		NumTurns       *json.Number     `json:"num_turns"`
		ConversationID *json.RawMessage `json:"conversation_id"`
		Command        *struct {
			Name string `json:"name"`
			Data *struct {
				Groups []struct {
					Name    string          `json:"name"`
					About   json.RawMessage `json:"description"`
					Buckets []struct {
						ID       string          `json:"id"`
						Note     json.RawMessage `json:"description"`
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
		Note      string          `json:"description,omitempty"`
	}
	type group struct {
		DisplayName string          `json:"displayName"`
		Description json.RawMessage `json:"description,omitempty"`
		Buckets     []bucket        `json:"buckets"`
	}
	var summary struct {
		Groups []group `json:"groups"`
	}
	for _, g := range r.Command.Data.Groups {
		out := group{DisplayName: g.Name, Description: g.About}
		for _, bk := range g.Buckets {
			var note string
			if json.Unmarshal(bk.Note, &note) != nil {
				note = "" // a note that is not text is ignored (Token Monitor probe.js:quotaSummaryWindows)
			}
			reset := bk.Reset
			if string(reset) == `""` {
				reset = nil // an empty reset is no reset, like an omitted one (Token Monitor cliQuota.js:parseCliUsage)
			}
			out.Buckets = append(out.Buckets, bucket{BucketID: bk.ID, Window: bk.Window, Fraction: bk.Fraction, ResetTime: reset, Disabled: bk.Disabled, Note: note})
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
