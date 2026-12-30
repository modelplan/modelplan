// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/profile"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// ProductionPaths is the single CLI/App/hooks constructor for quota route selection.
// App activity consumes recorded route evidence through ZCodeActivityAttribution.
func ProductionPaths(cache, version string) Paths {
	p := ProductionPathsWithAdmission(cache, version, consent.Capture())
	// Existing refresh/worker callers reselect after taking reader locks. Only
	// an explicit snapshot attempt freezes selection; their gates stay live.
	p.Admission = nil
	return p
}

// ProductionPathsWithAdmission shares the command's permission input with every
// cache reader. ReaderGrant.StillValid and Publish deliberately remain live.
// CodexHome: where Codex keeps its session logs. Finding it reads nothing.
func CodexHome() string {
	if codex := os.Getenv("CODEX_HOME"); codex != "" {
		return codex
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".codex")
}

// ProductionWatchPaths only resolves the paths that the engine's metadata
// watcher needs. Reader selection stays on actual view and refresh operations.
func ProductionWatchPaths(cache string) Paths {
	home, _ := os.UserHomeDir()
	return Paths{Cache: cache, CodexHome: CodexHome(), LocalFile: profile.ConfigFile(home, "local.json"),
		CodexThread: os.Getenv("CODEX_THREAD_ID")}
}

func ProductionPathsWithAdmission(cache, version string, admission consent.Admission) Paths {
	return productionPaths(cache, version, admission, false)
}

// DiagnosticPaths applies the metadata-only policy before route discovery.
func DiagnosticPaths(cache, version string) Paths {
	return productionPaths(cache, version, consent.Capture(), true)
}

