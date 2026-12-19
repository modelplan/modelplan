// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// AUD-02 (macrevb-1587-2, -7, -8): an OpenCode Go reading is shown or kept only while it is proven to come from the
// key selected now. The tests look at the cache file and the report only.

const switchedGoKey = "fake-opencode-key-switched"

type goProofFixture struct {
	p    Paths
	now  time.Time
	code atomic.Int32
	// onRequest, when set, runs inside the quota request, before the answer.
	onRequest atomic.Value
	calls     atomic.Int32
}

func newGoProofFixture(t *testing.T, env string) *goProofFixture {
	t.Helper()
	isolateHome(t)
	f := &goProofFixture{now: time.Now()}
	f.code.Store(http.StatusOK)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.calls.Add(1)
		if hook, _ := f.onRequest.Load().(func()); hook != nil {
			hook()
		}
		w.WriteHeader(int(f.code.Load()))
		_, _ = w.Write([]byte(goOKBody))
	}))
	t.Cleanup(srv.Close)
	useClient(t, srv, "opencode.ai")
	f.p = nativePaths(t)
	t.Setenv("OPENCODE_API_KEY", env)
	openCodeSavedLogin(t)
	if err := SetConnection(f.p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	if env == "" {
		d529Grant(t, true)
	} else {
		d529Set(t, []string{consent.ScopeOpenCodeGoAccountUsageAPIKey}, nil)
	}
	return f
}

// read refreshes after the given time and fails the test on a refresh error.
func (f *goProofFixture) read(t *testing.T, after time.Duration) {
	t.Helper()
	calls := f.calls.Load()
	if err := RefreshNative(context.Background(), f.p, f.now.Add(after)); err != nil {
		t.Fatal(err)
	}
	if f.calls.Load() == calls {
		t.Fatalf("no request at +%s", after)
	}
}

func (f *goProofFixture) shown(after time.Duration) bool {
	return hasOpenCodeGoAccount(Read(f.p, f.now.Add(after)))
}

func goStoreDB() string { return filepath.Join(openCodeGoDataDir(), "opencode.db") }

func execGoStore(t *testing.T, path, query string, args ...any) {
	t.Helper()
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(query, args...); err != nil {
		t.Fatal(err)
	}
}

func switchGoStoreKey(t *testing.T, path, key string) {
	t.Helper()
	execGoStore(t, path, "UPDATE credential SET value = ? WHERE integration_id = 'opencode-go'", `{"type":"key","key":"`+key+`"}`)
}

// goEntry is the cached OpenCode Go entry as raw JSON, nil when there is none.
func goEntry(t *testing.T, p Paths) map[string]any {
	t.Helper()
	b, err := os.ReadFile(nativePath(p.Cache))
	if err != nil {
		t.Fatal(err)
	}
	var doc struct{ Providers []map[string]any }
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	for _, e := range doc.Providers {
		if e["provider"] == "opencodego" {
			return e
		}
	}
	return nil
}

func editGoEntry(t *testing.T, p Paths, edit func(map[string]any)) {
	t.Helper()
	b, err := os.ReadFile(nativePath(p.Cache))
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	for _, e := range doc["providers"].([]any) {
		if m := e.(map[string]any); m["provider"] == "opencodego" {
			edit(m)
		}
	}
	b, _ = json.Marshal(doc)
	if err := os.WriteFile(nativePath(p.Cache), b, 0o600); err != nil {
		t.Fatal(err)
	}
}

func goWindows(e map[string]any) int {
	w, _ := e["windows"].([]any)
	return len(w)
}

// A switched key withdraws the previous key's reading at once, whatever the identity setting was and is.
func TestGoKeySwitchWithdrawsTheReading(t *testing.T) {
	for _, tc := range []struct{ name, read, view string }{
		{"identity on", "", ""}, {"identity off", "off", "off"}, {"turned off", "", "off"}, {"turned on", "off", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("MODELPLAN_IDENTITY", tc.read)
			f := newGoProofFixture(t, "")
			f.read(t, 0)
			t.Setenv("MODELPLAN_IDENTITY", tc.view)
			if !f.shown(time.Minute) || !f.shown(time.Minute) {
				t.Fatal("control: the same key's reading is not shown")
			}
			switchGoStoreKey(t, goStoreDB(), switchedGoKey)
			if f.shown(2 * time.Minute) {
				t.Fatal("the previous key's reading is still shown")
			}
			f.read(t, time.Hour)
			if !f.shown(time.Hour) {
				t.Fatal("no reading after a read with the new key")
			}
		})
	}
}

