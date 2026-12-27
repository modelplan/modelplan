package owndevices

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/profile"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

func localView(t *testing.T) (speed.PerfView, consent.Admission) {
	t.Helper()
	t.Setenv("HOME", t.TempDir())
	t.Setenv("XDG_CONFIG_HOME", "")
	t.Setenv(profile.RootEnv, t.TempDir())
	state := consent.Empty()
	state.StoreEpoch = NewAlias()
	state.Scopes[consent.ScopeClaudeLocalHistory] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
	b, err := json.Marshal(state)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.MkdirAll(filepath.Dir(consent.Path()), 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(consent.Path(), b, 0600); err != nil {
		t.Fatal(err)
	}
	path, err := filepath.Abs("../speed/testdata/accounting/claude/projects/redacted/session.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	cache := t.TempDir()
	now := time.Date(2026, 11, 16, 12, 0, 0, 0, time.UTC)
	if err = speed.ObserveClaude(cache, path, false, speed.Ingest{}, now); err != nil {
		t.Fatal(err)
	}
	ledger, ok := speed.LoadPerf(cache)
	return speed.PerfView{OK: ok, Ledger: ledger, Now: now, Recording: true}, consent.NewAdmission(state, consent.Automatic)
}

func TestExport(t *testing.T) {
	view, a := localView(t)
	sub := NewAlias()
	bind := func(string, speed.SessionResponse) string { return sub }
	s, err := Export(NewAlias(), 1, 20, view, a, bind)
	if err != nil || len(s.Records) != 2 {
		t.Fatalf("%+v %v", s, err)
	}
	if s.Records[0].Tokens+s.Records[1].Tokens != 3090 || s.Records[0].Request == "" || s.Records[1].Request == "" || s.Records[0].Request == s.Records[1].Request {
		t.Fatal(s)
	}
	b, err := Encode(s)
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{"redacted", "sonnet", a.State().StoreEpoch, "session", "Model", "Tier", "GrantEpoch"} {
		if bytes.Contains(b, []byte(secret)) {
			t.Fatal("private field exported")
		}
	}
	denied, err := Export(s.Device, 2, 30, view, consent.NewAdmission(consent.Empty(), consent.Automatic), bind)
	if err != nil || len(denied.Records) != 0 {
		t.Fatal("denied history exported")
	}
	for _, rows := range view.Ledger.UsageSessions {
		for i := range rows {
			rows[i].At = time.Time{}
			rows[i].RequestKey = ""
		}
	}
	approx, err := Export(s.Device, 2, 30, view, a, bind)
	if err != nil || len(approx.Records) != 2 || approx.From != 0 || approx.Through != 0 || approx.Records[0].Request != "" {
		t.Fatal(approx, err)
	}
}
