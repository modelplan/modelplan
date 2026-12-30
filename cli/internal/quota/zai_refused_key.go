// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// #2986: a GLM key the provider refused (401 or 403) no longer hides a source that may work. The
// verdict is kept for exactly the key that was refused, so a replaced key, a rewritten provider or settings
// file or another environment key is asked again. The refused key stays saved and is only passed over while another
// source the user allowed can be read; with none, it stays the route and reports its refusal.
//
// Token Monitor keeps a login's data when the API key fails (src/shared/providers/zai/limits.js@b16bdcb5,
// fetchZaiLimits: both lanes run, a key error does not discard the OAuth lane). ModelPlan reads one source at a
// time, so the refused key gives way instead.

// zaiRefusedKeysPath holds, per key route, a keyed hash or a counter that names the refused key's revision.
// It never holds a key, a path or anything read from another tool's file.
func zaiRefusedKeysPath(cache string) string {
	return filepath.Join(cache, "observed", "zai-refused-keys.json")
}

type zaiRefusedKey struct {
	Revision string    `json:"revision"`
	Code     string    `json:"code"`
	At       time.Time `json:"at"`
}

type zaiRefusedKeys struct {
	SchemaVersion int                      `json:"schemaVersion"`
	Routes        map[string]zaiRefusedKey `json:"routes"`

	cache string
}

const zaiRefusedDomain = "zai-refused-key"

func loadZaiRefusedKeys(cache string) zaiRefusedKeys {
	empty := zaiRefusedKeys{SchemaVersion: 1, Routes: map[string]zaiRefusedKey{}, cache: cache}
	if cache == "" {
		return empty
	}
	b, status := readBounded(zaiRefusedKeysPath(cache), 4<<10)
	r := empty
	if status != "" || json.Unmarshal(b, &r) != nil || r.SchemaVersion != 1 || r.Routes == nil {
		return empty
	}
	return r
}

func zaiKeyRefusal(code string) bool { return code == "http_401" || code == "http_403" }

// pasted: the key saved now is the one that was refused. Save, Replace and Remove move its generation.
func (r zaiRefusedKeys) pasted() bool {
	k, ok := r.Routes[routeZaiManualKey]
	return ok && k.Revision == manualKeyRevision(manualKeyGenerations(r.cache)[zaiVendor])
}

// A saved key can pass its test without changing generation or the quota cache.
func (r zaiRefusedKeys) matchesPastedRefusal(e codexbarEntry) bool {
	k := r.Routes[routeZaiManualKey]
	return k.Revision == manualKeyRevision(e.ManualKeyGeneration) && k.Code == e.ErrorCode
}

// providerFile: ZCode's provider file is the very revision whose key was refused. Metadata only.
func (r zaiRefusedKeys) providerFile(path string) bool {
	return r.file(routeZCodeProviderFile, path)
}

// claudeSettings: Claude Code's settings file is the very revision whose key was refused. Metadata only.
func (r zaiRefusedKeys) claudeSettings(path string) bool { return r.file(routeZaiClaudeSettings, path) }

func (r zaiRefusedKeys) file(route, path string) bool {
	k, ok := r.Routes[route]
	stamp := ""
	if ok {
		stamp = readerFileRevision(path)
	}
	return stamp != "" && k.Revision != "" && k.Revision == lookupReaderHash(r.cache, zaiRefusedDomain, path+"\x00"+stamp)
}

// environment: value is the refused environment key. An unset variable holds no key.
func (r zaiRefusedKeys) environment(value string) bool {
	k, ok := r.Routes[routeZaiEnvKey]
	value = strings.TrimSpace(value)
	return ok && value != "" && k.Revision != "" && k.Revision == lookupReaderHash(r.cache, zaiRefusedDomain, value)
}

func manualKeyRevision(generation uint64) string {
	return "generation:" + strconv.FormatUint(generation, 10)
}

// zaiKeyAttempt names the key one read is about to send, before it is sent.
type zaiKeyAttempt struct{ route, revision string }

