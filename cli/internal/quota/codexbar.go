package quota

import (
	_ "embed"

	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/readers"
	"github.com/modelplan/modelplan/cli/internal/toolcli"
	"io"
	"math"
	"net/http"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"time"
)

// CodexBar (github.com/steipete/CodexBar, MIT) reads usage for vendors whose meters sit behind
// their own sign-ins. This client never handles those credentials: CodexBar's CLI finds them
// through an audited access class. Standard access forces Keychain and cookie import off; browser
// access requires a separate per-provider grant. We only parse its JSON. It runs for the
// providers the user enabled in ~/.config/modelplan/codexbar.json, one provider per call, in the
// background and at most every 10 minutes. The reading is cached in <cache>/observed/codexbar.json
// without identities, account ids or error text that names local paths.

const (
	// CodexBarEvery: how often a refresh may run CodexBar; when every provider failed, wait longer.
	CodexBarEvery      = 10 * time.Minute
	codexbarRetryAfter = 30 * time.Minute
	codexbarKeep       = QuotaWindowKeep
	codexbarTimeout    = 60 * time.Second // per provider; Kiro alone may take 20 s
	codexbarMaxOut     = 1 << 20
	codexbarMaxArchive = 200 << 20
	codexbarMaxFiles   = 800 << 20
	codexbarBase       = "https://github.com/steipete/CodexBar/releases/download"
)

// codexbar-pin.json: the pinned CodexBar CLI release and, per platform, the archive suffix and
// its SHA-256 (from the release's .sha256 files). scripts/pin-codexbar.mjs writes it; the
// codexbar-pin workflow proposes a newer release after checking its JSON still parses.
//
//go:embed codexbar-pin.json
var codexbarPinJSON []byte

var CodexBarVersion, codexbarPin = func() (string, map[string][2]string) {
	var p struct {
		Version string               `json:"version"`
		Assets  map[string][2]string `json:"assets"`
	}
	if err := json.Unmarshal(codexbarPinJSON, &p); err != nil || p.Version == "" {
		panic("codexbar-pin.json: " + fmt.Sprint(err))
	}
	return p.Version, p.Assets
}()

// CodexBarProviders: the CodexBar providers this client reads, and what each needs. CodexBar
// keeps the credential; the setup hint says where it goes. Starts names a program CodexBar looks up and
// starts itself for that provider, outside toolcli.Command ("" when none).
var CodexBarProviders = map[string]struct{ Name, Needs, Starts string }{
	"copilot":    {"GitHub Copilot", "a GitHub token in CodexBar's config: gh auth token | <codexbar> config set-api-key --provider copilot --stdin", ""},
	"cursor":     {"Cursor", "signed in to cursor.com in the browser, or to the Cursor app; on macOS run `<codexbar> --provider cursor` once in Terminal to allow Keychain access", ""},
	"zai":        {"Z.ai / GLM Coding Plan", "an API key in CodexBar's config: printf '%s' \"$KEY\" | <codexbar> config set-api-key --provider zai --stdin", ""},
	"kiro":       {"Kiro", "a standalone kiro-cli (none on PATH or in the usual folders may lead into an app), signed in (kiro-cli login)", "kiro-cli"},
	"opencodego": {"OpenCode Go", "an OpenCode API key in CodexBar's config (<codexbar> config set-api-key --provider opencodego --stdin), or signed in to opencode.ai; without one CodexBar only estimates from this machine's history, which is not shown", ""},
}

// CodexBarOff: MODELPLAN_CODEXBAR turns the CodexBar bridge off.
func CodexBarOff() bool { return codexbarOff() }

func codexbarOff() bool {
	v := strings.ToLower(os.Getenv("MODELPLAN_CODEXBAR"))
	return v == "off" || v == "0" || v == "false"
}

// ---- Which providers the user enabled.

type codexbarConfig struct {
	SchemaVersion int      `json:"schemaVersion"`
	Providers     []string `json:"providers"`
}

// CodexBarEnabled: the known providers listed in the config file, sorted; nil when none. Which of
// them CodexBar actually reads is CodexBarActive: connections.json may override them.
func CodexBarEnabled(file string) []string {
	if codexbarOff() {
		return nil
	}
	return legacyCodexBar(file)
}

func legacyCodexBar(file string) []string {
	if file == "" {
		return nil
	}
	b, status := readBounded(file, 16<<10)
	if status != "" {
		return nil
	}
	var c codexbarConfig
	if json.Unmarshal(b, &c) != nil || c.SchemaVersion != 1 {
		return nil
	}
	return knownProviders(c.Providers)
}

