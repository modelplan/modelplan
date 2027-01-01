// SPDX-License-Identifier: MIT
package localusage

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// HistoryProviders is the supported count-adapter inventory. The projection
// reducer seam is separate: it cannot be called as a token-count adapter.
func HistoryProviders() []string {
	tools := []string{}
	for tool := range historyDepths {
		tools = append(tools, tool)
	}
	sort.Strings(tools)
	return tools
}

// HistoryDiagnostic describes the last saved count pass, including unchanged
// files. It contains neither the cache keys nor the entries they identify.
type HistoryDiagnostic struct {
	State        string           `json:"state"`
	FilesRead    int              `json:"filesRead"`
	FilesRefused int              `json:"filesRefused"`
	Refusals     []historyRefusal `json:"refusals,omitempty"`
}

// CachedHistoryDiagnostics resolves the same profile as production without
// probing vendor directories, creating an identity or migrating consent.
func CachedHistoryDiagnostics(cache string, admission consent.Admission) map[string]HistoryDiagnostic {
	if cache == "" || admission.Mode() == consent.Off || os.Getenv("MODELPLAN_HISTORY") == "off" {
		return nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return nil
	}
	setting, err := loadSetting(SettingsPath(home))
	if err != nil {
		return nil
	}
	key, err := hex.DecodeString(setting.Key)
	if err != nil || len(key) != 32 {
		return nil
	}
	state := admission.State()
	out := map[string]HistoryDiagnostic{}
	for _, tool := range HistoryProviders() {
		scope := state.ScopeFor(tool, consent.Local)
		if tool == antigravityTool || !state.AllowsScope(scope, admission.Mode()) ||
			admission.CleanupPending(tool) || admission.CleanupPending(scope) {
			continue
		}
		if (tool == toolid.Gemini && (!setting.Enabled || os.Getenv("MODELPLAN_GEMINI") == "off")) ||
			(tool == toolid.Qwen && (!setting.Qwen || os.Getenv("MODELPLAN_QWEN") == "off")) {
			continue
		}
		root := productionHistoryRoot(home, tool)
		a := HistoryAccess{Key: key, ProfileRef: historyHash(key, "production/profile", tool+"\x00"+root)}
		a.CaptureAllowed = func(stamp *consent.CaptureStamp) bool { return state.CaptureAllowed(stamp, scope) }
		s := historyReadProfile(cache, tool, a)
		report := HistoryDiagnostic{}
		switch s.Availability {
		case "ok", "denied", "not_detected", "not_supported_yet", "stale":
			report.State = s.Availability
		case "partial":
			report.State = "incomplete"
		default:
			continue
		}
		for _, id := range slices.Sorted(maps.Keys(s.Files)) {
			cursor := s.Files[id]
			if !cursor.Checked {
				continue
			}
			if cursor.Status == "ok" {
				report.FilesRead++
			} else {
				report.FilesRefused++
				report.Refusals = append(report.Refusals, cursor.Refusal.safe(tool))
			}
		}
		out[tool] = report
	}
	return out
}

func productionHistoryRoot(home, tool string) string {
	switch tool {
	case "cursor":
		return filepath.Join(home, ".cursor", "token-usage")
	case "claude":
		root := os.Getenv("CLAUDE_CONFIG_DIR")
		if root == "" {
			root = filepath.Join(home, ".claude")
		}
		return root
	case "amp":
		root := os.Getenv("XDG_DATA_HOME")
		if root == "" {
			root = filepath.Join(home, ".local", "share")
		}
		return filepath.Join(root, "amp", "threads")
	case "droid":
		return filepath.Join(home, ".factory", "sessions")
	case "kimi":
		return kimiHistoryRoot(home)
	case "copilot":
		if root := detect.CopilotHomeOverride(os.Getenv("COPILOT_HOME")); root != "" {
			return filepath.Join(root, "session-state")
		}
		return filepath.Join(home, ".copilot", "session-state")
	case "grok":
		root := strings.TrimSpace(os.Getenv("GROK_HOME"))
		if root == "" {
			root = filepath.Join(home, ".grok")
		}
		return filepath.Join(root, "sessions")
	case "qwen":
		return QwenHome(home)
	case "gemini":
		return GeminiHome(home)
	case antigravityTool:
		// The home directory itself: resolving it touches nothing. The conversation store is
		// listed only after antigravity.local_history is granted (HistoryToolRootLive).
		return home
	}
	return ""
}

