// SPDX-License-Identifier: MIT
package localusage

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestGrokHistoryRefusalRulesAndCacheSafety(t *testing.T) {
	for _, tc := range []struct {
		file, body, rule string
		fields           map[string]string
	}{
		{"summary.json", `{"info":{"private":"secret"},"num_messages":1}`, "summary_required", map[string]string{"info": "object", "num_messages": "number"}},
		{"summary.json", `{"created_at":false}`, "summary_fields", map[string]string{"created_at": "boolean"}},
		{"usage.json", `{"turns":null,"private/key":"secret"}`, "turns_required", map[string]string{"turns": "null"}},
		{"usage.json", `{"turns":`, "invalid_json", nil},
	} {
		state := historyDecodeState{grokFile: tc.file}
		_, err := decodeHistory("grok", []byte(tc.body), false, &state)
		if err == nil {
			t.Fatalf("accepted %s", tc.body)
		}
		got := historyDecodeRefusal([]byte(tc.body), err)
		if got.Rule != tc.rule || !reflect.DeepEqual(got.Fields, tc.fields) {
			t.Fatalf("unexpected refusal: %+v", got)
		}
	}
	tampered := historyRefusal{Rule: "turn_fields", Fields: map[string]string{"turns": "array", "private": "string", "endedAt": "private"}}
	if got := tampered.safe("grok"); !reflect.DeepEqual(got.Fields, map[string]string{"turns": "array"}) {
		t.Fatalf("untrusted cache field survived: %+v", got)
	}
	tampered.Rule = "private"
	if got := tampered.safe("grok"); got.Rule != "unknown" || got.Fields != nil {
		t.Fatalf("untrusted cache rule survived: %+v", got)
	}
}

func TestGrokHistoryRefusalClearsOnRepair(t *testing.T) {
	a := historyTestAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	dir := filepath.Join(root, "project", "session")
	fixtureFile(t, filepath.Join(dir, "summary.json"), `{"info":{},"created_at":"2026-10-23T09:00:00Z","num_messages":1}`)
	usage := filepath.Join(dir, "usage.json")
	fixtureFile(t, usage, `{"turns":false}`)
	if got := RefreshHistory(context.Background(), "grok", root, cache, a, testNow); got.Availability != "partial" || len(got.Rows) != 0 {
		t.Fatal(got)
	}
	fixtureFile(t, usage, `{"turns":[{"endedAt":"2026-10-23T10:00:00Z","totalTokens":10,"primaryModelId":"grok-a"}]}`)
	got := RefreshHistory(context.Background(), "grok", root, cache, a, testNow.Add(15*time.Minute))
	if got.Availability != "ok" || grokHistoryTotal(t, got) != 10 {
		t.Fatal(got)
	}
	for _, cursor := range historyReadProfile(cache, "grok", a).Files {
		if cursor.Refusal != nil || !cursor.Checked {
			t.Fatal("stale refusal after repair")
		}
	}
}

