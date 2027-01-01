package detect

import (
	"encoding/json"
	"github.com/modelplan/modelplan/cli/internal/toolcli"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// Env deliberately has no credential or process-launch interface. OS presence
// adapters must be silent and return unknown when checking might prompt.
type Env struct {
	Home, Path, OS, ClaudeConfigDir, CodexHome string
	CopilotHome                                string
	// ZCodeDataBaseDir: ZCODE_DATA_BASE_DIR, replacing the home directory for ZCode's data folder.
	ZCodeDataBaseDir      string
	AntigravityCLIPath    string
	AntigravityCLIPathSet bool
	// OpenCode Go evidence (D230): XDG_DATA_HOME, OPENCODE_DB, and whether OPENCODE_API_KEY is set
	// (its value is never kept).
	DataHome, OpenCodeDB   string
	OpenCodeKeySet         bool
	OpenCodeStoreFilesOnly bool  // diagnostics may stat the store but may not open it
	OpenCodeStoreEvidence  *bool // cached presence for a hidden account
	// DeepSeekKeySet: whether DEEPSEEK_API_KEY is set (D543); its value is never kept.
	DeepSeekKeySet  bool
	BundlePresent   func(string) string
	KeychainPresent func(Signal) string
}

func Local() Env {
	return LocalWithOpenCodeEvidence(nil)
}

// LocalWithOpenCodeEvidence uses the cached route in place of probing a hidden login.
func LocalWithOpenCodeEvidence(store *bool) Env {
	home, _ := os.UserHomeDir()
	agy, agySet := os.LookupEnv("ANTIGRAVITY_CLI_PATH")
	return Env{AntigravityCLIPath: agy, AntigravityCLIPathSet: agySet, Home: home, Path: os.Getenv("PATH"), OS: runtime.GOOS, ClaudeConfigDir: os.Getenv("CLAUDE_CONFIG_DIR"), CodexHome: os.Getenv("CODEX_HOME"), ZCodeDataBaseDir: ZCodeDataBaseDir(home),
		CopilotHome: os.Getenv("COPILOT_HOME"),
		DataHome:    os.Getenv("XDG_DATA_HOME"), OpenCodeDB: os.Getenv("OPENCODE_DB"), OpenCodeStoreEvidence: store,
		OpenCodeKeySet: store == nil && os.Getenv("OPENCODE_API_KEY") != "", DeepSeekKeySet: os.Getenv("DEEPSEEK_API_KEY") != ""}
}

type Tool struct {
	Entry
	Detected bool   `json:"detected"`
	Status   string `json:"status"`
	NextStep string `json:"nextStep,omitempty"`
	// Subscription: for a tool whose app and subscription differ (OpenCode / OpenCode Go), whether
	// the subscription's own evidence was found ("found" / "not-found"); empty otherwise.
	Subscription string `json:"subscription,omitempty"`
	// zcodeLogin: ZCode's sign-in files are there (D369); presence only, never exported.
	zcodeLogin bool
	// openCodeGoStore: OpenCode's own store has an opencode-go entry (D529); presence only, never exported.
	openCodeGoStore bool
	// historyOnly: only a conversation folder was found, no Antigravity program (#2893).
	historyOnly bool
}

// HistoryOnly: the tool is detected for its local history alone. Tool-level lists and grants,
// which are quota permissions, treat it as not detected.
func (t Tool) HistoryOnly() bool { return t.historyOnly }

type Report struct {
	SchemaVersion     int    `json:"schemaVersion"`
	CatalogueSource   string `json:"catalogueSource"`
	CatalogueRevision int    `json:"catalogueRevision"`
	Tools             []Tool `json:"tools"`
}

// Run stats known paths only. Output carries logical IDs, never matched paths,
// usernames, sign-in claims or credentials. All signal matches are OR-ed.
func Run(c *Catalogue, e Env, version, source string) Report {
	r := Report{SchemaVersion: 1, CatalogueSource: source, CatalogueRevision: c.Revision, Tools: []Tool{}}
	for _, entry := range c.Detectors {
		t := Tool{Entry: entry, Status: "not-detected"}
		// Raw signals are catalogue metadata, not machine evidence, but omit them
		// from this report so no profile paths can leak through future additions.
		t.Signals = nil
		if !Compatible(version, entry.MinCLI) {
			t.Status = "update-required"
			t.NextStep = "update to read " + entry.DisplayName
			r.Tools = append(r.Tools, t)
			continue
		}
		unknown := false
		for _, raw := range entry.Signals {
			s, known, err := decodeSignal(json.RawMessage(raw))
			if !known || err != nil {
				continue
			}
			status := e.presence(s)
			if status == "present" {
				t.Detected = true
				t.Status = "detected"
				break
			}
			unknown = unknown || status == "unknown"
		}
		if !t.Detected && entry.ProviderID == "antigravity" && entry.DetectionStatus == "signals" {
			if e.antigravityCLI("/Applications") != "" {
				t.Detected, t.Status = true, "detected"
			} else if AntigravityHistoryFolder(e.Home) {
				// Orca and T3 Code keep these chats without Antigravity's own folder or program.
				t.Detected, t.Status, t.historyOnly = true, "detected", true
			}
		}
		if !t.Detected && unknown {
			t.Status = "unknown"
		}
		if t.Detected && entry.ProviderID == "zai" {
			t.zcodeLogin = ZCodeLoginPresentIn(filepath.Join(e.zcodeDataBaseDir(), ".zcode", "v2"))
		}
		if t.Detected && entry.ProviderID == "opencodego" {
			t.openCodeGoStore = e.OpenCodeGoStorePresent()
			t.Subscription = SubscriptionNotFound
			if e.OpenCodeKeySet || t.openCodeGoStore {
				t.Subscription = SubscriptionFound
			}
		}
		if entry.DetectionStatus == "no-safe-signal" {
			t.Status = "no-safe-signal"
		}
		if entry.Preferred == "codexbar" {
			if reason := entry.HelperStatus(); reason != "" {
				t.Preferred = "off"
				t.Status = reason
				t.NextStep = "not yet supported"
			}
		}
		r.Tools = append(r.Tools, t)
	}
	return r
}

func safeRelative(p string) bool {
	if p == "" || filepath.IsAbs(p) || strings.ContainsAny(p, `\$~*?[]{}:`) || strings.ContainsAny(p, "\x00\r\n\t") {
		return false
	}
	for _, part := range strings.Split(p, "/") {
		if part == "" || part == "." || part == ".." {
			return false
		}
	}
	// Documented tool-owned classes; never admit unrelated secret stores such as
	// .ssh or arbitrary home files just because a remote catalogue names them.
	roots := []string{".claude", ".codex", ".zcode", ".cursor", ".copilot", ".gemini", ".kimi-code", ".qwen", ".kiro", ".grok", ".factory", ".kimi", ".local/share/amp", ".local/share/zcode-community", ".local/share/zcode-cli", ".config/opencode", "Library/Application Support/Cursor", "Library/Application Support/Claude", "Library/Application Support/Codex", "Library/Application Support/ZCode"}
	for _, root := range roots {
		if p == root || strings.HasPrefix(p, root+"/") {
			return true
		}
	}
	return false
}
func confinedPresence(home, p string) string {
	if !filepath.IsAbs(home) {
		return "unknown"
	}
	base, err := filepath.EvalSymlinks(home)
	if err != nil {
		return "unknown"
	}
	target, err := filepath.EvalSymlinks(p)
	if os.IsNotExist(err) {
		return "absent"
	}
	if err != nil {
		return "unknown"
	}
	rel, err := filepath.Rel(base, target)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "unknown"
	}
	_, err = os.Stat(target)
	if err == nil {
		return "present"
	}
	if os.IsNotExist(err) {
		return "absent"
	}
	return "unknown"
}
func (e Env) zcodeDataBaseDir() string {
	if e.ZCodeDataBaseDir != "" {
		return e.ZCodeDataBaseDir
	}
	return e.Home
}