func TestGoConfiguredKeySwitchWithdrawsTheReading(t *testing.T) {
	f := newGoProofFixture(t, "fake-env-key-a")
	f.read(t, 0)
	if !f.shown(time.Minute) {
		t.Fatal("control: the same key's reading is not shown")
	}
	t.Setenv("OPENCODE_API_KEY", "fake-env-key-b")
	if f.shown(time.Minute) {
		t.Fatal("the previous key's reading is still shown")
	}
}

// macrevb-1587-2: a reading without a proof this version knows counts as no reading, shown or kept.
func TestGoReadingWithoutAKnownProofIsNoReading(t *testing.T) {
	for _, identity := range []string{"", "off"} {
		for name, edit := range map[string]func(map[string]any){
			"older format":    func(e map[string]any) { delete(e, "accountProof") },
			"unknown version": func(e map[string]any) { e["accountProof"] = map[string]any{"v": 99, "nonce": "00", "mac": "00"} },
		} {
			t.Run("identity="+identity+"/"+name, func(t *testing.T) {
				t.Setenv("MODELPLAN_IDENTITY", identity)
				f := newGoProofFixture(t, "")
				f.read(t, 0)
				editGoEntry(t, f.p, edit)
				if f.shown(time.Minute) {
					t.Fatal("shown before the first read")
				}
				f.code.Store(http.StatusInternalServerError)
				f.read(t, time.Hour)
				if n := goWindows(goEntry(t, f.p)); n != 0 || f.shown(time.Hour) {
					t.Fatalf("a failed first read kept %d windows", n)
				}
			})
		}
		t.Run("identity="+identity+"/control: the same key's failure keeps its reading", func(t *testing.T) {
			t.Setenv("MODELPLAN_IDENTITY", identity)
			f := newGoProofFixture(t, "")
			f.read(t, 0)
			f.code.Store(http.StatusInternalServerError)
			f.read(t, time.Hour)
			if goWindows(goEntry(t, f.p)) == 0 || !f.shown(time.Hour) {
				t.Fatal("the same key's reading was dropped by a failed read")
			}
		})
	}
}

// macrevb-1587-8: the key changes while the projection samples it.
func TestGoKeySwitchDuringTheSample(t *testing.T) {
	sample := func(t *testing.T, during func()) (f *goProofFixture) {
		f = newGoProofFixture(t, "")
		f.read(t, 0)
		previous, fired := readOpenCodeGoStoredKey, false
		readOpenCodeGoStoredKey = func(admit func() bool) string {
			key := previous(admit)
			if !fired {
				fired = true
				during()
			}
			return key
		}
		t.Cleanup(func() { readOpenCodeGoStoredKey = previous })
		return f
	}
	t.Run("the key changes", func(t *testing.T) {
		f := sample(t, func() { switchGoStoreKey(t, goStoreDB(), switchedGoKey) })
		if f.shown(time.Minute) {
			t.Fatal("the projection that sampled across the switch shows the previous key's reading")
		}
		if f.shown(time.Minute) {
			t.Fatal("the next projection shows the previous key's reading")
		}
	})
	t.Run("control: the key changed before", func(t *testing.T) {
		f := sample(t, func() {})
		switchGoStoreKey(t, goStoreDB(), switchedGoKey)
		if f.shown(time.Minute) {
			t.Fatal("the previous key's reading is shown")
		}
	})
	// OpenCode writes its database all the time while it runs; that must not blank the card.
	t.Run("control: something else in the database changes", func(t *testing.T) {
		f := sample(t, func() { execGoStore(t, goStoreDB(), "CREATE TABLE session_message (id TEXT)") })
		if !f.shown(time.Minute) {
			t.Fatal("an unrelated write during the sample hides the reading")
		}
	})
}