func productionPaths(cache, version string, admission consent.Admission, diagnosticsOnly bool) Paths {
	home, _ := os.UserHomeDir()
	p := ProductionWatchPaths(cache)
	p.diagnosticsOnly = diagnosticsOnly
	p.Admission, p.CLIVersion = &admission, version
	p.CodexBarFile = profile.ConfigFile(home, "codexbar.json")
	p.ConnectionsFile = profile.ConfigFile(home, "connections.json")
	p.ClaudeSession = os.Getenv("CLAUDE_CODE_SESSION_ID")
	p.ReaderAccess = &ReaderAccess{Grants: map[string]ReaderGrant{}}
	state, mode := admission.State(), admission.Mode()
	if mode == consent.Off || nativeOff() {
		return p
	}
	cat := loadReaderCatalogue(cache)
	routes := map[string]detect.Entry{}
	if cat != nil {
		for _, route := range cat.Detectors {
			routes[route.ProviderID] = route
		}
	}
	// Local session state is admitted independently of borrowed-login imports,
	// including in Passive mode. Construction remains read-only: no key creation.
	if record, exists := state.Tools["claude"]; exists && record.Allowed && record.ConsentTextVersion == consent.TextVersion && record.Backend == BackendNative && !record.BrowserSession && (record.ReaderID == "native:claude" || record.ReaderID == "native:claude-code") {
		route, known := routes["claude"]
		if !known || (route.Preferred == "native" && strings.HasPrefix(route.ReaderID, "native:") && detect.Compatible(version, route.MinCLI)) {
			root, access := localusage.ProductionHistoryAccessWithAdmission(home, "claude", false, admission)
			if access.Allowed && !access.Denied && access.Privacy != consent.Off && os.Getenv("MODELPLAN_HISTORY") != "off" && detect.LocalRoot(root) {
				fence, priorValid := state.Fence(), access.StillValid
				access.StillValid = func() bool {
					current, effective := consent.Current()
					return current.Fence() == fence && effective != consent.Off && !nativeOff() && os.Getenv("MODELPLAN_HISTORY") != "off" && (priorValid == nil || priorValid())
				}
				p.ClaudeSessionRoot, p.ClaudeSessionAccess = root, &access
			}
		}
	}
	if mode != consent.Automatic {
		return p
	}
	if g, ok := defaultClaudeGrant(state, mode, version, routes); ok {
		p.ReaderAccess.Grants["claude"] = g
	}
	p.ClaudeKeychainPending = claudeKeychainPending(state, mode, version, routes)
	for id, record := range state.Tools {
		n := nativeFor(id)
		if n == nil || !record.Allowed || record.ConsentTextVersion != consent.TextVersion || record.Backend != BackendNative || record.BrowserSession ||
			(record.ReaderID != "native:"+id && !(id == "claude" && record.ReaderID == "native:claude-code")) || !state.Allows(id, consent.Credential, mode) {
			continue
		}
		if route, exists := routes[id]; exists && (route.Preferred != "native" || !strings.HasPrefix(route.ReaderID, "native:") || !detect.Compatible(version, route.MinCLI)) {
			continue
		}
		fence := state.Fence()
		scope := state.ScopeFor(id, consent.Credential)
		// Generation keys retained readings; it ignores commits that only allow other paths (#3191)
		// or change only an extension scope (S2). Writes stay fenced by the full consent fence below.
		g := ReaderGrant{Admission: state.CaptureStamp(scope), CaptureAllowed: func(stamp *consent.CaptureStamp) bool { return state.CaptureAllowed(stamp, scope) }, Generation: state.RetainedReadingKey(scope), Region: record.Region,
			Publish: func(write func() error) error { return consent.Publish(fence, write) },
			StillValid: func() bool {
				current, effective := consent.Current()
				return effective == consent.Automatic && !nativeOff() && current.Fence() == fence
			}}
		if g.Region != "" && !contains(n.Regions, g.Region) {
			continue
		}
		if n.Managed != nil {
			// An explicitly selected environment-key route must remain an environment-
			// key route. Otherwise a present supported login is admitted locally.
			if record.KeyEnv != "" || id == toolid.Kimi && state.AllowsScope(consent.ScopeKimiAccountUsageAPIKey, mode) && KimiKeyEnv() != "" {
				continue
			}
			for _, profile := range n.Profiles() {
				if detect.LocalRoot(profile.Root) || (id == "cursor" && missingCursorProfile(profile.Root)) {
					g.Profiles = append(g.Profiles, profile)
				}
			}
			if len(g.Profiles) == 0 {
				continue
			}
			g.SavedLogin = true
			g.TokenRefresh = id == "gemini" && state.AllowsScope(consent.ScopeGeminiAccountUsageTokenRefresh, mode)
			if g.TokenRefresh {
				// A refreshed token is keyed to the full consent fence, so revoking or re-granting
				// the extension drops it even though the reading key stays (S2).
				g.TokenGeneration = fence.StoreEpoch + ":" + strconv.FormatUint(fence.Generation, 10)
			}
			g.KeychainConsent = state.KeychainStatus(id, mode)
			g.Keychain = g.KeychainConsent == "allowed"
			g.KeychainPriorGrant = g.Keychain
		}
		if id == "zai" && record.KeyEnv == "" && len(record.Profiles) == 1 {
			// Only a logical, locally selected source is accepted, never a path supplied
			// by catalogue data. OpenCode requires an explicit active-provider selector.
			switch record.Profiles[0] {
			case "claude-code":
				profiles := claudeProfiles()
				if len(profiles) == 1 && detect.LocalRoot(profiles[0].Root) {
					region := g.Region
					if region == "" {
						region = n.Regions[0]
					}
					g.ConfigSource = &ZaiConfigSource{Tool: "claude-code", SettingsPath: filepath.Join(profiles[0].Root, "settings.json"), Region: region}
					// As for ZCode's route, the login generation follows the settings file (size
					// and modification time; not read here), so a corrected key releases a held
					// "sign-in rejected" state at the next due read.
					if fi, err := os.Stat(g.ConfigSource.SettingsPath); err == nil {
						g.Generation += ":claude-code:" + strconv.FormatInt(fi.Size(), 10) + "." + strconv.FormatInt(fi.ModTime().UnixNano(), 10)
					}
				}
			}
		}
		p.ReaderAccess.Grants[id] = g
	}
	configured := glmSourceConfigured(p)
	beside := zaiRefusedPastedBesideDefault(p, state)
	if g, ok := defaultZCodeGrantBeside(home, state, mode, configured, beside); ok {
		p.ReaderAccess.Grants["zai"] = g
	} else if g, granted := p.ReaderAccess.Grants["zai"]; zcodeDefaultApplies(home, state, mode, configured) {
		// A bare legacy GLM allow (no key, profile or source, and no key in the environment) is
		// no route any reader can use; it must not hide the cause below (post-merge #711 (2)).
		bare := granted && g.ConfigSource == nil && state.Tools["zai"].KeyEnv == "" && os.Getenv(nativeFor("zai").KeyEnv) == ""
		// ZCode is there but keeps no provider file (a Desktop layout, the CLI community
		// package, or a sign-in that stores no plaintext key). No reader can run, so say so
		// instead of "not read yet" forever (G3-21, #711 (1)). Presence metadata only; nothing
		// inside the folders is opened.
		if _, err := os.Lstat(ZCodeProviderConfig(home)); (!granted || bare) && os.IsNotExist(err) && zcodePresent(home) {
			if bare {
				delete(p.ReaderAccess.Grants, "zai")
			}
			p.ZCodeNoProviderFile = true
		}
	}
	applyZCodeLogin(&p, home, state, mode, configured)
	p.ZaiSourceLinked = zaiSourceLinked(home, state, mode)
	passOverRefusedPastedKey(&p, state, mode)
	return p
}

