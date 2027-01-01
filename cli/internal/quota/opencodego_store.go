// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/readers"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// D529 (owner 2026-12-01, amends D230 for OpenCode Go): when the OpenCode Go key exists only in
// OpenCode's own credential store, it may be read after the user allows
// consent.ScopeOpenCodeGoAccountUsageOpenCodeStore. The key is held in memory for the one pinned quota
// request and is never written to ModelPlan's storage, cache, report or logs. A key the user entered
// (D90) and OPENCODE_API_KEY both come first.
//
// Where OpenCode keeps it, as the reference apps read it:
//   - Token Monitor src/shared/providers/opencode/goApi.js@30cb21d1: $XDG_DATA_HOME/opencode/auth.json
//     (default ~/.local/share/opencode/auth.json), entry "opencode-go" = {"type":"api","key":"..."}.
//   - Pulse Docs/providers/opencode-go.md@1baba4b: a pasted key first, else OpenCode's auth.json.
//   - CodexBar Sources/CodexBarCore/Providers/OpenCodeGo/OpenCodeGoLocalUsageReader.swift@a26ca57b
//     (loadCLICredential): OpenCode V2's opencode.db (OPENCODE_DB honoured) credential table, active row,
//     value {"type":"key","key":"..."}; two active rows are ambiguous and read as none; once the database
//     has that table, the legacy auth.json is never used (a modern logout must not resurrect an old key).
//     ModelPlan reads only the 'opencode-go' integration's key (D529 is about the OpenCode Go key; the
//     generic 'opencode' login and OAuth rows are not read).

func openCodeGoStoreEnv() detect.Env {
	home, _ := os.UserHomeDir()
	return detect.Env{Home: home, DataHome: os.Getenv("XDG_DATA_HOME"), OpenCodeDB: os.Getenv("OPENCODE_DB")}
}

func openCodeGoDataDir() string {
	return openCodeGoStoreEnv().OpenCodeDataDir()
}

// openCodeGoStoredKey returns the active opencode-go key from OpenCode's store (the database when it has
// a credential table, as OpenCode V2 uses it; otherwise the legacy auth.json), or "" when there is none
// or it is not a plain key.
// Read-only: the database is read from a private temporary copy (detect.WithOpenCodeDBCopy, removed afterwards),
// opened mode=ro and query_only; nothing in OpenCode's directory is created or changed. Callers hold the value
// in memory for one request.
func openCodeGoStoredKey() string {
	env := openCodeGoStoreEnv()
	db, state := env.OpenCodeGoDatabase()
	if state == detect.OpenCodeStoreUsable {
		key, result := openCodeGoDBKey(db)
		if result != detect.OpenCodeStoreAbsent {
			return key
		}
	} else if state != detect.OpenCodeStoreAbsent {
		return ""
	}
	return openCodeGoAuthFileKey(filepath.Join(env.OpenCodeDataDir(), "auth.json"))
}

// openCodeGoDBKey uses the credential table alone when it exists (CodexBar loadCLICredential).
func openCodeGoDBKey(path string) (string, detect.OpenCodeStoreState) {
	// A private copy, removed afterwards: nothing in OpenCode's directory is created or changed (macrevb-1388-1).
	// The credential value leaves the copy only as this function's return value, held in memory by the caller.
	state := detect.OpenCodeStoreUnknown
	var values []string
	ok, err := detect.WithOpenCodeDBCopy(path, func(db *sql.DB) error {
		state = detect.OpenCodeCredentialTable(db)
		if state != detect.OpenCodeStoreUsable {
			return nil
		}
		rows, err := db.Query(`SELECT value FROM credential WHERE active = 1 AND integration_id = 'opencode-go' LIMIT 2`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var v sql.NullString
			if err := rows.Scan(&v); err != nil {
				return err
			}
			if !v.Valid {
				return errors.New("null credential")
			}
			values = append(values, v.String)
		}
		return rows.Err()
	})
	if !ok || err != nil {
		// Uncopyable or unreadable (busy, damaged): never fall back to an older file that may be stale.
		return "", detect.OpenCodeStoreUnknown
	}
	if state != detect.OpenCodeStoreUsable {
		return "", state
	}
	if len(values) != 1 {
		return "", state // none, or two active rows: ambiguous, never an arbitrary account
	}
	var entry struct{ Type, Key string }
	if json.Unmarshal([]byte(values[0]), &entry) != nil || entry.Type != "key" {
		return "", state
	}
	return plainOpenCodeKey(entry.Key), state
}