func TestGoKeySwitchDuringTheRequestPublishesNothing(t *testing.T) {
	for _, code := range []int{http.StatusOK, http.StatusInternalServerError, http.StatusTooManyRequests} {
		t.Run(http.StatusText(code), func(t *testing.T) {
			f := newGoProofFixture(t, "")
			f.read(t, 0)
			f.code.Store(int32(code))
			f.onRequest.Store(func() { switchGoStoreKey(t, goStoreDB(), switchedGoKey) })
			f.read(t, time.Hour)
			if n := goWindows(goEntry(t, f.p)); n != 0 || f.shown(time.Hour) {
				t.Fatalf("a read across a key switch published %d windows", n)
			}
			// The result is void, not parked: going back to the first key does not bring it back.
			switchGoStoreKey(t, goStoreDB(), fakeGoKey)
			if f.shown(time.Hour) {
				t.Fatal("the discarded reading came back with the first key")
			}
			at := f.now.Add(time.Hour)
			attempt, err := readReaderAttempt(f.p.Cache, "opencodego")
			if err != nil {
				t.Fatal(err)
			}
			if code == http.StatusTooManyRequests {
				if attempt.ServerUntil == nil || !attempt.ServerUntil.After(at) {
					t.Fatal("discarding a rate-limited reading dropped the server wait")
				}
			} else if !readingReleased(f.p.Cache, "opencodego", at) {
				t.Fatal("a discarded reading left an ordinary reservation")
			}
		})
	}
}

func TestGoKeyABAKeepsNothingAcrossAnotherKeysRead(t *testing.T) {
	f := newGoProofFixture(t, "")
	f.read(t, 0)
	switchGoStoreKey(t, goStoreDB(), switchedGoKey)
	f.code.Store(http.StatusInternalServerError)
	f.read(t, time.Hour)
	if n := goWindows(goEntry(t, f.p)); n != 0 {
		t.Fatalf("a failed read with the new key kept %d windows of the old key", n)
	}
	switchGoStoreKey(t, goStoreDB(), fakeGoKey)
	if f.shown(time.Hour) {
		t.Fatal("the first key's old reading came back")
	}
}

// A view admitted before a withdrawal neither shows the reading nor opens OpenCode's store, also after a new grant.
func TestGoFrozenViewOpensNoStoreAfterAWithdrawal(t *testing.T) {
	for _, regrant := range []bool{false, true} {
		f := newGoProofFixture(t, "")
		f.read(t, 0)
		frozen := f.p
		admission := consent.Capture()
		frozen.Admission = &admission
		if !hasOpenCodeGoAccount(Read(frozen, f.now.Add(time.Minute))) {
			t.Fatal("control: not shown before the withdrawal")
		}
		previous, opens := readOpenCodeGoStoredKey, 0
		readOpenCodeGoStoredKey = func(admit func() bool) string { opens++; return previous(admit) }
		d529Grant(t, false)
		if regrant {
			d529Grant(t, true)
		}
		shown := hasOpenCodeGoAccount(Read(frozen, f.now.Add(2*time.Minute)))
		readOpenCodeGoStoredKey = previous
		if shown || opens != 0 {
			t.Fatalf("regrant=%v: shown=%v, %d store opens", regrant, shown, opens)
		}
	}
}

// With nothing written in OpenCode's store the key is not read again for every projection.
func TestGoUnchangedStoreIsSampledOnce(t *testing.T) {
	f := newGoProofFixture(t, "")
	f.read(t, 0)
	old := time.Now().Add(-time.Hour)
	entries, _ := os.ReadDir(openCodeGoDataDir())
	for _, e := range entries {
		if err := os.Chtimes(filepath.Join(openCodeGoDataDir(), e.Name()), old, old); err != nil {
			t.Fatal(err)
		}
	}
	previous, opens := readOpenCodeGoStoredKey, 0
	readOpenCodeGoStoredKey = func(admit func() bool) string { opens++; return previous(admit) }
	t.Cleanup(func() { readOpenCodeGoStoredKey = previous })
	for i := 0; i < 5; i++ {
		if !f.shown(time.Minute) {
			t.Fatal("not shown")
		}
	}
	if opens != 1 {
		t.Fatalf("%d store reads for 5 projections of an unchanged store, want 1", opens)
	}
	switchGoStoreKey(t, goStoreDB(), switchedGoKey)
	if f.shown(time.Minute) {
		t.Fatal("the remembered sample outlived a key switch")
	}
}

