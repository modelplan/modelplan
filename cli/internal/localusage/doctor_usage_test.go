// SPDX-License-Identifier: MIT
package localusage

import (
	"context"
	"errors"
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
				return CheckUsage(context.Background(), home, "", tool, testNow, consent.Capture())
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
			if tool == "gemini" || tool == "qwen" {
				// A regular file in place of chats is non-absence even when
				// running under an account that can ignore Unix mode bits.
				bad := filepath.Join(filepath.Dir(filepath.Dir(filepath.Dir(path))), "unreadable-project", "chats")
				fixtureFile(t, bad, "not a directory")
				if _, _, state := check(); state != "FAIL" {
					t.Fatalf("readable and unreadable projects: %s", state)
				}
				if err := os.Remove(path); err != nil {
					t.Fatal(err)
				}
				if _, _, state := check(); state != "FAIL" {
					t.Fatalf("only unreadable project: %s", state)
				}
				if err := os.Remove(bad); err != nil {
					t.Fatal(err)
				}
			}
			fixtureFile(t, path, "malformed\n")
			if _, _, state := check(); state != "FAIL" {
				t.Fatal("malformed reader did not fail", state)
			}
		})
	}
}

func TestDoctorUsageDiscoveryDropsPathsWhenRevoked(t *testing.T) {
	live := func(allowed int) func() bool {
		return func() bool {
			allowed--
			return allowed >= 0
		}
	}
	for _, tool := range []historyTool{geminiTool, qwenTool} {
		t.Run(tool.source, func(t *testing.T) {
			root := t.TempDir()
			fixtureFile(t, filepath.Join(root, tool.bases[0], "p", "chats", "session-fixture.json"), "{}")
			files, _, err := discover(root, &Coverage{}, tool, live(4))
			if !errors.Is(err, errHistoryDiscoveryRevoked) || len(files) != 0 {
				t.Fatalf("paths=%d error=%v", len(files), err)
			}
		})
	}
	t.Run("incremental", func(t *testing.T) {
		root := filepath.Join(t.TempDir(), "session-state")
		fixtureFile(t, filepath.Join(root, "first", "events.jsonl"), "{}")
		fixtureFile(t, filepath.Join(root, "..", "otel", "export.jsonl"), "{}")
		files, _, err := historyDiscover(root, "copilot", live(3))
		if !errors.Is(err, errHistoryDiscoveryRevoked) || len(files) != 0 {
			t.Fatalf("paths=%d error=%v", len(files), err)
		}
	})
	t.Run("antigravity", func(t *testing.T) {
		home := t.TempDir()
		fixtureFile(t, filepath.Join(home, ".gemini", "antigravity", "conversations", "fixture.db"), "fixture")
		if files := antigravityDatabases(home, live(3)); len(files) != 0 {
			t.Fatalf("paths=%d", len(files))
		}
	})
}

func TestDoctorUsageAntigravityReader(t *testing.T) {
	agAccess(t)
	home, _ := os.UserHomeDir()
	path := filepath.Join(home, ".gemini", "antigravity", "conversations", "fixture.db")
	agWriteDB(t, path, agDB{gens: map[int64][]byte{
		1: agGenBlob("Gemini 3 Pro", &agFix{input: 12, totalOut: 3, visibleOut: 3, message: "m"}, agBase(), nil, nil),
	}})
	check := func() (int, []string, string) {
		return CheckUsage(context.Background(), home, "", antigravityTool, testNow, consent.Capture())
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

// #2270: the production read reports an incomplete Grok turn as partial, so the diagnostic fails it,
// alone or next to a complete turn.
func TestDoctorUsageGrokIncompleteTurnFails(t *testing.T) {
	complete := `{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","modelUsage":{"grok-test":{"inputTokens":10,"outputTokens":2}}}`
	incomplete := `{"turnNumber":2,"endedAt":"2026-10-23T11:00:00Z","modelUsage":{"grok-test":{"inputTokens":10,"outputTokens":2,"usageIsIncomplete":true}}}`
	for name, turns := range map[string]string{"only": incomplete, "after a complete turn": complete + "," + incomplete} {
		t.Run(name, func(t *testing.T) {
			testenv.IsolateHome(t)
			for _, env := range []string{"GROK_HOME", "MODELPLAN_READERS", "MODELPLAN_HISTORY"} {
				t.Setenv(env, "")
			}
			home, _ := os.UserHomeDir()
			session := filepath.Join(productionHistoryRoot(home, "grok"), "project", "synthetic")
			fixtureFile(t, filepath.Join(session, "usage.json"), `{"turns":[`+turns+`]}`)
			fixtureFile(t, filepath.Join(session, "summary.json"), `{"info":{},"created_at":"2026-10-23T09:00:00Z","num_messages":1}`)
			if err := consent.Change(consent.Path(), func(s *consent.State) error { return consent.Set(s, "grok", true, "native:grok", "native", testNow) }); err != nil {
				t.Fatal(err)
			}
			_, _, state := CheckUsage(context.Background(), home, "", "grok", testNow, consent.Capture())
			if production := ProductionHistory(home, t.TempDir(), "grok", false, testNow); production.Availability != "partial" {
				t.Fatalf("production read: %s", production.Availability)
			}
			if state != "FAIL" {
				t.Fatalf("diagnostic result %q for a partial production read", state)
			}
		})
	}
}

// #4321: the diagnostic counts a session held by both Grok layouts once, and an agent-host copy
// that is not counted cannot fail it.
func TestDoctorUsageGrokAgentCopyIsNotCounted(t *testing.T) {
	testenv.IsolateHome(t)
	for _, env := range []string{"GROK_HOME", "MODELPLAN_READERS", "MODELPLAN_HISTORY"} {
		t.Setenv(env, "")
	}
	home, _ := os.UserHomeDir()
	root := productionHistoryRoot(home, "grok")
	usage := func(extra string) string {
		return `{"turns":[{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","totalTokens":30,"primaryModelId":"grok-test"` + extra + `}]}`
	}
	fixtureFile(t, filepath.Join(root, "project", "synthetic", "usage.json"), usage(""))
	fixtureFile(t, filepath.Join(root, "project", "synthetic", "summary.json"), `{"info":{},"created_at":"2026-10-23T09:00:00Z","num_messages":1}`)
	fixtureFile(t, filepath.Join(grokAgentRoot(root), "synthetic", "usage.json"), usage(`,"usageIsIncomplete":true`))
	if err := consent.Change(consent.Path(), func(s *consent.State) error { return consent.Set(s, "grok", true, "native:grok", "native", testNow) }); err != nil {
		t.Fatal(err)
	}
	sessions, models, state := CheckUsage(context.Background(), home, "", "grok", testNow, consent.Capture())
	if sessions != 1 || len(models) != 1 || state != "" {
		t.Fatalf("diagnostic: %d sessions, models %v, result %q; want 1 session, 1 model and no failure", sessions, models, state)
	}
}
