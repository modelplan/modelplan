// SPDX-License-Identifier: MIT
package detect

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"
)

// D230 (owner 2026-11-13): OpenCode installed is not an OpenCode Go subscription. The subscription is
// found from an "opencode-go" entry in OpenCode's own key store, by existence only. Synthetic homes;
// the secret below must never reach the report.
const d230Secret = "sk-synthetic-opencode-go-SECRET-never-read"

func d230Home(t *testing.T) string {
	t.Helper()
	home := t.TempDir()
	if err := os.MkdirAll(filepath.Join(home, ".config", "opencode"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(home, ".local", "share", "opencode"), 0o700); err != nil {
		t.Fatal(err)
	}
	return home
}

func d230Tool(t *testing.T, e Env) Tool {
	t.Helper()
	r := Run(Fallback(), e, "1.0.0", "built-in")
	b, _ := json.Marshal(r)
	if bytes.Contains(b, []byte(d230Secret)) || bytes.Contains(b, []byte("SECRET")) {
		t.Fatal("the key value reached the detection report")
	}
	for _, tool := range r.Tools {
		if tool.ProviderID == "opencodego" {
			return tool
		}
	}
	t.Fatal("no OpenCode detector")
	return Tool{}
}

func d230DB(t *testing.T, home, integration string, active int) {
	t.Helper()
	path := filepath.Join(home, ".local", "share", "opencode", "opencode.db")
	u := url.URL{Scheme: "file", Path: path}
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, q := range []string{`CREATE TABLE IF NOT EXISTS credential (integration_id TEXT, active INTEGER, value TEXT)`} {
		if _, err := db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.Exec(`INSERT INTO credential VALUES (?, ?, ?)`, integration, active, d230Secret); err != nil {
		t.Fatal(err)
	}
}

func d230Auth(t *testing.T, home, body string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(home, ".local", "share", "opencode", "auth.json"), []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestD230OpenCodeGoSubscriptionIsFoundByEntryExistenceOnly(t *testing.T) {
	cases := []struct {
		name  string
		setup func(t *testing.T, home string, e *Env)
		want  string
	}{
		{"OpenCode only", func(*testing.T, string, *Env) {}, SubscriptionNotFound},
		{"auth.json opencode-go entry", func(t *testing.T, h string, _ *Env) {
			d230Auth(t, h, `{"anthropic":{"type":"api","key":"x"},"opencode-go":{"type":"api","key":"`+d230Secret+`"}}`)
		}, SubscriptionFound},
		{"auth.json other provider whose value names opencode-go", func(t *testing.T, h string, _ *Env) {
			d230Auth(t, h, `{"openrouter":{"type":"api","key":"opencode-go","note":{"opencode-go":1}},"x":["opencode-go"]}`)
		}, SubscriptionNotFound},
		{"legacy entry behind linked database", func(t *testing.T, h string, _ *Env) {
			d230Auth(t, h, `{"opencode-go":{"type":"api","key":"old"}}`)
			if err := os.Symlink("auth.json", filepath.Join(h, ".local", "share", "opencode", "opencode.db")); err != nil {
				t.Fatal(err)
			}
		}, SubscriptionNotFound},
		{"legacy entry after sign-out", func(t *testing.T, h string, _ *Env) {
			d230Auth(t, h, `{"opencode-go":{"type":"api","key":"old"}}`)
			d230DB(t, h, "opencode-go", 0)
		}, SubscriptionNotFound},
		{"database active row", func(t *testing.T, h string, _ *Env) { d230DB(t, h, "opencode-go", 1) }, SubscriptionFound},
		{"database inactive row", func(t *testing.T, h string, _ *Env) { d230DB(t, h, "opencode-go", 0) }, SubscriptionNotFound},
		{"database other integration", func(t *testing.T, h string, _ *Env) { d230DB(t, h, "anthropic", 1) }, SubscriptionNotFound},
		{"OPENCODE_API_KEY set", func(_ *testing.T, _ string, e *Env) { e.OpenCodeKeySet = true }, SubscriptionFound},
		{"XDG_DATA_HOME store", func(t *testing.T, h string, e *Env) {
			e.DataHome = filepath.Join(h, "xdg")
			if err := os.MkdirAll(filepath.Join(e.DataHome, "opencode"), 0o700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(e.DataHome, "opencode", "auth.json"), []byte(`{"opencode-go":{"key":"`+d230Secret+`"}}`), 0o600); err != nil {
				t.Fatal(err)
			}
		}, SubscriptionFound},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			home := d230Home(t)
			e := Env{Home: home, Path: t.TempDir(), OS: "darwin"}
			tc.setup(t, home, &e)
			tool := d230Tool(t, e)
			if !tool.Detected {
				t.Fatal("OpenCode itself must stay detected (its local history is readable)")
			}
			if tool.Subscription != tc.want {
				t.Fatalf("subscription %q, want %q", tool.Subscription, tc.want)
			}
			// D529: the OpenCode store path is detected only by a store entry; an OPENCODE_API_KEY alone is not one.
			undetected := strings.Join(tool.UndetectedScopes(), ",")
			want := ""
			switch {
			case tc.want == SubscriptionNotFound:
				want = OpenCodeGoScope + "," + OpenCodeGoStoreScope
			case tc.name == "OPENCODE_API_KEY set":
				want = OpenCodeGoStoreScope
			}
			if undetected != want {
				t.Fatalf("undetected scopes %q, want %q", undetected, want)
			}
		})
	}
	// Not installed: no subscription check runs at all.
	if tool := d230Tool(t, Env{Home: t.TempDir(), Path: t.TempDir(), OS: "darwin"}); tool.Subscription != "" || tool.UndetectedScopes() != nil {
		t.Fatalf("checked an absent tool: %+v", tool)
	}
}

// OpenCode keeps its database in WAL mode while it runs. Existence detection runs before any saved-key scope is
// granted, so it opens OpenCode's file in place with immutable=1 and never copies it (macrevb-1388-9): a credential
// committed by the open writer and not yet checkpointed is found once OpenCode checkpoints it (at the latest when it
// closes the database). OpenCode's directory is never changed, and no file is created in the temporary directory.
func TestD230OpenCodeGoEntryInLiveWALIsFoundOnceCheckpointed(t *testing.T) {
	home := d230Home(t)
	tmp := t.TempDir()
	t.Setenv("TMPDIR", tmp)
	store := filepath.Join(home, ".local", "share", "opencode")
	path := filepath.Join(store, "opencode.db")
	w, err := sql.Open("sqlite", (&url.URL{Scheme: "file", Path: path}).String())
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	w.SetMaxOpenConns(1)
	for _, q := range []string{`PRAGMA journal_mode=WAL`, `PRAGMA wal_autocheckpoint=0`,
		`CREATE TABLE credential (integration_id TEXT, active INTEGER, value TEXT)`, `PRAGMA wal_checkpoint(TRUNCATE)`} {
		if _, err := w.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := w.Exec(`INSERT INTO credential VALUES ('opencode-go', 1, ?)`, d230Secret); err != nil {
		t.Fatal(err)
	}
	if fi, err := os.Stat(path + "-wal"); err != nil || fi.Size() == 0 {
		t.Fatalf("precondition: the committed row must still be in the WAL (%v)", err)
	}
	files := func() map[string]string {
		out := map[string]string{}
		entries, _ := os.ReadDir(store)
		for _, e := range entries {
			b, _ := os.ReadFile(filepath.Join(store, e.Name()))
			out[e.Name()] = string(b)
		}
		return out
	}
	OpenCodeDBCopyHook = func() { t.Fatal("existence detection copied OpenCode's database") }
	defer func() { OpenCodeDBCopyHook = nil }()
	before := files()
	if tool := d230Tool(t, Env{Home: home, Path: t.TempDir(), OS: "darwin"}); tool.Subscription != SubscriptionNotFound {
		t.Fatalf("subscription %q from a row only in the live WAL (immutable probe reads the database file only)", tool.Subscription)
	}
	if after := files(); !reflect.DeepEqual(before, after) {
		t.Fatal("existence detection changed OpenCode's directory")
	}
	if entries, _ := os.ReadDir(tmp); len(entries) != 0 {
		t.Fatalf("existence detection created %d temporary entries", len(entries))
	}
	if _, err := w.Exec(`PRAGMA wal_checkpoint(PASSIVE)`); err != nil {
		t.Fatal(err)
	}
	if tool := d230Tool(t, Env{Home: home, Path: t.TempDir(), OS: "darwin"}); tool.Subscription != SubscriptionFound {
		t.Fatalf("subscription %q once OpenCode checkpointed the row", tool.Subscription)
	}
	var n int
	if err := w.QueryRow(`SELECT count(*) FROM credential`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("source database changed: %d %v", n, err)
	}
}

// Startup and every read remove private copies whose owner process is gone, whatever their age (macrevb-1388-9,
// round 4): only ModelPlan's own prefix, only directories (never a symbolic link), never one whose owner lock is held
// by a live reader, however old; a directory without its owner marker is an orphan and removed at any age.
func TestRemoveStaleOpenCodeDBCopies(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skip("owner locks are read on macOS and Linux")
	}
	tmp := t.TempDir()
	t.Setenv("TMPDIR", tmp)
	now := time.Now()
	mk := func(name string, age time.Duration, owner bool) string {
		p := filepath.Join(tmp, name)
		if err := os.MkdirAll(p, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(p, "opencode.db"), []byte(d230Secret), 0o600); err != nil {
			t.Fatal(err)
		}
		if owner {
			if err := os.WriteFile(filepath.Join(p, openCodeDBCopyOwnerFile), nil, 0o600); err != nil {
				t.Fatal(err)
			}
		}
		if err := os.Chtimes(p, now.Add(-age), now.Add(-age)); err != nil {
			t.Fatal(err)
		}
		return p
	}
	orphanFresh := mk(openCodeDBCopyPrefix+"111-1-a", time.Second, true)
	orphanOld := mk(openCodeDBCopyPrefix+"112-1-b", time.Hour, true)
	unownedOld := mk(openCodeDBCopyPrefix+"113-1-c", time.Hour, false)
	unownedFresh := mk(openCodeDBCopyPrefix+"114-1-d", time.Second, false)
	live := mk(openCodeDBCopyPrefix+"115-1-e", time.Hour, false)
	unlock, held, err := lockOpenCodeCopyOwner(filepath.Join(live, openCodeDBCopyOwnerFile), true)
	if err != nil || !held {
		t.Fatalf("live owner lock: %v %v", held, err)
	}
	defer unlock()
	other := mk("someone-else-333", time.Hour, true)
	target := mk("target", time.Hour, true)
	link := filepath.Join(tmp, openCodeDBCopyPrefix+"link")
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	RemoveStaleOpenCodeDBCopies(now)
	for _, p := range []string{orphanFresh, orphanOld, unownedOld, unownedFresh} {
		if _, err := os.Lstat(p); !os.IsNotExist(err) {
			t.Fatalf("%s: a copy whose owner is gone was kept", filepath.Base(p))
		}
	}
	for _, p := range []string{filepath.Join(live, "opencode.db"), other, link, filepath.Join(target, "opencode.db")} {
		if _, err := os.Lstat(p); err != nil {
			t.Fatalf("%s was removed: %v", p, err)
		}
	}
}

// The key-only scan hands out key names and nothing else: every visited slice is a top-level key,
// and no value byte (the secret) is ever passed to the caller.
func TestD230AuthScanVisitsKeysOnlyNeverValues(t *testing.T) {
	body := []byte(` {"a\"b": {"key": "` + d230Secret + `", "n": [1, {"opencode-go": "` + d230Secret + `"}]}, "opencode-go" : {"key":"` + d230Secret + `"}, "z": "` + d230Secret + `", "num": 12.5, "t": true}`)
	var keys []string
	topLevelKeys(body, func(k []byte) {
		if bytes.Contains(k, []byte("SECRET")) {
			t.Fatalf("a value reached the visitor: %q", k)
		}
		keys = append(keys, string(k))
	})
	if strings.Join(keys, "|") != `a\"b|opencode-go|z|num|t` {
		t.Fatalf("keys %q", keys)
	}
	// Truncated or malformed stores never count as an entry.
	for _, bad := range []string{``, `[]`, `{"opencode-go"`, `{"opencode-go":`, `{"opencode-go":{"key":"x"`, `"opencode-go"`} {
		topLevelKeys([]byte(bad), func(k []byte) {
			if string(k) == "opencode-go" {
				t.Fatalf("malformed %q counted", bad)
			}
		})
	}
	// An oversized file is not read at all.
	dir := t.TempDir()
	big := filepath.Join(dir, "auth.json")
	if err := os.WriteFile(big, append([]byte(`{"opencode-go":{"key":"x"},"pad":"`), append(bytes.Repeat([]byte("a"), 70<<10), '"', '}')...), 0o600); err != nil {
		t.Fatal(err)
	}
	if authFileHasKey(big, "opencode-go") {
		t.Fatal("an oversized key store was scanned")
	}
}