func TestGoAlternateDatabaseSwitchWithdrawsTheReading(t *testing.T) {
	f := newGoProofFixture(t, "")
	b, err := os.ReadFile(goStoreDB())
	if err != nil {
		t.Fatal(err)
	}
	alt := filepath.Join(t.TempDir(), "alt.db")
	if err := os.WriteFile(alt, b, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("OPENCODE_DB", alt)
	f.read(t, 0)
	if !f.shown(time.Minute) {
		t.Fatal("control: no reading from the alternate database")
	}
	switchGoStoreKey(t, alt, switchedGoKey)
	if f.shown(time.Minute) {
		t.Fatal("the previous key's reading is still shown")
	}
}

// macrevb-1587-7: the proof lives in the reading, so Forget has nothing else to find.
func TestGoForgetLeavesNoProof(t *testing.T) {
	t.Run("no snapshot", func(t *testing.T) {
		f := newGoProofFixture(t, "")
		if err := os.MkdirAll(filepath.Join(f.p.Cache, "observed"), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := EraseScope(f.p, consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, true); err != nil {
			t.Fatal(err)
		}
	})
	t.Run("busy, then retried", func(t *testing.T) {
		f := newGoProofFixture(t, "")
		f.read(t, 0)
		if goEntry(t, f.p)["accountProof"] == nil {
			t.Fatal("the reading carries no proof")
		}
		lock := filepath.Join(f.p.Cache, "observed", "native.lock")
		if err := os.WriteFile(lock, nil, 0o600); err != nil {
			t.Fatal(err)
		}
		if err := EraseScope(f.p, consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, true); err == nil {
			t.Fatal("Forget reported success while the reading was locked")
		}
		if err := os.Remove(lock); err != nil {
			t.Fatal(err)
		}
		if err := EraseScope(f.p, consent.ScopeOpenCodeGoAccountUsageOpenCodeStore, true); err != nil {
			t.Fatal(err)
		}
		b, _ := os.ReadFile(nativePath(f.p.Cache))
		if goEntry(t, f.p) != nil || strings.Contains(string(b), "accountProof") || f.shown(time.Minute) {
			t.Fatalf("Forget left the reading: %s", b)
		}
	})
}

// Neither the key nor a fixed hash of it is stored or reported, and two proofs of one key cannot be matched.
func TestGoProofRevealsAndLinksNothing(t *testing.T) {
	for _, identity := range []string{"", "off"} {
		t.Run("identity="+identity, func(t *testing.T) {
			t.Setenv("MODELPLAN_IDENTITY", identity)
			f := newGoProofFixture(t, "")
			f.read(t, 0)
			first, _ := goEntry(t, f.p)["accountProof"].(map[string]any)
			f.read(t, time.Hour)
			second, _ := goEntry(t, f.p)["accountProof"].(map[string]any)
			if first == nil || second == nil || first["nonce"] == second["nonce"] || first["mac"] == second["mac"] {
				t.Fatalf("proofs of two readings: %v, %v", first, second)
			}
			report, _ := json.Marshal(Read(f.p, f.now.Add(time.Hour)))
			diagnostics, _ := json.Marshal(ReaderDiagnostics(f.p, f.now.Add(time.Hour)))
			if text := string(report) + string(diagnostics); strings.Contains(text, "accountProof") || strings.Contains(text, second["mac"].(string)) {
				t.Fatal("the report or the diagnostics carry the proof")
			}
			sum := sha256.Sum256([]byte(fakeGoKey))
			fixed := hex.EncodeToString(sum[:])
			_ = filepath.WalkDir(f.p.Cache, func(path string, d os.DirEntry, err error) error {
				if err != nil || d.IsDir() {
					return err
				}
				b, _ := os.ReadFile(path)
				if strings.Contains(string(b), fakeGoKey) || strings.Contains(string(b), fixed) {
					t.Errorf("%s holds the key or its fixed hash", filepath.Base(path))
				}
				return nil
			})
			if identity == "off" {
				if m, ok := readSubscriptionMap(f.p.Cache); ok && len(m.Refs) != 0 {
					t.Fatalf("identity off made %d references", len(m.Refs))
				}
			}
		})
	}
}
