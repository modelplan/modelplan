// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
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
		// Existence detection never copies (macrevb-1388-9): the hook must not run, and nothing changes.
		detect.OpenCodeDBCopyHook = func() { t.Fatalf("%s: existence detection copied the database", c.name) }
		c.change()
		want = d529StoreFiles(t, store)
		_ = openCodeGoStorePresent()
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

// macrevb-1388-9: existence detection runs while the saved-key scope is unset or denied, so it must not put any
// credential byte of OpenCode's database on disk: no private copy is made (the copy hook never runs, the temporary
// directory stays empty), OpenCode's directory is unchanged, and the entry is still found.
func TestReview1388DetectionDoesNotCopyCredentialPayload(t *testing.T) {
	isolateHome(t)
	store := d529StoreDir(t)
	tmp := t.TempDir()
	t.Setenv("TMPDIR", tmp)
	path := filepath.Join(store, "opencode.db")
	w, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	w.SetMaxOpenConns(1)
	for _, q := range []string{`PRAGMA journal_mode=WAL`,
		`CREATE TABLE credential (integration_id TEXT, value TEXT, active INTEGER)`,
		`INSERT INTO credential VALUES ('opencode-go', '{"type":"key","key":"go-PAYLOAD-secret"}', 1)`,
		`INSERT INTO credential VALUES ('anthropic', '{"type":"key","key":"other-PAYLOAD-secret"}', 1)`} {
		if _, err := w.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	copied := false
	detect.OpenCodeDBCopyHook = func() { copied = true }
	defer func() { detect.OpenCodeDBCopyHook = nil }()
	for _, state := range []string{"unset", "denied"} {
		if state == "denied" {
			d529Grant(t, false)
		}
		if s, mode := consent.Current(); s.AllowsScope(consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, mode) {
			t.Fatalf("%s: precondition: the saved-key scope is allowed", state)
		}
		before := d529StoreFiles(t, store)
		home, _ := os.UserHomeDir()
		r := detect.Run(detect.Fallback(), detect.Env{Home: home, DataHome: os.Getenv("XDG_DATA_HOME"), Path: t.TempDir(), OS: "darwin"}, "1.0.0", "built-in")
		if b, _ := json.Marshal(r); strings.Contains(string(b), "PAYLOAD") {
			t.Fatalf("%s: a credential value reached the detection report", state)
		}
		if !openCodeGoStorePresent() {
			t.Fatalf("%s: the active opencode-go entry was not found", state)
		}
		if copied {
			t.Fatalf("%s: detection copied OpenCode's database (credential bytes on disk) without the saved-key grant", state)
		}
		if entries, _ := os.ReadDir(tmp); len(entries) != 0 {
			t.Fatalf("%s: detection created %d temporary entries", state, len(entries))
		}
		if after := d529StoreFiles(t, store); !reflect.DeepEqual(before, after) {
			t.Fatalf("%s: OpenCode's directory changed: %v -> %v", state, keysOf(before), keysOf(after))
		}
	}
}

// macrevb-1388-10: OpenCode commits a credential rotation in its WAL before the read begins, then closes its last
// connection after the database file was copied and before the WAL is: SQLite checkpoints the new key into the
// database and removes the WAL. The copy notices the change (stat before and after) and takes a fresh copy, so the
// reader returns the current key, never the superseded one; when OpenCode keeps changing the files on every
// attempt, after three attempts no key is returned at all (fail closed).
func TestReview1388WriterCloseCannotReturnSupersededCredential(t *testing.T) {
	isolateHome(t)
	store := d529StoreDir(t)
	t.Setenv("TMPDIR", t.TempDir())
	path := filepath.Join(store, "opencode.db")
	w, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	w.SetMaxOpenConns(1)
	for _, q := range []string{`PRAGMA journal_mode=WAL`, `PRAGMA wal_autocheckpoint=0`,
		`CREATE TABLE credential (integration_id TEXT, value TEXT, active INTEGER)`,
		`INSERT INTO credential VALUES ('opencode-go', '{"type":"key","key":"old-go"}', 1)`,
		`PRAGMA wal_checkpoint(TRUNCATE)`,
		`UPDATE credential SET active = 0`,
		`INSERT INTO credential VALUES ('opencode-go', '{"type":"key","key":"new-go"}', 1)`} {
		if _, err := w.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	if fi, err := os.Stat(path + "-wal"); err != nil || fi.Size() == 0 {
		t.Fatalf("precondition: the rotation must still be only in the WAL (%v)", err)
	}
	calls := 0
	detect.OpenCodeDBCopyHook = func() {
		calls++
		if calls == 1 {
			if err := w.Close(); err != nil { // checkpoint into the database and remove the WAL
				t.Fatal(err)
			}
			if _, err := os.Stat(path + "-wal"); !os.IsNotExist(err) {
				t.Fatalf("precondition: closing the writer must remove the WAL (%v)", err)
			}
		}
	}
	defer func() { detect.OpenCodeDBCopyHook = nil }()
	if got := openCodeGoStoredKey(); got != "new-go" {
		t.Fatalf("snapshot returned %q after WAL checkpoint and close, want the current key new-go", got)
	}
	if calls != 2 {
		t.Fatalf("copies taken = %d, want 2 (one discarded as inconsistent, one consistent)", calls)
	}

	// OpenCode keeps changing the database on every attempt: no consistent copy, no key (never a stale one).
	calls = 0
	detect.OpenCodeDBCopyHook = func() {
		calls++
		later := time.Now().Add(time.Duration(calls) * time.Second)
		if err := os.Chtimes(path, later, later); err != nil {
			t.Fatal(err)
		}
	}
	if got := openCodeGoStoredKey(); got != "" {
		t.Fatalf("a copy taken while the store kept changing returned %q", got)
	}
	if calls != 3 {
		t.Fatalf("copies taken = %d, want 3", calls)
	}
}

// macrevb-1388-9 (round 4): a reader killed after it copied the database leaves a credential-bearing copy; the next
// startup, immediately and whatever the copy's age, removes it because its owner process is gone, and never touches
// the copy a live reader (here, this process, blocked mid-read) is using.
func TestReview1388ImmediateRestartRemovesAbandonedCopy(t *testing.T) {
	if os.Getenv("MP1388_KILLED_READER") == "1" {
		// The child: killed by its own copy hook, after the database is copied and before any cleanup runs.
		detect.OpenCodeDBCopyHook = func() {
			p, _ := os.FindProcess(os.Getpid())
			_ = p.Kill()
			select {}
		}
		_ = openCodeGoStoredKey()
		t.Fatal("the reader was not killed")
	}
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skip("OpenCode's store is read on macOS and Linux")
	}
	isolateHome(t)
	store := d529StoreDir(t)
	tmp := t.TempDir()
	t.Setenv("TMPDIR", tmp)
	w, err := sql.Open("sqlite", filepath.Join(store, "opencode.db"))
	if err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{`CREATE TABLE credential (integration_id TEXT, value TEXT, active INTEGER)`,
		`INSERT INTO credential VALUES ('opencode-go', '{"type":"key","key":"restart-go-key"}', 1)`} {
		if _, err := w.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	copies := func() []string {
		m, _ := filepath.Glob(filepath.Join(tmp, "modelplan-opencode-*"))
		return m
	}

	// A live reader, blocked after its copy.
	ready, release, got := make(chan struct{}), make(chan struct{}), make(chan string, 1)
	detect.OpenCodeDBCopyHook = func() { close(ready); <-release }
	defer func() { detect.OpenCodeDBCopyHook = nil }()
	go func() { got <- openCodeGoStoredKey() }()
	<-ready
	live := copies()
	if len(live) != 1 {
		t.Fatalf("live reader copies: %v", live)
	}
	if !strings.Contains(filepath.Base(live[0]), "-"+strconv.Itoa(os.Getpid())+"-") {
		t.Fatalf("the copy directory does not carry its owner's pid: %s", live[0])
	}

	// A second reader process, killed after its copy.
	cmd := exec.Command(os.Args[0], "-test.run=^TestReview1388ImmediateRestartRemovesAbandonedCopy$", "-test.count=1")
	cmd.Env = append(os.Environ(), "MP1388_KILLED_READER=1")
	if out, err := cmd.CombinedOutput(); err == nil {
		t.Fatalf("the reader process was not killed: %s", out)
	}
	var orphan string
	for _, c := range copies() {
		if c != live[0] {
			orphan = c
		}
	}
	if orphan == "" {
		t.Fatalf("precondition: the killed reader left no copy (%v)", copies())
	}
	if b, err := os.ReadFile(filepath.Join(orphan, "opencode.db")); err != nil || !strings.Contains(string(b), "restart-go-key") {
		t.Fatalf("precondition: the abandoned copy holds no credential (%v)", err)
	}

	// Restart immediately: the orphan goes, the live reader's copy stays.
	detect.RemoveStaleOpenCodeDBCopies(time.Now())
	if _, err := os.Lstat(orphan); !os.IsNotExist(err) {
		t.Fatal("the first startup kept a recent orphaned snapshot")
	}
	if _, err := os.Lstat(filepath.Join(live[0], "opencode.db")); err != nil {
		t.Fatalf("startup removed a live reader's copy: %v", err)
	}
	close(release)
	if key := <-got; key != "restart-go-key" {
		t.Fatalf("live reader key = %q", key)
	}
	if left := copies(); len(left) != 0 {
		t.Fatalf("copies left behind: %v", left)
	}
}

// macrevb-1388-9 (round 5): a reader killed while it removes its copy (here, right before the database copy is
// deleted) never leaves a copy that startup keeps. The database and sidecars go first and the owner marker last, so
// the interrupted directory still has its marker (free, its process is gone) and the database; a directory whose
// marker is gone is an orphan as well. Immediate startup removes both and keeps a separate live reader's copy.
func TestReview1388InterruptedRemovalIsFinishedAtNextStart(t *testing.T) {
	if os.Getenv("MP1388_KILLED_IN_REMOVAL") == "1" {
		// The child: reads, then is killed from the removal hook before the database copy is deleted.
		detect.OpenCodeDBRemoveHook = func(p string) {
			if filepath.Base(p) == ".owner" {
				t.Fatal("the owner marker was removed before the database copy")
			}
			if filepath.Base(p) == "opencode.db" {
				pr, _ := os.FindProcess(os.Getpid())
				_ = pr.Kill()
				select {}
			}
		}
		_ = openCodeGoStoredKey()
		t.Fatal("the reader was not killed")
	}
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skip("OpenCode's store is read on macOS and Linux")
	}
	isolateHome(t)
	store := d529StoreDir(t)
	tmp := t.TempDir()
	t.Setenv("TMPDIR", tmp)
	w, err := sql.Open("sqlite", filepath.Join(store, "opencode.db"))
	if err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{`CREATE TABLE credential (integration_id TEXT, value TEXT, active INTEGER)`,
		`INSERT INTO credential VALUES ('opencode-go', '{"type":"key","key":"removal-go-key"}', 1)`} {
		if _, err := w.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	copies := func() []string {
		m, _ := filepath.Glob(filepath.Join(tmp, "modelplan-opencode-*"))
		return m
	}
	ready, release, got := make(chan struct{}), make(chan struct{}), make(chan string, 1)
	detect.OpenCodeDBCopyHook = func() { close(ready); <-release }
	defer func() { detect.OpenCodeDBCopyHook = nil }()
	go func() { got <- openCodeGoStoredKey() }()
	<-ready
	live := copies()
	if len(live) != 1 {
		t.Fatalf("live reader copies: %v", live)
	}

	cmd := exec.Command(os.Args[0], "-test.run=^TestReview1388InterruptedRemovalIsFinishedAtNextStart$", "-test.count=1")
	cmd.Env = append(os.Environ(), "MP1388_KILLED_IN_REMOVAL=1")
	if out, err := cmd.CombinedOutput(); err == nil || strings.Contains(string(out), "owner marker was removed") {
		t.Fatalf("the reader process was not killed during its removal: %v %s", err, out)
	}
	var interrupted string
	for _, c := range copies() {
		if c != live[0] {
			interrupted = c
		}
	}
	if interrupted == "" {
		t.Fatalf("precondition: the interrupted removal left no copy (%v)", copies())
	}
	for _, name := range []string{".owner", "opencode.db"} {
		if _, err := os.Lstat(filepath.Join(interrupted, name)); err != nil {
			t.Fatalf("interrupted removal: %s missing (%v); the marker must outlive the database copy", name, err)
		}
	}
	// The state a removal in the old order left: marker gone, database kept, just now.
	markerless := filepath.Join(tmp, "modelplan-opencode-999999-1-x")
	if err := os.MkdirAll(markerless, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(markerless, "opencode.db"), []byte("removal-go-key"), 0o600); err != nil {
		t.Fatal(err)
	}

	detect.RemoveStaleOpenCodeDBCopies(time.Now()) // immediate restart
	for _, c := range []string{interrupted, markerless} {
		if _, err := os.Lstat(c); !os.IsNotExist(err) {
			t.Fatalf("immediate cleanup retained %s", filepath.Base(c))
		}
	}
	if _, err := os.Lstat(filepath.Join(live[0], "opencode.db")); err != nil {
		t.Fatalf("startup removed a live reader's copy: %v", err)
	}
	close(release)
	if key := <-got; key != "removal-go-key" {
		t.Fatalf("live reader key = %q", key)
	}
	if left := copies(); len(left) != 0 {
		t.Fatalf("copies left behind: %v", left)
	}
}

// AUD-02 (auto-audit 2026-12-07): a reading taken with the key in OpenCode's store belongs to that key.
// After OpenCode switches to another active key under the same consent the old reading is not shown
// (neither as a current reading nor as a retained one) until a read with the new key succeeds.
func TestD529StoreKeySwitchWithdrawsTheOldReading(t *testing.T) {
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
	now := time.Now()
	if err := RefreshNative(context.Background(), p, now); err != nil {
		t.Fatal(err)
	}
	if !hasOpenCodeGoAccount(Read(p, now)) {
		t.Fatal("no OpenCode Go reading with the stored key")
	}
	dbPath := filepath.Join(openCodeGoDataDir(), "opencode.db")
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`UPDATE credential SET value = '{"type":"key","key":"fake-opencode-key-switched"}' WHERE integration_id = 'opencode-go'`)
	db.Close()
	if err != nil {
		t.Fatal(err)
	}
	if hasOpenCodeGoAccount(Read(p, now.Add(time.Minute))) {
		t.Fatal("the previous key's reading is still shown after the key switch")
	}
	// The next read with the new key shows its own reading again.
	if err := RefreshNative(context.Background(), p, now.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if !hasOpenCodeGoAccount(Read(p, now.Add(time.Hour))) {
		t.Fatal("no reading after a read with the new key")
	}
}

// macrevb-1587-5: with MODELPLAN_IDENTITY=off the key switch withdraws the old reading too, without
// creating a subscription reference.
func TestD529StoreKeySwitchWithIdentityOffWithdrawsTheOldReading(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_IDENTITY", "off")
	ks := &keyServer{body: goOKBody}
	useClient(t, ks.serve(t), "opencode.ai")
	p := nativePaths(t)
	t.Setenv("OPENCODE_API_KEY", "")
	openCodeSavedLogin(t)
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	d529Grant(t, true)
	now := time.Now()
	if err := RefreshNative(context.Background(), p, now); err != nil {
		t.Fatal(err)
	}
	if !hasOpenCodeGoAccount(Read(p, now)) {
		t.Fatal("no OpenCode Go reading with the stored key")
	}
	if _, err := os.Stat(subscriptionsPath(p.Cache)); err == nil {
		t.Fatal("identity off created a subscription reference file")
	}
	d529SwitchStoreKey(t, "fake-opencode-key-switched")
	if hasOpenCodeGoAccount(Read(p, now.Add(time.Minute))) {
		t.Fatal("the previous key's reading is still shown after the key switch")
	}
}

func d529SwitchStoreKey(t *testing.T, key string) {
	t.Helper()
	db, err := sql.Open("sqlite", filepath.Join(openCodeGoDataDir(), "opencode.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`UPDATE credential SET value = '{"type":"key","key":"` + key + `"}' WHERE integration_id = 'opencode-go'`); err != nil {
		t.Fatal(err)
	}
}

// macrevb-1587-3: a projection that captured its admission before the store scope was refused does not open
// OpenCode's credential store afterwards and does not show the store-backed reading.
func TestD529FrozenAdmissionDoesNotOpenTheStoreAfterWithdrawal(t *testing.T) {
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
	now := time.Now()
	if err := RefreshNative(context.Background(), p, now); err != nil {
		t.Fatal(err)
	}
	frozen := consent.Capture()
	p.Admission = &frozen
	opens := 0
	old := readOpenCodeGoStoredKey
	readOpenCodeGoStoredKey = func() string { opens++; return old() }
	t.Cleanup(func() { readOpenCodeGoStoredKey = old })
	d529Grant(t, false)
	if hasOpenCodeGoAccount(Read(p, now.Add(time.Minute))) {
		t.Fatal("the store-backed reading is still shown after the scope was refused")
	}
	if opens != 0 {
		t.Fatalf("the credential store was opened %d times after the refusal", opens)
	}
}