// zaiSourceLinked: a sign-in or settings file that GLM could use is reached through a link, so
// zaiConfigFile refuses it. Discovery leaves such a source out, and without this fact the row asks
// for a key (#3081). Metadata only: no file is opened, and no path is kept.
func zaiSourceLinked(home string, state consent.State, mode string) bool {
	if home == "" || mode != consent.Automatic {
		return false
	}
	record, decided := state.Tools[zaiVendor]
	if decided && !record.Allowed {
		return false
	}
	if decided && len(record.Profiles) == 1 && record.Profiles[0] == toolid.ClaudeCodeSource {
		profiles := claudeProfiles()
		return len(profiles) == 1 && pathThroughLink(filepath.Join(profiles[0].Root, "settings.json"))
	}
	if decided && zaiRecordChoseSource(record) && !zaiStaleDefaultKeyEnv(record) {
		return false
	}
	dir := ZCodeLoginDir(home)
	for _, path := range []string{ZCodeProviderConfig(home), filepath.Join(dir, "setting.json"), filepath.Join(dir, "config.json"), filepath.Join(dir, "credentials.json")} {
		if pathThroughLink(path) {
			return true
		}
	}
	return false
}

// pathThroughLink: path exists and it, or a folder on the way to it, is a symbolic link; the same
// components zaiConfigFile refuses.
func pathThroughLink(path string) bool {
	if _, err := os.Lstat(path); err != nil || !filepath.IsAbs(path) {
		return false
	}
	for p := filepath.Clean(path); p != filepath.Dir(p); p = filepath.Dir(p) {
		if fi, err := os.Lstat(p); err == nil && fi.Mode()&os.ModeSymlink != 0 {
			return true
		}
	}
	return false
}

