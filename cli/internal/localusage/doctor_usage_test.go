// SPDX-License-Identifier: MIT
package localusage

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

func TestDoctorUsageProductionReaders(t *testing.T) {
	for tool, fixture := range productionHistoryTests {
		t.Run(tool, func(t *testing.T) {
			testenv.IsolateHome(t)
			for _, name := range []string{"MODELPLAN_GEMINI_HOME", "MODELPLAN_QWEN_HOME", "MODELPLAN_GEMINI", "MODELPLAN_QWEN", "GROK_HOME", "KIMI_DATA_DIR", "MODELPLAN_READERS", "MODELPLAN_HISTORY"} {
				t.Setenv(name, "")
			}
			home, _ := os.UserHomeDir()
			root := historyRoots(tool, productionHistoryRoot(home, tool))[0]
			path := filepath.Join(root, fixture.rel)
			body := fixture.body
			if tool == "qwen" {
				body = strings.Replace(body, `"sessionId":`, `"cwd":"fixture-project","sessionId":`, 1)
			}
			fixtureFile(t, path, body)
			if tool == "grok" {
				fixtureFile(t, filepath.Join(filepath.Dir(path), "summary.json"), `{"info":{},"created_at":"2026-10-23T09:00:00Z","num_messages":1}`)
			}
			check := func() (int, []string, string) {
				return CheckUsage(context.Background(), home, tool, testNow, consent.Capture())
			}
			if _, _, state := check(); state != "SKIP" {
				t.Fatal("read without consent", state)
			}
			if err := consent.Change(consent.Path(), func(s *consent.State) error {
				return consent.Set(s, tool, true, "native:"+tool, "native", testNow)
			}); err != nil {
				t.Fatal(err)
			}
			if tool == "cursor" {
				grantCursorHistoryFixture(t)
			}
			if tool == "gemini" {
				if err := SetGemini(home, true); err != nil {
					t.Fatal(err)
				}
			}
			if tool == "qwen" {
				if err := SetQwen(home, true); err != nil {
					t.Fatal(err)
				}
			}
			n, ids, state := check()
			want := 1
			if fixture.undated {
				want = 0
			}
			if n != want || state != "" {
				t.Fatalf("sessions=%d ids=%v state=%s", n, ids, state)
			}
			fixtureFile(t, path, "malformed\n")
			if _, _, state := check(); state != "FAIL" {
				t.Fatal("malformed reader did not fail", state)
			}
		})
	}
}

func TestDoctorUsageAntigravityReader(t *testing.T) {
	agAccess(t)
	home, _ := os.UserHomeDir()
	path := filepath.Join(home, ".gemini", "antigravity", "conversations", "fixture.db")
	agWriteDB(t, path, agDB{gens: map[int64][]byte{
		1: agGenBlob("Gemini 3 Pro", &agFix{input: 12, totalOut: 3, visibleOut: 3, message: "m"}, agBase(), nil, nil),
	}})
	check := func() (int, []string, string) {
		return CheckUsage(context.Background(), home, antigravityTool, testNow, consent.Capture())
	}
	if _, _, state := check(); state != "SKIP" {
		t.Fatal(state)
	}
	agGrant(t, true)
	if err := setSource(home, "identity", true); err != nil {
		t.Fatal(err)
	}
	if n, ids, state := check(); n != 1 || len(ids) != 1 || state != "" {
		t.Fatalf("sessions=%d ids=%v state=%s", n, ids, state)
	}
	if err := os.WriteFile(path, []byte("malformed"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, _, state := check(); state != "FAIL" {
		t.Fatal(state)
	}
}
