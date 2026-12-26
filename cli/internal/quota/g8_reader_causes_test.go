// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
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
				ErrorCode  string `json:"errorCode"`
				Credential string `json:"credential"`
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
		code := c.Provider.ErrorCode
		if c.Provider.Credential == "pasted_key" { // #2986; TestRefusedSavedKeyHasOneReasonAndStep reads it end to end
			code = savedKeyFailure(code)
		}
		out, ok := rows.MapSignal(rows.SignalError, code)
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
	for name, script := range map[string]string{
		// The CLI prints the usage error and exits before reading stdin (the write fails, or stdout ends first).
		"stderr then exit": "#!/bin/sh\necho \"error: unexpected argument '--agent-engine' found\" >&2\nexit 2\n",
		// macrevb-1407-3: stdout closes first, the rejection reaches stderr a moment later.
		"stdout closed before stderr": "#!/bin/sh\nexec 1>&-\nsleep 0.2\necho \"error: unexpected argument '--agent-engine' found\" >&2\nexit 2\n",
	} {
		t.Run(name, func(t *testing.T) {
			isolateHome(t)
			dir := t.TempDir()
			bin := filepath.Join(dir, "kiro-cli")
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
			// The row says to update the tool, never to retry, in the ruled words of both languages (#3192).
			update := rows.Text{EN: "This tool version is too old; update it", ZH: "这个工具版本太旧，请更新"}
			if out := rows.Describe(code); out.Action == rows.ActionRefresh || out.Text != update {
				t.Fatalf("the row does not point to an update: %+v", out)
			}
		})
	}
}

// A22, macrevb-1407-4: each Antigravity model quota keeps its own short label in either order, and a reviewed scope's
// fixed label (gemini-2.5-flash Flash, rows.ScopeLabel) is never taken by another quota.
func TestAntigravityScopeNamesAreDistinct(t *testing.T) {
	slugs := []string{"gemini-3.8-flash-high", "claude-opus-5-5", "gemini-2.5-flash", "", "gemini-3.7-flash-high", "gpt-oss-120b-medium", ""}
	want := map[string]string{"gemini-3.8-flash-high": "Flash2", "claude-opus-5-5": "Opus", "gemini-2.5-flash": "Flash", "gpt-oss-120b-medium": "GPT"}
	for _, order := range [][]string{slugs, {slugs[6], slugs[5], slugs[4], slugs[3], slugs[2], slugs[1], slugs[0]}} {
		got := antigravityWindowNames(order)
		seen := map[string]bool{}
		for i, name := range got {
			if order[i] == "" {
				if name != "" {
					t.Fatalf("order %v: an unreviewed model got a reader name %q", order, name)
				}
				continue
			}
			if seen[name] || name == "" {
				t.Fatalf("order %v: names %v repeat or are empty", order, got)
			}
			seen[name] = true
			if w, ok := want[order[i]]; ok && order[i] != "gemini-3.8-flash-high" && order[i] != "gemini-3.7-flash-high" && name != w {
				t.Fatalf("order %v: %s named %s, want %s", order, order[i], name, w)
			}
			if order[i] == "gemini-2.5-flash" && name != "Flash" {
				t.Fatalf("the reviewed Flash lost its label: %v", got)
			}
		}
		if seen["Model"] || seen["Model2"] {
			t.Fatalf("models without a reviewed enum are named by the row, not the reader: %v", got)
		}
	}
}

func TestOpenCodeGoNoPlanReachesTheRow(t *testing.T) {
	isolateHome(t)
	t.Setenv("OPENCODE_API_KEY", "test-key")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"error":{"type":"EntitlementError"}}`))
	}))
	defer srv.Close()
	oldClient := nativeClient
	nativeClient = readerFixtureClient(t, srv, "opencode.ai")
	defer func() { nativeClient = oldClient }()

	p := nativePaths(t)
	productionConsent(t, "opencodego", true)
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	if err := RefreshNative(context.Background(), p, now); err != nil {
		t.Fatal(err)
	}
	row := replayRow(t, Read(p, now), "opencodego", now)
	if row == nil || row.Reason.Code != rows.CodeNoPlan {
		t.Fatalf("expected the no-plan row: %+v", row)
	}
	if row.Reason.Text.EN != "This key has no OpenCode Go subscription" || row.Reason.Text.ZH != "这个密钥没有开通 OpenCode Go 套餐" || row.NextStep == nil || row.NextStep.Action != rows.ActionNone {
		t.Fatalf("expected an OpenCode Go subscription reason without a recovery action: %+v", row)
	}
}