// applyZCodeLogin selects ZCode's QR-code sign-in (D369) when no admitted key or
// other chosen source takes precedence. Saved-login consent is off by default.
// Discovery inspects only file metadata.
func applyZCodeLogin(p *Paths, home string, state consent.State, mode string, configured bool) {
	// #2986: a key the provider refused does not hide a sign-in that is allowed and can be read now. Without such
	// a sign-in the key stays the route and its refusal the reason.
	refused, claudeGivesWay := zaiRefusedKeys{}, false
	if zcodeLoginReady(home, state, mode) {
		refused = loadZaiRefusedKeys(p.Cache)
		claudeGivesWay = zaiClaudeKeyGivesWay(*p, state, refused)
	}
	switch {
	case configured && !claudeGivesWay:
		p.ZCodeLoginRoute = "configured_source"
		return
	case home == "":
		p.ZCodeLoginRoute = "no_home"
		return
	case mode != consent.Automatic:
		p.ZCodeLoginRoute = "not_automatic"
		return
	case !ZCodeLoginPresent(home):
		// b8-owner-61 (3): ZCode's sign-in folder is there but one of its three files is not (ZCode
		// rewriting it, or signed out). Name the missing file; an established subscription reports it.
		p.ZCodeLoginRoute = zcodeLoginFilesMissing(home)
		if p.ZCodeLoginRoute != "" {
			if _, granted := p.ReaderAccess.Grants["zai"]; !granted {
				p.ZCodeLoginSkipped = "file_missing"
			}
		} else {
			p.ZCodeLoginRoute = "no_login"
		}
		return
	}
	// ZCode's provider-file key route comes first, unless that file (read under the key route's
	// own admission, which the default grant below carries) selects no key: an old file left by an
	// earlier ZCode must not hide the sign-in (G3-158).
	keyAllowed := state.AllowsScope(consent.ScopeZaiAccountUsageAPIKey, mode)
	staleProviderFile := false
	pasted := func() bool { return p.projectZaiManualKeyPresent() && !refused.pasted() }
	if _, err := os.Lstat(ZCodeProviderConfig(home)); keyAllowed && !os.IsNotExist(err) {
		g, granted := p.ReaderAccess.Grants["zai"]
		if granted && g.ConfigSource != nil {
			if !claudeGivesWay && (g.ConfigSource.Tool != "zcode" || !zcodeProviderCachedKeyless(p.Cache, ZCodeProviderConfig(home)) && !refused.providerFile(ZCodeProviderConfig(home))) {
				p.ZCodeLoginRoute = "provider_key_route"
				return
			}
			staleProviderFile = true
		}
	}
	if g, granted := p.ReaderAccess.Grants["zai"]; keyAllowed && granted && g.ConfigSource != nil && !staleProviderFile && !claudeGivesWay {
		p.ZCodeLoginRoute = "configured_key_route"
		return
	}
	if r, decided := state.Tools["zai"]; decided && (!r.Allowed || zaiRecordHoldsRoute(r, refused, pasted)) {
		p.ZCodeLoginRoute = "glm_decision"
		return
	}
	// Beside a Claude Code choice the environment key is no route of its own.
	if env := os.Getenv(nativeFor("zai").KeyEnv); keyAllowed && (env != "" && !refused.environment(env) && !claudeGivesWay || pasted()) {
		p.ZCodeLoginRoute = "env_or_pasted_key"
		return
	}
	if !detect.LocalRoot(ZCodeLoginDir(home)) {
		// b8-owner-61 (3): the sign-in folder is not a plain local folder (a link or another volume).
		p.ZCodeLoginRoute, p.ZCodeLoginSkipped = "login_dir_not_local", "file_unreadable"
		if pathThroughLink(ZCodeLoginDir(home)) {
			p.ZCodeLoginSkipped = "file_linked"
		}
		return
	}
	scope := consent.ScopeZaiAccountUsageSavedLogin
	// A bare GLM allow (no key, profile or source) is no route of its own here.
	delete(p.ReaderAccess.Grants, "zai")
	p.ZCodeNoProviderFile = false
	if !state.AllowsScope(scope, mode) {
		// Offer consent only for an undecided scope; a refusal stays refused (#1182 sampling).
		if state.ScopeDenied(scope) {
			p.ZCodeLoginDenied = true
			p.ZCodeLoginRoute = "consent_denied"
		} else {
			p.ZCodeLoginConsent = true
			p.ZCodeLoginRoute = "consent_undecided"
		}
		return
	}
	// D380 (macrev2-1162-1): every store waits for the scope's own Keychain choice. ZCode can bind a
	// store to the Keychain without its credential-source marker (enc:v2:os entries alone pin it,
	// zai-org/ZCode systemCredentialCipher.ts), and only opening credentials.json would tell, so no
	// private file is opened before that choice is Allow, marker or not. A 3.11-3.18 (enc:v1) store
	// is still read without any Keychain operation once the choice is Allow. Metadata only here: no
	// reader runs, so no failed attempt holds back the read that follows Allow.
	keychain := &ZCodeKeychain{Consent: state.ScopeKeychainStatus(scope, mode)}
	if keychain.Consent != "allowed" {
		p.ZCodeKeychainPending = keychain.Consent
		p.ZCodeLoginRoute = "keychain_" + keychain.Consent
		return
	}
	fence := state.Fence()
	dir := ZCodeLoginDir(home)
	cache := p.Cache
	// PRIV-07: state was captured before this projection; another process may withdraw the grant
	// (or its Keychain choice) at any moment. Every open of ZCode's sign-in files for the stamp and
	// every derived stamp write asks the store as it is now: same store, no revoke of this scope
	// since the capture, the scope and its Keychain choice still allowed in Automatic mode.
	revokedAt := state.Revoked[scope]
	admit := func() bool {
		current, effective := consent.Current()
		return effective == consent.Automatic && !nativeOff() && current.StoreEpoch == fence.StoreEpoch &&
			current.Revoked[scope] == revokedAt && current.AllowsScope(scope, effective) &&
			current.ScopeKeychainStatus(scope, effective) == "allowed"
	}
	loginStamp, loginSeal := zcodeLoginStampSeal(cache, dir, admit)
	if loginSeal == zcodeStampWithdrawn {
		p.ZCodeLoginRoute = "consent_withdrawn"
		return
	}
	if loginStamp == "" {
		// No installation key yet (or nothing to keep while ZCode writes its files): skip the route
		// for this projection rather than emit a generation that is not installation-keyed.
		// b8-owner-61 (3): never silently; an established subscription reports a fixed cause.
		p.ZCodeLoginRoute, p.ZCodeLoginSkipped = "login_stamp_unkeyed", "other"
		return
	}
	p.ZCodeLoginRoute = "selected"
	if strings.HasPrefix(loginStamp, zcodeUnresolved) {
		p.ZCodeLoginRoute = "selected_unresolved"
	}
	prefix := fence.StoreEpoch + ":" + strconv.FormatUint(state.Revoked[scope], 10) + ":zcode-login:"
	// Retained readings follow this scope's revocation watermark. Publishing still uses the
	// full fence, so any concurrent consent decision cancels an in-flight read.
	p.ReaderAccess.Grants["zai"] = ReaderGrant{Admission: state.CaptureStamp(scope), CaptureAllowed: func(stamp *consent.CaptureStamp) bool { return state.CaptureAllowed(stamp, scope) },
		Keychain: keychain.Consent == "allowed", KeychainConsent: keychain.Consent,
		Generation: prefix + loginStamp,
		Publish:    func(write func() error) error { return consent.Publish(fence, write) },
		StillValid: func() bool {
			current, effective := consent.Current()
			if effective != consent.Automatic || nativeOff() || current.Fence() != fence || !current.AllowsScope(scope, effective) || !ZCodeLoginPresent(home) {
				return false
			}
			// The sealed values are those the generation was built from. A file caught mid-write
			// keeps it: the completed write is judged by the next projection.
			_, seal := zcodeLoginStampSeal(cache, dir, admit)
			return seal == loginSeal || seal == "transient"
		},
		ConfigSource: &ZaiConfigSource{Tool: zcodeLoginTool, SettingsPath: dir, Keychain: keychain,
			// The read reports the account it opened. Its result is filed under that account's
			// generation, and only when that is the account this grant was built for (or, for a
			// Keychain-bound store the projection could not open, exactly the sealed values it saw).
			Resolved: func(login zcodeLogin) (string, string, bool) {
				stamp, seal := zcodeRememberSeal(cache, dir, login.sel, login.format, login.store, login.material, admit)
				if stamp == "" {
					return "", "", false
				}
				same := stamp == loginStamp || (loginStamp == zcodeUnresolved+loginSeal && seal == loginSeal)
				account := stamp
				if !login.identified {
					// D632 / ZC-3: a stamp named only by the plaintext key mirror is never a reference basis.
					account = ""
				}
				return readerGenerationID(prefix + stamp), account, same
			}}}
}