// CodexBar 7e51f6593 (behaviour only): Grok's usage.json records every turn, and each turn's
// totalTokens and endedAt are authoritative. A turn counts once: the session-level totals are never
// added on top, model subtotals never add to the turn total a second time, and a turn whose models
// were not broken down still counts on the day it ended.
func TestGrokUsageCountsEachTurnOnce(t *testing.T) {
	day := time.Date(2026, 10, 23, 10, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name, body string
		want       int64 // sum of Total over the datums
		models     []string
	}{
		{"turn total with matching model subtotal",
			`{"sessionId":"s","session":{"totalTokens":99999},"turns":[{"turnNumber":1,"endedAt":"2026-10-23T10:00:00.000176+00:00","totalTokens":4000,"primaryModelId":"grok-a","modelUsage":{"grok-a":{"totalTokens":4000}}},{"turnNumber":2,"endedAt":"2026-10-23T10:05:00Z","totalTokens":1000,"primaryModelId":"grok-b","modelUsage":{"grok-b":{"totalTokens":1000}}}]}`,
			5000, []string{"grok-a", "grok-b"}},
		{"turn without model breakdown counts its total",
			`{"turns":[{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","totalTokens":300,"primaryModelId":"grok-a"}]}`,
			300, []string{"grok-a"}},
		{"single model without its own total takes the turn total",
			`{"turns":[{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","totalTokens":700,"modelUsage":{"grok-a":{"inputTokens":600,"outputTokens":50}}}]}`,
			700, []string{"grok-a"}},
		{"model subtotals that disagree with the turn total count the turn once",
			`{"turns":[{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","totalTokens":900,"primaryModelId":"grok-a","modelUsage":{"grok-a":{"totalTokens":900},"grok-b":{"totalTokens":900}}}]}`,
			900, []string{"grok-a"}},
		{"Grok Build Fast remains a distinct raw model",
			`{"turns":[{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","totalTokens":2500000,"primaryModelId":"xai/grok-4.7-build-fast","modelUsage":{"xai/grok-4.7-build-fast":{"inputTokens":1500000,"outputTokens":1000000,"cachedReadTokens":500000,"totalTokens":2500000}}}]}`,
			2500000, []string{"grok-4.7-build-fast"}},
		{"turns without numbers stay distinct",
			`{"turns":[{"endedAt":"2026-10-23T10:00:00Z","totalTokens":10,"primaryModelId":"grok-a"},{"endedAt":"2026-10-23T10:01:00Z","totalTokens":20,"primaryModelId":"grok-a"}]}`,
			30, []string{"grok-a", "grok-a"}},
	} {
		var state historyDecodeState
		rows, err := decodeHistory("grok", []byte(tc.body), false, &state)
		if err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		// The store keys rows by ID, so a repeated ID would collapse two turns into one.
		ids := map[string]bool{}
		var total int64
		var models []string
		for _, r := range rows {
			if ids[r.ID] {
				t.Errorf("%s: duplicate id %q", tc.name, r.ID)
			}
			ids[r.ID] = true
			if r.Counts.Total == nil {
				t.Errorf("%s: row %q has no total", tc.name, r.ID)
				continue
			}
			if !r.At.Truncate(time.Hour).Equal(day) {
				t.Errorf("%s: row %q at %v", tc.name, r.ID, r.At)
			}
			total += *r.Counts.Total
			models = append(models, r.Model)
		}
		if total != tc.want {
			t.Errorf("%s: total = %d, want %d", tc.name, total, tc.want)
		}
		if len(models) != len(tc.models) {
			t.Errorf("%s: models = %v, want %v", tc.name, models, tc.models)
			continue
		}
		for i := range models {
			if models[i] != tc.models[i] {
				t.Errorf("%s: models = %v, want %v", tc.name, models, tc.models)
				break
			}
		}
	}
}

