// SPDX-License-Identifier: MIT
package quota

import (
	"os"
	"strconv"
	"strings"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// ReaderRouteDiagnostic is a metadata-only projection of a compiled route.
// The values are fixed codes. It never opens another tool's credential or ledger.
type ReaderRouteDiagnostic struct {
	Route    string `json:"route"`
	Scope    string `json:"scope"`
	Consent  string `json:"consent"`
	Presence string `json:"presence"`
	Admitted bool   `json:"admitted"`
	Reason   string `json:"reason"`
}

func routeDiagnostic(admission consent.Admission, route, scope string, present bool) ReaderRouteDiagnostic {
	state, mode := admission.State(), admission.Mode()
	fact := ReaderRouteDiagnostic{Route: route, Scope: scope, Consent: "unset", Presence: "absent", Reason: "not_detected"}
	if record, ok := state.Scopes[scope]; ok {
		switch {
		case !record.Allowed || state.ScopeDenied(scope):
			fact.Consent = "denied"
		case record.ConsentTextVersion != consent.TextVersion:
			fact.Consent = "outdated"
		default:
			fact.Consent = "granted"
		}
	}
	if present {
		fact.Presence = "present"
	}
	switch {
	case mode == consent.Off:
		fact.Reason = "privacy_off"
	case admission.CleanupPending(scope):
		fact.Reason = "cleanup_pending"
	case fact.Consent == "denied":
		fact.Reason = "consent_denied"
	case fact.Consent == "outdated":
		fact.Reason = "consent_outdated"
	case !state.AllowsScope(scope, mode):
		if mode == consent.Passive && state.AllowsScope(scope, consent.Automatic) {
			fact.Reason = "privacy_passive"
		} else {
			fact.Reason = "consent_required"
		}
	case !present:
		fact.Reason = "not_detected"
	default:
		fact.Admitted, fact.Reason = true, "ready"
	}
	return fact
}

// ZCodeRouteDiagnostics keeps the canonical Z.ai row while exposing the three
// independently scoped routes. Cached login failures are only considered under
// the same store and saved-login revocation watermark, and are labelled as last results.
func ZCodeRouteDiagnostics(p Paths) []ReaderRouteDiagnostic {
	admission := admissionFor(p)
	state, mode := admission.State(), admission.Mode()
	home, _ := os.UserHomeDir()
	keyScope := consent.ScopeZaiAccountUsageAPIKey
	keyPresent := false
	if state.AllowsScope(keyScope, mode) {
		keyPresent = ManualKeyPresent(p.Cache, "zai")
	}
	key := routeDiagnostic(admission, "pasted-key", keyScope, keyPresent)
	if !state.AllowsScope(keyScope, mode) && zaiManualKeyMayBePresent(p.Cache) {
		key.Presence = "unknown"
	}
	if key.Admitted {
		switch {
		case nativeOff():
			key.Admitted, key.Reason = false, "native_off"
		case !pastedGLMKeyRoute(p):
			key.Admitted, key.Reason = false, "not_selected"
		}
	}
	loginScope := consent.ScopeZaiAccountUsageSavedLogin
	login := routeDiagnostic(admission, "saved-login", loginScope, detect.ZCodeLoginPresent(home))
	if login.Admitted {
		switch {
		case nativeOff():
			login.Admitted, login.Reason = false, "native_off"
		case !detect.LocalRoot(ZCodeLoginDir(home)):
			login.Admitted, login.Reason = false, "file_unreadable"
		case state.ScopeKeychainStatus(loginScope, mode) != "allowed":
			login.Admitted, login.Reason = false, "keychain_required"
		case !zcodeLoginRoute(p, "zai"):
			login.Admitted, login.Reason = false, "not_selected"
		}
		if login.Reason == "ready" || login.Reason == "not_selected" {
			cached := loadZaiConfigState(p.Cache)
			prefix := state.StoreEpoch + ":" + strconv.FormatUint(state.Revoked[loginScope], 10) + ":zcode-login:"
			if cached.AttemptRoute == zaiSavedLogin && strings.HasPrefix(cached.AttemptGeneration, prefix) && cached.Availability == "expired_login" {
				login.Reason = "last_login_expired"
			}
		}
	}
	ledgerPresent := false
	if home != "" {
		info, err := os.Lstat(speed.ZCodeDB(home))
		ledgerPresent = err == nil && info.Mode().IsRegular()
	}
	history := routeDiagnostic(admission, "history", consent.ScopeZaiLocalHistory, ledgerPresent)
	if history.Admitted && os.Getenv("MODELPLAN_HISTORY") == "off" {
		history.Admitted, history.Reason = false, "history_off"
	}
	return []ReaderRouteDiagnostic{key, login, history}
}

// OpenCodeGoRouteDiagnostics projects the existing source priority and scoped
// permission results. The store probe is the existing presence-only detector;
// no credential values are read from OpenCode here.
func OpenCodeGoRouteDiagnostics(p Paths) []ReaderRouteDiagnostic {
	admission := admissionFor(p)
	state, mode := admission.State(), admission.Mode()
	keyScope, storeScope := consent.ScopeOpenCodeGoAccountUsageAPIKey, consent.ScopeOpenCodeGoAccountUsageOpenCodeStore
	keyEnv := openCodeGoKeyEnv(p)
	keyPresent := ManualKeyPresent(p.Cache, "opencodego")
	if openCodeGoKeyScopeAllowed(state, mode) {
		keyPresent = keyPresent || os.Getenv(keyEnv) != ""
	} else if keyEnv == opencodegoReader.KeyEnv {
		keyPresent = keyPresent || detect.Local().OpenCodeKeySet
	}
	key := routeDiagnostic(admission, "api-key", keyScope, keyPresent)
	if !keyPresent && !openCodeGoKeyScopeAllowed(state, mode) {
		key.Presence = "unknown"
	}
	store := routeDiagnostic(admission, "stored-key", storeScope, openCodeGoStorePresent())
	if mode == consent.Passive && store.Consent != "denied" {
		store.Admitted, store.Reason = false, "privacy_passive"
	}
	source := openCodeGoSource(p, keyEnv)
	selected := false
	if selections, err := Selections(p); err == nil {
		for _, selection := range selections {
			if selection.Provider == "opencodego" && selection.Backend == BackendNative && selection.Blocked == "" {
				selected = true
			}
		}
	}
	for _, fact := range []*ReaderRouteDiagnostic{&key, &store} {
		switch {
		case nativeOff():
			fact.Admitted, fact.Reason = false, "native_off"
		case mode == consent.Off:
			fact.Admitted, fact.Reason = false, "privacy_off"
		case selected && fact.Presence == "present" && ((fact.Route == "api-key" && (source == openCodeGoFromManual || source == openCodeGoFromEnv)) || (fact.Route == "stored-key" && source == openCodeGoFromStore)):
			fact.Admitted, fact.Reason = true, "ready"
		case fact.Admitted:
			fact.Admitted, fact.Reason = false, "not_selected"
		}
	}
	// OpenCode history has its own permission. A database's metadata says only
	// whether a potential local history source exists, never whether it has usage.
	home, _ := os.UserHomeDir()
	present := false
	if home != "" && state.AllowsScope(consent.ScopeOpenCodeGoLocalHistory, mode) {
		info, err := os.Lstat(speed.OpenCodeDB(home))
		present = err == nil && info.Mode().IsRegular()
	}
	history := routeDiagnostic(admission, "history", consent.ScopeOpenCodeGoLocalHistory, present)
	if !state.AllowsScope(consent.ScopeOpenCodeGoLocalHistory, mode) {
		history.Presence = "unknown"
	}
	if history.Admitted && os.Getenv("MODELPLAN_HISTORY") == "off" {
		history.Admitted, history.Reason = false, "history_off"
	}
	return []ReaderRouteDiagnostic{key, store, history}
}

func openCodeGoDiagnosticBlocked(p Paths, blocked string, routes []ReaderRouteDiagnostic) string {
	// Selections can overwrite native-off with the generic consent veto. The
	// actual native switch still wins, without changing admission or priority.
	if nativeOff() {
		return "unavailable:native_off"
	}
	if admissionFor(p).Mode() == consent.Off {
		return "unavailable:privacy_off"
	}
	if blocked != "reader-consent-or-privacy" && blocked != "no-key" && blocked != "" {
		return diagnosticBlocked(blocked)
	}
	for _, route := range routes[:2] {
		if route.Presence == "present" && route.Reason == "consent_required" {
			return "unavailable:consent_required"
		}
		if route.Presence == "present" && route.Reason == "privacy_passive" {
			return "unavailable:privacy_passive"
		}
	}
	if blocked == "reader-consent-or-privacy" || blocked == "" {
		for _, route := range routes[:2] {
			if route.Reason == "consent_outdated" {
				return "unavailable:consent_outdated"
			}
		}
		if routes[0].Reason == "consent_denied" && routes[1].Reason == "consent_denied" {
			return "unavailable:consent_denied"
		}
		return "unavailable:consent_required"
	}
	return diagnosticBlocked(blocked)
}