// zcodeLoginFilesMissing names the first of ZCode's three sign-in files that is missing when the
// sign-in folder itself exists ("login_file_missing:<name>"), or "" when there is no sign-in folder.
// Presence metadata only.
func zcodeLoginFilesMissing(home string) string {
	if home == "" {
		return ""
	}
	dir := ZCodeLoginDir(home)
	if fi, err := os.Lstat(dir); err != nil || !fi.IsDir() {
		return ""
	}
	for _, name := range []string{"setting.json", "config.json", "credentials.json"} {
		if fi, err := os.Lstat(filepath.Join(dir, name)); err != nil || !fi.Mode().IsRegular() {
			return "login_file_missing:" + name
		}
	}
	return ""
}

// zcodeRoots are ZCode's data folders, the same path signals detection lists for it
// (detect/catalogue.go): Desktop and CLI (~/.zcode), the CLI community package and the macOS
// support folder.
var zcodeRoots = []string{".zcode", ".local/share/zcode-community", ".local/share/zcode-cli", "Library/Application Support/ZCode"}

// ZCodePresent: one of ZCode's own data folders exists (zcodePresent). Presence metadata only.
func ZCodePresent(home string) bool { return zcodePresent(home) }

// zcodePresent: one of ZCode's own data folders exists. Presence metadata only.
func zcodePresent(home string) bool {
	if detect.LocalRoot(filepath.Join(detect.ZCodeDataBaseDir(home), ".zcode")) {
		return true
	}
	for _, rel := range zcodeRoots[1:] {
		if detect.LocalRoot(filepath.Join(home, filepath.FromSlash(rel))) {
			return true
		}
	}
	return false
}