func TestGrokAgentHostHistory(t *testing.T) {
	a := historyTestAccess(t)
	home := filepath.Join(t.TempDir(), "agent-host")
	t.Setenv("GROK_HOME", home)
	root := productionHistoryRoot(t.TempDir(), "grok")
	cache := t.TempDir()
	// Tokscale 6e969ad0 grok.rs parses_agent_host_usage_file_turns_with_inclusive_buckets_and_meta.
	const id = "128d6723-a0d4-45cf-9a43-a9c2585ed99e"
	const usage = `{"sessionId":"128d6723-a0d4-45cf-9a43-a9c2585ed99e","updatedAt":"2026-12-04T13:32:20.026805202+00:00","session":{"inputTokens":356014,"outputTokens":4072,"cachedReadTokens":290304,"cacheCreationTokens":0,"reasoningTokens":2729,"totalTokens":360086,"modelCalls":7,"turnCount":2,"primaryModelId":"grok-4.7","modelUsage":{"grok-4.7":{"inputTokens":356014,"outputTokens":4072,"cachedReadTokens":290304,"cacheCreationTokens":0,"reasoningTokens":2729,"totalTokens":360086,"modelCalls":7}}},"turns":[{"turnNumber":1,"endedAt":"2026-12-04T13:28:36.219163088+00:00","turnId":"b38eaf47-2f79-4868-a2ea-6b7017ee419e","inputTokens":288253,"outputTokens":3665,"cachedReadTokens":223744,"cacheCreationTokens":0,"reasoningTokens":2457,"totalTokens":291918,"modelCalls":6,"turnCount":1,"primaryModelId":"grok-4.7","modelUsage":{"grok-4.7":{"inputTokens":288253,"outputTokens":3665,"cachedReadTokens":223744,"cacheCreationTokens":0,"reasoningTokens":2457,"totalTokens":291918,"modelCalls":6}}},{"turnNumber":2,"endedAt":"2026-12-04T13:30:42.297479410+00:00","turnId":"ce4ab5b4-e25f-4681-961d-1ec68bce7925","inputTokens":67761,"outputTokens":407,"cachedReadTokens":66560,"cacheCreationTokens":0,"reasoningTokens":272,"totalTokens":68168,"modelCalls":1,"turnCount":1,"primaryModelId":"grok-4.7","modelUsage":{"grok-4.7":{"inputTokens":67761,"outputTokens":407,"cachedReadTokens":66560,"cacheCreationTokens":0,"reasoningTokens":272,"totalTokens":68168,"modelCalls":1}}}]}`
	agent := filepath.Join(home, "agent-host", "sessions", id)
	fixtureFile(t, filepath.Join(agent, "usage.json"), usage)
	if !HistoryToolRootLive("grok", root) {
		t.Fatal("agent-only store was not detected")
	}
	now := time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)
	check := func(want int64) HistoryResult {
		t.Helper()
		r := RefreshHistory(context.Background(), "grok", root, cache, a, now)
		if got := grokHistoryTotal(t, r); got != want || r.Availability != "ok" {
			t.Fatalf("total %d, availability %s, want %d and ok", got, r.Availability, want)
		}
		now = now.Add(time.Hour)
		return r
	}
	check(360086)
	// Same upstream scanner's session-only fixture, with a model sidecar.
	rollup := filepath.Join(home, "agent-host", "sessions", "session-only")
	fixtureFile(t, filepath.Join(rollup, "usage.json"), `{"sessionId":"session-only","updatedAt":"2026-12-04T15:00:00Z","session":{"inputTokens":1000,"outputTokens":100,"cachedReadTokens":600,"reasoningTokens":40,"totalTokens":1100,"modelCalls":4},"turns":[]}`)
	fixtureFile(t, filepath.Join(rollup, "grok-session-model"), "grok-4.7\n")
	check(361186)
	fixtureFile(t, filepath.Join(rollup, "grok-session-model"), "grok-test\n")
	changed := check(361186)
	if len(changed.Rows) != 2 || (changed.Rows[0].Model != "grok-test" && changed.Rows[1].Model != "grok-test") {
		t.Fatalf("model sidecar change was not reflected: %+v", changed.Rows)
	}
	fixtureFile(t, filepath.Join(rollup, "updates.jsonl"), "{}\n")
	check(360086)
	// The legacy tree takes over; its rows replace the captured turns.
	legacy := filepath.Join(root, "project", id)
	fixtureFile(t, filepath.Join(legacy, "summary.json"), `{"info":{},"created_at":"2026-12-04T13:00:00Z","num_messages":2}`)
	fixtureFile(t, filepath.Join(legacy, "usage.json"), usage)
	// This pass still counts the captured rows' source as missing until it has
	// read the legacy files that replace them.
	if r := RefreshHistory(context.Background(), "grok", root, cache, a, now); grokHistoryTotal(t, r) != 360086 {
		t.Fatalf("switch to legacy: total %d", grokHistoryTotal(t, r))
	}
	now = now.Add(time.Hour)
	check(360086)
}

// One Grok home, whose legacy and agent-host session trees are written apart.
type grokTrees struct {
	t           *testing.T
	a           HistoryAccess
	root, cache string
	now         time.Time
}

