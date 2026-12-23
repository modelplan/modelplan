// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/store"
)

// #2660: the production classifier (importOptions, quota.ThreadOrigin) recognises a background
// thread whose log exists only in archived_sessions: its usage is imported, its turn is not. The
// user's own archived thread beside it keeps both.
func TestImportClassifiesAnArchivedBackgroundThread(t *testing.T) {
	home := consentFixtureHome(t)
	t.Setenv("MODELPLAN_HISTORY", "")
	codex := filepath.Join(home, ".codex")
	t.Setenv("CODEX_HOME", codex)
	cache := t.TempDir()
	grantHistoryScopes(t, cache, []string{consent.ScopeCodexLocalHistory}, nil)
	now := time.Now()
	write := func(name, source string, output int) {
		t.Helper()
		start := now.Add(-48 * time.Hour)
		line := func(after time.Duration, kind, payload string) string {
			return fmt.Sprintf(`{"timestamp":%q,"type":%q,"payload":%s}`, start.Add(after).UTC().Format("2006-01-02T15:04:05.000Z"), kind, payload)
		}
		lines := []string{
			line(0, "session_meta", `{"id":"`+name+`","source":`+source+`}`),
			line(time.Second, "event_msg", `{"type":"task_started"}`),
			line(time.Second, "turn_context", `{"model":"fixture-model","effort":"high"}`),
			line(12*time.Second, "event_msg", fmt.Sprintf(`{"type":"token_count","info":{"last_token_usage":{"output_tokens":%d}}}`, output)),
			line(13*time.Second, "event_msg", `{"type":"task_complete","duration_ms":12000}`),
		}
		dir := filepath.Join(codex, "archived_sessions")
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "rollout-"+name+".jsonl"), []byte(strings.Join(lines, "\n")+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write("review", `{"subagent":"review"}`, 300)
	write("user", `"cli"`, 50)

	res, err := speed.Import(context.Background(), cache, importOptions(&store.Store{Dir: cache}, 7, false, now, func(tool string) bool { return tool == "codex" }))
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range res.Sources {
		if s.Source == "codex" && (s.Status != speed.StatusImported || s.Turns != 1) {
			t.Fatalf("want the user's one turn only: %+v", s)
		}
	}
	l, ok := speed.LoadPerf(cache)
	if !ok {
		t.Fatal("unreadable")
	}
	var output int64
	for _, r := range l.UsageRows {
		if r.Source == "codex" {
			output += r.ObservedOutputTokens
		}
	}
	if output != 350 {
		t.Fatalf("imported %d output tokens, want 300 background + 50 user", output)
	}
}