// zcodeDefaultApplies: no explicit GLM decision, source or readers-off stands in the way of
// ZCode's own default route.
func zcodeDefaultApplies(home string, state consent.State, mode string, configured bool) bool {
	if r, decided := state.Tools["zai"]; decided && (!r.Allowed || zaiRecordChoseSource(r)) {
		return false
	}
	return !configured && home != "" && mode == consent.Automatic && state.AllowsScope(consent.ScopeZaiAccountUsageAPIKey, mode)
}

// defaultZCodeGrant: ZCode's own Coding Plan key route is on by default (owner decision
// 2026-11-06, G3-21) for a user who has made no ModelPlan decision about GLM. Construction
// only checks that ZCode's provider file is there; the file is opened at read time, under
// the reader lock, by the existing Z.ai configured-key reader. An explicit GLM decision
// (allow with another source, or deny) always takes precedence.
func defaultZCodeGrant(home string, state consent.State, mode string, configured bool) (ReaderGrant, bool) {
	return defaultZCodeGrantBeside(home, state, mode, configured, false)
}

// defaultZCodeGrantBeside: pastedRefused says the only recorded GLM choice is a pasted key the provider refused
// (zaiRefusedPastedBesideDefault). The key scope is still checked here and again at the read.
func defaultZCodeGrantBeside(home string, state consent.State, mode string, configured, pastedRefused bool) (ReaderGrant, bool) {
	if !zcodeDefaultApplies(home, state, mode, configured) &&
		!(pastedRefused && !configured && home != "" && mode == consent.Automatic && state.AllowsScope(consent.ScopeZaiAccountUsageAPIKey, mode)) {
		return ReaderGrant{}, false
	}
	file := ZCodeProviderConfig(home)
	if !detect.LocalRoot(filepath.Dir(filepath.Dir(file))) {
		return ReaderGrant{}, false
	}
	stamp := zcodeProviderRevision(file)
	if stamp == "" {
		return ReaderGrant{}, false
	}
	scope := consent.ScopeZaiAccountUsageAPIKey
	fence := state.Fence()
	return ReaderGrant{Admission: state.CaptureStamp(scope), CaptureAllowed: func(stamp *consent.CaptureStamp) bool { return state.CaptureAllowed(stamp, scope) },
		Generation: fence.StoreEpoch + ":" + strconv.FormatUint(state.Revoked[scope], 10) + ":zcode:" + stamp,
		Publish:    func(write func() error) error { return consent.Publish(fence, write) },
		StillValid: func() bool {
			current, effective := consent.Current()
			if effective != consent.Automatic || nativeOff() || current.Fence() != fence || !current.AllowsScope(scope, effective) {
				return false
			}
			return zcodeProviderRevision(file) == stamp
		},
		ConfigSource: &ZaiConfigSource{Tool: "zcode", SettingsPath: file}}, true
}

// zaiRecordChoseSource: a legacy GLM allow can be a bare tool grant from before ZCode's
// route existed; only a recorded key, profile or other backend is a choice of source.
func zaiRecordChoseSource(r consent.Record) bool {
	return r.KeyEnv != "" || len(r.Profiles) > 0 || (r.Backend != "" && r.Backend != BackendNative)
}

