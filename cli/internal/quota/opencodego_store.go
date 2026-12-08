// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/readers"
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

func openCodeGoDataDir() string {
	if d := os.Getenv("XDG_DATA_HOME"); filepath.IsAbs(d) {
		return filepath.Join(d, "opencode")
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return ""
	}
	return filepath.Join(home, ".local", "share", "opencode")
}

// openCodeGoStoredKey returns the active opencode-go key from OpenCode's store (the database when it has
// a credential table, as OpenCode V2 uses it; otherwise the legacy auth.json), or "" when there is none
// or it is not a plain key.
// Read-only: the database is read from a private temporary copy (detect.WithOpenCodeDBCopy, removed afterwards),
// opened mode=ro and query_only; nothing in OpenCode's directory is created or changed. Callers hold the value
// in memory for one request.
func openCodeGoStoredKey() string {
	db, auth := openCodeGoStorePaths()
	if auth == "" {
		return ""
	}
	if db != "" {
		if key, modern := openCodeGoDBKey(db); modern {
			return key
		}
	}
	return openCodeGoAuthFileKey(auth)
}

// openCodeGoStorePaths: the database (OPENCODE_DB honoured; "" for ":memory:") and the legacy auth.json the
// stored-key reader opens. The projection's change token (openCodeGoStoreToken) uses the same paths, so the
// two cannot disagree about which store holds the key (Sol r1, macrevb-1587-5).
func openCodeGoStorePaths() (db, auth string) {
	dir := openCodeGoDataDir()
	if dir == "" {
		return "", ""
	}
	db = filepath.Join(dir, "opencode.db")
	switch v := os.Getenv("OPENCODE_DB"); {
	case v == ":memory:":
		db = ""
	case filepath.IsAbs(v):
		db = v
	case v != "":
		db = filepath.Join(dir, v)
	}
	return db, filepath.Join(dir, "auth.json")
}

