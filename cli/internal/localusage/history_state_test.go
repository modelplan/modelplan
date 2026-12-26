// SPDX-License-Identifier: MIT
package localusage

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// #2991: Settings and the cockpit take one answer per tool. A permission alone is no reading, a tool without a reader is
// no empty reading, and records the usage totals leave out are named instead of reading as no use.
func TestUsageStateNamesWhatIsKnownOfTheRecords(t *testing.T) {
	testenv.IsolateHome(t)
	for _, name := range []string{"MODELPLAN_READERS", "MODELPLAN_HISTORY", "GROK_HOME"} {
		t.Setenv(name, "")
	}
	home, _ := os.UserHomeDir()
	cache := t.TempDir()
	want := func(step, tool, state string, scopes []string, now time.Time) {
		t.Helper()
		if got := UsageState(cache, tool, scopes, consent.Capture(), now); got != state {
			t.Fatalf("%s: %s is %q, want %q", step, tool, got, state)
		}
	}
	grant := func(scope string) {
		t.Helper()
		if err := consent.Change(consent.Path(), func(s *consent.State) error {
			s.Scopes[scope] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	grok, antigravity := []string{consent.ScopeGrokLocalHistory}, []string{consent.ScopeAntigravityLocalHistory}
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	want("no reader", "kiro", UsageNotOffered, nil, testNow)
	want("no reader", "minimax", UsageNotOffered, nil, testNow)
	want("counted in the totals", "codex", "", nil, testNow)
	want("not allowed", "grok", "consent_required", nil, testNow)
	want("quota permission only", "antigravity", "consent_required", []string{consent.ScopeAntigravityRuntimeUsage}, testNow)

	grant(consent.ScopeGrokLocalHistory)
	grant(consent.ScopeAntigravityLocalHistory)
	want("allowed, no store", "grok", "not_detected", grok, testNow)

	fixtureFile(t, filepath.Join(home, ".grok/sessions/project/session/summary.json"), `{"info":{},"created_at":"2026-10-23T09:00:00Z","num_messages":1}`)
	fixtureFile(t, filepath.Join(home, ".grok/sessions/project/session/usage.json"),
		`{"turns":[{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","modelUsage":{"grok-test":{"inputTokens":10,"outputTokens":2}}}]}`)
	want("allowed, not read yet", "grok", "stale", grok, testNow)
	if r := ProductionHistory(home, cache, "grok", false, testNow); r.Availability != "ok" || len(r.Rows) != 1 {
		t.Fatalf("grok read: %+v", r)
	}
	want("records exist", "grok", UsageNotCounted, grok, testNow)
	// Two days past the 30-day range, still inside the reader's own 35 days.
	day, _ := time.Parse("2006-01-02", "2026-10-23")
	want("records older than the range", "grok", UsageEmpty, grok, day.AddDate(0, 0, 32))
	want("permission withdrawn", "grok", "consent_required", nil, testNow)

	// #3644: the reader retains incomplete records beyond the window used by the totals.
	fixtureFile(t, filepath.Join(home, ".grok/sessions/project/session/usage.json"),
		`{"turns":[{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","usageIsIncomplete":true,"totalTokens":20,"modelUsage":{"grok-test":{"totalTokens":20}}}]}`)
	cache = t.TempDir()
	if r := ProductionHistory(home, cache, "grok", false, testNow); r.Availability != "partial" || len(r.Rows) != 0 || len(r.Unallocated) != 1 {
		t.Fatalf("incomplete grok read: %+v", r)
	}
	want("recent incomplete record", "grok", UsageNotCounted, grok, testNow)
	want("incomplete record 32 days old", "grok", "partial", grok, day.AddDate(0, 0, 32))

	// A conversation without a usage record: read, and empty.
	agWriteDB(t, filepath.Join(home, ".gemini/antigravity/conversations/one.db"), agDB{gens: map[int64][]byte{}})
	if r := ProductionHistory(home, cache, antigravityTool, false, testNow); r.Availability != "ok" || len(r.Rows) != 0 {
		t.Fatalf("antigravity read: %+v", r)
	}
	want("read, no record", "antigravity", UsageEmpty, antigravity, testNow)

	t.Setenv("MODELPLAN_HISTORY", "off")
	want("history off", "grok", "off", grok, testNow)
}

// #3191: "stale" reads as "Waiting for local history", so it needs a read to wait for. An allowed tool
// without a store gets none from the schedule, also once another tool's first read has made the key.
func TestUsageStateNeverWaitsWithoutAStore(t *testing.T) {
	testenv.IsolateHome(t)
	for _, name := range []string{"MODELPLAN_READERS", "MODELPLAN_HISTORY", "MODELPLAN_GEMINI", "MODELPLAN_QWEN", "KIMI_DATA_DIR"} {
		t.Setenv(name, "")
	}
	home, _ := os.UserHomeDir()
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	if err := setSource(home, "identity", true); err != nil {
		t.Fatal(err)
	}
	var scopes []string
	for _, tool := range HistoryProviders() {
		scopes = append(scopes, tool+".local_history")
	}
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		for _, scope := range scopes {
			s.Scopes[scope] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	cache, admission := t.TempDir(), consent.Capture()
	for _, tool := range HistoryProviders() {
		root, _ := ProductionHistoryAccessWithAdmission(home, tool, false, admission)
		if got := UsageState(cache, tool, scopes, admission, testNow); got == "stale" && !HistoryToolRootLive(tool, root) {
			t.Errorf("%s waits for a read that no store will start", tool)
		}
	}
}