// zaiStaleDefaultKeyEnv (macrevb-1390-1): a GLM grant from before b8-owner-38 recorded the default environment-key
// name although that variable was unset (the app has none). That descriptor names no key that can be read, so it does
// not take the route from ZCode's QR-code sign-in unless a pasted key is also present.
// Another variable name, a profile or another backend stays a chosen source.
func zaiStaleDefaultKeyEnv(r consent.Record) bool {
	name := nativeFor("zai").KeyEnv
	return r.KeyEnv == name && len(r.Profiles) == 0 && (r.Backend == "" || r.Backend == BackendNative) &&
		os.Getenv(name) == ""
}

// glmSourceConfigured: a GLM (Z.ai) source the user already chose in connections.json or
// the legacy CodexBar file. It always wins over ZCode's default key; an unreadable
// connections file counts as configured (fail closed).
func glmSourceConfigured(p Paths) bool {
	entries, err := LoadConnections(p.ConnectionsFile)
	if err != nil {
		return true
	}
	for _, e := range entries {
		if e.Provider == "zai" {
			return true
		}
	}
	for _, provider := range legacyCodexBar(p.CodexBarFile) {
		if provider == "zai" {
			return true
		}
	}
	return false
}

// InteractiveReaders is only used by an explicit foreground refresh. Quiet
// detached refreshes and ordinary JSON/cache reads never use this policy.
func InteractiveReaders(p Paths) Paths {
	if p.ReaderAccess == nil {
		return p
	}
	copy := &ReaderAccess{Grants: map[string]ReaderGrant{}}
	for id, g := range p.ReaderAccess.Grants {
		g.Interactive = g.Keychain
		copy.Grants[id] = g
	}
	p.ReaderAccess = copy
	return p
}

func productionReaderContext(ctx context.Context, p Paths, provider string) context.Context {
	if p.ReaderAccess == nil {
		return ctx
	} // compatibility for explicit legacy callers
	g, ok := p.ReaderAccess.Grants[provider]
	valid := ok && (g.StillValid == nil || g.StillValid())
	generation := readerGenerationID(g.Generation)
	switch provider {
	case "copilot":
		return WithCopilotAccess(ctx, CopilotAccess{Admission: captureFor(p, provider, false), CaptureAllowed: g.CaptureAllowed, Allowed: valid, LoginGeneration: generation, StillValid: g.StillValid, Publish: g.Publish})
	case "antigravity":
		return WithAntigravityAccess(ctx, AntigravityAccess{Admission: captureFor(p, provider, false), CaptureAllowed: g.CaptureAllowed, Allowed: valid, LoginGeneration: generation, StillValid: g.StillValid, Publish: g.Publish})
	case "zai":
		zcodeRoute := g.ConfigSource != nil && (g.ConfigSource.Tool == "zcode" || g.ConfigSource.Tool == zcodeLoginTool)
		ctx = WithZaiConfigAccess(ctx, ZaiConfigAccess{Admission: captureFor(p, provider, false), CaptureAllowed: g.CaptureAllowed, Allowed: valid, LoginGeneration: generation, StillValid: g.StillValid, Publish: g.Publish, RereadOnMove: zcodeRoute,
			SignedInAgain: zcodeSignedInAgain(p, loadZaiConfigState(p.Cache))})
		if g.ConfigSource != nil {
			ctx = context.WithValue(ctx, zaiConfigSourceKey{}, *g.ConfigSource)
		}
	}
	return ctx
}

func readerGenerationID(generation string) string {
	sum := sha256.Sum256([]byte("modelplan/consent/" + generation))
	return hex.EncodeToString(sum[:])
}

func (p Paths) ReaderAccessGrant(provider string) (ReaderGrant, bool) {
	if p.ReaderAccess == nil {
		return ReaderGrant{}, false
	}
	g, ok := p.ReaderAccess.Grants[provider]
	return g, ok
}

// publishReaderCache fences each legacy reader's own sanitized state, not just
// the aggregate native snapshot. Attempt reservations remain provider scoped.
func publishReaderCache(publish func(func() error) error, save func() bool) bool {
	write := func() error {
		if !save() {
			return errors.New("reader cache unavailable")
		}
		return nil
	}
	if publish != nil {
		return publish(write) == nil
	}
	return write() == nil
}

