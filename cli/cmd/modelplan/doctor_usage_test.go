// SPDX-License-Identifier: MIT
package main

import (
	"bytes"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"fmt"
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

// #2269: a model recorded under a published Antigravity alias counts as that published model.
func TestDoctorUsageAntigravityPublishedAlias(t *testing.T) {
	isolateHome(t)
	home, _ := os.UserHomeDir()
	t.Setenv("MODELPLAN_CACHE", filepath.Join(home, "cache"))
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	saveVerifiedPublication(t, st, now, map[string]any{"id": "gemini-synthetic-published", "name": "Gemini Synthetic Published", "developerId": "google",
		"recommended": "medium", "harnessIds": map[string]any{"antigravity": []string{"gemini-synthetic-route"}},
		"efforts": []any{map[string]any{"effort": "medium", "label": "Medium", "ability": 1, "cost": 2, "time": nil}}})
	t.Setenv("MODELPLAN_HISTORY", "")
	t.Setenv("MODELPLAN_READERS", "")
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		s.Scopes[consent.ScopeAntigravityLocalHistory] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(home, ".gemini", "antigravity", "conversations", "fixture.db")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB NOT NULL)`); err != nil {
		t.Fatal(err)
	}
	field := func(out []byte, n, value uint64) []byte {
		return binary.AppendUvarint(binary.AppendUvarint(out, n<<3), value)
	}
	blob := func(out []byte, n uint64, data []byte) []byte {
		return append(binary.AppendUvarint(binary.AppendUvarint(out, n<<3|2), uint64(len(data))), data...)
	}
	chat := blob(nil, 4, field(field(nil, 2, 90), 3, 30))
	chat = blob(chat, 9, blob(nil, 4, field(nil, 1, uint64(now.Add(-time.Hour).Unix()))))
	chat = blob(chat, 19, []byte("gemini-synthetic-route"))
	if _, err := db.Exec(`INSERT INTO gen_metadata VALUES (1,?)`, blob(nil, 1, chat)); err != nil {
		t.Fatal(err)
	}
	var out, stderr bytes.Buffer
	if code := run([]string{"doctor", "usage", "--json"}, nil, &out, &stderr); code != 0 {
		t.Fatal(code, out.String(), stderr.String())
	}
	var rows []doctorUsageRow
	if err := json.Unmarshal(out.Bytes(), &rows); err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		if row.Provider == "antigravity" {
			if row.Sessions != 1 || row.Models != 1 || row.Unpublished != 0 || row.Result != "PASS" {
				t.Fatalf("antigravity row: %+v", row)
			}
			return
		}
	}
	t.Fatal("no antigravity row")
}

// #2894: the printed check says FAIL for a broken OpenCode token record and repeats nothing from it.
func TestDoctorUsageOpenCodeBrokenTokenRecordPrintsFail(t *testing.T) {
	isolateHome(t)
	home, _ := os.UserHomeDir()
	t.Setenv("MODELPLAN_CACHE", filepath.Join(home, "cache"))
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	saveVerifiedPublication(t, st, now)
	t.Setenv("MODELPLAN_HISTORY", "")
	t.Setenv("MODELPLAN_READERS", "")
	t.Setenv("XDG_DATA_HOME", filepath.Join(home, "data"))
	t.Setenv("MODELPLAN_OPENCODE_DB", "")
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		s.Scopes[toolid.LocalHistoryScope(toolid.OpenCodeSource)] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(home, "data", "opencode", "opencode.db")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL)`); err != nil {
		t.Fatal(err)
	}
	at := now.Add(-time.Hour).UnixMilli()
	for _, r := range []struct{ id, input string }{{"private-broken", `"private-token-value"`}, {"private-valid", `100`}} {
		data := fmt.Sprintf(`{"id":%q,"time":{"created":%d,"completed":%d},"model":{"id":"private-model"},"tokens":{"input":%s,"output":10}}`, r.id, at, at+1000, r.input)
		if _, err := db.Exec(`INSERT INTO session_message VALUES (?, 'private-session', 'assistant', ?)`, r.id, data); err != nil {
			t.Fatal(err)
		}
	}
	for _, flags := range [][]string{{}, {"--json"}} {
		var out, stderr bytes.Buffer
		code := run(append([]string{"doctor", "usage"}, flags...), nil, &out, &stderr)
		printed := out.String() + stderr.String()
		for _, value := range []string{home, "opencode.db", "private-"} {
			if strings.Contains(printed, value) {
				t.Fatal("record content or path printed", printed)
			}
		}
		found := false
		if len(flags) == 0 {
			for _, line := range strings.Split(out.String(), "\n") {
				f := strings.Fields(line)
				found = found || len(f) == 5 && f[0] == "opencodego" && f[1] == "1" && f[4] == "FAIL"
			}
		} else {
			var rows []doctorUsageRow
			if err := json.Unmarshal(out.Bytes(), &rows); err != nil {
				t.Fatal(err)
			}
			for _, row := range rows {
				found = found || row.Provider == "opencodego" && row.Sessions == 1 && row.Result == "FAIL"
			}
		}
		if code == 0 || !found {
			t.Fatal("broken record not reported", code, printed)
		}
	}
}
