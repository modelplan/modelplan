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
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/render"
)

func putLocalFile(t *testing.T, path string, body []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, body, 0o600); err != nil {
		t.Fatal(err)
	}
}

func denyReader(t *testing.T, tool string) {
	t.Helper()
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		return consent.Set(s, tool, false, "", "", time.Now())
	}); err != nil {
		t.Fatal(err)
	}
}

// stampClaudeReading binds the recorded status-line reading to the current consent store. Without
// one, any first consent change retires the reading, whichever tool it names.
func stampClaudeReading(t *testing.T, cache string) {
	t.Helper()
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(cache, "observed", "claude-code.json")
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var reading map[string]any
	if err := json.Unmarshal(b, &reading); err != nil {
		t.Fatal(err)
	}
	reading["admission"] = state.CaptureStamp(consent.ScopeClaudeLocalHistory)
	putLocalFile(t, path, publicationJSON(t, reading))
}

// changeDuringRun commits change after the command built its output and before it prints. With
// every set, each further build is followed by one more consent change, so no build is ever stable.
func changeDuringRun(t *testing.T, every bool, change func()) {
	t.Helper()
	fired := 0
	outputBuiltHook = func() {
		if fired++; fired == 1 {
			change()
		} else if every {
			denyReader(t, "deepseek")
		}
	}
	t.Cleanup(func() {
		outputBuiltHook = nil
		if fired == 0 {
			t.Error("the change during the run never happened")
		}
	})
}

type duringRun struct {
	name   string
	every  bool
	change func(t *testing.T, tool string) // nil: nothing happens during the run
	keeps  bool                            // the reader's data may still be printed
}

var duringRuns = []duringRun{
	{name: "nothing", keeps: true},
	{name: "another-tool-withdrawn", change: func(t *testing.T, _ string) { denyReader(t, "deepseek") }, keeps: true},
	{name: "withdrawn", change: denyReader},
	{name: "withdrawn-then-changed-again", every: true, change: denyReader},
}

var outputFormats = [][]string{{"--json"}, {"--lang", "en"}, {"--lang", "zh"}}

// forEachRun runs one command in every format under every change; tool is the reader withdrawn.
func forEachRun(t *testing.T, tool string, cases []duringRun, run func(t *testing.T, args []string, arm func(), keeps bool)) {
	for _, c := range cases {
		for _, args := range outputFormats {
			t.Run(c.name+"/"+strings.Join(args, ""), func(t *testing.T) {
				run(t, args, func() {
					if c.change != nil {
						changeDuringRun(t, c.every, func() { c.change(t, tool) })
					}
				}, c.keeps)
			})
		}
	}
}

// printedOutsideTempName reports mark in out, not counting the name of the test's temporary
// directory: Go ends it in a random number, which can hold a marker's digits. tempDir is any
// t.TempDir() of the test; they all lie in that one directory.
func printedOutsideTempName(out, tempDir, mark string) bool {
	return strings.Contains(strings.ReplaceAll(out, filepath.Base(filepath.Dir(tempDir)), "TEMP"), mark)
}

func wantOutput(t *testing.T, out string, keeps bool, marks ...string) {
	t.Helper()
	if out == "" {
		t.Fatal("printed nothing")
	}
	tempDir := t.TempDir()
	for _, mark := range marks {
		if printedOutsideTempName(out, tempDir, mark) != keeps {
			t.Errorf("printed %q = %v, want %v:\n%s", mark, !keeps, keeps, out)
		}
	}
}

func TestOutputMarkersSkipTheTempDirName(t *testing.T) {
	// The directory name of the failed run in issue #2943: its random number holds 98765.
	dir := "/tmp/TestLocalUsagePrintsUnderTheConsentReadLastqwenwithdrawn--langen2956987653/002"
	withheld := dir + "/.qwen/projects/*/chats/{*.jsonl,session-*.json}\n"
	if printedOutsideTempName(withheld, dir, "98765") {
		t.Error("digits of the temporary directory name count as printed")
	}
	if !printedOutsideTempName(withheld+"2026-12-23  synthetic-model  1  --  98765\n", dir, "98765") {
		t.Error("a printed value beside the temporary path is missed")
	}
}

func TestLocalUsagePrintsUnderTheConsentReadLast(t *testing.T) {
	at := time.Now().UTC().Add(-time.Minute).Format(time.RFC3339)
	for tool, file := range map[string]struct{ path, body string }{
		"gemini": {".gemini/tmp/synthetic/chats/session-synthetic.json",
			`{"sessionId":"s","projectHash":"p","messages":[{"id":"m","type":"gemini","timestamp":"` + at + `","model":"synthetic-model","tokens":{"output":98765}}]}`},
		"qwen": {".qwen/projects/synthetic/chats/synthetic.jsonl",
			`{"uuid":"m","sessionId":"s","cwd":"/synthetic","timestamp":"` + at + `","type":"assistant","model":"synthetic-model","usageMetadata":{"candidatesTokenCount":98765}}` + "\n"},
	} {
		// The tool's own switch lives outside the consent store and withdraws the same data.
		cases := append([]duringRun{{name: "switched-off", change: func(t *testing.T, tool string) {
			home, _ := os.UserHomeDir()
			set := map[string]func(string, bool) error{"gemini": localusage.SetGemini, "qwen": localusage.SetQwen}[tool]
			if err := set(home, false); err != nil {
				t.Fatal(err)
			}
		}}}, duringRuns...)
		t.Run(tool, func(t *testing.T) {
			forEachRun(t, tool, cases, func(t *testing.T, args []string, arm func(), keeps bool) {
				isolateHome(t)
				for _, name := range []string{"MODELPLAN_HISTORY", "MODELPLAN_READERS", "MODELPLAN_GEMINI", "MODELPLAN_GEMINI_HOME", "MODELPLAN_QWEN", "MODELPLAN_QWEN_HOME"} {
					t.Setenv(name, "")
				}
				t.Setenv("MODELPLAN_CACHE", t.TempDir())
				home, _ := os.UserHomeDir()
				if code, _, stderr := commandRun("usage", tool, "enable"); code != 0 {
					t.Fatal(code, stderr)
				}
				putLocalFile(t, filepath.Join(home, filepath.FromSlash(file.path)), []byte(file.body))
				arm()
				code, out, stderr := commandRun(append([]string{"usage", tool}, args...)...)
				if code != 0 || stderr != "" {
					t.Fatal(code, stderr)
				}
				wantOutput(t, out, keeps, "synthetic-model", "98765")
			})
		})
	}
}