// openCodeGoDBKey: modern reports that the database exists with a credential table, whose answer then
// stands alone (CodexBar loadCLICredential).
func openCodeGoDBKey(path string) (key string, modern bool) {
	if fi, err := os.Lstat(path); err != nil || !fi.Mode().IsRegular() {
		return "", false
	}
	// A private copy, removed afterwards: nothing in OpenCode's directory is created or changed (macrevb-1388-1).
	// The credential value leaves the copy only as this function's return value, held in memory by the caller.
	tables := 0
	var values []string
	ok, err := detect.WithOpenCodeDBCopy(path, func(db *sql.DB) error {
		if err := db.QueryRow(`SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'credential'`).Scan(&tables); err != nil || tables == 0 {
			return err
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
		return "", true
	}
	if tables == 0 {
		return "", false
	}
	if len(values) != 1 {
		return "", true // none, or two active rows: ambiguous, never an arbitrary account
	}
	var entry struct{ Type, Key string }
	if json.Unmarshal([]byte(values[0]), &entry) != nil || entry.Type != "key" {
		return "", true
	}
	return plainOpenCodeKey(entry.Key), true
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
	home, _ := os.UserHomeDir()
	return detect.Env{Home: home, DataHome: os.Getenv("XDG_DATA_HOME"), OpenCodeDB: os.Getenv("OPENCODE_DB")}.OpenCodeGoStorePresent()
}

// OpenCode Go key sources (D90 order, D529 last). Each source is sent only under its own scope.
const (
	openCodeGoFromManual = "manual" // the key entered in the app, under the key scope
	openCodeGoFromEnv    = "env"    // the configured key variable (OPENCODE_API_KEY unless set otherwise), under the key scope
	openCodeGoFromStore  = "store"  // the key OpenCode saved in its own store, under the store scope (D529)
)

// openCodeGoSource names the one source this read may send, or "" when none may be sent.
//   - An entered key is the only key used (D90) and goes only under the key scope: allowing just the store
//     scope never sends it, nor falls back to another key (macrevb-1388-2).
//   - Then the configured key variable keyEnv (the selection's, macrevb-1388-3) under the key scope.
//   - Then, with the store scope allowed, the key OpenCode saved.
//
// Granting only the store scope never sends the entered key or the environment's key.
func openCodeGoSource(p Paths, keyEnv string) string {
	admission := admissionFor(p)
	state, mode := admission.State(), admission.Mode()
	keyAllowed := openCodeGoKeyScopeAllowed(state, mode)
	if _, pasted, err := loadManualKeyChecked(p.Cache, "opencodego"); err != nil {
		return ""
	} else if pasted {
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
	if state.Allows("opencodego", consent.ExplicitKey, mode) {
		return true
	}
	_, decided := state.Tools["opencodego"]
	return !decided && !state.ScopeDecided("opencodego", consent.ExplicitKey) && !state.RequireConsent && mode == consent.Automatic
}

// openCodeGoKeyEnv: the key variable of the configured OpenCode Go selection (OPENCODE_API_KEY by default).
func openCodeGoKeyEnv(p Paths) string {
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
		s, err := consent.Load(consent.Path()) // one load: fence and scope together (design I1)
		if err != nil || s.Fence() != fence {
			return false
		}
		return s.AllowsScope(consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, s.Effective(os.Getenv("MODELPLAN_READERS")))
	}
}

// readOpenCodeGoStoredKey is openCodeGoStoredKey; tests replace it to act between the key read and the dispatch.
var readOpenCodeGoStoredKey = openCodeGoStoredKey

// fetchOpenCodeGoFromStore (D529): the stored key, read only while the store scope is live, held in memory for the
// one pinned request, which is dispatched only while the scope is still live. It returns the key for the keyed
// reference only (never stored).
func fetchOpenCodeGoFromStore(ctx context.Context, c *http.Client, fence consent.Fence, region string, now time.Time) (codexbarEntry, string) {
	live := openCodeGoStoreLive(fence)
	withdrawn := codexbarEntry{Status: "error", ErrorCode: "consent_required", Error: "consent_required", ObservedAt: now.UTC()}
	if !live() {
		return withdrawn, ""
	}
	key := readOpenCodeGoStoredKey()
	if !live() {
		return withdrawn, ""
	}
	e := fetchOpenCodeGoScoped(readers.WithLiveAdmission(ctx, live), consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, c, region, key, now)
	if e.Status != "ok" && !live() {
		return withdrawn, ""
	}
	return e, key
}

// AUD-02 (design I7, Sol r1/r2): a store-route OpenCode Go reading is bound to the key it was taken with by a
// per-reading proof (StoreNonce, StoreProof), in both identity modes. Reference: CodexBar a26ca57b
// OpenCodeGoUsageFetcher.fetch and Token Monitor goApi.js read the store's key for every request and keep no
// reading across keys; here a cached reading is shown only while the store still holds its key.

// openCodeGoStoreReading: e was read with the key in OpenCode's own store.
func openCodeGoStoreReading(e codexbarEntry) bool {
	return e.Provider == "opencodego" && e.Admission != nil && e.Admission.Scope == consent.ScopeOpenCodeGoAccountUsageOpenCodeStore
}

// storeProof is a keyed digest of key under a fresh random nonce: it can only confirm the same key later, is
// replaced with every reading and links nothing across readings.
func storeProof(key string) (nonce, proof string) {
	n := randomBytes(16)
	if n == nil || key == "" {
		return "", ""
	}
	nonce = hex.EncodeToString(n)
	return nonce, storeProofOf(nonce, key)
}

func storeProofOf(nonce, key string) string {
	h := hmac.New(sha256.New, []byte(nonce))
	h.Write([]byte("opencodego-store\x00" + key))
	return hex.EncodeToString(h.Sum(nil))
}

func storeProofMatches(nonce, proof, key string) bool {
	return nonce != "" && proof != "" && key != "" && hmac.Equal([]byte(storeProofOf(nonce, key)), []byte(proof))
}

// openCodeGoStoreOpens counts the projection's gated key reads (tests).
var openCodeGoStoreOpens atomic.Int64

// openCodeGoStoreMemo keeps, in memory only, whether a reading's proof matched the store's key, per
// (nonce, view fence, change token of the store's files). Any change of the files or of consent misses it.
var openCodeGoStoreMemo = struct {
	sync.Mutex
	m map[string]bool
}{m: map[string]bool{}}

func openCodeGoStoreMemoClear() {
	openCodeGoStoreMemo.Lock()
	openCodeGoStoreMemo.m = map[string]bool{}
	openCodeGoStoreMemo.Unlock()
}

// openCodeGoStoreToken: device, inode, size and mtime of the database, its -wal and -shm, and auth.json
// (openCodeGoStorePaths); a missing file is part of the token.
func openCodeGoStoreToken() string {
	db, auth := openCodeGoStorePaths()
	var b strings.Builder
	for _, p := range []string{db, db + "-wal", db + "-shm", auth} {
		b.WriteString(fileToken(p))
		b.WriteByte('|')
	}
	return b.String()
}

// openCodeGoStoreBound (projection and doctor): the store reading e may be shown now. The view's admission must
// still be the consent store's (one gate: fence, scope and e's capture), e must carry a proof, and the key in
// the store now must be the one the proof was made with. Anything else withdraws the reading (fail closed).
func openCodeGoStoreBound(p Paths, e codexbarEntry) bool {
	gate := consent.Gate{Fence: admissionFor(p).State().Fence(), Scope: consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, Stamp: e.Admission}
	if !gate.Live() || e.StoreNonce == "" || e.StoreProof == "" {
		return false
	}
	memoKey := e.StoreNonce + "|" + gate.Fence.StoreEpoch + ":" + strconv.FormatUint(gate.Fence.Generation, 10) + "|" + openCodeGoStoreToken()
	openCodeGoStoreMemo.Lock()
	known, hit := openCodeGoStoreMemo.m[memoKey]
	openCodeGoStoreMemo.Unlock()
	if hit {
		return known && gate.Live()
	}
	openCodeGoStoreOpens.Add(1)
	key := readOpenCodeGoStoredKey()
	if !gate.Live() {
		return false
	}
	ok := storeProofMatches(e.StoreNonce, e.StoreProof, key)
	openCodeGoStoreMemo.Lock()
	if len(openCodeGoStoreMemo.m) > 64 {
		openCodeGoStoreMemo.m = map[string]bool{}
	}
	openCodeGoStoreMemo.m[memoKey] = ok
	openCodeGoStoreMemo.Unlock()
	return ok
}