func forgetProductionReaderState(cache, tool, scope string) error {
	if tool == "claude" {
		return localusage.ForgetProductionHistoryLocked(cache, tool)
	}
	if tool == "zai" {
		// b8-owner-6: the kept "provider file selects no key" verdict goes with the GLM readings.
		if err := os.Remove(zcodeKeylessPath(cache)); err != nil && !os.IsNotExist(err) {
			return err
		}
		// #2986: which key was refused is derived from the same reads.
		if err := os.Remove(zaiRefusedKeysPath(cache)); err != nil && !os.IsNotExist(err) {
			return err
		}
		// macrev2-1794: the deferral note goes with the readings it explains.
		if err := os.Remove(zaiDeferredPath(cache)); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	names := map[string]string{"copilot": "copilot-v1.json", "antigravity": "antigravity-v1.json", "zai": "zai-config-v1.json", "amp": "amp-v1.json"}
	name := names[tool]
	if name == "" {
		return nil
	}
	path := filepath.Join(cache, "observed", name)
	b, status := readBounded(path, 256<<10)
	if status == "missing" {
		return nil
	}
	var state map[string]json.RawMessage
	if status != "" || json.Unmarshal(b, &state) != nil {
		return errors.New("reader cache unavailable")
	}
	if zaiAccountScope(scope) && len(state["lastGood"]) > 0 {
		var good codexbarEntry
		if json.Unmarshal(state["lastGood"], &good) != nil {
			return errors.New("reader cache unavailable")
		}
		if good.Admission != nil && zaiAccountScope(good.Admission.Scope) && good.Admission.Scope != scope {
			return nil
		}
	}
	// Keep attempt/backoff and access Deny; remove captures only.
	for _, key := range []string{"lastGood", "pools", "observedAt", "goodGeneration"} {
		delete(state, key)
	}
	state["availability"] = json.RawMessage(`"consent_required"`)
	b, err := json.Marshal(state)
	if err != nil {
		return errors.New("reader cache unavailable")
	}
	return writeAtomic(path, b)
}

// claudeSessionsDue shares the production refresh entry point, while its actual
// reservation is the projection engine's local floor, never a quota/network gate.
func claudeSessionsDue(p Paths, now time.Time) bool {
	a := p.ClaudeSessionAccess
	if a == nil || !a.Allowed || a.Denied || a.Privacy == consent.Off || os.Getenv("MODELPLAN_HISTORY") == "off" || nativeOff() || p.ClaudeSessionRoot == "" || (a.StillValid != nil && !a.StillValid()) {
		return false
	}
	if len(a.Key) != 32 {
		return true
	}
	cached := localusage.ReadProjectionCache(p.Cache, "claude", *a, now)
	return !now.Before(cached.NextAttemptAt)
}

// The caller already holds consent's ReaderLock. Only this explicit refresh may
// create the shared local-history installation key; ProductionPaths never does.
func refreshProductionClaudeSessions(ctx context.Context, p Paths, now time.Time) bool {
	a := p.ClaudeSessionAccess
	if a == nil || !a.Allowed || a.Denied || a.Privacy == consent.Off || os.Getenv("MODELPLAN_HISTORY") == "off" || nativeOff() || p.ClaudeSessionRoot == "" || (a.StillValid != nil && !a.StillValid()) {
		return false
	}
	home, _ := os.UserHomeDir()
	root, access := localusage.ProductionHistoryAccess(home, "claude", true)
	if root != p.ClaudeSessionRoot || !access.Allowed || access.Denied {
		return false
	}
	RefreshClaudeSessions(ctx, root, p.Cache, access, now)
	return ctx.Err() == nil
}

// ReaderAdmitted reports the same cached grant gate used by production readers.
func ReaderAdmitted(p Paths, provider string) bool { _, ok := readerAllowed(p, provider); return ok }

// A presence-only grant may precede creation of Cursor's standard store. Admit
// that compiled missing location so refresh can report file_missing. Existing
// files, symlinks and permission failures remain inadmissible.
func missingCursorProfile(root string) bool {
	if !filepath.IsAbs(root) {
		return false
	}
	if _, err := os.Lstat(root); !os.IsNotExist(err) {
		return false
	}
	for parent := filepath.Dir(root); ; parent = filepath.Dir(parent) {
		info, err := os.Lstat(parent)
		if err == nil {
			return info.IsDir() && info.Mode()&os.ModeSymlink == 0
		}
		if !os.IsNotExist(err) || parent == filepath.Dir(parent) {
			return false
		}
	}
}
