// SPDX-License-Identifier: MIT
package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/modelid"
	"github.com/modelplan/modelplan/cli/internal/store"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

func TestDoctorUsageResultStates(t *testing.T) {
	index := modelid.New([]digest.Model{{ID: "fixture-model"}})
	for _, tool := range append(localusage.HistoryProviders(), toolid.LedgerSources()...) {
		t.Run(tool, func(t *testing.T) {
			for _, tc := range []struct {
				sessions    int
				ids         []string
				state, want string
			}{
				{2, []string{"fixture-model", "fixture-model"}, "", "PASS"},
				{1, []string{"fixture-model", "unlisted-model"}, "", "WARN"},
				{0, nil, "FAIL", "FAIL"},
				{0, nil, "", "SKIP"},
			} {
				row := usageRow(tool, tc.sessions, tc.ids, tc.state, index, false)
				if row.Result != tc.want || len(row.IDs) != 0 {
					t.Fatalf("unexpected row: %+v", row)
				}
				var out bytes.Buffer
				if code := printUsageRows(&out, []doctorUsageRow{row}, true, false); (code != 0) != (tc.want == "FAIL") {
					t.Fatal("wrong exit code", code)
				}
				if strings.Contains(out.String(), "fixture-model") || strings.Contains(out.String(), "unlisted-model") {
					t.Fatal("model ID leaked")
				}
			}
		})
	}
}

func TestDoctorUsageShowIDsExcludesPathsAndAccounts(t *testing.T) {
	row := usageRow("codex", 1, []string{"safe-fixture-model", "/private/project/model", `C:\private\model`, "private@example.invalid"}, "", modelid.New(nil), true)
	if row.Unpublished != 4 || !reflect.DeepEqual(row.IDs, []string{"safe-fixture-model"}) {
		t.Fatal("incorrect disclosure", row)
	}
}

func TestDoctorUsageOfflineAndPrivate(t *testing.T) {
	isolateHome(t)
	home, _ := os.UserHomeDir()
	cache := filepath.Join(home, "private-cache")
	t.Setenv("MODELPLAN_CACHE", cache)
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	saveVerifiedPublication(t, st, now)
	t.Setenv("MODELPLAN_HISTORY", "")
	t.Setenv("MODELPLAN_READERS", "")
	t.Setenv("MODELPLAN_GEMINI", "")
	t.Setenv("MODELPLAN_GEMINI_HOME", "")
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		return consent.Set(s, "gemini", true, "native:gemini", "native", now)
	}); err != nil {
		t.Fatal(err)
	}
	if err := localusage.SetGemini(home, true); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(localusage.GeminiHome(home), "tmp", "private-project", "chats", "session-private-name.json")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	fixture := `{"sessionId":"private-name","projectHash":"private-project","messages":[{"id":"private-account","type":"gemini","timestamp":"` + now.Add(-time.Hour).Format(time.RFC3339Nano) + `","model":"unlisted-fixture-model","tokens":{"input":10,"output":2}}]}`
	if err := os.WriteFile(path, []byte(fixture), 0600); err != nil {
		t.Fatal(err)
	}
	old := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = old })
	http.DefaultTransport = nativeRefreshTransport(func(*http.Request) (*http.Response, error) {
		t.Fatal("doctor usage made a network request")
		return nil, nil
	})
	before := tree(t, home)
	for _, flags := range [][]string{{}, {"--json"}, {"--show-ids"}, {"--json", "--show-ids"}} {
		var out, stderr bytes.Buffer
		if code := run(append([]string{"doctor", "usage"}, flags...), nil, &out, &stderr); code != 0 || stderr.Len() != 0 {
			t.Fatal(code, out.String(), stderr.String())
		}
		for _, value := range []string{home, cache, "private-project", "private-name", "private-account"} {
			if strings.Contains(out.String(), value) {
				t.Fatal("private fixture value leaked")
			}
		}
		show := len(flags) > 0 && flags[len(flags)-1] == "--show-ids"
		if strings.Contains(out.String(), "unlisted-fixture-model") != show {
			t.Fatal("incorrect model ID disclosure", out.String())
		}
		if len(flags) > 0 && flags[0] == "--json" {
			var rows []doctorUsageRow
			if err := json.Unmarshal(out.Bytes(), &rows); err != nil {
				t.Fatal(err)
			}
			if len(rows) != len(localusage.HistoryProviders())+len(toolid.LedgerSources()) {
				t.Fatal("incomplete provider inventory")
			}
			for _, row := range rows {
				if row.Provider == "gemini" && (row.Result != "WARN" || row.Sessions != 1 || row.Models != 1 || row.Unpublished != 1) {
					t.Fatalf("incorrect Gemini result: %+v", row)
				}
			}
		}
	}
	if !reflect.DeepEqual(before, tree(t, home)) {
		t.Fatal("doctor usage changed local history or cache")
	}
}
