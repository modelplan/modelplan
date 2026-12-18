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
