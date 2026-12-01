// SPDX-License-Identifier: MIT
package quota

import (
	"database/sql"
	"encoding/json"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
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
// Read-only: the database is opened mode=ro and query_only, the file is only read. Callers hold the
// value in memory for one request.
func openCodeGoStoredKey() string {
	dir := openCodeGoDataDir()
	if dir == "" {
		return ""
	}
	db := filepath.Join(dir, "opencode.db")
	switch v := os.Getenv("OPENCODE_DB"); {
	case v == ":memory:":
		db = ""
	case filepath.IsAbs(v):
		db = v
	case v != "":
		db = filepath.Join(dir, v)
	}
	if db != "" {
		if key, modern := openCodeGoDBKey(db); modern {
			return key
		}
	}
	return openCodeGoAuthFileKey(filepath.Join(dir, "auth.json"))
}

// openCodeGoDBKey: modern reports that the database exists with a credential table, whose answer then
// stands alone (CodexBar loadCLICredential).
func openCodeGoDBKey(path string) (key string, modern bool) {
	if fi, err := os.Lstat(path); err != nil || !fi.Mode().IsRegular() {
		return "", false
	}
	u := url.URL{Scheme: "file", Path: path, RawQuery: "mode=ro&_pragma=query_only(1)&_pragma=trusted_schema(0)&_pragma=busy_timeout(100)"}
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		return "", true
	}
	defer db.Close()
	var tables int
	if err := db.QueryRow(`SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'credential'`).Scan(&tables); err != nil {
		// Unreadable (busy, locked, damaged): never fall back to an older file that may be stale.
		return "", true
	}
	if tables == 0 {
		return "", false
	}
	rows, err := db.Query(`SELECT value FROM credential WHERE active = 1 AND integration_id = 'opencode-go' LIMIT 2`)
	if err != nil {
		return "", true
	}
	defer rows.Close()
	var values []string
	for rows.Next() {
		var v sql.NullString
		if rows.Scan(&v) != nil || !v.Valid {
			return "", true
		}
		values = append(values, v.String)
	}
	if rows.Err() != nil || len(values) != 1 {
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

// openCodeGoStoreRoute: this read takes the OpenCode Go key from OpenCode's store (D529). Only when the
// store scope is allowed, no key was entered in the app, and no OPENCODE_API_KEY may be used.
func openCodeGoStoreRoute(p Paths) bool {
	admission := admissionFor(p)
	state, mode := admission.State(), admission.Mode()
	if !state.AllowsScope(consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, mode) {
		return false
	}
	if _, pasted, err := loadManualKeyChecked(p.Cache, "opencodego"); err != nil || pasted {
		return false
	}
	return os.Getenv(opencodegoReader.KeyEnv) == "" || !openCodeGoEnvKeyAllowed(p)
}

// openCodeGoEnvKeyAllowed: OPENCODE_API_KEY may be sent under the key scope (or the legacy undecided
// connections.json admission). Granting only the store scope never sends the environment's key.
func openCodeGoEnvKeyAllowed(p Paths) bool {
	admission := admissionFor(p)
	state, mode := admission.State(), admission.Mode()
	if state.Allows("opencodego", consent.ExplicitKey, mode) {
		return true
	}
	_, decided := state.Tools["opencodego"]
	return !decided && !state.ScopeDecided("opencodego", consent.ExplicitKey) && !state.RequireConsent && mode == consent.Automatic
}