func knownProviders(ps []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, p := range ps {
		if _, ok := CodexBarProviders[p]; ok && !seen[p] {
			seen[p] = true
			out = append(out, p)
		}
	}
	sort.Strings(out)
	return out
}

// SetCodexBarEnabled writes the provider list; unknown names are an error.
func SetCodexBarEnabled(file string, providers []string) error {
	for _, p := range providers {
		if _, ok := CodexBarProviders[p]; !ok {
			return fmt.Errorf("unknown provider %q (known: %s)", p, strings.Join(knownProviders(keys(CodexBarProviders)), ", "))
		}
	}
	if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(codexbarConfig{SchemaVersion: 1, Providers: nonNilStrings(knownProviders(providers))}, "", "  ")
	return writeAtomic(file, append(b, '\n'))
}

func keys[V any](m map[string]V) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}

func nonNilStrings(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

// ---- Which CodexBar CLI runs.

func codexbarPinnedDir(cache string) string { return filepath.Join(cache, "codexbar", CodexBarVersion) }

// CodexBarBin: $MODELPLAN_CODEXBAR (a path), the pinned copy this client fetched, else one the
// user installed (PATH, then the usual places; hooks run with a short PATH). Empty when none.
func CodexBarBin(cache, home string) string {
	if p := os.Getenv("MODELPLAN_CODEXBAR"); p != "" && !codexbarOff() {
		return p
	}
	if p := filepath.Join(codexbarPinnedDir(cache), "CodexBarCLI"); executable(p) {
		return p
	}
	// A copy that resolves inside CodexBar.app (a Homebrew cask link) is skipped: ModelPlan never
	// runs a program inside another app's bundle (owner build-6 #14); the pinned copy serves.
	for _, name := range []string{"codexbar", "CodexBarCLI"} {
		if p, err := exec.LookPath(name); err == nil && !toolcli.InsideOtherApp(p) {
			return p
		}
		for _, d := range []string{"/opt/homebrew/bin", "/usr/local/bin", filepath.Join(home, ".local", "bin")} {
			if p := filepath.Join(d, name); executable(p) && !toolcli.InsideOtherApp(p) {
				return p
			}
		}
	}
	return ""
}

// CodexBarPinned reports whether the pinned copy is in place.
func CodexBarPinned(cache string) bool {
	return executable(filepath.Join(codexbarPinnedDir(cache), "CodexBarCLI"))
}

func codexbarFetchMark(cache string) string { return filepath.Join(cache, "codexbar", "fetch-result") }

// CodexBarFetchDue: the pinned copy is missing and no fetch was tried in the last 30 minutes.
// A copy the user installed does not make it unnecessary: its provider code may be months
// older than the pinned release, and only the pinned release's output is tested.
func CodexBarFetchDue(cache string, now time.Time) bool {
	if codexbarOff() || os.Getenv("MODELPLAN_CODEXBAR") != "" || cache == "" || CodexBarPinned(cache) {
		return false
	}
	if _, ok := codexbarPin[runtime.GOOS+"/"+runtime.GOARCH]; !ok {
		return false
	}
	fi, err := os.Stat(codexbarFetchMark(cache))
	return err != nil || now.Sub(fi.ModTime()) >= codexbarRetryAfter
}

// CodexBarFetchResult: the last fetch's outcome ("" when none was tried).
func CodexBarFetchResult(cache string) string {
	if cache == "" {
		return ""
	}
	b, status := readBounded(codexbarFetchMark(cache), 4<<10)
	if status == "missing" {
		return ""
	}
	state := "failed: other"
	if status == "" {
		version, retained, ok := strings.Cut(strings.TrimSpace(string(b)), " ")
		if ok && version == CodexBarVersion {
			switch retained {
			case "started", "ok":
				state = retained
			default:
				if code, ok := strings.CutPrefix(retained, "failed: "); ok {
					state = "failed: " + ReaderErrorCode(code)
				}
			}
		}
	}
	// Old versions retained arbitrary download errors here. Status/JSON/log
	// callers receive only the fixed framing and a canonical code, without
	// rewriting the marker or changing its persisted retry timestamp.
	return CodexBarVersion + " " + state
}

func markFetch(cache, result string) {
	_ = os.MkdirAll(filepath.Join(cache, "codexbar"), 0o700)
	_ = writeAtomic(codexbarFetchMark(cache), []byte(CodexBarVersion+" "+result+"\n"))
}

func executable(p string) bool {
	fi, err := os.Stat(p)
	return err == nil && fi.Mode().IsRegular() && fi.Mode()&0o111 != 0
}

// FetchCodexBar downloads the pinned CodexBar CLI for this platform into the cache, checks it
// against the pinned SHA-256 and unpacks it; older pinned versions are removed. base "" is GitHub.
func FetchCodexBar(ctx context.Context, cache, base string) (bin string, err error) {
	markFetch(cache, "started")
	defer func() {
		if err != nil {
			// Do not retain a URL, filesystem path or transport message in
			// either the fetch marker or a caller's log/JSON error.
			code := errorCode(err)
			err = codeError(code, code)
			markFetch(cache, "failed: "+code)
		} else {
			markFetch(cache, "ok")
		}
	}()
	pin, ok := codexbarPin[runtime.GOOS+"/"+runtime.GOARCH]
	if !ok {
		return "", fmt.Errorf("no CodexBar CLI build for %s/%s", runtime.GOOS, runtime.GOARCH)
	}
	if base == "" {
		base = codexbarBase
	}
	dest := codexbarPinnedDir(cache)
	if bin := filepath.Join(dest, "CodexBarCLI"); executable(bin) {
		return bin, nil
	}
	name := "CodexBarCLI-v" + CodexBarVersion + "-" + pin[0] + ".tar.gz"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(base, "/")+"/v"+CodexBarVersion+"/"+name, nil)
	if err != nil {
		return "", err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("download failed: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("download failed: HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, codexbarMaxArchive+1))
	if err != nil {
		return "", fmt.Errorf("download failed: %w", err)
	}
	if len(body) > codexbarMaxArchive {
		return "", errors.New("download failed: archive too large")
	}
	sum := sha256.Sum256(body)
	if got := hex.EncodeToString(sum[:]); got != pin[1] {
		return "", fmt.Errorf("checksum mismatch (got %s); nothing installed", got[:12])
	}
	root := filepath.Join(cache, "codexbar")
	if err := os.MkdirAll(root, 0o700); err != nil {
		return "", err
	}
	tmp, err := os.MkdirTemp(root, ".fetch-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(tmp)
	if err := untar(body, tmp); err != nil {
		return "", fmt.Errorf("unpack failed: %w", err)
	}
	if !executable(filepath.Join(tmp, "CodexBarCLI")) {
		return "", errors.New("unpack failed: no CodexBarCLI in the archive")
	}
	_ = os.RemoveAll(dest)
	if err := os.Rename(tmp, dest); err != nil {
		return "", err
	}
	if es, err := os.ReadDir(root); err == nil {
		for _, e := range es {
			if e.IsDir() && e.Name() != CodexBarVersion && !strings.HasPrefix(e.Name(), ".") {
				_ = os.RemoveAll(filepath.Join(root, e.Name()))
			}
		}
	}
	return filepath.Join(dest, "CodexBarCLI"), nil
}

// untar unpacks regular files and directories under dir; links and paths leaving dir are skipped.
func untar(archive []byte, dir string) error {
	gz, err := gzip.NewReader(bytes.NewReader(archive))
	if err != nil {
		return err
	}
	tr := tar.NewReader(gz)
	var total int64
	for {
		h, err := tr.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		name := path.Clean(strings.TrimPrefix(h.Name, "./"))
		if name == "." || path.IsAbs(name) || name == ".." || strings.HasPrefix(name, "../") {
			continue
		}
		target := filepath.Join(dir, filepath.FromSlash(name))
		switch h.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
		case tar.TypeReg:
			total += h.Size
			if total > codexbarMaxFiles {
				return errors.New("archive contents too large")
			}
			if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
				return err
			}
			f, err := os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, os.FileMode(h.Mode)&0o755|0o600)
			if err != nil {
				return err
			}
			_, err = io.Copy(f, io.LimitReader(tr, h.Size))
			if cerr := f.Close(); err == nil {
				err = cerr
			}
			if err != nil {
				return err
			}
		}
	}
}