func newGrokTrees(t *testing.T) *grokTrees {
	t.Helper()
	return &grokTrees{t: t, a: historyTestAccess(t), root: filepath.Join(t.TempDir(), "sessions"), cache: t.TempDir(), now: testNow}
}

func (g *grokTrees) writeLegacy(session, usage string) {
	dir := filepath.Join(g.root, "project", session)
	fixtureFile(g.t, filepath.Join(dir, "summary.json"), `{"info":{},"created_at":"2026-10-23T09:00:00Z","num_messages":1}`)
	fixtureFile(g.t, filepath.Join(dir, "usage.json"), usage)
}

func (g *grokTrees) writeAgent(session, usage string) {
	fixtureFile(g.t, filepath.Join(grokAgentRoot(g.root), session, "usage.json"), usage)
}

// Each refresh is later than the last. models is the total per displayed model.
func (g *grokTrees) check(step string, models map[string]int64) {
	g.t.Helper()
	r := RefreshHistory(context.Background(), "grok", g.root, g.cache, g.a, g.now)
	g.now = g.now.Add(time.Hour)
	got := map[string]int64{}
	var cost float64
	for _, row := range append(r.Rows, r.Unallocated...) {
		if row.Total != nil {
			got[row.Model] += *row.Total
		}
		if row.RecordedCostUSD != nil {
			cost += *row.RecordedCostUSD
		}
	}
	if !maps.Equal(got, models) {
		g.t.Errorf("%s: totals by model %v, want %v", step, got, models)
	}
	// No fixture records more than one cost.
	ticks := int64(100)
	if cost != 0 && cost != *grokTicksUSD(&ticks) {
		g.t.Errorf("%s: cost %v, want it once", step, cost)
	}
}

func grokUsageFixture(model string, total int) string {
	return fmt.Sprintf(`{"turns":[{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","totalTokens":%d,"primaryModelId":%q}]}`, total, model)
}

func TestGrokAgentModelBudget(t *testing.T) {
	for _, name := range []string{"present", "missing"} {
		t.Run(name, func(t *testing.T) {
			g := newGrokTrees(t)
			// Four ordered snapshots leave one byte for the last model lookup.
			usage := grokUsageFixture("grok-first", 1)
			padding := strings.Repeat(" ", (8<<20)-len(usage))
			for _, session := range []string{"a", "b", "c"} {
				g.writeAgent(session, usage+padding)
			}
			usage = grokUsageFixture("", 42)
			g.writeAgent("d", usage+strings.Repeat(" ", (8<<20)-len(usage)-1))
			if name == "present" {
				fixtureFile(t, filepath.Join(grokAgentRoot(g.root), "d", "grok-session-model"), "grok-last\n")
			}
			want := map[string]int64{"grok-first": 3, "unknown": 42}
			g.check("budget", want)
			key := historyHash(g.a.Key, "history/path/"+g.a.ProfileRef+"/grok", grokAgentPrefix+"d/usage.json")
			if cursor := historyReadState(g.cache, "grok", g.a).Files[key]; cursor.Retry != (name == "present") {
				t.Errorf("first pass retry = %v for %s model", cursor.Retry, name)
			}
			if name == "present" {
				want = map[string]int64{"grok-first": 3, "grok-last": 42}
			}
			g.check("second pass", want)
			g.check("unchanged", want)
			if got := historyReadState(g.cache, "grok", g.a).BytesRead; got != 0 {
				t.Errorf("unchanged pass read %d bytes", got)
			}
		})
	}
}

