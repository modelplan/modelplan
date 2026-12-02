// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

// G8 (owner b8-owner-50, b8-owner-58): the producer side of the shared cause gate. Each provider result in
// desktop/tests/shared/reader-causes.json keeps its own code through the reader vocabulary and projects to the row code
// the cockpit (g8-reader-causes.test.mjs) and the native surfaces (G8ReaderCauseFixtureTests.swift) map to one reason.
func TestG8SharedCauseFixtureProducerSide(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "..", "..", "desktop", "tests", "shared", "reader-causes.json"))
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Cases []struct {
			Name     string `json:"name"`
			Provider struct {
				ErrorCode string `json:"errorCode"`
			} `json:"provider"`
			RowCode  string `json:"rowCode"`
			Recovery struct {
				RowCode string `json:"rowCode"`
			} `json:"recovery"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(b, &f); err != nil {
		t.Fatal(err)
	}
	if len(f.Cases) < 4 {
		t.Fatalf("%d cases", len(f.Cases))
	}
	for _, c := range f.Cases {
		if got := ReaderErrorCode(c.Provider.ErrorCode); got != c.Provider.ErrorCode {
			t.Errorf("%s: reader code %q collapsed to %q", c.Name, c.Provider.ErrorCode, got)
		}
		out, ok := rows.MapSignal(rows.SignalError, c.Provider.ErrorCode)
		if !ok || string(out.Code) != c.RowCode {
			t.Errorf("%s: row code %q (mapped %t), want %q", c.Name, out.Code, ok, c.RowCode)
		}
		if out.Action == rows.ActionRefresh {
			t.Errorf("%s: a retry cannot resolve %s", c.Name, c.RowCode)
		}
		if after, ok := rows.MapSignal(rows.SignalStatus, c.Recovery.RowCode); !ok || string(after.Code) != c.Recovery.RowCode || after.State != rows.StateFresh {
			t.Errorf("%s: recovery %q maps to %+v", c.Name, c.Recovery.RowCode, after)
		}
	}
}

// G8 acceptance 3 (A24): a kiro-cli that rejects --agent-engine shows the incompatible-option cause through the common
// refresh and the row projection, not a generic background-service error that suggests retrying.
func TestKiroRejectedEngineFlagReachesTheRow(t *testing.T) {
	isolateHome(t)
	dir := t.TempDir()
	bin := filepath.Join(dir, "kiro-cli")
	script := "#!/bin/sh\necho \"error: unexpected argument '--agent-engine' found\" >&2\nexit 2\n"
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MODELPLAN_KIRO", bin)
	p := nativePaths(t)
	productionConsent(t, "kiro", true)
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "kiro", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	if err := RefreshNative(context.Background(), p, now); err != nil {
		t.Fatal(err)
	}
	r := Read(p, now)
	var source *SourceStatus
	for i := range r.Sources {
		if r.Sources[i].Source == "native:kiro" {
			source = &r.Sources[i]
		}
	}
	if source == nil || source.ErrorCode != "option_rejected" {
		t.Fatalf("kiro source after refresh = %+v", source)
	}
	row := replayRow(t, r, "kiro", now)
	if row == nil {
		t.Fatal("no kiro row")
	}
	code := row.Reason.Code
	for _, a := range row.Accounts {
		if a.LastFailure != nil {
			code = a.LastFailure.Code
		}
	}
	if code != rows.CodeOptionRejected {
		t.Fatalf("kiro row cause = %s (row reason %+v), want option_rejected", code, row.Reason)
	}
	if out := rows.Describe(code); out.Action == rows.ActionRefresh {
		t.Fatalf("the row still suggests a retry: %+v", out)
	}
}

// A22: each Antigravity model quota keeps its own short label, also when two models share a word.
func TestAntigravityScopeNamesAreDistinct(t *testing.T) {
	used := map[string]bool{}
	var got []string
	for _, slug := range []string{"gemini-4-hydrogen", "claude-opus-5.5", "gemini-3.8-flash-high", "gemini-3.7-flash-high", "gpt-oss-120b-medium", "gemini-3.1-pro"} {
		got = append(got, antigravityScopeName(slug, used))
	}
	want := []string{"Hydrog", "Opus", "Flash", "Flash2", "GPT", "Pro"}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("names = %v, want %v", got, want)
		}
	}
}