func (e Env) presence(s Signal) string {
	switch s.Type {
	case "path":
		p := filepath.Join(e.Home, filepath.FromSlash(s.Value))
		if s.Value == ".claude" && e.ClaudeConfigDir != "" {
			p = e.ClaudeConfigDir
		}
		if s.Value == ".codex" && e.CodexHome != "" {
			p = e.CodexHome
		}
		if s.Value == ".copilot" && CopilotHomeOverride(e.CopilotHome) != "" {
			return "present"
		}
		if s.Value == ".zcode" && e.ZCodeDataBaseDir != "" {
			p = filepath.Join(e.ZCodeDataBaseDir, ".zcode")
		}
		return confinedPresence(e.Home, p)
	case "command":
		if e.commandPath(s.Name) != "" {
			return "present"
		}
		return "absent"
	case "env":
		// Presence of a compiled key variable only (D543); the value is never read into the report.
		if s.Name == "DEEPSEEK_API_KEY" {
			if e.DeepSeekKeySet {
				return "present"
			}
			return "absent"
		}
		return "unknown"
	case "bundleId":
		if e.OS == "darwin" && e.BundlePresent != nil {
			return e.BundlePresent(s.Value)
		}
		return "unknown"
	case "keychainItem":
		if e.OS == "darwin" && e.KeychainPresent != nil {
			return e.KeychainPresent(s)
		}
		return "unknown"
	}
	return "unknown"
}