func TestQwenExportPrintsUnderTheConsentReadLast(t *testing.T) {
	forEachRun(t, "qwen", duringRuns, func(t *testing.T, args []string, arm func(), keeps bool) {
		isolateHome(t)
		t.Setenv("MODELPLAN_READERS", "")
		t.Setenv("MODELPLAN_CACHE", t.TempDir())
		t.Setenv("MODELPLAN_QWEN_USAGE_EXPORT", "")
		file := filepath.Join(t.TempDir(), "export.json")
		putLocalFile(t, file, []byte(`{"period":"day","value":"2026-01-02","generatedAt":"2026-01-03T10:00:00Z","totals":{"outputTokens":98765,"totalTokens":98765},"byModel":[{"key":"synthetic-model","outputTokens":98765}]}`))
		arm()
		code, out, stderr := commandRun(append([]string{"qwen-usage", "--export", file}, args...)...)
		if code != 0 || stderr != "" {
			t.Fatal(code, stderr)
		}
		wantOutput(t, out, keeps, "2026-01-02", "98765")
	})
}

var toolOfSource = map[string]string{"claude-code": "claude", "codex": "codex"}

func TestAdvisePrintsUnderTheConsentReadLast(t *testing.T) {
	for source, tool := range toolOfSource {
		t.Run(source, func(t *testing.T) {
			forEachRun(t, tool, duringRuns, func(t *testing.T, args []string, arm func(), keeps bool) {
				st, _ := paceWarningFixture(t, time.Now().UTC().Truncate(time.Second), source, false)
				if source == "claude-code" {
					stampClaudeReading(t, st.Dir)
				}
				arm()
				code, out, stderr := commandRun(append([]string{"advise", "--offline"}, args...)...)
				if code != 0 || stderr != "" {
					t.Fatal(code, stderr)
				}
				wantOutput(t, out, keeps, "86%")
			})
		})
	}
}

// The prompt hook keeps its own setup notice and the published brief; only the reader's part goes.
func TestAdvisePromptHookPrintsUnderTheConsentReadLast(t *testing.T) {
	for source, tool := range toolOfSource {
		for _, c := range duringRuns {
			t.Run(source+"/"+c.name, func(t *testing.T) {
				at := time.Now().UTC().Truncate(time.Second)
				st, _ := paceWarningFixture(t, at, source, false)
				if source == "claude-code" {
					stampClaudeReading(t, st.Dir)
				}
				if c.change != nil {
					changeDuringRun(t, c.every, func() { c.change(t, tool) })
				}
				var out bytes.Buffer
				if code := adviseHookAt(strings.NewReader(`{"session_id":"pace-thread"}`), &out, render.Style{T: render.EN}, st, nil, common{offline: true}, source, "user-only", "setup notice", at); code != 0 {
					t.Fatal(code)
				}
				wantOutput(t, out.String(), c.keeps, "86%")
				wantOutput(t, out.String(), true, "user-only", "setup notice")
				if c.change == nil {
					return
				}
				// The withheld reading leaves no mark either: only what was printed counts as told.
				outputBuiltHook = nil
				b, err := os.ReadFile(filepath.Join(st.Dir, "observed", "advice.json"))
				if err != nil && !os.IsNotExist(err) {
					t.Fatal(err)
				}
				if got := strings.Contains(string(b), "|weekly|"); got != c.keeps {
					t.Errorf("advice state keeps the reading = %v, want %v:\n%s", got, c.keeps, b)
				}
			})
		}
	}
}

// The spawn and session-start notices of the same hook command follow the same rule.
func TestAdviseNoticeHooksPrintUnderTheConsentReadLast(t *testing.T) {
	now := time.Date(2026, 10, 24, 12, 0, 0, 0, time.UTC)
	for _, event := range []string{"spawn", "session-start"} {
		for _, c := range duringRuns {
			t.Run(event+"/"+c.name, func(t *testing.T) {
				h := newQuotaHookTest(t, "claude-code", "en")
				h.reading("claude-code", now, hookWindow("weekly", 0, now.Add(72*time.Hour)))
				stampClaudeReading(t, h.st.Dir)
				if event == "session-start" && !strings.Contains(h.prompt("thread", now), "used up") {
					t.Fatal("the prompt sent no notice to repeat")
				}
				if c.change != nil {
					changeDuringRun(t, c.every, func() { c.change(t, "claude") })
				}
				var got string
				if event == "spawn" {
					got, _ = h.spawn("thread", "", "", now)
				} else {
					got = h.sessionStart("thread", "compact", now)
				}
				if strings.Contains(got, "used up") != c.keeps || (!c.keeps && got != "") {
					t.Errorf("notice = %q, want it kept: %v", got, c.keeps)
				}
			})
		}
	}
}