// ---- The cached reading.

type codexbarEntry struct {
	expiredQuotaReading bool // typed cache projection only

	// In memory only (ZCode sign-in route): the generation of the account the read opened, and
	// whether that was another account than the read was admitted for (macrev2-1284-5).
	zcodeGeneration string
	zcodeAccount    string // D632: the keyed account stamp the sign-in read resolved; never stored
	zcodeMismatch   bool
	// In memory only: how a read ended that a typed collector dropped on a consent change (zaiconfig_state.go).
	discarded *readingEnd

	Admission *consent.CaptureStamp `json:"admission,omitempty"`
	// ReadingGeneration: keyed consent reading generation of a native reading (macrevb-1356-3).
	ReadingGeneration string `json:"readingGeneration,omitempty"`
	ErrorCode         string `json:"errorCode,omitempty"`
	CursorState       string `json:"cursorState,omitempty"`
	Region            string `json:"region,omitempty"`
	KeyEnv            string `json:"keyEnv,omitempty"`
	// Per-reading proof for native environment keys when identity is off.
	EnvironmentKeyCheck *nativeKeyCheck `json:"environmentKeyCheck,omitempty"`
	Provider            string          `json:"provider"`
	Source              string          `json:"source,omitempty"` // CodexBar's: api | web | cli | oauth | local | …
	Status              string          `json:"status"`           // ok | estimated | error
	Error               string          `json:"error,omitempty"`
	Plan                string          `json:"plan,omitempty"`
	// DetectedKeyRef (D90, owner 2026-11-14): the local reference (identity.go) of the GLM key detected on
	// this Mac at this reading, "" when none. Compared with the entered key's reference; never a key.
	DetectedKeyRef string `json:"detectedKeyRef,omitempty"`
	// ManualKeyGeneration (sampling 11-21 S8): the pasted-key generation (manualKeyGenerations, at least 1 once a key
	// is saved) this GLM entry was read with; 0 when it was not read with a pasted key. While a key is pasted, only an
	// entry of the current generation is shown.
	ManualKeyGeneration uint64 `json:"manualKeyGeneration,omitempty"`
	// ZCodeLoginGeneration binds this capture to the scope watermark and provider file metadata.
	ZCodeLoginGeneration string `json:"zcodeLoginGeneration,omitempty"`
	// NativeNextAttemptAt preserves a legacy request deadline when a key change erases its reading.
	NativeNextAttemptAt *time.Time `json:"nativeNextAttemptAt,omitempty"`
	// ReadingErasedAt: when that change erased the reading; nil in an entry of an earlier version.
	ReadingErasedAt *time.Time `json:"readingErasedAt,omitempty"`
	ObservedAt      time.Time  `json:"observedAt"`
	Windows         []Window   `json:"windows,omitempty"`
	// SubscriptionRef: the account's reference (identity.go), from CodexBar's account id or, for a
	// native reader, the API key; neither is kept.
	SubscriptionRef string `json:"subscriptionRef,omitempty"`
	// ReportedModels (D99): model slugs the tool itself lists for the signed-in account; slugs only.
	ReportedModels []string `json:"reportedModels,omitempty"`
	// Cards: the account's reserve (extra resets) when the reader reads one (ZCode Coding Plan, zcode_reset.go).
	Cards   []Card   `json:"cards,omitempty"`
	PoolKey string   `json:"pool,omitempty"`
	Balance *Credits `json:"balance,omitempty"`
	// Withheld: the account is hidden in the app; this entry only names it (hidden_account.go).
	Withheld bool `json:"withheld,omitempty"`

	identity string
}