// zaiKeyAttemptFor: the caller holds the consent reader lock and has selected a key route.
func zaiKeyAttemptFor(p Paths, keyEnv string, generation uint64) zaiKeyAttempt {
	a := zaiKeyAttempt{route: zaiAdapter{}.SelectedRoute(p)}
	switch a.route {
	case routeZaiManualKey:
		a.revision = manualKeyRevision(generation)
	case routeZCodeProviderFile, routeZaiClaudeSettings:
		g, _ := p.ReaderAccessGrant(zaiVendor)
		if stamp := readerFileRevision(g.ConfigSource.SettingsPath); stamp != "" {
			a.revision = readerHash(p.Cache, zaiRefusedDomain, g.ConfigSource.SettingsPath+"\x00"+stamp)
		}
	case routeZaiEnvKey:
		a.revision = readerHash(p.Cache, zaiRefusedDomain, strings.TrimSpace(os.Getenv(keyEnv)))
	}
	return a
}

// zaiKeyAnswer says whether the provider answered this very read and with which failure code ("" when it accepted
// the key). A configured route keeps that fact in its own state; a cached or deferred result is no answer.
func zaiKeyAnswer(cache, route string, o *zaiReadObservation, e codexbarEntry, now time.Time) (bool, string) {
	if route == routeZCodeProviderFile || route == routeZaiClaudeSettings {
		s := loadZaiConfigState(cache)
		if s.Refresh == nil || s.Refresh.Dispatched == nil || !*s.Refresh.Dispatched || s.Refresh.At == nil || !s.Refresh.At.Equal(now) {
			return false, ""
		}
		return true, strings.TrimPrefix(s.Refresh.Result, "ok")
	}
	if o == nil || !o.dispatched {
		return false, ""
	}
	if e.Status == "ok" {
		return true, ""
	}
	return true, ReaderErrorCode(e.ErrorCode)
}

// recordZaiKeyAnswer keeps a refusal and drops it when the provider accepted a key of that route. Any other
// failure proves nothing about the key. The caller holds lockManualKeys.
func recordZaiKeyAnswer(cache string, a zaiKeyAttempt, code string, now time.Time) error {
	if a.revision == "" || code != "" && !zaiKeyRefusal(code) {
		return nil
	}
	r := loadZaiRefusedKeys(cache)
	kept, had := r.Routes[a.route]
	if code == "" {
		if !had {
			return nil
		}
		delete(r.Routes, a.route)
	} else {
		if had && kept.Revision == a.revision && kept.Code == code {
			return nil
		}
		r.Routes[a.route] = zaiRefusedKey{Revision: a.revision, Code: code, At: now.UTC()}
	}
	b, err := json.Marshal(r)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(zaiRefusedKeysPath(cache)), 0o700); err != nil {
		return err
	}
	return writeAtomic(zaiRefusedKeysPath(cache), append(b, '\n'))
}

// savedKeyRefusedCode names the credential in the failure itself, so every surface gives one reason and one step
// (replace or remove the key) without asking which source the row read. Caches and the black box keep http_401.
const savedKeyRefusedCode = "saved_key_refused"

// savedKeyWaitsCode: nothing is read until the user decides about a possible older saved key (#4291).
const savedKeyWaitsCode = "saved_key_waits"

// savedKeyFailure is the failure code a row shows when the pasted key was the source of the failed read.
func savedKeyFailure(code string) string {
	if zaiKeyRefusal(code) {
		return savedKeyRefusedCode
	}
	return code
}

// applySavedKeyRefusal: the GLM or DeepSeek row failed on the pasted key itself, the one saved now, and no other
// source took over. A key found on this Mac and ZCode's sign-in keep their own codes. A saved entry without a usable
// key has the same cause and the same step for every provider: replace or remove it.
func applySavedKeyRefusal(r *Report, p Paths) {
	for i := range r.Sources {
		s := &r.Sources[i]
		provider := strings.TrimPrefix(s.Source, "native:")
		if s.Status != "off" && !p.diagnosticsOnly && !(provider == zaiVendor && (p.ZaiPastedKeyPassed || zcodeLoginRoute(p, provider))) &&
			ManualKeyUnusable(p.Cache, provider) {
			s.Status, s.Reason, s.ErrorCode = "unavailable", savedKeyRefusedCode, savedKeyRefusedCode
			continue
		}
		zai := s.Source == "native:"+zaiVendor && zaiKeyRefusal(s.ErrorCode) && (zaiAdapter{}).SelectedRoute(p) == routeZaiManualKey && loadZaiRefusedKeys(p.Cache).pasted()
		if zai || s.Source == "native:"+deepseekVendor && s.ErrorCode == "http_401" && pastedKeyRefused(p.Cache, deepseekVendor) {
			s.ErrorCode = savedKeyFailure(s.ErrorCode)
			s.Reason = s.ErrorCode
		}
	}
}

