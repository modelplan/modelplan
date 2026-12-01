// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/readers"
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
		{"the entered key comes first (under the key scope)", true, false, true, []string{"Bearer " + fakeZaiKey}},
		{"store scope refused: nothing sent", false, false, false, nil},
	} {
		t.Run(c.name, func(t *testing.T) {
			isolateHome(t)
			ks := &keyServer{body: goOKBody}
			useClient(t, ks.serve(t), "opencode.ai")
			p := nativePaths(t)
			if c.env || c.manual {
				// OPENCODE_API_KEY and the entered key are sent under the key scope; granting only the store scope
				// never sends them (TestD529StoreGrantReleasesOnlyTheStoredKey).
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

// d529Set records allow and deny decisions in the isolated home's consent store.
func d529Set(t *testing.T, allow, deny []string, keyEnv ...string) {
	t.Helper()
	s, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	record := consent.Record{ReaderID: "native:opencodego", Backend: "native"}
	if len(keyEnv) == 1 {
		record.KeyEnv = keyEnv[0] // the selection's configured key variable, as the connection records it
	}
	hooks := consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) { return record, nil }}
	request := consent.Grant{RequestID: "d529-set-" + strconv.FormatUint(s.Generation, 10), ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation,
		ConsentTextVersion: consent.TextVersion, Allow: allow, Deny: deny}
	if _, err := consent.ApplyGrant(consent.Path(), request, hooks); err != nil && !strings.Contains(err.Error(), "cleanup") {
		t.Fatal(err)
	}
}

// d529StoreDir points XDG_DATA_HOME at a fresh OpenCode store directory.
func d529StoreDir(t *testing.T) string {
	t.Helper()
	t.Setenv("OPENCODE_DB", "")
	dir := filepath.Join(t.TempDir(), "xdg")
	store := filepath.Join(dir, "opencode")
	if err := os.MkdirAll(store, 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("XDG_DATA_HOME", dir)
	return store
}

func d529StoreFiles(t *testing.T, store string) map[string]string {
	t.Helper()
	out := map[string]string{}
	entries, err := os.ReadDir(store)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		b, _ := os.ReadFile(filepath.Join(store, e.Name()))
		out[e.Name()] = string(b)
	}
	return out
}

func keysOf(m map[string]string) []string {
	out := []string{}
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// macrevb-1388-1 (coordinator ruling): OpenCode's database is read from a private copy, so OpenCode's directory stays
// byte-for-byte unchanged with no new file: idle (OpenCode closed it, no sidecars), live (the credential row committed
// but still only in the WAL, which must still be seen), and when sidecars appear or disappear between the inspection
// and the read. The private copy is removed afterwards.
func TestD529OpenCodeStoreReadCreatesNoSidecars(t *testing.T) {
	isolateHome(t)
	store := d529StoreDir(t)
	tmp := t.TempDir()
	t.Setenv("TMPDIR", tmp)
	path := filepath.Join(store, "opencode.db")
	unchanged := func(stage string, want map[string]string) {
		t.Helper()
		if after := d529StoreFiles(t, store); !reflect.DeepEqual(want, after) {
			t.Fatalf("%s: OpenCode's directory changed: %v -> %v", stage, keysOf(want), keysOf(after))
		}
		if entries, _ := os.ReadDir(tmp); len(entries) != 0 {
			t.Fatalf("%s: the private copy was left behind (%d entries)", stage, len(entries))
		}
	}
	writer, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	writer.SetMaxOpenConns(1)
	for _, q := range []string{`PRAGMA journal_mode=WAL`, `PRAGMA wal_autocheckpoint=0`,
		`CREATE TABLE credential (integration_id TEXT, value TEXT, active INTEGER)`,
		`INSERT INTO credential VALUES ('opencode-go', '{"type":"key","key":"idle-go"}', 1)`} {
		if _, err := writer.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil { // a clean close checkpoints and removes the sidecars
		t.Fatal(err)
	}
	idle := d529StoreFiles(t, store)
	if _, ok := idle["opencode.db-wal"]; ok {
		t.Fatalf("fixture: the idle store still has a WAL: %v", keysOf(idle))
	}
	if got := openCodeGoStoredKey(); got != "idle-go" {
		t.Fatalf("idle store key = %q", got)
	}
	if !openCodeGoStorePresent() {
		t.Fatal("idle store: detection found no entry")
	}
	unchanged("idle", idle)

	// Live: a running OpenCode holds the database open and its newest row is only in the WAL.
	live, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer live.Close()
	live.SetMaxOpenConns(1)
	for _, q := range []string{`PRAGMA wal_autocheckpoint=0`, `UPDATE credential SET active = 0`,
		`INSERT INTO credential VALUES ('opencode-go', '{"type":"key","key":"live-go"}', 1)`} {
		if _, err := live.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	before := d529StoreFiles(t, store)
	if _, ok := before["opencode.db-wal"]; !ok {
		t.Fatalf("fixture: the live store has no WAL: %v", keysOf(before))
	}
	if got := openCodeGoStoredKey(); got != "live-go" {
		t.Fatalf("live store key = %q (a committed row still in the WAL must be seen)", got)
	}
	if !openCodeGoStorePresent() {
		t.Fatal("live store: detection found no entry")
	}
	unchanged("live (including -shm)", before)
	if err := live.Close(); err != nil {
		t.Fatal(err)
	}

	// Sidecars that disappear, or appear, between the inspection and the read: whatever the directory holds after
	// the change is left exactly as it is, and the read fails closed or succeeds, never writing there.
	for _, c := range []struct {
		name   string
		change func()
	}{
		{"sidecars disappear", func() { os.Remove(path + "-wal"); os.Remove(path + "-shm") }},
		{"sidecars appear", func() {
			os.WriteFile(path+"-wal", nil, 0o600)
			os.WriteFile(path+"-shm", make([]byte, 32768), 0o600)
		}},
		{"only a -wal appears", func() { os.Remove(path + "-shm"); os.WriteFile(path+"-wal", nil, 0o600) }},
	} {
		var want map[string]string
		detect.OpenCodeDBCopyHook = func() { c.change(); want = d529StoreFiles(t, store) }
		_ = openCodeGoStoredKey()
		if want == nil {
			t.Fatalf("%s: the hook did not run", c.name)
		}
		unchanged(c.name+" (reader)", want)
		want = nil
		_ = openCodeGoStorePresent()
		if want == nil {
			t.Fatalf("%s: the detection hook did not run", c.name)
		}
		unchanged(c.name+" (detection)", want)
	}
	detect.OpenCodeDBCopyHook = nil
	if got := openCodeGoStoredKey(); got != "live-go" {
		t.Fatalf("after the sidecar churn: key = %q", got)
	}
}

// macrevb-1388-2: allowing only the store scope never sends a key that only the key scope admits: not the entered
// key (refused key scope: nothing is sent), not the environment's key (the stored key is sent instead).
func TestD529StoreGrantReleasesOnlyTheStoredKey(t *testing.T) {
	for _, c := range []struct {
		name        string
		manual, env bool
		want        []string
	}{
		{"entered key, key scope refused", true, false, nil},
		{"entered key and OPENCODE_API_KEY, key scope refused", true, true, nil},
		{"OPENCODE_API_KEY, key scope refused", false, true, []string{"Bearer " + fakeGoKey}},
	} {
		t.Run(c.name, func(t *testing.T) {
			isolateHome(t)
			ks := &keyServer{body: goOKBody}
			useClient(t, ks.serve(t), "opencode.ai")
			p := nativePaths(t)
			t.Setenv("OPENCODE_API_KEY", "")
			openCodeSavedLogin(t)
			d529Set(t, []string{consent.ScopeOpenCodeGoAccountUsageOpenCodeStore}, []string{consent.ScopeOpenCodeGoAccountUsageAPIKey})
			if c.env {
				t.Setenv("OPENCODE_API_KEY", fakeOtherKey)
			}
			if c.manual {
				if err := SetManualKey(p.Cache, "opencodego", fakeZaiKey, ""); err != nil {
					t.Fatal(err)
				}
			}
			if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
				t.Fatal(err)
			}
			_ = RefreshNative(context.Background(), p, time.Now())
			if got := ks.seen(); !reflect.DeepEqual(got, c.want) {
				t.Fatalf("requests = %v, want %v", got, c.want)
			}
		})
	}
}

// macrevb-1388-2: a withdrawal committed after the provider-level fence check stops the credential read, and one
// committed after the key was read stops the dispatch (the read transport checks the scope live).
func TestD529WithdrawalStopsTheKeyReadAndTheDispatch(t *testing.T) {
	t.Run("before the key is read", func(t *testing.T) {
		isolateHome(t)
		ks := &keyServer{body: goOKBody}
		useClient(t, ks.serve(t), "opencode.ai")
		openCodeSavedLogin(t)
		d529Grant(t, true)
		admitted, _ := consent.Current()
		d529Grant(t, false)
		read := false
		previous := readOpenCodeGoStoredKey
		readOpenCodeGoStoredKey = func() string { read = true; return previous() }
		t.Cleanup(func() { readOpenCodeGoStoredKey = previous })
		e, key := fetchOpenCodeGoFromStore(context.Background(), nativeClient, admitted.Fence(), "global", time.Now())
		if read || key != "" || e.ErrorCode != "consent_required" || len(ks.seen()) != 0 {
			t.Fatalf("read=%v key set=%v code=%q requests=%d", read, key != "", e.ErrorCode, len(ks.seen()))
		}
	})
	t.Run("after the key is read, before the dispatch", func(t *testing.T) {
		isolateHome(t)
		ks := &keyServer{body: goOKBody}
		useClient(t, ks.serve(t), "opencode.ai")
		p := nativePaths(t)
		t.Setenv("OPENCODE_API_KEY", "")
		openCodeSavedLogin(t)
		if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
			t.Fatal(err)
		}
		d529Grant(t, true)
		previous := readOpenCodeGoStoredKey
		readOpenCodeGoStoredKey = func() string { key := previous(); d529Grant(t, false); return key }
		t.Cleanup(func() { readOpenCodeGoStoredKey = previous })
		_ = RefreshNative(context.Background(), p, time.Now())
		if got := ks.seen(); len(got) != 0 {
			t.Fatalf("the stored key was sent after its scope was withdrawn: %d requests", len(got))
		}
		if hasOpenCodeGoAccount(Read(p, time.Now())) {
			t.Fatal("a reading is shown after the withdrawal")
		}
	})
	t.Run("a withdrawal at the transport stops the dispatch", func(t *testing.T) {
		isolateHome(t)
		ks := &keyServer{body: goOKBody}
		useClient(t, ks.serve(t), "opencode.ai")
		openCodeSavedLogin(t)
		d529Grant(t, true)
		admitted, _ := consent.Current()
		// Both checks around the key read pass; the withdrawal lands just before the transport's own check.
		ctx := readers.WithLiveAdmission(context.Background(), func() bool { d529Grant(t, false); return true })
		e, _ := fetchOpenCodeGoFromStore(ctx, nativeClient, admitted.Fence(), "global", time.Now())
		if got := ks.seen(); len(got) != 0 || e.Status == "ok" {
			t.Fatalf("dispatched after withdrawal: status=%q requests=%d", e.Status, len(got))
		}
	})
}

// macrevb-1388-3: the configured key variable of the selection is a key-scope source and comes before the stored key;
// the reading is stamped with the key scope it was sent under.
func TestD529ConfiguredKeyEnvComesBeforeTheStoredKey(t *testing.T) {
	isolateHome(t)
	ks := &keyServer{body: goOKBody}
	useClient(t, ks.serve(t), "opencode.ai")
	p := nativePaths(t)
	t.Setenv("OPENCODE_API_KEY", "")
	t.Setenv("D529_CUSTOM_GO_KEY", fakeOtherKey)
	openCodeSavedLogin(t)
	d529Set(t, []string{consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, consent.ScopeOpenCodeGoAccountUsageAPIKey}, nil, "D529_CUSTOM_GO_KEY")
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true, KeyEnv: "D529_CUSTOM_GO_KEY"}); err != nil {
		t.Fatal(err)
	}
	if err := RefreshNative(context.Background(), p, time.Now()); err != nil {
		t.Fatal(err)
	}
	if got := ks.seen(); !reflect.DeepEqual(got, []string{"Bearer " + fakeOtherKey}) {
		t.Fatalf("requests = %v, want the configured variable's key", got)
	}
	snap := loadNative(p.Cache)
	if snap == nil {
		t.Fatal("no reading")
	}
	for _, e := range snap.Providers {
		if e.Provider == "opencodego" && (e.Admission == nil || e.Admission.Scope != consent.ScopeOpenCodeGoAccountUsageAPIKey) {
			t.Fatalf("the reading is stamped %+v, want the key scope", e.Admission)
		}
	}
	if !hasOpenCodeGoAccount(Read(p, time.Now())) {
		t.Fatal("the configured key's reading is not shown")
	}
}

// macrevb-1388-5: Forget on the store scope removes the readings taken with the stored key from native.json and
// keeps every other provider's reading.
func TestD529ForgetErasesStoreReadings(t *testing.T) {
	isolateHome(t)
	ks := &keyServer{body: goOKBody}
	useClient(t, ks.serve(t), "opencode.ai")
	p := nativePaths(t)
	t.Setenv("OPENCODE_API_KEY", "")
	openCodeSavedLogin(t)
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	d529Grant(t, true)
	if err := RefreshNative(context.Background(), p, time.Now()); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(nativePath(p.Cache))
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]json.RawMessage
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	var entries []map[string]any
	if err := json.Unmarshal(doc["providers"], &entries); err != nil || len(entries) != 1 {
		t.Fatalf("providers = %d (%v)", len(entries), err)
	}
	entries = append(entries, map[string]any{"provider": "minimax", "status": "ok", "observedAt": time.Now().UTC().Format(time.RFC3339)})
	doc["providers"], _ = json.Marshal(entries)
	b, _ = json.Marshal(doc)
	if err := os.WriteFile(nativePath(p.Cache), b, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := EraseScope(p, consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, true); err != nil {
		t.Fatal(err)
	}
	b, _ = os.ReadFile(nativePath(p.Cache))
	var after struct {
		Providers []struct{ Provider string } `json:"providers"`
	}
	if err := json.Unmarshal(b, &after); err != nil {
		t.Fatal(err)
	}
	if len(after.Providers) != 1 || after.Providers[0].Provider != "minimax" {
		t.Fatalf("after Forget: %+v, want only the unrelated reading", after.Providers)
	}
}