type codexbarSnap struct {
	SchemaVersion int             `json:"schemaVersion"`
	ObservedAt    time.Time       `json:"observedAt"`
	Status        string          `json:"status"` // ok | error (CodexBar could not run at all)
	Error         string          `json:"error,omitempty"`
	Providers     []codexbarEntry `json:"providers,omitempty"`
}

func codexbarPath(cache string) string { return filepath.Join(cache, "observed", "codexbar.json") }

func loadCodexBar(cache string) *codexbarSnap {
	if cache == "" {
		return nil
	}
	b, status := readBounded(codexbarPath(cache), 256<<10)
	if status != "" {
		return nil
	}
	var s codexbarSnap
	if json.Unmarshal(b, &s) != nil || s.SchemaVersion != 1 {
		return nil
	}
	return &s
}

// CodexBarDue: providers are enabled and the cached reading is old enough to run CodexBar again.
func CodexBarDue(p Paths, now time.Time) bool {
	enabled := CodexBarActive(p)
	if len(enabled) == 0 || p.Cache == "" {
		return false
	}
	s := loadCodexBar(p.Cache)
	if s == nil {
		return true
	}
	have := map[string]bool{}
	failed := s.Status != "ok"
	if !failed {
		failed = true
		for _, e := range s.Providers {
			have[e.Provider] = true
			if e.Status != "error" {
				failed = false
			}
		}
	}
	for _, e := range enabled {
		if !have[e] && s.Status == "ok" {
			return true // a provider enabled since the last run
		}
	}
	wait := CodexBarEvery
	if failed {
		wait = codexbarRetryAfter
	}
	return now.Sub(s.ObservedAt) >= wait
}