// pastedKeyRefused: the latest reading of provider was refused (401), and it was made with the pasted key saved now.
func pastedKeyRefused(cache, provider string) bool {
	s := loadNative(cache)
	if s == nil || !ManualKeyPresent(cache, provider) {
		return false
	}
	for _, e := range s.Providers {
		if e.Provider == provider {
			return e.ErrorCode == "http_401" && pastedKeyReading(cache, provider, e)
		}
	}
	return false
}

// zcodeLoginReady: ZCode's sign-in can be read without asking anything more: its own scope and its Keychain
// choice are both allowed and its files are there. Only then does it take over from a refused key.
func zcodeLoginReady(home string, state consent.State, mode string) bool {
	scope := consent.ScopeZaiAccountUsageSavedLogin
	return home != "" && mode == consent.Automatic && state.AllowsScope(scope, mode) &&
		state.ScopeKeychainStatus(scope, mode) == "allowed" && ZCodeLoginPresent(home) && detect.LocalRoot(ZCodeLoginDir(home))
}

// zaiRecordHoldsRoute: the recorded GLM decision names a source that keeps the route from ZCode's sign-in. The
// default variable's name alone is no source while that variable is unset and no key was pasted
// (zaiStaleDefaultKeyEnv); neither is an environment key the provider refused.
func zaiRecordHoldsRoute(r consent.Record, refused zaiRefusedKeys, pasted func() bool) bool {
	if !zaiRecordChoseSource(r) {
		return false
	}
	if refused.claudeSettings(zaiChosenClaudeSettings(r)) {
		return pasted()
	}
	envRefused := r.KeyEnv != "" && len(r.Profiles) == 0 && (r.Backend == "" || r.Backend == BackendNative) && refused.environment(os.Getenv(r.KeyEnv))
	return !zaiStaleDefaultKeyEnv(r) && !envRefused || pasted()
}

// zaiClaudeSettingsPath is the one settings file the Claude Code source reads, "" when there is no such profile.
func zaiClaudeSettingsPath() string {
	profiles := claudeProfiles()
	if len(profiles) != 1 {
		return ""
	}
	return filepath.Join(profiles[0].Root, "settings.json")
}

// zaiChosenClaudeSettings is that file when the recorded GLM decision names it as the source, else "".
func zaiChosenClaudeSettings(r consent.Record) string {
	if r.Backend != BackendNative || r.KeyEnv != "" || len(r.Profiles) != 1 || r.Profiles[0] != toolid.ClaudeCodeSource {
		return ""
	}
	return zaiClaudeSettingsPath()
}

// zaiClaudeKeyGivesWay: the chosen Claude Code settings key was refused and ModelPlan's own files name no other GLM
// source beside that choice, so it no longer keeps the route from an allowed sign-in. `connect --profile claude-code`
// writes a native entry without a variable: that entry is the choice itself. An unreadable file counts as another
// source. Nothing of another tool is opened.
func zaiClaudeKeyGivesWay(p Paths, state consent.State, refused zaiRefusedKeys) bool {
	r, decided := state.Tools[zaiVendor]
	if !decided || !r.Allowed || !refused.claudeSettings(zaiChosenClaudeSettings(r)) {
		return false
	}
	entries, err := LoadConnections(p.ConnectionsFile)
	if err != nil {
		return false
	}
	for _, e := range entries {
		if e.Provider == zaiVendor {
			return e.Enabled && e.Backend == BackendNative && e.KeyEnv == ""
		}
	}
	return !slices.Contains(legacyCodexBar(p.CodexBarFile), zaiVendor)
}

// zaiRefusedPastedBesideDefault: the only GLM choice on record is the pasted key's own (the app records the default
// variable's name with it), and the provider refused that key. ZCode's own default key then applies as if
// no key had been entered.
func zaiRefusedPastedBesideDefault(p Paths, state consent.State) bool {
	r, decided := state.Tools[zaiVendor]
	return decided && r.Allowed && zaiRecordChoseSource(r) && zaiStaleDefaultKeyEnv(r) &&
		loadZaiRefusedKeys(p.Cache).pasted() && ManualKeyPresent(p.Cache, zaiVendor)
}