// openCodeGoAuthFileKey: OpenCode's auth.json, decoded the way OpenCode decodes it (Token Monitor goApi.js
// isGoApiCredential): only an "opencode-go" entry of type "api" with a string key counts.
func openCodeGoAuthFileKey(path string) string {
	fi, err := os.Lstat(path)
	if err != nil || !fi.Mode().IsRegular() || fi.Size() > 64<<10 {
		return ""
	}
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	buf := make([]byte, 64<<10+1)
	defer clear(buf)
	n, _ := io.ReadFull(f, buf)
	if n > 64<<10 {
		return ""
	}
	var doc map[string]json.RawMessage
	if json.Unmarshal(buf[:n], &doc) != nil {
		return ""
	}
	var entry struct{ Type, Key string }
	if json.Unmarshal(doc["opencode-go"], &entry) != nil || entry.Type != "api" {
		return ""
	}
	return plainOpenCodeKey(entry.Key)
}

// plainOpenCodeKey accepts a bearer-safe token only: no spaces or control characters, at most 512 bytes.
func plainOpenCodeKey(key string) string {
	key = strings.TrimSpace(key)
	if key == "" || len(key) > 512 {
		return ""
	}
	for _, c := range key {
		if c <= ' ' || c == 0x7f || c > '~' {
			return ""
		}
	}
	return key
}

// openCodeGoStorePresent: OpenCode's store has an opencode-go entry (existence only, as detection checks it).
func openCodeGoStorePresent() bool {
	return Paths{}.openCodeGoStorePresent()
}

func (p Paths) openCodeGoStorePresent() bool {
	env := openCodeGoStoreEnv()
	env.OpenCodeStoreFilesOnly = p.diagnosticsOnly
	return env.OpenCodeGoStorePresent()
}

// A hidden account keeps its cached route until it is shown. Even a presence probe
// would open the store, so selection and diagnostics use the same member id as the app.
func hiddenOpenCodeGoEntry(p Paths, e nativeCacheEntry) bool {
	if p.ProjectionHidden == nil {
		return false
	}
	id := e.SubscriptionRef
	if id == "" || IdentityOff() {
		id = toolid.OpenCodeGo + "#" + string(rows.RouteAPIKeyAPI)
	}
	return p.ProjectionHidden(id)
}

func hiddenOpenCodeGoProjection(p Paths) *nativeCacheEntry {
	if p.ProjectionHidden == nil {
		return nil
	}
	if snap := loadNative(p.Cache); snap != nil {
		for _, e := range snap.Providers {
			if e.Provider == toolid.OpenCodeGo && hiddenOpenCodeGoEntry(p, e) {
				return &e
			}
		}
	}
	return nil
}

// DetectionEnv carries the app's hidden login through the existence-only detector.
func (p Paths) DetectionEnv() detect.Env {
	if e := hiddenOpenCodeGoProjection(p); e != nil {
		store := e.Admission != nil && e.Admission.Scope == consent.ScopeOpenCodeGoAccountUsageOpenCodeStore
		env := detect.LocalWithOpenCodeEvidence(&store)
		env.OpenCodeKeySet = !store
		return env
	}
	return detect.Local()
}

// OpenCode Go key sources (D90 order, D529 last). Each source is sent only under its own scope.
const (
	openCodeGoFromManual = "manual" // the key entered in the app, under the key scope
	openCodeGoFromEnv    = "env"    // the configured key variable (OPENCODE_API_KEY unless set otherwise), under the key scope
	openCodeGoFromStore  = "store"  // the key OpenCode saved in its own store, under the store scope (D529)
)