// RefreshCodexBar runs CodexBar once per enabled provider and caches the sanitised reading
// (or why it could not run). One refresh at a time.
func RefreshCodexBar(ctx context.Context, p Paths, bin string, now time.Time) error {
	admission, err := consent.ReaderLockContext(ctx)
	if err != nil {
		return err
	}
	defer admission()
	state, err := consent.Load(consent.Path())
	if err != nil {
		return err
	}
	if codexbarOff() {
		return errors.New("disabled by MODELPLAN_CODEXBAR")
	}
	enabled := CodexBarActive(p)
	if len(enabled) == 0 {
		return errors.New("no CodexBar provider enabled")
	}
	unlock, ok := consent.TryCacheLock(filepath.Join(p.Cache, "observed", "codexbar.lock"))
	if !ok {
		return errors.New("another refresh is running")
	}
	defer unlock()
	prior := map[string]codexbarEntry{}
	if previous := loadCodexBar(p.Cache); previous != nil {
		for _, entry := range previous.Providers {
			prior[entry.Provider] = entry
		}
	}
	home, _ := os.UserHomeDir()
	s := &codexbarSnap{SchemaVersion: 1, ObservedAt: now.UTC(), Status: "ok"}
	if bin == "" {
		s.Status, s.Error = "error", "runtime_missing"
	}
	for _, prov := range enabled {
		if !consent.CurrentFence(state.Fence()) {
			return errors.New("consent changed; refresh stopped")
		}
		e := codexbarEntry{Provider: prov, Status: "error", ErrorCode: "runtime_missing", Error: "runtime_missing", ObservedAt: now.UTC()}
		if bin != "" {
			access := "standard"
			if ss, err := Selections(p); err == nil {
				for _, x := range ss {
					if x.Provider == prov {
						access = x.AccessClass
					}
				}
			}
			out, err := runCodexBarGeneration(ctx, bin, prov, access, state.Fence())
			e = parseCodexBar(out, prov, home, now)
			if err != nil && (e.Status != "error" || len(bytes.TrimSpace(out)) == 0) {
				code := errorCode(err)
				e = codexbarEntry{Provider: prov, Status: "error", ErrorCode: code, Error: code, ObservedAt: now.UTC()}
			}
		}
		if e.identity != "" && !IdentityOff() {
			if err := consent.Publish(state.Fence(), func() error {
				e.SubscriptionRef = assignSubscription(p.Cache, "codexbar:"+prov, e.identity, now)
				return nil
			}); err != nil {
				return err
			}
		}
		if e.Status == "ok" && len(e.Windows) != 0 {
			e.Admission = state.CaptureStamp(state.ScopeFor(prov, consent.Bridge))
		} else {
			old := prior[prov]
			accountChanged := e.identity != "" && !IdentityOff() &&
				(e.SubscriptionRef == "" || e.SubscriptionRef != old.SubscriptionRef)
			// A missing bridge binary confirms nothing about the provider's account.
			// Empty and estimated replies are measurements the bridge cannot use.
			code := e.ErrorCode
			if code == "runtime_missing" || e.Status != "error" {
				code = "other"
			}
			// With identity references off no account key is kept (SubscriptionRef stays empty), so nothing
			// proves the earlier windows belong to the account the helper answers for now: withhold them.
			if !IdentityOff() && !accountChanged && readingSurvivesFailure(code) && len(old.Windows) != 0 &&
				captureAllowed(p, prov, old.Admission, true) {
				if e.Status == "ok" {
					e.Status, e.ErrorCode, e.Error = "error", "parse_error", "no usable quota windows"
				}
				e.Admission, e.ObservedAt, e.Windows = old.Admission, old.ObservedAt, old.Windows
				e.Plan, e.SubscriptionRef = old.Plan, old.SubscriptionRef
			}
		}
		s.Providers = append(s.Providers, e)
	}
	return consent.Publish(state.Fence(), func() error { return saveCodexBar(p.Cache, s) })
}

func saveCodexBar(cache string, s *codexbarSnap) error {
	p := codexbarPath(cache)
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(s, "", "  ")
	return writeAtomic(p, append(b, '\n'))
}

func lockFile(p string, now time.Time, stale time.Duration) (func(), bool) {
	_ = os.MkdirAll(filepath.Dir(p), 0o700)
	if fi, err := os.Stat(p); err == nil && now.Sub(fi.ModTime()) > stale {
		_ = os.Remove(p) // left behind by a killed refresh
	}
	f, err := os.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return nil, false
	}
	f.Close()
	return func() { _ = os.Remove(p) }, true
}