func TestGrokAgentModelReadError(t *testing.T) {
	g := newGrokTrees(t)
	g.writeAgent("session", grokUsageFixture("", 42))
	model := filepath.Join(grokAgentRoot(g.root), "session", "grok-session-model")
	fixtureFile(t, model, "grok-last\n")
	if err := os.Chmod(model, 0); err != nil {
		t.Fatal(err)
	}
	if _, err := os.ReadFile(model); !os.IsPermission(err) {
		t.Skip("requires enforced file permissions")
	}
	g.check("unreadable", map[string]int64{"unknown": 42})
	key := historyHash(g.a.Key, "history/path/"+g.a.ProfileRef+"/grok", grokAgentPrefix+"session/usage.json")
	if !historyReadState(g.cache, "grok", g.a).Files[key].Retry {
		t.Error("unreadable model did not mark the snapshot for retry")
	}
	if err := os.Chmod(model, 0600); err != nil {
		t.Fatal(err)
	}
	g.check("readable", map[string]int64{"grok-last": 42})
}

func TestGrokAgentHostIsReadOnlyWithoutLegacySessions(t *testing.T) {
	agent := map[string]int64{"grok-agent": 40}
	for _, tc := range []struct {
		name   string
		legacy []string
		read   bool
		want   map[string]int64
	}{
		{"legacy tree absent", nil, true, agent},
		{"legacy tree without a session file", []string{"project/session/updates.jsonl"}, true, agent},
		{"legacy session", []string{"project/session/summary.json", "project/session/usage.json"}, false, map[string]int64{"grok-legacy": 30}},
		{"legacy summary alone", []string{"project/session/summary.json"}, false, map[string]int64{}},
		{"legacy usage alone", []string{"project/session/usage.json"}, false, map[string]int64{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			g := newGrokTrees(t)
			for _, file := range tc.legacy {
				body := grokUsageFixture("grok-legacy", 30)
				if filepath.Base(file) == "summary.json" {
					body = `{"info":{},"created_at":"2026-10-23T09:00:00Z","num_messages":1}`
				}
				fixtureFile(t, filepath.Join(g.root, file), body)
			}
			g.writeAgent("agent-session", grokUsageFixture("grok-agent", 40))
			files, _, err := discoverGrokHistory(g.root, g.a.StillValid)
			listed := slices.ContainsFunc(files, func(rel string) bool { return strings.HasPrefix(rel, grokAgentPrefix) })
			if err != nil || listed != tc.read {
				t.Fatalf("agent-host listed %t, want %t: %v %v", listed, tc.read, files, err)
			}
			g.check("first pass", tc.want)
			g.check("unchanged files", tc.want)
		})
	}
}

func TestGrokSwitchesToLegacyTreeWhenItAppears(t *testing.T) {
	// A turn that only the session names a model for, and a turn that records only a cost.
	const bare = `{"session":{"primaryModelId":"grok-s"},"turns":[{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","totalTokens":30}]}`
	const costOnly = `{"session":{"primaryModelId":"grok-s"},"turns":[{"turnNumber":1,"endedAt":"2026-10-22T10:00:00Z","costUsdTicks":100}]}`
	g := newGrokTrees(t)
	g.writeAgent("moved", bare)
	g.writeAgent("priced", costOnly)
	g.writeAgent("kept", grokUsageFixture("grok-kept", 7))
	g.check("agent-host alone", map[string]int64{"grok-s": 30, "grok-kept": 7})
	g.writeLegacy("moved", bare)
	g.writeLegacy("priced", costOnly)
	// The legacy rows replace the captured rows of the same turns; the other
	// captured session stays.
	switched := map[string]int64{"": 30, "grok-kept": 7}
	g.check("legacy appears", switched)
	g.writeAgent("moved", grokUsageFixture("grok-later", 99))
	g.writeAgent("later", grokUsageFixture("grok-later", 99))
	g.check("agent-host no longer read", switched)
}

func TestGrokSwitchGivesLegacyEveryCursor(t *testing.T) {
	g := newGrokTrees(t)
	g.writeAgent("kept", grokUsageFixture("grok-kept", 7))
	g.check("agent-host alone", map[string]int64{"grok-kept": 7})
	// 128 summary and usage pairs fill the cursor limit, so the walk is partial.
	for i := 0; i < 128; i++ {
		g.writeLegacy(fmt.Sprintf("legacy-%03d", i), grokUsageFixture("grok-a", 30))
	}
	want := map[string]int64{"grok-a": 128 * 30, "grok-kept": 7}
	g.check("legacy fills the cursor limit", want)
	g.check("unchanged files", want)
}

