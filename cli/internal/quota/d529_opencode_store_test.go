// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// d529Grant records the OpenCode store scope as allowed or refused in the isolated home's consent store.
func d529Grant(t *testing.T, allowed bool, also ...string) {
	t.Helper()
	s, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	hooks := consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) {
		return consent.Record{ReaderID: "native:opencodego", Backend: "native"}, nil
	}}
	request := consent.Grant{RequestID: "d529-" + strconv.FormatUint(s.Generation, 10), ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation, ConsentTextVersion: consent.TextVersion}
	if allowed {
		request.Allow = append([]string{consent.ScopeOpenCodeGoAccountUsageOpenCodeStore}, also...)
	} else {
		request.Deny = []string{consent.ScopeOpenCodeGoAccountUsageOpenCodeStore}
	}
	if _, err := consent.ApplyGrant(consent.Path(), request, hooks); err != nil && !strings.Contains(err.Error(), "cleanup") {
		t.Fatal(err)
	}
}

// D529 (owner 2026-12-01): with its own scope allowed, the OpenCode Go key OpenCode saved in its store is sent,
// in memory, to the one pinned request, only when no key was entered in the app and OPENCODE_API_KEY is unset.
// The key never reaches the cache, the report or a temporary file, and OpenCode's store is left untouched.
func TestD529OpenCodeStoreKeyIsReadOnlyWithItsScopeAndLast(t *testing.T) {
	for _, c := range []struct {
		name        string
		manual, env bool
		allowed     bool
		want        []string
	}{
		{"store scope allowed, no other key: the stored key", false, false, true, []string{"Bearer " + fakeGoKey}},
		{"OPENCODE_API_KEY comes first", false, true, true, []string{"Bearer " + fakeOtherKey}},
		{"the entered key comes first", true, false, true, []string{"Bearer " + fakeZaiKey}},
		{"store scope refused: nothing sent", false, false, false, nil},
	} {
		t.Run(c.name, func(t *testing.T) {
			isolateHome(t)
			ks := &keyServer{body: goOKBody}
			useClient(t, ks.serve(t), "opencode.ai")
			p := nativePaths(t)
			if c.env {
				// OPENCODE_API_KEY is sent under the key scope; granting only the store scope never sends it.
				d529Grant(t, c.allowed, consent.ScopeOpenCodeGoAccountUsageAPIKey)
			} else {
				d529Grant(t, c.allowed)
			}
			t.Setenv("OPENCODE_API_KEY", "")
			files := openCodeSavedLogin(t)
			before := files()
			if c.env {
				t.Setenv("OPENCODE_API_KEY", fakeOtherKey)
			}
			if c.manual {
				if err := SetManualKey(p.Cache, "opencodego", fakeZaiKey, ""); err != nil {
					t.Fatal(err)
				}
			}
			tmp := t.TempDir()
			t.Setenv("TMPDIR", tmp)
			if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
				t.Fatal(err)
			}
			_ = RefreshNative(context.Background(), p, time.Now())
			r := Read(p, time.Now())
			cache, _ := os.ReadFile(nativePath(p.Cache))
			b, _ := json.Marshal(r)
			out := string(b) + string(cache)
			if got := ks.seen(); !reflect.DeepEqual(got, c.want) {
				t.Fatalf("requests = %v, want %v", got, c.want)
			}
			for _, key := range []string{fakeZaiKey, fakeOtherKey, fakeGoKey} {
				if strings.Contains(out, key) {
					t.Fatal("a key reached the cache or the report")
				}
			}
			if after := files(); !reflect.DeepEqual(before, after) {
				t.Fatal("OpenCode's key store changed")
			}
			if entries, _ := os.ReadDir(tmp); len(entries) != 0 {
				t.Fatalf("ModelPlan wrote %d temporary files while reading", len(entries))
			}
		})
	}
}