// runCodexBar: one provider, JSON only, English text, bounded output. CodexBar exits 1 when the
// provider failed and still prints the JSON, so the exit code is not an error by itself.
func runCodexBar(ctx context.Context, bin, provider string, access ...string) ([]byte, error) {
	state, err := consent.Load(consent.Path())
	if err != nil {
		return nil, err
	}
	class := "standard"
	if len(access) == 1 {
		class = access[0]
	}
	return runCodexBarGeneration(ctx, bin, provider, class, state.Fence())
}

func runCodexBarGeneration(ctx context.Context, bin, provider, class string, fence consent.Fence) ([]byte, error) {
	ctx = readers.WithLiveAdmission(ctx, func() bool { return consent.CurrentFence(fence) })
	ctx, cancel := context.WithTimeout(ctx, codexbarTimeout)
	defer cancel()
	defer watchRuntime(ctx, cancel)()
	first, err := codexBarStarts(ctx, provider)
	if err != nil {
		return nil, err
	}
	config, cleanup, err := codexBarUsageConfig(ctx, bin, provider, class)
	if err != nil && !consent.CurrentFence(fence) {
		return nil, errors.New("consent changed; helper usage not started")
	}
	if err != nil {
		return nil, err
	}
	defer cleanup()
	cmd, err := toolcli.Command(ctx, bin, "--provider", provider, "--format", "json", "--json-only")
	if err != nil {
		return nil, err
	}
	cmd.Env = pathFirst(codexBarConfigEnvironment(class, config), first)
	cmd.Stdin = nil
	cmd.Stderr = io.Discard
	var out bytes.Buffer
	cmd.Stdout = &limited{w: &out, n: codexbarMaxOut}
	err = toolcli.Run(cmd)
	if !consent.CurrentFence(fence) {
		return nil, errors.New("consent changed; helper stopped")
	}
	if ctx.Err() != nil {
		return nil, codeError("timeout", "timed out")
	}
	return out.Bytes(), err
}

// codexBarStarts judges the program CodexBar looks up and starts itself for a provider, from its PATH,
// then the login shell's PATH and the usual places (#2985). CodexBar is run only when ModelPlan finds a
// standalone copy and none that leads into another app's bundle, whose self-update macOS would charge
// to ModelPlan (App Management). first is that copy's folder.
func codexBarStarts(ctx context.Context, provider string) (first string, err error) {
	name := CodexBarProviders[provider].Starts
	if name == "" {
		return "", nil
	}
	home, _ := os.UserHomeDir()
	p, err := toolcli.LookupForChild(ctx, home, name)
	if err != nil {
		return "", err
	}
	if p == "" {
		return "", codeError("runtime_missing", name+" not installed")
	}
	return filepath.Dir(p), nil
}

// pathFirst puts dir at the head of env's PATH, so that the child finds the copy that was judged.
func pathFirst(env []string, dir string) []string {
	if dir == "" {
		return env
	}
	path := dir
	out := make([]string, 0, len(env)+1)
	for _, entry := range env {
		if rest, ok := strings.CutPrefix(entry, "PATH="); ok {
			if rest != "" {
				path = dir + string(os.PathListSeparator) + rest
			}
			continue
		}
		out = append(out, entry)
	}
	return append(out, "PATH="+path)
}

type limited struct {
	w io.Writer
	n int
}

func (l *limited) Write(p []byte) (int, error) {
	if len(p) > l.n {
		_, _ = l.w.Write(p[:l.n])
		l.n = 0
		return len(p), nil
	}
	l.n -= len(p)
	return l.w.Write(p)
}

// Wire types: the part of CodexBar's CLI JSON (Sources/CodexBarCLI/CLIPayloads.swift) used here.
type cbWindow struct {
	UsedPercent   *float64 `json:"usedPercent"`
	WindowMinutes *int     `json:"windowMinutes"`
	ResetsAt      string   `json:"resetsAt"`
}

type cbPayload struct {
	Provider string `json:"provider"`
	Source   string `json:"source"`
	Error    *struct {
		Code    int    `json:"code"`
		Kind    string `json:"kind"`
		Message string `json:"message"`
	} `json:"error"`
	Usage *struct {
		Primary   *cbWindow `json:"primary"`
		Secondary *cbWindow `json:"secondary"`
		Tertiary  *cbWindow `json:"tertiary"`
		Extra     []struct {
			ID     string    `json:"id"`
			Title  string    `json:"title"`
			Window *cbWindow `json:"window"`
		} `json:"extraRateWindows"`
		DataConfidence string `json:"dataConfidence"`
		Identity       *struct {
			AccountID    string `json:"accountID"`
			AccountEmail string `json:"accountEmail"`
		} `json:"identity"`
		UpdatedAt   string `json:"updatedAt"`
		LoginMethod string `json:"loginMethod"`
	} `json:"usage"`
	Labels *struct {
		Primary   string `json:"primary"`
		Secondary string `json:"secondary"`
		Tertiary  string `json:"tertiary"`
	} `json:"rateWindowLabels"`
}

