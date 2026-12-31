// SPDX-License-Identifier: MIT
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// localToolFiles writes one synthetic local log for every tool with a local scope and returns the
// tool of each file. The OpenCode history lives outside OpenCode's own store: presence detection
// looks into that store for an opencode-go entry without a grant (D230), and reads no history there.
func localToolFiles(t *testing.T, home string) map[string]string {
	t.Helper()
	writeHistoryLogs(t, home) // Claude Code and Codex
	line := fmt.Sprintf("{\"timestamp\":%q}\n", time.Now().UTC().Format(time.RFC3339Nano))
	openCode := filepath.Join("history", "opencode.db")
	t.Setenv("MODELPLAN_OPENCODE_DB", filepath.Join(home, openCode))
	files := map[string]string{
		"claude":      ".claude/projects/P/s.jsonl",
		"codex":       ".codex/sessions/2026/11/01/rollout-a.jsonl",
		"cursor":      ".cursor/token-usage/usage.jsonl",
		"gemini":      ".gemini/tmp/synthetic/chats/session-synthetic.json",
		"grok":        ".grok/sessions/project/session/summary.json",
		"kimi":        ".kimi-code/sessions/work/session/agents/main/wire.jsonl",
		"copilot":     ".copilot/session-state/session/events.jsonl",
		"antigravity": ".gemini/antigravity/conversations/synthetic.db",
		"zai":         ".zcode/cli/db/db.sqlite",
		"opencodego":  openCode, // the engine has no OpenCode V2 history reader of its own
		"opencode":    openCode,
		"amp":         ".local/share/amp/threads/T-synthetic.json",
		"droid":       ".factory/sessions/project/session.settings.json",
		"qwen":        ".qwen/projects/project/chats/session.jsonl",
	}
	for _, d := range consent.Definitions() {
		if d.Class == consent.Local && files[d.Tool] == "" {
			t.Fatalf("%s has a local scope but no synthetic log here", d.Tool)
		}
	}
	paths := map[string]string{}
	for tool, rel := range files {
		path := filepath.Join(home, rel)
		if tool != "claude" && tool != "codex" {
			if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte(line), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		paths[tool] = path
	}
	// Detection finds OpenCode by its configuration directory; every other tool by the directories above.
	if err := os.MkdirAll(filepath.Join(home, ".config", "opencode"), 0o700); err != nil {
		t.Fatal(err)
	}
	// Gemini and Qwen also have their own local switch: on here, so only consent can stop the reads.
	if err := localusage.SetGemini(home, true); err != nil {
		t.Fatal(err)
	}
	if err := localusage.SetQwen(home, true); err != nil {
		t.Fatal(err)
	}
	return paths
}

// engineLocalReads runs the real engine, asks it to refresh every local scope, waits for its first
// observation pass and returns the files it opened and its own read log (outcome by source).
func engineLocalReads(t *testing.T, binary, cache string, files map[string]string) (opened map[string]bool, log map[string]appserver.ObserveOutcome) {
	t.Helper()
	// An empty cache but for the list of later installs: no retry time or file cursor from an earlier
	// run can be the reason a file stays closed.
	if err := os.RemoveAll(cache); err != nil {
		t.Fatal(err)
	}
	paths, later := []string{}, []string{}
	for tool, path := range files {
		paths, later = append(paths, path), append(later, tool)
	}
	sort.Strings(later)
	ledger, _ := json.Marshal(map[string]any{"schemaVersion": 1, "baseline": []string{}, "later": later})
	if err := os.MkdirAll(cache, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(cache, "detected-tools.json"), ledger, 0o600); err != nil {
		t.Fatal(err)
	}
	witness := openWitness(t, paths...)
	opened, log = map[string]bool{}, map[string]appserver.ObserveOutcome{}
	collect := func() {
		for _, name := range witness() {
			opened[name] = true
		}
	}
	p := startQueryBinary(t, binary)
	p.call("rows/subscribe", map[string]any{})
	for _, d := range consent.Definitions() {
		if d.Class == consent.Local {
			p.call("refresh/request", wire.RefreshRequestParams{Scopes: []string{d.ID}})
			collect()
		}
	}
	for deadline := time.Now().Add(20 * time.Second); len(log) < 5 && time.Now().Before(deadline); time.Sleep(50 * time.Millisecond) {
		collect()
		raw, err := os.ReadFile(appserver.ObserveLogPath(cache))
		if err != nil {
			continue
		}
		var file struct {
			Decisions []appserver.ObserveDecision `json:"decisions"`
		}
		if err := json.Unmarshal(raw, &file); err != nil {
			t.Fatal(err)
		}
		for _, d := range file.Decisions {
			log[d.Source] = d.Outcome
		}
	}
	time.Sleep(500 * time.Millisecond) // reads the pass or a refresh started
	collect()
	return opened, log
}

func TestFirstRunPassiveOverrideKeepsCodexHistoryClosed(t *testing.T) {
	binary := filepath.Join(t.TempDir(), "modelplan")
	if raw, err := exec.Command("go", "build", "-buildvcs=false", "-ldflags", "-X main.version=1.0.0", "-o", binary, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v: %s", err, raw)
	}
	testenv.IsolateHome(t)
	home := os.Getenv("HOME")
	cache := filepath.Join(home, "cache")
	t.Setenv("MODELPLAN_CACHE", cache)
	t.Setenv("MODELPLAN_CODEX", filepath.Join(home, "no-real-codex"))
	t.Setenv("MODELPLAN_CODEX_ACCOUNT", "off")
	t.Setenv("MODELPLAN_CODEXBAR", "off")
	t.Setenv("MODELPLAN_HISTORY", "")
	t.Setenv("MODELPLAN_READERS", "passive")
	for _, name := range hostSessionHints {
		t.Setenv(name, "")
	}
	files := localToolFiles(t, home)
	if raw, err := exec.Command(binary, "consent", "first-run", "--json").CombinedOutput(); err != nil {
		t.Fatalf("first run: %v: %s", err, raw)
	}
	// Close setup without granting anything. Stop the first engine before relaunch.
	t.Run("first refresh", func(t *testing.T) {
		opened, log := engineLocalReads(t, binary, cache, files)
		if opened[filepath.Base(files["codex"])] || log["codex"] != appserver.ObserveSkippedConsent {
			t.Errorf("Codex history opened before consent: %v, outcome %q", opened, log["codex"])
		}
	})
	t.Setenv("MODELPLAN_READERS", "")
	t.Run("relaunch", func(t *testing.T) {
		opened, log := engineLocalReads(t, binary, cache, files)
		if opened[filepath.Base(files["codex"])] || log["codex"] != appserver.ObserveSkippedConsent {
			t.Errorf("Codex history opened on relaunch: %v, outcome %q", opened, log["codex"])
		}
		s, err := consent.Load(consent.Path())
		if err != nil || !s.RequireConsent || s.StoreEpoch == "" || len(s.Scopes) != 0 {
			t.Fatalf("expected persisted explicit consent gate: required=%v, scopes=%d, error=%v", s.RequireConsent, len(s.Scopes), err)
		}
	})
}

// #2902 through the real commands: `modelplan consent reset confirmed`, then the engine. The tools
// are all on the engine's list of later installs, which outlives the reset. Before the reset the
// engine reads their local logs; after it, no local file is opened, by itself or on request, and
// the engine's own read log names consent as the reason for every source.
func TestConsentResetStopsEveryLocalReadOfTheEngine(t *testing.T) {
	binary := filepath.Join(t.TempDir(), "modelplan")
	if raw, err := exec.Command("go", "build", "-buildvcs=false", "-ldflags", "-X main.version=1.0.0", "-o", binary, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v: %s", err, raw)
	}
	testenv.IsolateHome(t)
	home := os.Getenv("HOME")
	cache := filepath.Join(home, "cache")
	for name, value := range map[string]string{"MODELPLAN_CACHE": cache, "MODELPLAN_CODEX": filepath.Join(home, "no-real-codex"), "MODELPLAN_CODEX_ACCOUNT": "off", "MODELPLAN_CODEXBAR": "off", "MODELPLAN_HISTORY": "", "MODELPLAN_READERS": ""} {
		t.Setenv(name, value)
	}
	for _, name := range hostSessionHints {
		t.Setenv(name, "")
	}
	files := localToolFiles(t, home)
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}

	t.Run("control: later installs are read", func(t *testing.T) {
		opened, log := engineLocalReads(t, binary, cache, files)
		for tool, path := range files {
			if !opened[filepath.Base(path)] {
				t.Errorf("%s: the engine did not open its local log, so this test proves nothing for it", tool)
			}
		}
		for _, source := range []string{"claude", "codex", "zai", "opencodego", "live"} {
			if log[source] != appserver.ObserveRan {
				t.Errorf("read log before the reset: %s = %q", source, log[source])
			}
		}
	})
	if raw, err := exec.Command(binary, "consent", "reset", "confirmed", "--json").CombinedOutput(); err != nil {
		t.Fatalf("reset: %v: %s", err, raw)
	}
	t.Run("after the reset nothing is read", func(t *testing.T) {
		opened, log := engineLocalReads(t, binary, cache, files)
		if len(opened) != 0 {
			t.Errorf("local files opened after the reset: %v", opened)
		}
		for _, source := range []string{"claude", "codex", "zai", "opencodego", "live"} {
			if log[source] != appserver.ObserveSkippedConsent {
				t.Errorf("read log after the reset: %s = %q", source, log[source])
			}
		}
		if state, _ := consent.Current(); len(state.Scopes) != 0 {
			t.Errorf("the engine recorded permissions after the reset: %+v", state.Scopes)
		}
	})
}