// SelectedRoute follows the same source precedence as the native collector.
func (openCodeGoAdapter) SelectedRoute(p Paths) string {
	admission := admissionFor(p)
	state, mode := admission.State(), admission.Mode()
	if !state.AllowsScope(consent.ScopeOpenCodeGoAccountUsageAPIKey, mode) && !state.AllowsScope(consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, mode) {
		return ""
	}
	switch openCodeGoSource(p, openCodeGoKeyEnv(p)) {
	case openCodeGoFromManual, openCodeGoFromEnv:
		return "opencodego.api_key"
	case openCodeGoFromStore:
		return "opencodego.opencode_store"
	default:
		return ""
	}
}

// openCodeGoSource names the one source this read may send, or "" when none may be sent.
//   - An entered key is the only key used (D90) and goes only under the key scope: allowing just the store
//     scope never sends it, nor falls back to another key (macrevb-1388-2).
//   - A key file that cannot be classified before the user decides on the key scope blocks every source (#4291).
//   - Then the configured key variable keyEnv (the selection's, macrevb-1388-3) under the key scope.
//   - Then, with the store scope allowed, the key OpenCode saved.
//
// Granting only the store scope never sends the entered key or the environment's key.
func openCodeGoSource(p Paths, keyEnv string) string {
	admission := admissionFor(p)
	state, mode := consent.Current()
	if state.Fence() != admission.Fence() {
		return ""
	}
	keyAllowed := openCodeGoKeyScopeAllowed(state, mode)
	if e := hiddenOpenCodeGoProjection(p); e != nil {
		if e.Admission != nil && e.Admission.Scope == consent.ScopeOpenCodeGoAccountUsageOpenCodeStore {
			if state.AllowsScope(e.Admission.Scope, mode) {
				return openCodeGoFromStore
			}
		} else if keyAllowed {
			return openCodeGoFromEnv
		}
		return ""
	}
	// Route diagnostics also call this before consent. The refresh checks the
	// actual file for errors and loads the key at the credential stage.
	if p.manualKeyNeedsDecision(admission, toolid.OpenCodeGo) {
		return "" // a saved key may be there: neither the environment's nor the store's key replaces it
	}
	saved := ManualKeyPresence(p.Cache, toolid.OpenCodeGo)
	if p.openCodeGoManualPresence(admission, saved) != "" {
		if keyAllowed {
			return openCodeGoFromManual
		}
		return ""
	}
	if keyEnv == "" {
		keyEnv = opencodegoReader.KeyEnv
	}
	if keyAllowed && os.Getenv(keyEnv) != "" {
		return openCodeGoFromEnv
	}
	if state.AllowsScope(consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, mode) {
		return openCodeGoFromStore
	}
	if keyAllowed {
		return openCodeGoFromEnv // nothing set: the key route reports no_key as before
	}
	return ""
}

// openCodeGoKeyScopeAllowed: the key scope admits the entered key or the configured key variable (or the
// legacy undecided connections.json admission). Granting only the store scope never does.
func openCodeGoKeyScopeAllowed(state consent.State, mode string) bool {
	return pastedKeyScopeAllowed("opencodego", state, mode)
}

func pastedKeyScopeAllowed(provider string, state consent.State, mode string) bool {
	if state.Allows(provider, consent.ExplicitKey, mode) {
		return true
	}
	_, decided := state.Tools[provider]
	return !decided && !state.ScopeDecided(provider, consent.ExplicitKey) && !state.RequireConsent && mode == consent.Automatic
}

// openCodeGoKeyEnv: the key variable of the configured OpenCode Go selection (OPENCODE_API_KEY by default).
func openCodeGoKeyEnv(p Paths) string {
	p.diagnosticsOnly = true // only the name of the variable is asked for, never a saved key
	if ss, err := Selections(p); err == nil {
		for _, x := range ss {
			if x.Provider == "opencodego" && x.Backend == BackendNative && x.KeyEnv != "" {
				return x.KeyEnv
			}
		}
	}
	return opencodegoReader.KeyEnv
}

// openCodeGoStoreLive: the store scope is still allowed and consent has not changed since fence. It guards
// the credential read and, through the read transport, the dispatch itself (macrevb-1388-2): a withdrawal
// committed after the provider-level fence check stops the next stage instead of only its publication.
func openCodeGoStoreLive(fence consent.Fence) func() bool {
	return func() bool {
		if !consent.CurrentFence(fence) {
			return false
		}
		s, mode := consent.Current()
		return s.AllowsScope(consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, mode)
	}
}