// parseCodexBar turns one provider's CLI output into a cache entry. Only the requested
// provider's record counts (CodexBar falls back to its default providers for a name it does
// not know). Identities, account ids and window descriptions are never copied.
func parseCodexBar(out []byte, provider, home string, now time.Time) codexbarEntry {
	e := codexbarEntry{Provider: provider, Status: "error", ObservedAt: now.UTC()}
	var ps []cbPayload
	if err := json.Unmarshal(bytes.TrimSpace(out), &ps); err != nil {
		e.ErrorCode, e.Error = "parse_error", "unreadable CodexBar output"
		return e
	}
	var p *cbPayload
	for i := range ps {
		if ps[i].Provider == provider {
			p = &ps[i]
			break
		}
	}
	if p == nil {
		e.ErrorCode, e.Error = "parse_error", "CodexBar returned no "+provider+" record"
		return e
	}
	e.Source = oneOf(p.Source, "auto", "api", "web", "cli", "oauth", "local")
	if p.Usage != nil {
		if id := p.Usage.Identity; id != nil {
			e.identity = id.AccountID
			if e.identity == "" {
				e.identity = strings.ToLower(id.AccountEmail)
			}
		}
	}
	if p.Error != nil || p.Usage == nil {
		e.ErrorCode, e.Error = "parse_error", "no usage"
		if p.Error != nil {
			// CodexBar v0.81.0 CLIExitCode/CLIHelpers.mapError expose process
			// categories, not HTTP statuses or provider business codes.
			switch p.Error.Code {
			case 1:
				e.ErrorCode = "other"
				// This exact Kiro error is emitted for an explicit logged-out result.
				if provider == "kiro" && p.Error.Kind == "provider" &&
					p.Error.Message == "Not logged in to Kiro. Run 'kiro-cli login' first." {
					e.ErrorCode = "not_signed_in"
				}
			case 2:
				e.ErrorCode = "runtime_missing"
			case 3:
				e.ErrorCode = "parse_error"
			case 4:
				e.ErrorCode = "timeout"
			default:
				e.ErrorCode = "other"
			}
			e.Error = e.ErrorCode
		}
		return e
	}
	u := p.Usage
	if t := stamp(u.UpdatedAt); t != nil && !t.After(now.Add(5*time.Minute)) {
		e.ObservedAt = t.UTC()
	}
	if u.DataConfidence == "estimated" {
		// e.g. OpenCode Go from local history against fixed denominators: not the account's quota.
		e.Status = "estimated"
		return e
	}
	if m := label(u.LoginMethod); m != "" && !strings.Contains(m, "@") {
		e.Plan = m
	}
	labels := [3]string{}
	if l := p.Labels; l != nil {
		labels = [3]string{label(l.Primary), label(l.Secondary), label(l.Tertiary)}
	}
	for i, w := range []*cbWindow{u.Primary, u.Secondary, u.Tertiary} {
		if x, ok := cbWindowOf(w, labels[i], e.ObservedAt); ok {
			e.Windows = append(e.Windows, x)
		}
	}
	for _, x := range u.Extra {
		name := label(x.Title)
		if name == "" {
			name = label(x.ID)
		}
		if w, ok := cbWindowOf(x.Window, name, e.ObservedAt); ok {
			e.Windows = append(e.Windows, w)
		}
	}
	e.Status = "ok"
	return e
}

func (e codexbarEntry) binding(basis string) *Binding {
	if e.SubscriptionRef == "" || IdentityOff() {
		return nil
	}
	return &Binding{Ref: e.SubscriptionRef, Status: "verified", Basis: basis, ObservedAt: e.ObservedAt}
}