// kimiHistoryRoot keeps the configured order and store set independent of
// availability (ccusage@fa4fdc22 rust/adapters/kimi/src/paths.rs). Presence
// checks and discovery decide separately which stores can be read.
func kimiHistoryRoot(home string) string {
	var roots []string
	for _, p := range filepath.SplitList(os.Getenv("KIMI_DATA_DIR")) {
		if p = strings.TrimSpace(p); filepath.IsAbs(p) {
			roots = append(roots, filepath.Join(p, "sessions"))
		}
	}
	if len(roots) == 0 {
		codeHome := strings.TrimSpace(os.Getenv("KIMI_CODE_HOME"))
		if !filepath.IsAbs(codeHome) || strings.ContainsRune(codeHome, filepath.ListSeparator) {
			codeHome = filepath.Join(home, ".kimi-code")
		}
		roots = []string{filepath.Join(home, ".kimi", "sessions"), filepath.Join(codeHome, "sessions")}
	}
	return strings.Join(roots, string(os.PathListSeparator))
}

// HistoryRootLive reports whether a history root exists. Only Kimi's root is a
// path list; it is live when any listed store is.
func HistoryRootLive(multi bool, root string) bool {
	if multi {
		for _, r := range filepath.SplitList(root) {
			if detect.LocalRoot(r) {
				return true
			}
		}
		return false
	}
	return detect.LocalRoot(root)
}

// Keep the legacy root and its cache identity stable when the optional store appears.
func grokAgentRoot(root string) string {
	return filepath.Join(filepath.Dir(root), "agent-host", "sessions")
}

// HistoryToolRootLive is HistoryRootLive after consent: for Antigravity it also checks that a
// conversation folder or a profile parent folder exists, which lists nothing; Copilot is live with
// either its session-state store or its OTel export (macrev2-1386-1). Call it only for an admitted tool.
func HistoryToolRootLive(tool, root string) bool {
	if tool == "copilot" || tool == toolid.Grok {
		return HistoryDetected(tool, root)
	}
	if tool == antigravityTool {
		return detect.AntigravityHistoryFolder(root)
	}
	return HistoryRootLive(tool == "kimi", root)
}

// HistoryDetected is the live check the diagnostics and the reader share: Kimi is detected when
// any listed store exists; Gemini only when its own sign-in file or chat history exists, because
// Google Antigravity also creates ~/.gemini (G3-104); every other tool needs its root directory.
func HistoryDetected(tool, root string) bool {
	switch tool {
	case "kimi":
		return HistoryRootLive(true, root)
	case toolid.Grok:
		return detect.LocalRoot(root) || detect.LocalRoot(grokAgentRoot(root))
	case "copilot":
		return detect.LocalRoot(root) || detect.LocalRoot(filepath.Join(root, "..", "otel"))
	case antigravityTool:
		// Presence of the tool's own directory or of a conversation folder, the same signals
		// detection uses; nothing is listed.
		return detect.LocalRoot(filepath.Join(root, ".gemini", "antigravity")) || detect.AntigravityHistoryFolder(root)
	case "gemini":
		// The reader's own path check (no symlink anywhere on the path) applies to the root first.
		if safePath(root, true) != nil {
			return false
		}
		if safePath(filepath.Join(root, "tmp"), true) == nil {
			return true
		}
		info, err := os.Lstat(filepath.Join(root, "oauth_creds.json"))
		return err == nil && info.Mode().IsRegular()
	}
	return detect.LocalRoot(root)
}

// ProductionHistoryAccess resolves consent and a compiled local root. It reads
// no source content. Read-only callers never create an installation key.
func ProductionHistoryAccess(home, tool string, createKey bool) (string, HistoryAccess) {
	return ProductionHistoryAccessWithAdmission(home, tool, createKey, consent.Capture())
}