// CopilotHomeOverride accepts only an existing absolute directory without symlinks.
// An empty result leaves the caller's default .copilot path in effect.
func CopilotHomeOverride(value string) string {
	if strings.ContainsRune(value, filepath.ListSeparator) || !plainDir(value) {
		return ""
	}
	return filepath.Clean(value)
}

// LocalRoot admits only an existing literal local tool directory. Callers supply
// compiled tool roots or explicit local environment selections, never remote paths.
// This checks presence metadata only and does not open tool files.
func LocalRoot(root string) bool {
	if !filepath.IsAbs(root) {
		return false
	}
	info, err := os.Lstat(root)
	return err == nil && info.IsDir() && info.Mode()&os.ModeSymlink == 0
}

func isExecutable(path string) bool {
	if !filepath.IsAbs(path) {
		return false
	}
	info, err := os.Stat(path)
	return err == nil && info.Mode().IsRegular() && info.Mode().Perm()&0111 != 0
}

func (e Env) commandPath(name string) string {
	for _, dir := range append(filepath.SplitList(e.Path), toolcli.SearchDirs(e.Home)...) {
		if path := filepath.Join(dir, name); isExecutable(path) {
			return path
		}
	}
	return ""
}

// CodexBar@8c0541ec4 PathEnvironment.swift: an explicit override controls agy
// lookup, followed by normal CLI locations and then the bundled helper. This
// detector uses executable metadata only.
func (e Env) antigravityCLI(systemApplications string) string {
	if e.AntigravityCLIPathSet {
		if isExecutable(e.AntigravityCLIPath) {
			return e.AntigravityCLIPath
		}
		return ""
	}
	if path := e.commandPath("agy"); path != "" {
		return path
	}
	if e.OS != "darwin" {
		return ""
	}
	for _, applications := range []string{systemApplications, filepath.Join(e.Home, "Applications")} {
		if path := filepath.Join(applications, "Gemini.app", "Contents", "Helpers", "agy"); isExecutable(path) {
			return path
		}
	}
	return ""
}

// The independent places the Antigravity IDE, CLI and variants keep conversations
// (ccusage paths.rs). No environment override is read.
var AntigravityRoots = []string{
	".gemini/antigravity", ".gemini/antigravity-cli", ".gemini/antigravity-ide",
	".gemini/antigravity-backup", ".gemini/antigravity-acp", ".config/antigravity",
}

// Orca and T3 Code run Antigravity with one folder per profile, so a conversation folder is
// <home>/<parent>/<profile>/<below> (ccusage 9dc125a5 rust/adapters/antigravity/src/paths.rs).
// Orca's antigravity-chat parent follows Token Monitor 6c2626c1
// src/shared/providers/antigravity/acpPaths.js (ORCA_ANTIGRAVITY_SESSION_CONTAINERS).
// These are fixed folders below home: ccusage's ORCA_USER_DATA_PATH, T3CODE_HOME and
// ANTIGRAVITY_DATA_DIR overrides are not read.
var AntigravityProfileRoots = []struct{ Parent, Below string }{
	{".gemini/sessions", "conversations"},
	{".config/orca/agy-sessions", "conversations"},
	{"Library/Application Support/orca/agy-sessions", "conversations"},
	{"AppData/Roaming/orca/agy-sessions", "conversations"},
	{".config/orca/antigravity-chat", "conversations"},
	{"Library/Application Support/orca/antigravity-chat", "conversations"},
	{"AppData/Roaming/orca/antigravity-chat", "conversations"},
	{".t3/userdata/providers/antigravity", "antigravity-acp/conversations"},
	{".t3/dev/providers/antigravity", "antigravity-acp/conversations"},
}

// AntigravityHistoryFolder reports whether a conversation folder or a profile parent folder
// exists below home. It checks metadata only and lists nothing; like the reader, it refuses a
// symlink anywhere on the path.
func AntigravityHistoryFolder(home string) bool {
	for _, root := range AntigravityRoots {
		if plainDir(filepath.Join(home, filepath.FromSlash(root), "conversations")) {
			return true
		}
	}
	for _, r := range AntigravityProfileRoots {
		if plainDir(filepath.Join(home, filepath.FromSlash(r.Parent))) {
			return true
		}
	}
	return false
}

// plainDir: an absolute path to a directory with no symlink in any component.
func plainDir(path string) bool {
	if !filepath.IsAbs(path) {
		return false
	}
	cur := filepath.VolumeName(path) + string(filepath.Separator)
	for _, part := range strings.Split(strings.TrimPrefix(filepath.Clean(path), cur), string(filepath.Separator)) {
		cur = filepath.Join(cur, part)
		if info, err := os.Lstat(cur); err != nil || info.Mode()&os.ModeSymlink != 0 {
			return false
		}
	}
	return LocalRoot(path)
}