func cbWindowOf(w *cbWindow, label string, observed time.Time) (Window, bool) {
	if w == nil || w.UsedPercent == nil || math.IsNaN(*w.UsedPercent) || math.IsInf(*w.UsedPercent, 0) || *w.UsedPercent < 0 {
		return Window{}, false
	}
	used := math.Min(*w.UsedPercent, 100)
	x := Window{Kind: "unknown", Limit: label, UsedPercent: &used, ResetsAt: stamp(w.ResetsAt), ResetMode: "fixed", ObservedAt: observed}
	if w.WindowMinutes != nil && *w.WindowMinutes > 0 && *w.WindowMinutes < 1<<20 {
		x.WindowMinutes = *w.WindowMinutes
		x.Kind = kindOf(*w.WindowMinutes)
	}
	if x.Kind != "unknown" && restatesKind.MatchString(label) {
		x.Limit = "" // "5 hours", "Weekly": the kind already says it
	}
	return x, true
}

var restatesKind = regexp.MustCompile(`(?i)^(\d+[ -]?(h|hr|hrs|hours?)|session|daily|day|weekly|week|monthly|month)( (window|limit|usage))?$`)

var labelRe = regexp.MustCompile(`^[\p{L}\p{N}][\p{L}\p{N} ._:/+()-]{0,39}$`)

// label keeps a display label CodexBar reported (a window title, a plan name) short and plain.
func label(s string) string {
	s = strings.TrimSpace(s)
	if !labelRe.MatchString(s) {
		return ""
	}
	return s
}

var (
	emailRe = regexp.MustCompile(`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`)
	tokenRe = regexp.MustCompile(`[A-Za-z0-9_\-]{24,}`)
	userDir = regexp.MustCompile(`(/Users|/home)/[^/\s]+`)
)

// clean: one short line without the home directory, e-mail addresses or token-like strings.
func clean(s, home string) string {
	if home != "" {
		s = strings.ReplaceAll(s, home, "~")
	}
	s = userDir.ReplaceAllString(s, "~")
	s = emailRe.ReplaceAllString(s, "<email>")
	s = tokenRe.ReplaceAllString(s, "<id>")
	return short(s)
}

// applyCodexBar adds one account per enabled provider with a recent usable reading, and one
// source status per enabled provider saying what was read or why not.
func applyCodexBar(r *Report, p Paths, now time.Time) {
	enabled := CodexBarActive(p)
	if len(enabled) == 0 {
		return
	}
	s := loadCodexBar(p.Cache)
	by := map[string]codexbarEntry{}
	if s != nil {
		for _, e := range s.Providers {
			by[e.Provider] = e
		}
	}
	for _, prov := range enabled {
		st := SourceStatus{Source: "codexbar:" + prov}
		e, ok := by[prov]
		if ok && len(e.Windows) != 0 && !captureAllowed(p, prov, e.Admission, true) {
			ok = false
		}
		expired := ok && e.Status == "ok" && !e.ObservedAt.After(now) &&
			expiredQuotaWindows(e.Windows, e.ObservedAt, now, "", true)
		if ok {
			e.Windows = visibleQuotaWindows(e.Windows, e.ObservedAt, now)
		}
		switch {
		case s == nil:
			st.Status, st.Reason = "missing", "no CodexBar reading yet"
		case s.Status != "ok":
			st.Status, st.Reason, st.ErrorCode = "unreadable", ReaderErrorCode(s.Error), ReaderErrorCode(s.Error)
		case !ok:
			st.Status, st.Reason = "missing", "not read yet"
		case !now.Before(e.ObservedAt.Add(codexbarKeep)) && len(e.Windows) == 0 || e.ObservedAt.After(now.Add(5*time.Minute)):
			st.Status, st.Reason = "stale", quotaKeepReason()
		case e.Status == "estimated":
			st.Status, st.Reason = "estimated", "CodexBar only estimated from this machine's history; not shown as quota"
		case e.Status != "ok":
			st.Status, st.Reason, st.ErrorCode = "unavailable", ReaderErrorCode(e.ErrorCode), ReaderErrorCode(e.ErrorCode)
		case len(e.Windows) == 0:
			st.Status, st.Reason = "empty", "no usage windows"
		default:
			st.Status = "ok"
		}
		account := Account{Source: st.Source, Plan: e.Plan, ObservedAt: e.ObservedAt,
			Windows: e.Windows, Via: "codexbar", Subscription: e.binding("codexbar"), retained: e.Status != "ok",
			readScope: e.Admission.ScopeID(), expiredQuotaReading: expired}
		if ok && len(e.Windows) != 0 && !e.ObservedAt.After(now.Add(5*time.Minute)) {
			r.Accounts = append(r.Accounts, account)
		} else if expired && s.Status == "ok" {
			r.expiredAccounts = append(r.expiredAccounts, account)
		}
		r.Sources = append(r.Sources, st)
	}
}
