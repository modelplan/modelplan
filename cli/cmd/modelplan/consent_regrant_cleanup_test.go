// SPDX-License-Identifier: MIT
package main

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/store"
)

type regrantFixture struct {
	t                       *testing.T
	st                      *store.Store
	observed, capture, lock string
}

func newRegrantFixture(t *testing.T) regrantFixture {
	t.Helper()
	home := consentFixtureHome(t)
	st, err := store.Locate()
	if err != nil {
		t.Fatal(err)
	}
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		return consent.Set(s, "copilot", true, "native:copilot", "native", time.Now())
	}); err != nil {
		t.Fatal(err)
	}
	observed := filepath.Join(home, "modelplan-cache", "observed")
	if err := os.MkdirAll(observed, 0700); err != nil {
		t.Fatal(err)
	}
	f := regrantFixture{t: t, st: st, observed: observed, capture: filepath.Join(observed, "copilot-v1.json"), lock: filepath.Join(observed, "native.lock")}
	f.write(f.capture, `{"pools":[],"goodGeneration":1}`)
	f.write(filepath.Join(observed, "pace.json"), `{"schemaVersion":1,"cycles":[{"source":"native:copilot"},{"source":"native:zai"}]}`)
	return f
}

func (f regrantFixture) write(path, body string) {
	f.t.Helper()
	if err := os.WriteFile(path, []byte(body), 0600); err != nil {
		f.t.Fatal(err)
	}
}

// disconnectBusy leaves the disconnect committed and its erasure owed.
func (f regrantFixture) disconnectBusy() {
	f.t.Helper()
	f.write(f.lock, "")
	if code, _, stderr := consentRun([]string{"disconnect", "copilot"}, ""); code == 0 || !strings.Contains(stderr, "permissions revoked") {
		f.t.Fatalf("busy disconnect returned %d, %q", code, stderr)
	}
	if !consent.Capture().CleanupPending("copilot") {
		f.t.Fatal("busy disconnect left nothing owed")
	}
}

func (f regrantFixture) allowScope(id string) {
	f.t.Helper()
	s, err := consent.Load(consent.Path())
	if err != nil {
		f.t.Fatal(err)
	}
	r, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "regrant-" + id, ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation, ConsentTextVersion: consent.TextVersion, Allow: []string{id}},
		consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) {
			return consent.Record{ReaderID: "native:copilot", Backend: "native"}, nil
		}})
	if err != nil || !r.Committed {
		f.t.Fatal(r, err)
	}
}

// restart stands for the next engine process: it knows only what is on disk.
func (f regrantFixture) restart() {
	f.t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var backend *appserver.SharedBackend
	_, closeBackend, err := newAppServerWithSources(ctx, appServerOptions{Offline: true}, appServerSources{
		Built: func(b *appserver.SharedBackend, _ *appserver.RefreshScheduler) { backend = b },
	})
	if err != nil || backend == nil {
		f.t.Fatalf("app-server: %v", err)
	}
	defer closeBackend()
	backend.IdleSteps().Watch(time.Now())
	for deadline := time.Now().Add(10 * time.Second); consent.Capture().AnyCleanupPending() && time.Now().Before(deadline); {
		time.Sleep(10 * time.Millisecond)
	}
}

func (f regrantFixture) assertOldDataErased() {
	f.t.Helper()
	if b, err := os.ReadFile(f.capture); err != nil || bytes.Contains(b, []byte("goodGeneration")) {
		f.t.Errorf("the capture from before the disconnect is still there: %q, %v", b, err)
	}
	b, err := os.ReadFile(filepath.Join(f.observed, "pace.json"))
	if err != nil || bytes.Contains(b, []byte("copilot")) || !bytes.Contains(b, []byte("zai")) {
		f.t.Errorf("quota history after the cleanup: %q, %v", b, err)
	}
	if consent.Capture().AnyCleanupPending() {
		f.t.Error("the finished erasure is still owed")
	}
}

// record is how every local writer commits: under the live admission.
func (f regrantFixture) record(body string) error {
	return consent.LocalWrite("copilot", func() error { return os.WriteFile(f.capture, []byte(body), 0600) })
}