// ProductionHistoryAccessWithAdmission captures no second permission state.
// StillValid and Publish are live revocation fences, including for read-only caches.
func ProductionHistoryAccessWithAdmission(home, tool string, createKey bool, admission consent.Admission) (string, HistoryAccess) {
	return productionHistoryAccess(home, tool, createKey, false, admission)
}

func productionHistoryAccess(home, tool string, createKey, ephemeralKey bool, admission consent.Admission) (string, HistoryAccess) {
	state, mode := admission.State(), admission.Mode()
	record, decided := state.Tools[tool]
	setting, err := loadSetting(SettingsPath(home))
	legacy := err == nil && ((tool == "gemini" && setting.Enabled) || (tool == "qwen" && setting.Qwen))
	allowed := legacy && !state.RequireConsent
	if decided || state.ScopeDecided(tool, consent.Local) {
		allowed = state.Allows(tool, consent.Local, mode)
	}
	// Antigravity local history needs its own recorded scope decision: a quota-only grant of the
	// tool, or no decision at all, reads nothing and lists nothing (macrevb-1442-1).
	if tool == antigravityTool && !state.ScopeDecided(tool, consent.Local) {
		allowed = false
	}
	// The original per-source local opt-out remains a veto even when the shared
	// record still permits this tool's independent account reader.
	if err == nil && ((tool == "gemini" && !setting.Enabled) || (tool == "qwen" && !setting.Qwen)) {
		allowed = false
	}
	scope := state.ScopeFor(tool, consent.Local)
	a := HistoryAccess{Admission: state.CaptureStamp(scope), CaptureAllowed: func(stamp *consent.CaptureStamp) bool { return state.CaptureAllowed(stamp, scope) }, Allowed: allowed, Denied: decided && record.DeniedSources[consent.Local], Privacy: mode}
	if (tool == "gemini" && os.Getenv("MODELPLAN_GEMINI") == "off") || (tool == "qwen" && os.Getenv("MODELPLAN_QWEN") == "off") {
		a.Privacy = consent.Off
		mode = consent.Off
	}
	root := productionHistoryRoot(home, tool)
	if !allowed || mode == consent.Off || os.Getenv("MODELPLAN_HISTORY") == "off" || (tool != "kimi" && !HistoryToolRootLive(tool, root)) {
		return root, a
	}
	live := HistoryRootLive(tool == "kimi", root)
	if tool == "copilot" || tool == toolid.Grok {
		live = true // HistoryToolRootLive above admitted either store.
	}
	if !live && tool != "kimi" {
		return root, a
	}
	if live && (err != nil || setting.Key == "") && createKey {
		if setSource(home, "identity", true) == nil {
			setting, err = loadSetting(SettingsPath(home))
		}
	}
	if ephemeralKey && (errors.Is(err, os.ErrNotExist) || (err == nil && setting.Key == "")) {
		// The diagnostic needs only temporary keyed references; production can
		// create its own installation identity on the next ordinary refresh.
		a.Key = make([]byte, 32)
		if _, err := rand.Read(a.Key); err != nil {
			return root, HistoryAccess{}
		}
	} else {
		if err != nil {
			return root, a
		}
		a.Key, _ = hex.DecodeString(setting.Key)
	}
	if len(a.Key) == 32 {
		a.ProfileRef = historyHash(a.Key, "production/profile", tool+"\x00"+root)
		if tool == "kimi" {
			a.kimiProfiles = kimiPreviousProfiles(root, a.Key)
		}
	}
	fence := state.Fence()
	a.StillValid = func() bool {
		current, effective := consent.Current()
		if tool == "gemini" || tool == "qwen" {
			selected, err := loadSetting(SettingsPath(home))
			if err != nil || (tool == "gemini" && !selected.Enabled) || (tool == "qwen" && !selected.Qwen) {
				return false
			}
		}
		return current.Fence() == fence && effective != consent.Off && os.Getenv("MODELPLAN_HISTORY") != "off"
	}
	a.Publish = func(write func() error) error { return consent.Publish(fence, write) }
	return root, a
}

func ProductionHistory(home, cache, tool string, readOnly bool, now time.Time) HistoryResult {
	if readOnly {
		_, a := ProductionHistoryAccess(home, tool, false)
		return ReadHistoryCache(cache, tool, a, now)
	}
	return RefreshProductionHistory(context.Background(), home, cache, tool, now)
}