// readOpenCodeGoStoredKey is openCodeGoStoredKey; tests replace it to act between the key read and the dispatch.
var readOpenCodeGoStoredKey = openCodeGoStoredKey

// fetchOpenCodeGoFromStore (D529): the stored key, read only while the store scope is live, held in memory for the
// one pinned request, which is dispatched only while the scope is still live. It returns the key for the keyed
// reference only (never stored).
func fetchOpenCodeGoFromStore(ctx context.Context, c *http.Client, fence consent.Fence, region string, now time.Time, checkedKey *string) (nativeCacheEntry, string) {
	live := openCodeGoStoreLive(fence)
	withdrawn := nativeCacheEntry{Status: "error", ErrorCode: "consent_required", Error: "consent_required", ObservedAt: now.UTC()}
	if !live() {
		return withdrawn, ""
	}
	var key string
	if checkedKey != nil {
		key = *checkedKey
	} else {
		key = readOpenCodeGoStoredKey()
	}
	if !live() {
		return withdrawn, ""
	}
	e := fetchOpenCodeGoScoped(readers.WithLiveAdmission(ctx, live), consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, c, region, key, now)
	if e.Status != "ok" && !live() {
		return withdrawn, ""
	}
	return e, key
}

// A fresh salt per reading lets us verify the request key after restart
// without creating a subscription or a stable identifier across readings.
type nativeKeyCheck struct {
	Salt   []byte `json:"salt"`
	Digest string `json:"digest"`
}

func newNativeKeyCheck(basis, key string) *nativeKeyCheck {
	salt := randomBytes(32)
	if salt == nil {
		return nil
	}
	return &nativeKeyCheck{Salt: salt, Digest: keyedReaderHash(salt, basis, strings.TrimSpace(key))}
}

func (check *nativeKeyCheck) matchesReading(e nativeCacheEntry, basis, key string) bool {
	return e.Status == "ok" && e.SubscriptionRef == "" && e.ManualKeyGeneration == 0 &&
		strings.TrimSpace(key) != "" && check != nil && len(check.Salt) == 32 &&
		check.Digest == keyedReaderHash(check.Salt, basis, strings.TrimSpace(key))
}

// Only the store route may open the store. Compare existing references without
// allocating one, including when a reading survives a restart.
func openCodeGoCacheMatches(p Paths, x Selection, e nativeCacheEntry, check *nativeKeyCheck) bool {
	if hiddenOpenCodeGoEntry(p, e) {
		return true
	}
	var key, basis string
	switch openCodeGoSource(p, x.KeyEnv) {
	case openCodeGoFromManual:
		if e.ManualKeyGeneration != 0 {
			return pastedKeyReading(p.Cache, x.Provider, e)
		}
		// A key saved before generation counters has to match the actual
		// request key. A later save or removal invalidates this reading.
		if p.diagnosticsOnly || manualKeyGenerations(p.Cache)[x.Provider] != 0 {
			return false
		}
		manual, ok, err := p.pastedKey(x.Provider)
		if err != nil || !ok || manual.Keychain {
			return false
		}
		key, basis = manual.Key, nativeIdentityBasis(x)
	case openCodeGoFromEnv:
		key, basis = nativeDetectedKey(p, x), nativeIdentityBasis(x)
	case openCodeGoFromStore:
		if p.diagnosticsOnly {
			// Selection checked file presence and the join checked the capture stamp.
			return x.KeySet
		}
		live := openCodeGoStoreLive(admissionFor(p).Fence())
		if !live() {
			return false
		}
		key, basis = readOpenCodeGoStoredKey(), openCodeStoreIdentityBasis
		if !live() {
			return false
		}
	default:
		return false
	}
	if strings.TrimSpace(key) == "" {
		return false
	}
	if IdentityOff() {
		return check.matchesReading(e, basis, key)
	}
	return e.SubscriptionRef != "" && lookupSubscription(p.Cache, basis, key) == e.SubscriptionRef
}