func grokHistoryTotal(t *testing.T, r HistoryResult) int64 {
	t.Helper()
	var total int64
	for _, row := range r.Rows {
		if row.Total != nil {
			total += *row.Total
		}
	}
	return total
}

// Review macrev2-968-1 / glm-968-1: Grok history decoded before the per-turn rules keeps its old
// rows for files that never change. The first refresh after the upgrade re-reads every Grok file
// once with the new rules and replaces that file's old rows; later refreshes skip unchanged files
// again. A fresh cache is the positive control.
func TestGrokHistoryUpgradeRereadsOldDecoderRowsOnce(t *testing.T) {
	a := historyTestAccess(t)
	usage := `{"turns":[{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","totalTokens":900,"primaryModelId":"grok-a","modelUsage":{"grok-a":{"totalTokens":900},"grok-b":{"totalTokens":900}}}]}`
	setup := func() (string, string) {
		root, cache := t.TempDir(), t.TempDir()
		fixtureFile(t, filepath.Join(root, "project/session/summary.json"), `{"info":{},"created_at":"2026-10-23T09:00:00Z","num_messages":1}`)
		fixtureFile(t, filepath.Join(root, "project/session/usage.json"), usage)
		return root, cache
	}

	root, cache := setup()
	if r := RefreshHistory(context.Background(), "grok", root, cache, a, testNow); grokHistoryTotal(t, r) != 900 {
		t.Fatalf("fresh cache total = %d, want 900", grokHistoryTotal(t, r))
	}

	// Rewrite the stored state as the old decoder left it: one row per model subtotal (1,800 for a
	// 900-token turn) and no decoder version. The source file stays byte-for-byte the same.
	root, cache = setup()
	RefreshHistory(context.Background(), "grok", root, cache, a, testNow)
	path := historyPath(cache, "grok", a)
	var state map[string]json.RawMessage
	b, err := os.ReadFile(path)
	if err != nil || json.Unmarshal(b, &state) != nil {
		t.Fatal("no stored grok history", err)
	}
	delete(state, "grokDecoder")
	var entries map[string]historyStored
	if err := json.Unmarshal(state["entries"], &entries); err != nil || len(entries) != 1 {
		t.Fatal("stored entries", err, len(entries))
	}
	for id, e := range entries {
		e.Model = "grok-b"
		entries = map[string]historyStored{id: entries[id], id + "-old-decoder": e}
		break
	}
	state["entries"], _ = json.Marshal(entries)
	b, _ = json.Marshal(state)
	if err := os.WriteFile(path, b, 0o600); err != nil {
		t.Fatal(err)
	}
	if r := ReadHistoryCache(cache, "grok", a, testNow.Add(time.Minute)); grokHistoryTotal(t, r) != 1800 {
		t.Fatalf("old-decoder seed total = %d, want 1800", grokHistoryTotal(t, r))
	}

	upgraded := RefreshHistory(context.Background(), "grok", root, cache, a, testNow.Add(5*time.Minute))
	if got := grokHistoryTotal(t, upgraded); got != 900 || upgraded.BytesRead == 0 {
		t.Fatalf("after upgrade total = %d (bytesRead %d), want 900 from a re-read", got, upgraded.BytesRead)
	}
	again := RefreshHistory(context.Background(), "grok", root, cache, a, testNow.Add(10*time.Minute))
	if got := grokHistoryTotal(t, again); got != 900 || again.BytesRead != 0 {
		t.Fatalf("second refresh total = %d (bytesRead %d), want 900 without a re-read", got, again.BytesRead)
	}
}

