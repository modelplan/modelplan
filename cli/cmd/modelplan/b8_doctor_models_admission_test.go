// SPDX-License-Identifier: MIT
package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/store"
)

// macrevb-1352-1: `doctor models` reads history through the same admission as the history view. Through the normal
// CLI entry: an admitted current-epoch record is listed; a stale-epoch record, a denied tool's record, and everything
// while readers or history are off are withheld in both output modes. The output never calls itself shareable.
func TestB8DoctorModelsHonoursHistoryAdmission(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_CACHE", t.TempDir())
	t.Setenv("MODELPLAN_HISTORY", "")
	f := newPublicationFixture(t, nil)
	srv, _ := publicationServer(t, &f)
	t.Setenv("MODELPLAN_BASE", srv.URL)
	if code, _, stderr := publicationRun("--json"); code != 0 {
		t.Fatalf("seed publication: exit=%d stderr=%s", code, stderr)
	}
	now := time.Now().UTC()
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	setCodexHistory := func(allowed bool) {
		t.Helper()
		if err := consent.Change(consent.Path(), func(s *consent.State) error {
			if err := consent.Set(s, "codex", true, "native:codex", "native", now.Add(-time.Hour)); err != nil {
				return err
			}
			s.RequireConsent = true
			s.Scopes[consent.ScopeCodexLocalHistory] = consent.Record{Allowed: allowed, ConsentTextVersion: consent.TextVersion}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	setCodexHistory(true)
	state, _ := consent.Current()
	epoch := &speed.GrantEpoch{StoreEpoch: state.StoreEpoch, RevokedGeneration: state.Revoked[consent.ScopeCodexLocalHistory]}
	stale := &speed.GrantEpoch{StoreEpoch: state.StoreEpoch, RevokedGeneration: epoch.RevokedGeneration + 7}
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	ledger := speed.PerfLedger{SchemaVersion: 1, Since: now.Add(-48 * time.Hour), Rows: []speed.PerfRow{}, Sessions: []speed.PerfSession{
		{GrantEpoch: epoch, Ref: "0000000000000001", Source: "codex", Days: []speed.SessionDay{{Day: "2026-11-29", Model: "admitted-raw-one"}}},
		{GrantEpoch: stale, Ref: "0000000000000002", Source: "codex", Days: []speed.SessionDay{{Day: "2026-11-29", Model: "stale-raw-two"}}},
		{GrantEpoch: epoch, Ref: "0000000000000003", Source: "claude-code", Days: []speed.SessionDay{{Day: "2026-11-29", Model: "denied-raw-three"}}},
	}}
	b, _ := json.Marshal(ledger)
	if err := os.MkdirAll(filepath.Dir(speed.PerfPath(st.Dir)), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(speed.PerfPath(st.Dir), b, 0o600); err != nil {
		t.Fatal(err)
	}
	doctor := func(args ...string) string {
		t.Helper()
		var out, stderr bytes.Buffer
		if code := run(append([]string{"doctor", "models"}, args...), nil, &out, &stderr); code != 0 {
			t.Fatalf("doctor models %v: exit %d %s", args, code, stderr.String())
		}
		return out.String()
	}
	for _, mode := range [][]string{{"--json"}, {}} {
		out := doctor(mode...)
		if !strings.Contains(out, "admitted-raw-one") {
			t.Fatalf("%v: the admitted record is missing:\n%s", mode, out)
		}
		if strings.Contains(out, "stale-raw-two") || strings.Contains(out, "denied-raw-three") {
			t.Fatalf("%v: a stale-epoch or denied record leaked:\n%s", mode, out)
		}
		if strings.Contains(out, "no personal data") {
			t.Fatalf("%v: the diagnostic calls raw ids shareable", mode)
		}
	}
	setCodexHistory(false)
	for _, mode := range [][]string{{"--json"}, {}} {
		if out := doctor(mode...); strings.Contains(out, "raw-") {
			t.Fatalf("history scope off: %v leaked:\n%s", mode, out)
		}
	}
	setCodexHistory(true)
	t.Setenv("MODELPLAN_READERS", "off")
	for _, mode := range [][]string{{"--json"}, {}} {
		if out := doctor(mode...); strings.Contains(out, "raw-") {
			t.Fatalf("readers off: %v leaked:\n%s", mode, out)
		}
	}
	t.Setenv("MODELPLAN_READERS", "")
	t.Setenv("MODELPLAN_HISTORY", "off")
	for _, mode := range [][]string{{"--json"}, {}} {
		if out := doctor(mode...); strings.Contains(out, "raw-") {
			t.Fatalf("history off: %v leaked:\n%s", mode, out)
		}
	}
}