// RefreshProductionHistory is the foreground, cancellable production count read.
func RefreshProductionHistory(ctx context.Context, home, cache, tool string, now time.Time) HistoryResult {
	unlock, err := consent.ReaderLockContext(ctx)
	if err != nil {
		_, a := ProductionHistoryAccess(home, tool, false)
		return ReadHistoryCache(cache, tool, a, now)
	}
	defer unlock()
	root, a := ProductionHistoryAccess(home, tool, true)
	return RefreshHistory(ctx, tool, root, cache, a, now)
}

func ProductionHistories(home, cache string, readOnly bool, now time.Time) []HistoryResult {
	return RefreshProductionHistories(context.Background(), home, cache, readOnly, now)
}

// RefreshProductionHistories carries the caller's read intent through the sweep.
func RefreshProductionHistories(ctx context.Context, home, cache string, readOnly bool, now time.Time) []HistoryResult {
	return productionHistories(ctx, home, cache, readOnly, now, consent.Capture())
}

func ProductionHistoriesWithAdmission(home, cache string, readOnly bool, now time.Time, admission consent.Admission) []HistoryResult {
	return productionHistories(context.Background(), home, cache, readOnly, now, admission)
}

func productionHistories(ctx context.Context, home, cache string, readOnly bool, now time.Time, admission consent.Admission) []HistoryResult {
	state := admission.State()
	out := []HistoryResult{}
	for _, tool := range HistoryProviders() {
		// Gemini/Qwen retain their existing explicitly opted-in feed; do not add a
		// second measurement of those same records to desktop totals.
		if readOnly && (tool == "gemini" || tool == "qwen") {
			continue
		}
		_, access := ProductionHistoryAccessWithAdmission(home, tool, false, admission)
		if _, decided := state.Tools[tool]; decided || access.Allowed {
			if readOnly {
				out = append(out, ReadHistoryCache(cache, tool, access, now))
			} else {
				out = append(out, RefreshProductionHistory(ctx, home, cache, tool, now))
			}
		}
	}
	return out
}

func ProductionHistoryDue(home, cache string, now time.Time) bool {
	for _, tool := range HistoryProviders() {
		root, a := ProductionHistoryAccess(home, tool, false)
		if !a.Allowed || a.Privacy == consent.Off || os.Getenv("MODELPLAN_HISTORY") == "off" || !HistoryToolRootLive(tool, root) {
			continue
		}
		if len(a.Key) != 32 {
			return true
		}
		r := ReadHistoryCache(cache, tool, a, now)
		if !now.Before(r.NextAttemptAt) {
			return true
		}
	}
	return false
}

// ForgetProductionHistory removes all of this tool's derived profile captures,
// preserving its shared request gate and the installation identity key.
func ForgetProductionHistory(cache, tool string) error {
	unlock, err := consent.ReaderLock()
	if err != nil {
		return err
	}
	defer unlock()
	return ForgetProductionHistoryLocked(cache, tool)
}

// ForgetProductionHistoryGuarded is ForgetProductionHistory for a retried obligation: guard is
// checked while the reader lock is held, before anything is removed (macrevb-1218-5).
func ForgetProductionHistoryGuarded(cache, tool string, guard consent.EraseGuard) error {
	unlock, err := consent.ReaderLockWait()
	if err != nil {
		return err
	}
	defer unlock()
	if err := guard.Check(); err != nil {
		return err
	}
	return ForgetProductionHistoryLocked(cache, tool)
}

// ForgetProductionHistoryLocked is the same purge for callers already holding
// consent.ReaderLock, such as quota.ForgetTool. It still acquires the engine's
// own lock and preserves the shared reservation and installation identity key.
func ForgetProductionHistoryLocked(cache, tool string) error {
	if tool == "claude" {
		tool = projectionTool
	} else if _, ok := historyDepths[tool]; !ok && tool != "opencode" {
		return nil
	}
	_, lockPath := historyGatePaths(cache, tool)
	if _, err := os.Stat(filepath.Dir(lockPath)); os.IsNotExist(err) {
		return nil
	}
	unlock, ok := consent.TryCacheLock(lockPath)
	if !ok {
		return errors.New("local history refresh must finish before cleanup")
	}
	defer unlock()
	entries, err := os.ReadDir(filepath.Join(cache, "observed"))
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if owner, valid := HistoryCacheTool(entry.Name()); valid && owner == tool {
			if err := os.Remove(filepath.Join(cache, "observed", entry.Name())); err != nil {
				return errors.New("local history cleanup unavailable")
			}
		}
	}
	return nil
}