func TestGrokTurnIncompleteMarksEveryRow(t *testing.T) {
	for _, tc := range []struct {
		name, fields string
		wantRows     int
	}{
		{"matching subtotals", `"totalTokens":30,"modelUsage":{"grok-a":{"totalTokens":10,"usageIsIncomplete":false},"grok-b":{"totalTokens":20}}`, 2},
		{"no turn total", `"modelUsage":{"grok-a":{"inputTokens":10,"outputTokens":2}}`, 1},
		{"no breakdown", `"totalTokens":30,"primaryModelId":"grok-a"`, 1},
		{"conflicting subtotals", `"totalTokens":30,"modelUsage":{"grok-a":{"totalTokens":10}}`, 1},
		{"conflicting costs", `"totalTokens":30,"costUsdTicks":100,"modelUsage":{"grok-a":{"totalTokens":10,"costUsdTicks":1},"grok-b":{"totalTokens":20,"costUsdTicks":2}}`, 3},
		{"cost only", `"costUsdTicks":100`, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body := `{"turns":[{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","usageIsIncomplete":true,` + tc.fields + `}]}`
			rows, err := decodeHistory("grok", []byte(body), false, &historyDecodeState{})
			if err != nil || len(rows) != tc.wantRows {
				t.Fatalf("decoded %d rows, want %d: %v", len(rows), tc.wantRows, err)
			}
			for _, row := range rows {
				if row.Unallocated != "provider_reports_incomplete_usage" {
					t.Errorf("row %q has reason %q, want incomplete usage", row.ID, row.Unallocated)
				}
			}
		})
	}
}

func TestGrokTurnIncompleteRecoversStoredDay(t *testing.T) {
	a := historyTestAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	fixtureFile(t, filepath.Join(root, "project/session/summary.json"), `{"info":{},"created_at":"2026-10-23T09:00:00Z","num_messages":1}`)
	fixtureFile(t, filepath.Join(root, "project/session/usage.json"), `{"turns":[
		{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","totalTokens":10,"modelUsage":{"grok-a":{"totalTokens":10}}},
		{"turnNumber":2,"endedAt":"2026-10-23T11:00:00Z","usageIsIncomplete":true,"totalTokens":20,"modelUsage":{"grok-a":{"totalTokens":20}}}
	]}`)
	refresh := func(now time.Time) HistoryResult {
		return RefreshHistory(context.Background(), "grok", root, cache, a, now)
	}
	check := func(r HistoryResult) {
		t.Helper()
		if r.Availability != "partial" || grokHistoryTotal(t, r) != 10 || len(r.Unallocated) != 1 {
			t.Fatalf("want partial day with 10 complete tokens and one incomplete row: %+v", r)
		}
		row := r.Unallocated[0]
		if row.Reason != "provider_reports_incomplete_usage" || row.Total == nil || *row.Total != 20 || row.Day != r.Rows[0].Day {
			t.Fatalf("wrong incomplete row: %+v", row)
		}
	}
	fresh := refresh(testNow)
	check(fresh)

	// Version 5 treated both turns as complete. Keep the source and its cursor intact.
	path := historyPath(cache, "grok", a)
	var state historyState
	if !historyLoad(path, &state, 8<<20) {
		t.Fatal("missing stored history")
	}
	state.GrokDecoder = 5
	state.Availability = "ok"
	for id, entry := range state.Entries {
		entry.Reason = ""
		state.Entries[id] = entry
	}
	if !historySave(path, state) {
		t.Fatal("could not seed version 5")
	}
	if old := ReadHistoryCache(cache, "grok", a, testNow.Add(time.Minute)); grokHistoryTotal(t, old) != 30 {
		t.Fatalf("wrong version 5 seed: %+v", old)
	}
	upgraded := refresh(fresh.NextAttemptAt)
	check(upgraded)
	if upgraded.BytesRead == 0 {
		t.Fatal("upgrade skipped the unchanged source")
	}
	check(ReadHistoryCache(cache, "grok", a, fresh.NextAttemptAt.Add(time.Minute)))
	again := refresh(upgraded.NextAttemptAt)
	check(again)
	if again.BytesRead != 0 {
		t.Fatal("second refresh reread the unchanged source")
	}
}