// A grant after a disconnect is a new permission, not a pardon for the erasure the disconnect
// still owes. Nothing new is recorded for the tool until that erasure is done, so whatever the
// late erasure removes is from before the new grant.
func TestRegrantKeepsUnfinishedDisconnectCleanup(t *testing.T) {
	scope := func(ids ...string) func(regrantFixture) {
		return func(f regrantFixture) {
			for _, id := range ids {
				f.allowScope(id)
			}
		}
	}
	for _, tc := range []struct {
		name    string
		regrant func(regrantFixture)
		local   bool
	}{
		{"one scope", scope(consent.ScopeCopilotLocalHistory), true},
		{"another scope of the tool", scope(consent.ScopeCopilotRuntimeUsage), false},
		{"both scopes in turn", scope(consent.ScopeCopilotRuntimeUsage, consent.ScopeCopilotLocalHistory), true},
		{"the whole tool", func(f regrantFixture) {
			if err := consent.Change(consent.Path(), func(s *consent.State) error {
				return consent.Set(s, "copilot", true, "native:copilot", "native", time.Now())
			}); err != nil {
				f.t.Fatal(err)
			}
		}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newRegrantFixture(t)
			f.disconnectBusy()
			tc.regrant(f)
			connections := quotaPaths(f.st).ConnectionsFile
			if err := quota.SetConnection(connections, quota.QuotaSource{Provider: "copilot", Backend: quota.BackendNative, Enabled: true}); err != nil {
				t.Fatal(err)
			}
			grantedAt := time.Now()
			if !consent.Capture().CleanupPending("copilot") {
				t.Error("the new grant dropped the owed erasure")
			}
			if err := f.record("recorded too early"); err == nil {
				t.Error("a reading was recorded while the old ones were still owed erasure")
			}
			if s := consent.Capture().State(); s.AllowsScope(consent.ScopeCopilotRuntimeUsage, consent.Automatic) || s.AllowsScope(consent.ScopeCopilotLocalHistory, consent.Automatic) {
				t.Error("a scope was admitted while the tool's erasure was owed")
			}

			// A first restart while the lock is still held must keep the duty too.
			if code, out, stderr := consentRun([]string{"consent", "init", "--json"}, ""); code != 0 {
				t.Fatal(code, out, stderr)
			}
			if !consent.Capture().CleanupPending("copilot") {
				t.Error("a failed retry dropped the owed erasure")
			}
			if err := os.Remove(f.lock); err != nil {
				t.Fatal(err)
			}
			f.restart()
			f.assertOldDataErased()

			// The tool's own logs since the disconnect stay countable, as after a prompt cleanup.
			if at := speed.LoadCleared(filepath.Dir(f.observed)).Tools["copilot"]; at.IsZero() || at.After(grantedAt) {
				t.Errorf("history boundary %v hides what followed the grant at %v", at, grantedAt)
			}
			// The grant stands, and what is recorded under it outlives any later retry.
			if err := f.record("recorded under the new grant"); (err == nil) != tc.local {
				t.Errorf("recording under the new grant: %v", err)
			}
			if entries, err := quota.LoadConnections(connections); err != nil || len(entries) != 1 || !entries[0].Enabled {
				t.Errorf("the late cleanup turned the new connection off: %v, %v", entries, err)
			}
			f.restart()
			if b, err := os.ReadFile(f.capture); tc.local && (err != nil || string(b) != "recorded under the new grant") {
				t.Errorf("a later retry removed the new reading: %q, %v", b, err)
			}
		})
	}
}

// The other order: an erasure that ended before the grant owes nothing and holds nothing back.
func TestRegrantAfterFinishedDisconnectRecordsAtOnce(t *testing.T) {
	f := newRegrantFixture(t)
	if code, out, stderr := consentRun([]string{"disconnect", "copilot"}, ""); code != 0 {
		t.Fatal(code, out, stderr)
	}
	f.assertOldDataErased()
	f.allowScope(consent.ScopeCopilotLocalHistory)
	if err := f.record("new"); err != nil {
		t.Fatal(err)
	}
	f.restart()
	if b, err := os.ReadFile(f.capture); err != nil || string(b) != "new" {
		t.Fatalf("the new reading was removed: %q, %v", b, err)
	}
}

// A grant can land while a retry already waits for the cache locks. The retry may finish the
// erasure or leave it owed; it may neither lose it nor touch what is recorded afterwards.
func TestRegrantDuringCleanupRetry(t *testing.T) {
	f := newRegrantFixture(t)
	f.disconnectBusy()
	entered, done := make(chan struct{}, 1), make(chan error, 1)
	go func() {
		done <- consent.RetryCleanup(consent.Path(), func(scope string, forget bool, guard consent.EraseGuard) error {
			entered <- struct{}{}
			return cleanupScopeGuarded(f.st, scope, forget, guard)
		})
	}()
	<-entered
	f.allowScope(consent.ScopeCopilotLocalHistory)
	if err := os.Remove(f.lock); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	f.restart()
	f.assertOldDataErased()
	if err := f.record("new"); err != nil {
		t.Fatal(err)
	}
}

// Without an engine, the command that grants or refreshes is what finishes the erasure. The mark of
// a browser cookie cache is not a reading: it must neither hold the new grant back nor be lost.
func TestRegrantFinishesCleanupWithoutEngine(t *testing.T) {
	f := newRegrantFixture(t)
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		r := s.Tools["copilot"]
		r.BrowserCookieCache = true
		s.Tools["copilot"] = r
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	f.disconnectBusy()
	if finishOwedCleanup(f.st) {
		t.Fatal("a cleanup that holds no grant back was reported")
	}
	f.allowScope(consent.ScopeCopilotLocalHistory)
	if !finishOwedCleanup(f.st) || !consent.Capture().CleanupPending("copilot") {
		t.Fatal("a busy cleanup was reported as finished")
	}
	if err := os.Remove(f.lock); err != nil {
		t.Fatal(err)
	}
	if finishOwedCleanup(f.st) {
		t.Fatal("cleanup still owed with free locks")
	}
	f.assertOldDataErased()
	s, err := consent.Load(consent.Path())
	if err != nil || !s.Tools["copilot"].BrowserCookieCache {
		t.Fatalf("the cookie cache lost its mark: %+v, %v", s.Tools["copilot"], err)
	}
}