// Withdrawing the scope stops the reading: no request is sent and the reading taken with the stored key
// is no longer shown.
func TestD529WithdrawingTheStoreScopeStopsReading(t *testing.T) {
	isolateHome(t)
	ks := &keyServer{body: goOKBody}
	useClient(t, ks.serve(t), "opencode.ai")
	p := nativePaths(t)
	t.Setenv("OPENCODE_API_KEY", "")
	openCodeSavedLogin(t)
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	d529Grant(t, true)
	if err := RefreshNative(context.Background(), p, now); err != nil {
		t.Fatal(err)
	}
	if !hasOpenCodeGoAccount(Read(p, now)) {
		t.Fatal("no OpenCode Go reading with the store scope allowed")
	}
	d529Grant(t, false)
	_ = RefreshNative(context.Background(), p, now.Add(time.Hour))
	if got := ks.seen(); len(got) != 1 {
		t.Fatalf("requests after withdrawal = %v", got)
	}
	if hasOpenCodeGoAccount(Read(p, now.Add(time.Hour))) {
		t.Fatal("the reading taken with the stored key is still shown after withdrawal")
	}
}

func hasOpenCodeGoAccount(r Report) bool {
	for _, a := range r.Accounts {
		if strings.Contains(a.Source, "opencodego") {
			return true
		}
	}
	return false
}

// The store as CodexBar reads it (OpenCodeGoLocalUsageReader.loadCLICredential@a26ca57b): the database's active
// opencode-go row when it has a credential table, never the legacy file then; the legacy file otherwise.
func TestD529StoredKeySources(t *testing.T) {
	isolateHome(t)
	t.Setenv("OPENCODE_DB", "")
	dir := filepath.Join(t.TempDir(), "xdg")
	store := filepath.Join(dir, "opencode")
	if err := os.MkdirAll(store, 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("XDG_DATA_HOME", dir)
	write := func(name, body string) {
		if err := os.WriteFile(filepath.Join(store, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	exec := func(qs ...string) {
		db, err := sql.Open("sqlite", filepath.Join(store, "opencode.db"))
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		for _, q := range qs {
			if _, err := db.Exec(q); err != nil {
				t.Fatal(err)
			}
		}
	}
	write("auth.json", `{"opencode-go":{"type":"api","key":"legacy-key"},"opencode":{"type":"api","key":"zen-key"}}`)
	if got := openCodeGoStoredKey(); got != "legacy-key" {
		t.Fatalf("no database: %q", got)
	}
	exec(`CREATE TABLE credential (integration_id TEXT, value TEXT, active INTEGER)`)
	if got := openCodeGoStoredKey(); got != "" {
		t.Fatalf("an empty modern store resurrected the legacy key: %q", got)
	}
	exec(`INSERT INTO credential VALUES ('opencode', '{"type":"key","key":"zen-key"}', 1)`,
		`INSERT INTO credential VALUES ('opencode-go', '{"type":"key","key":"old-go"}', 0)`)
	if got := openCodeGoStoredKey(); got != "" {
		t.Fatalf("the generic login or an inactive row was read: %q", got)
	}
	exec(`INSERT INTO credential VALUES ('opencode-go', '{"type":"key","key":"modern-go"}', 1)`)
	if got := openCodeGoStoredKey(); got != "modern-go" {
		t.Fatalf("active row: %q", got)
	}
	exec(`INSERT INTO credential VALUES ('opencode-go', '{"type":"key","key":"second-go"}', 1)`)
	if got := openCodeGoStoredKey(); got != "" {
		t.Fatalf("two active rows are ambiguous: %q", got)
	}
	exec(`DELETE FROM credential`, `INSERT INTO credential VALUES ('opencode-go', '{"type":"oauth","access":"tok","expires":9999999999999}', 1)`)
	if got := openCodeGoStoredKey(); got != "" {
		t.Fatalf("an OAuth row is not an OpenCode Go key: %q", got)
	}
	t.Setenv("OPENCODE_DB", ":memory:")
	if got := openCodeGoStoredKey(); got != "legacy-key" {
		t.Fatalf("OPENCODE_DB=:memory: leaves the legacy file: %q", got)
	}
}

func TestD529StoredKeyParsing(t *testing.T) {
	for _, c := range []struct{ in, want string }{
		{"abc-123", "abc-123"}, {"  abc  ", "abc"}, {"has space", ""}, {"line\nbreak", ""}, {"", ""}, {strings.Repeat("k", 513), ""},
	} {
		if got := plainOpenCodeKey(c.in); got != c.want {
			t.Fatalf("plainOpenCodeKey(%q) = %q", c.in, got)
		}
	}
}