// passOverRefusedPastedKey decides whether this projection leaves the pasted key aside: it was refused, and the
// selected ZCode key, sign-in, Claude Code key or chosen environment key can be read under its own consent.
func passOverRefusedPastedKey(p *Paths, state consent.State, mode string) {
	p.ZaiPastedKeyPassed = false
	// The kept verdict comes first: with no refusal the key file is not opened here.
	refused := loadZaiRefusedKeys(p.Cache)
	if !refused.pasted() || !ManualKeyPresent(p.Cache, zaiVendor) {
		return
	}
	if g, ok := p.ReaderAccessGrant(zaiVendor); ok && g.ConfigSource != nil {
		path := g.ConfigSource.SettingsPath
		switch g.ConfigSource.Tool {
		case zcodeFileTool:
			p.ZaiPastedKeyPassed = !zcodeProviderCachedKeyless(p.Cache, path) && !refused.providerFile(path)
		case toolid.ClaudeCodeSource:
			p.ZaiPastedKeyPassed = !refused.claudeSettings(path)
		default:
			p.ZaiPastedKeyPassed = true
		}
		return
	}
	r, decided := state.Tools[zaiVendor]
	value := os.Getenv(r.KeyEnv)
	p.ZaiPastedKeyPassed = decided && r.Allowed && r.KeyEnv != "" && value != "" && !refused.environment(value) &&
		state.AllowsScope(consent.ScopeZaiAccountUsageAPIKey, mode)
}

// pastedKey is loadManualKeyChecked for the selected route: a refused GLM key that this projection passed over
// is not a source of any read, and no cached reading is judged by it.
func (p Paths) pastedKey(provider string) (ManualKey, bool, error) {
	if provider == zaiVendor && p.ZaiPastedKeyPassed {
		return ManualKey{}, false, nil
	}
	if ManualKeyProvider(provider) {
		state, mode := consent.Current()
		if p.diagnosticsOnly || !manualKeyReadAllowed(p.Cache, provider, state, mode) || p.Admission != nil &&
			(p.Admission.Fence() != state.Fence() || !manualKeyReadAllowed(p.Cache, provider, p.Admission.State(), p.Admission.Mode())) {
			if admission := admissionFor(p); !p.diagnosticsOnly && admission.Fence() == state.Fence() && p.manualKeyNeedsDecision(admission, provider) {
				return ManualKey{}, false, errManualKeyNeedsDecision
			}
			return ManualKey{}, false, nil
		}
	}
	return loadManualKeyChecked(p.Cache, provider)
}

// zaiPassedKeyRetryAt: the last read was refused for a key that is no longer the route. The source that took over
// is read a minute after it, not after the refused key's 30-minute wait.
func zaiPassedKeyRetryAt(p Paths, budget readerAttempt) (time.Time, bool) {
	if budget.AttemptAt == nil || budget.Route == "" || budget.Route == zaiSelectedSource(p) {
		return time.Time{}, false
	}
	refused := loadZaiRefusedKeys(p.Cache)
	home, _ := os.UserHomeDir()
	passed := false
	switch budget.Route {
	case zaiPastedKey:
		passed = refused.pasted()
	case zaiProviderFile: // ZCode's provider file and a Claude Code settings key share this source name
		passed = home != "" && refused.providerFile(ZCodeProviderConfig(home)) || refused.claudeSettings(zaiClaudeSettingsPath())
	case zaiDetectedKey:
		_, passed = refused.Routes[routeZaiEnvKey]
	}
	return budget.AttemptAt.Add(zcodeGenerationRetryFloor), passed
}

// ManualKeyRefusedNow: the key saved for provider now does not work: the provider refused it, or the entry holds no
// usable key.
func ManualKeyRefusedNow(dir, provider string) bool {
	if ManualKeyUnusable(dir, provider) {
		return true
	}
	if provider == deepseekVendor {
		return pastedKeyRefused(dir, provider)
	}
	return provider == zaiVendor && loadZaiRefusedKeys(dir).pasted() && ManualKeyPresent(dir, provider)
}

// acceptStoredManualKey drops the refusal after the user's own test of the saved key passed. The generation is
// the one the test was made with; a key saved meanwhile keeps its own state.
func acceptStoredManualKey(dir, provider string, generation uint64) {
	if provider != zaiVendor {
		return
	}
	unlock, err := lockManualKeys(dir)
	if err != nil {
		return
	}
	defer unlock()
	if manualKeyGenerations(dir)[provider] == generation {
		_ = recordZaiKeyAnswer(dir, zaiKeyAttempt{routeZaiManualKey, manualKeyRevision(generation)}, "", time.Now())
	}
}
