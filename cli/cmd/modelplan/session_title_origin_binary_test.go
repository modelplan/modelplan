// SPDX-License-Identifier: MIT
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/consent"
)

// #4252: a person's first message, and a title stored before origins were kept, leave the real engine on no path: not
// through the app server, not in a command's output, not in diagnostics and not on standard error. A title stated as
// given by the person or the tool is the control: it does cross, so the sessions are really read.
func TestFirstMessageAndUnstatedTitleLeaveTheEngineOnNoPath(t *testing.T) {
	const unstated, prompt, given = "Canary stored title", "Canary first message", "Given name"
	home := setupQueryHome(t)
	t.Setenv("MODELPLAN_CODEX_ACCOUNT", "off")
	now := time.Now().UTC()
	if err := os.MkdirAll(filepath.Join(home, ".codex"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		return consent.Set(s, "codex", true, "native:codex", "native", now.Add(-48*time.Hour))
	}); err != nil {
		t.Fatal(err)
	}
	state, _ := consent.Current()
	day := map[string]any{"day": now.Local().Format(time.DateOnly), "model": "synthetic-model", "effortStatus": "reported", "effort": "high",
		"observedRequests": 1, "observedOutputTokens": 100, "tokenKinds": map[string]any{"totalTokens": 1500}}
	session := func(ref, source, title, origin string) map[string]any {
		s := map[string]any{"grantEpoch": map[string]any{"storeEpoch": state.StoreEpoch, "revokedGeneration": state.Revoked[source+".local_history"]},
			"ref": strings.Repeat(ref, 16), "key": "key-" + ref, "source": source, "projectRef": "p1", "projectLabel": "Workshop", "projectKind": "repo", "projectRule": 2,
			"title": title, "firstAt": now.Add(-time.Hour), "lastAt": now.Add(-time.Minute), "days": []any{day}}
		if origin != "" {
			s["titleOrigin"] = origin
		}
		return s
	}
	perf := filepath.Join(home, "cache", "observed", "perf.json")
	writeObserved(t, perf, map[string]any{"schemaVersion": 4, "since": now.Add(-24 * time.Hour), "rows": []any{}, "sessions": []any{
		session("a", "codex", unstated, ""), session("b", "codex", prompt, "first-message"), session("c", "codex", given, "named")}})
	project := filepath.Join(home, ".claude", "projects", "-synthetic-project")
	if err := os.MkdirAll(project, 0o700); err != nil {
		t.Fatal(err)
	}
	at := now.Add(-2 * time.Minute)
	log := fmt.Sprintf(`{"type":"user","message":{"role":"user","content":%q},"timestamp":%q}
{"type":"assistant","requestId":"req-1","message":{"model":"synthetic-model","stop_reason":"end_turn","usage":{"input_tokens":5,"output_tokens":20}},"timestamp":%q}
`, prompt, at.Format(time.RFC3339Nano), at.Add(5*time.Second).Format(time.RFC3339Nano))
	if err := os.WriteFile(filepath.Join(project, "session.jsonl"), []byte(log), 0o600); err != nil {
		t.Fatal(err)
	}
	binary := buildObserverBinary(t)
	clean := func(path string, out []byte) {
		t.Helper()
		for _, canary := range []string{unstated, prompt, "Canary"} {
			if strings.Contains(string(out), canary) {
				t.Errorf("%s carries %q", path, canary)
			}
		}
	}

	p := startQueryBinaryCaps(t, binary, []string{"rows", "consent", "history", "cockpit", "refresh", "publication", appserver.CapabilityCockpitDetailsV1,
		appserver.CapabilityCockpitSessionsV1, appserver.CapabilityCockpitModelsV1, appserver.CapabilityCockpitHistoryV1, appserver.CapabilityCockpitDisplayCoverageV1})
	response := p.call("cockpit/query", map[string]any{})
	clean("cockpit/query", response["result"])
	if len(response["result"]) == 0 || !strings.Contains(string(response["result"]), given) {
		t.Fatalf("the control title did not cross: %s %s", response["result"], response["error"])
	}
	for _, method := range []string{"rows/query", "history/query", "consent/query"} {
		raw, _ := json.Marshal(p.call(method, map[string]any{}))
		clean(method, raw)
	}

	for _, args := range [][]string{{"desktop", "--json", "--history"}, {"desktop", "--json", "--read-only"}, {"usage", "--json"}, {"history", "--json"}, {"history"},
		{"quota", "--json"}, {"advise", "--json"}, {"doctor"}, {"doctor", "usage", "--json"}, {"doctor", "models"}, {"diagnostics", "--share"}, {"statusline"}} {
		cmd := exec.Command(binary, args...)
		cmd.Stdin = strings.NewReader(`{"session_id":"session","model":{"id":"synthetic-model"}}`)
		out, _ := cmd.CombinedOutput() // some commands have nothing to print here; whatever they print is judged
		clean("modelplan "+strings.Join(args, " "), out)
	}

	// Every other file the engine wrote, its logs included. The seeded ledger is judged by the ledger's own test.
	_ = filepath.WalkDir(filepath.Join(home, "cache"), func(path string, d os.DirEntry, err error) error {
		if err == nil && !d.IsDir() && path != perf {
			b, _ := os.ReadFile(path)
			clean(strings.TrimPrefix(path, home), b)
		}
		return nil
	})
}