// CheckUsage runs the production history decoder with a fresh, in-memory
// checkpoint; cache is read only for the verified publication's model aliases.
// The caller receives only session counts and observed model IDs.
func CheckUsage(ctx context.Context, home, cache, tool string, now time.Time, admission consent.Admission) (int, []string, string) {
	if admission.CleanupPending(tool) || admission.CleanupPending(tool+".local_history") || !consent.CurrentFence(admission.Fence()) {
		return 0, nil, "SKIP"
	}
	root, access := productionHistoryAccess(home, tool, false, true, admission)
	if !access.Allowed || access.Privacy == consent.Off || os.Getenv("MODELPLAN_HISTORY") == "off" {
		return 0, nil, "SKIP"
	}
	if !historyDiscoveryAllowed(access.StillValid) || !HistoryToolRootLive(tool, root) {
		return 0, nil, "SKIP"
	}
	if blocked := historyAdmission(tool, access); blocked != "" {
		if blocked == "privacy_blocked" {
			return 0, nil, "FAIL"
		}
		return 0, nil, "SKIP"
	}
	cutoff := now.AddDate(0, 0, -30)
	sessions, models := map[string]bool{}, map[string]bool{}
	status := ""
	if tool == geminiTool.source || tool == qwenTool.source {
		historyTool := geminiTool
		if tool == qwenTool.source {
			historyTool = qwenTool
		}
		result := readHistoryWindow(home, now, historyTool, cutoff, access.StillValid)
		status = result.Status
		if status == "empty" {
			status = "ok"
		}
		for _, session := range result.Sessions {
			sessions[session.Ref] = true
		}
		for _, row := range result.Rows {
			if row.Model != "" && row.Model != "unknown" {
				models[row.Model] = true
			}
		}
	} else if tool == antigravityTool {
		access.agLabels = agLoadPublishedLabels(cache)
		result := readAntigravityUsage(ctx, antigravityDatabases(root, access.StillValid), access, now, 30)
		status = result.Availability
		for _, session := range result.Sessions {
			if !session.ObservedAt.Before(cutoff) {
				sessions[session.SessionRef] = true
			}
		}
		for _, row := range result.Rows {
			if row.Model != "" {
				models[row.Model] = true
			}
		}
	} else {
		var state historyState
		result := refreshHistory(ctx, tool, root, "", access, now, nil, &state)
		status = result.Availability
		var grokCounted func(historyStored) bool
		if tool == toolid.Grok {
			grokCounted = historyGrokCounted(state)
		}
		emit := func(entry historyStored) {
			if entry.At.IsZero() || entry.At.Before(cutoff) || entry.At.After(now) {
				return
			}
			if grokCounted != nil && !grokCounted(entry) {
				return
			}
			if entry.diagnosticSession != "" {
				sessions[entry.diagnosticSession] = true
			}
			if entry.Model != "" {
				models[entry.Model] = true
			}
		}
		if tool == toolid.Copilot {
			for _, entry := range reconcileCopilot(state.Entries) {
				emit(entry)
			}
		} else {
			entries := state.Entries
			if tool == toolid.Kimi {
				var partial bool
				entries, partial = kimiLedger(entries, cutoff, now)
				if partial && status == "ok" {
					status = "partial"
				}
			}
			for _, entry := range entries {
				emit(entry)
			}
		}
	}
	if consent.Capture().Fence() != admission.Fence() {
		return 0, nil, "SKIP"
	}
	if status == "not_detected" || status == "consent_required" || status == "off" {
		return 0, nil, "SKIP"
	}
	result := ""
	if status != "ok" {
		result = "FAIL"
	}
	ids := make([]string, 0, len(models))
	for id := range models {
		ids = append(ids, id)
	}
	return len(sessions), ids, result
}
