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
	legacy := filepath.Join(root, "project", id)
	fixtureFile(t, filepath.Join(legacy, "summary.json"), `{"info":{},"created_at":"2026-12-04T13:00:00Z","num_messages":2}`)
	fixtureFile(t, filepath.Join(legacy, "usage.json"), usage)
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
}

const grokCursorLimitUsage = `{"turns":[{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","totalTokens":30,"primaryModelId":"grok-a"}]}`

func TestGrokDuplicateSnapshotsFitCache(t *testing.T) {
	var turns []string
	for i := 1; i <= 10000; i++ {
		turns = append(turns, fmt.Sprintf(`{"turnNumber":%d,"endedAt":"2026-10-23T10:00:00.123456789Z","primaryModelId":"grok-4.7-build-fast","totalTokens":3000,"modelUsage":{"grok-4.7-build-fast":{"inputTokens":2000,"outputTokens":1000,"cachedReadTokens":500,"cacheCreationTokens":200,"reasoningTokens":300,"totalTokens":3000}}}`, i))
	}
	usage := `{"turns":[` + strings.Join(turns, ",") + `]}`
	for _, mode := range []string{"fresh", "legacy cached"} {
		t.Run(mode, func(t *testing.T) {
			g := newGrokLayouts(t)
			g.writeLegacy(usage)
			want := map[string]int64{"grok-4.7-build-fast": 30000000}
			if mode == "legacy cached" {
				g.check("legacy", want)
			}
			g.writeAgent(usage)
			g.check("both layouts", want)
			state := historyReadProfile(g.cache, "grok", g.a)
			if len(state.Files) != 3 || len(state.Entries) != 20000 || state.Availability != "ok" {
				t.Fatalf("published %d cursors, %d rows, availability %s", len(state.Files), len(state.Entries), state.Availability)
			}
			info, err := os.Stat(historyPath(g.cache, "grok", g.a))
			if err != nil {
				t.Fatal(err)
			}
			if info.Size() > 8<<20 {
				t.Fatalf("cache size %d exceeds 8 MiB", info.Size())
			}
			t.Logf("cache size %d bytes", info.Size())
			g.check("unchanged", want)
			if state := historyReadProfile(g.cache, "grok", g.a); state.BytesRead != 0 {
				t.Fatalf("unchanged snapshots reread %d bytes", state.BytesRead)
			}
			if mode == "legacy cached" {
				// The unchanged agent rows can still supply the turns after
				// the legacy file is rewritten with an empty snapshot.
				g.writeLegacy(`{"turns":[]}`)
				g.check("agent retains its own records", want)
				g.writeLegacy(usage)
				g.check("legacy returns", want)
			}
			fixtureFile(t, filepath.Join(g.agent, "updates.jsonl"), "{}\n")
			g.check("agent excluded", want)
			g.check("legacy retained", want)
		})
	}
}

func TestGrokCombinedDiscoveryPreservesLegacyAtCursorLimit(t *testing.T) {
	g := newGrokLayouts(t)
	for i := 0; i < 128; i++ {
		g.legacy = filepath.Join(g.root, "project", fmt.Sprintf("legacy-%03d", i))
		g.writeLegacy(grokCursorLimitUsage)
	}
	g.writeAgent(grokCursorLimitUsage)
	files, limited, err := discoverGrokHistory(g.root, g.a.StillValid)
	if err != nil || !limited || len(files) != 256 {
		t.Errorf("discovery: %d files, limited %t, error %v", len(files), limited, err)
	}
	for _, file := range files {
		if strings.HasPrefix(file, grokAgentPrefix) {
			t.Error("agent snapshot discovered after legacy files filled the limit")
			break
		}
	}
	for i := 0; i < 2; i++ {
		r := RefreshHistory(context.Background(), "grok", g.root, g.cache, g.a, testNow.Add(time.Duration(i)*time.Hour))
		state := historyReadProfile(g.cache, "grok", g.a)
		if total := grokHistoryTotal(t, r); total != 128*30 || r.Availability != "partial" || len(state.Files) != 256 {
			t.Errorf("refresh %d: total %d, availability %s, cursors %d", i+1, total, r.Availability, len(state.Files))
		}
		if i == 1 && r.BytesRead != 0 {
			t.Errorf("unchanged files reread %d bytes", r.BytesRead)
		}
		if cached := ReadHistoryCache(g.cache, "grok", g.a, testNow.Add(time.Duration(i)*time.Hour)); grokHistoryTotal(t, cached) != 128*30 {
			t.Errorf("refresh %d: persisted total %d", i+1, grokHistoryTotal(t, cached))
		}
	}
}

func TestGrokLegacyTakesPriorityOverCachedAgentCursor(t *testing.T) {
	g := newGrokLayouts(t)
	g.writeLegacy(grokCursorLimitUsage)
	g.writeAgent(grokCursorLimitUsage)
	g.check("shared turn", map[string]int64{"grok-a": 30})
	for i := 1; i < 128; i++ {
		g.legacy = filepath.Join(g.root, "project", fmt.Sprintf("legacy-%03d", i))
		g.writeLegacy(grokCursorLimitUsage)
	}
	g.check("legacy fills the cursor limit", map[string]int64{"grok-a": 128 * 30})
	g.check("unchanged files", map[string]int64{"grok-a": 128 * 30})
}

func TestGrokAgentExclusionPreservesLegacyTurns(t *testing.T) {
	a := historyTestAccess(t)
	home, cache := t.TempDir(), t.TempDir()
	root := filepath.Join(home, "sessions")
	legacy := filepath.Join(root, "project", "session")
	agent := filepath.Join(home, "agent-host", "sessions", "session")
	const usage = `{"turns":[{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","totalTokens":30,"primaryModelId":"grok-a"}]}`
	fixtureFile(t, filepath.Join(legacy, "summary.json"), `{"info":{},"created_at":"2026-10-23T09:00:00Z","num_messages":1}`)
	fixtureFile(t, filepath.Join(legacy, "usage.json"), usage)
	fixtureFile(t, filepath.Join(agent, "usage.json"), usage)

	refresh := func(step string, at time.Time) HistoryResult {
		t.Helper()
		r := RefreshHistory(context.Background(), "grok", root, cache, a, at)
		if got := grokHistoryTotal(t, r); got != 30 || r.Availability != "ok" {
			t.Errorf("%s: total %d, availability %s, want 30 and ok", step, got, r.Availability)
		}
		return r
	}
	refresh("both layouts", testNow)
	before := historyReadProfile(cache, "grok", a)
	legacyID := historyHash(a.Key, "history/entry/"+a.ProfileRef+"/grok", "session\x001/grok-a")
	legacyRow, ok := before.Entries[legacyID]
	if !ok || legacyRow.GrokAgent || len(before.Entries) != 2 {
		t.Fatal("both sources must have distinct entries under the original legacy key and the agent key")
	}
	// Seed a second cache as version 6 left it: legacy rows only, without their turn.
	oldCache := t.TempDir()
	old := historyReadProfile(cache, "grok", a)
	old.GrokDecoder = 6
	for id, entry := range old.Entries {
		if entry.GrokAgent {
			delete(old.Entries, id)
			continue
		}
		entry.GrokTurn = ""
		old.Entries[id] = entry
	}
	if !historySave(historyPath(oldCache, "grok", a), old) {
		t.Fatal("could not seed version 6 cache")
	}
	fixtureFile(t, filepath.Join(agent, "updates.jsonl"), "{}\n")
	if r := refresh("agent excluded", testNow.Add(time.Hour)); r.BytesRead != int64(len(usage)) {
		t.Fatalf("expected only the agent snapshot to be reread, got %d bytes", r.BytesRead)
	}
	after := historyReadProfile(cache, "grok", a)
	if len(after.Entries) != 1 || !reflect.DeepEqual(after.Entries[legacyID], legacyRow) {
		t.Fatal("excluding the agent snapshot changed the legacy record")
	}
	upgraded := RefreshHistory(context.Background(), "grok", root, oldCache, a, testNow.Add(time.Hour))
	if got := grokHistoryTotal(t, upgraded); got != 30 || upgraded.Availability != "ok" {
		t.Fatalf("version 6 upgrade: total %d, availability %s", got, upgraded.Availability)
	}
	if r := refresh("unchanged files", testNow.Add(2*time.Hour)); r.BytesRead != 0 {
		t.Fatalf("unchanged files reread %d bytes", r.BytesRead)
	}
	// The restored row must still follow the legacy summary's scope.
	fixtureFile(t, filepath.Join(legacy, "summary.json"), `{"info":{},"created_at":"2026-10-23T09:00:00Z","num_messages":1,"hidden":true}`)
	r := RefreshHistory(context.Background(), "grok", root, cache, a, testNow.Add(3*time.Hour))
	if got := grokHistoryTotal(t, r); got != 0 {
		t.Fatalf("excluded legacy session retained %d tokens", got)
	}
}

// One session present in both layouts, built one tree at a time.
type grokLayouts struct {
	t                          *testing.T
	a                          HistoryAccess
	root, cache, legacy, agent string
	now                        time.Time
}

func newGrokLayouts(t *testing.T) *grokLayouts {
	t.Helper()
	home := t.TempDir()
	root := filepath.Join(home, "sessions")
	return &grokLayouts{t: t, a: historyTestAccess(t), root: root, cache: t.TempDir(), now: testNow,
		legacy: filepath.Join(root, "project", "session"), agent: filepath.Join(home, "agent-host", "sessions", "session")}
}

func (g *grokLayouts) writeLegacy(usage string) {
	fixtureFile(g.t, filepath.Join(g.legacy, "summary.json"), `{"info":{},"created_at":"2026-10-23T09:00:00Z","num_messages":1}`)
	fixtureFile(g.t, filepath.Join(g.legacy, "usage.json"), usage)
}

func (g *grokLayouts) writeAgent(usage string) {
	fixtureFile(g.t, filepath.Join(g.agent, "usage.json"), usage)
}

// Each refresh is later than the last. models is the total per displayed model.
func (g *grokLayouts) check(step string, models map[string]int64) {
	g.t.Helper()
	r := RefreshHistory(context.Background(), "grok", g.root, g.cache, g.a, g.now)
	g.now = g.now.Add(time.Hour)
	got := map[string]int64{}
	for _, row := range append(r.Rows, r.Unallocated...) {
		if row.Total != nil {
			got[row.Model] += *row.Total
		}
	}
	if !maps.Equal(got, models) {
		g.t.Errorf("%s: totals by model %v, want %v", step, got, models)
	}
}

// A display fallback (session model, sidecar model or "unknown") is not part of a turn's identity.
func TestGrokAgentModelFallbackKeepsTurnIdentity(t *testing.T) {
	const bare = `{"turns":[{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","totalTokens":30}]}`
	const session = `{"session":{"primaryModelId":"grok-s","totalTokens":30},"turns":[{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","totalTokens":30}]}`
	// The same turn with no turn number is identified by its position.
	const unnumbered = `{"turns":[{"endedAt":"2026-10-23T10:00:00Z","totalTokens":30}]}`
	// A turn that records only a cost is one legacy "unknown" cost row.
	const costOnly = `{"session":{"primaryModelId":"grok-s"},"turns":[{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","costUsdTicks":100}]}`
	for _, tc := range []struct {
		name, usage, sidecar, fallback string
		tokens                         int64
	}{
		{"unknown", bare, "", "unknown", 30},
		{"session model", session, "", "grok-s", 30},
		{"sidecar model", bare, "grok-side", "grok-side", 30},
		{"unnumbered turn", unnumbered, "", "unknown", 30},
		{"cost only", costOnly, "", "grok-s", 0},
	} {
		for _, legacyFirst := range []bool{true, false} {
			t.Run(fmt.Sprintf("%s/legacy first %v", tc.name, legacyFirst), func(t *testing.T) {
				g := newGrokLayouts(t)
				sidecar := func(model string) {
					if tc.sidecar != "" {
						fixtureFile(t, filepath.Join(g.agent, "grok-session-model"), model+"\n")
					}
				}
				legacy := map[string]int64{}
				agent := map[string]int64{}
				if tc.tokens != 0 {
					// The legacy rules leave this turn without a model.
					legacy[""], agent[tc.fallback] = tc.tokens, tc.tokens
				}
				if legacyFirst {
					g.writeLegacy(tc.usage)
					g.check("legacy only", legacy)
					g.writeAgent(tc.usage)
					sidecar(tc.sidecar)
				} else {
					g.writeAgent(tc.usage)
					sidecar(tc.sidecar)
					g.check("agent only", agent)
					g.writeLegacy(tc.usage)
				}
				g.check("both", legacy)
				sidecar("grok-other")
				g.writeAgent(tc.usage + "\n")
				g.check("agent reread", legacy)
				g.writeLegacy(tc.usage + "\n")
				g.check("legacy reread", legacy)
				if tc.tokens != 0 {
					return
				}
				r := ReadHistoryCache(g.cache, "grok", g.a, g.now)
				var cost float64
				for _, row := range append(r.Rows, r.Unallocated...) {
					if row.RecordedCostUSD != nil {
						cost += *row.RecordedCostUSD
					}
				}
				ticks := int64(100)
				if want := grokTicksUSD(&ticks); cost != *want {
					t.Errorf("cost %v, want %v once", cost, *want)
				}
			})
		}
	}
}

// A session rollup counts only while no layout records that session's turns.
func TestGrokAgentRollupYieldsToRecordedTurns(t *testing.T) {
	const turns = `{"turns":[{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","totalTokens":30,"primaryModelId":"grok-a"}]}`
	const none = `{"turns":[]}`
	const rollup = `{"updatedAt":"2026-10-23T11:00:00Z","session":{"totalTokens":40,"primaryModelId":"grok-r"},"turns":[]}`
	recorded, rolled := map[string]int64{"grok-a": 30}, map[string]int64{"grok-r": 40}
	t.Run("legacy first", func(t *testing.T) {
		g := newGrokLayouts(t)
		g.writeLegacy(turns)
		g.check("legacy only", recorded)
		g.writeAgent(rollup)
		g.check("rollup added", recorded)
		g.check("unchanged files", recorded)
		g.writeAgent(rollup + "\n")
		g.check("rollup reread", recorded)
		g.writeLegacy(`{`)
		g.check("legacy unreadable, turns retained", recorded)
		g.writeLegacy(none)
		g.check("legacy turns gone", rolled)
	})
	t.Run("rollup first", func(t *testing.T) {
		g := newGrokLayouts(t)
		g.writeAgent(rollup)
		g.check("agent only", rolled)
		g.writeLegacy(none)
		g.check("legacy without turns", rolled)
		g.writeLegacy(turns)
		g.check("legacy turns added", recorded)
		g.writeLegacy(turns + "\n")
		g.check("legacy reread", recorded)
	})
	t.Run("legacy turns older than the window", func(t *testing.T) {
		g := newGrokLayouts(t)
		g.writeLegacy(strings.ReplaceAll(turns, "2026-10-23", "2026-08-01"))
		g.writeAgent(rollup)
		g.check("both", map[string]int64{})
		g.check("unchanged files", map[string]int64{})
	})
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

// A version 6 cache holds legacy rows without their turn. Adding the agent tree
// must not count them again, whether the legacy file is still readable or gone.
func TestGrokAgentBesideVersion6Cache(t *testing.T) {
	const usage = `{"turns":[{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","totalTokens":30}]}`
	const changed = `{"turns":[{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","totalTokens":30,"primaryModelId":"grok-a"}]}`
	// The legacy rules never read the session model.
	const session = `{"session":{"primaryModelId":"grok-s"},"turns":[{"turnNumber":1,"endedAt":"2026-10-23T10:00:00Z","totalTokens":30}]}`
	for _, tc := range []struct{ name, agent, legacy, model string }{
		{"legacy readable", changed, usage, ""},
		{"legacy file gone", usage, usage, ""},
		{"legacy file gone, session model", session, usage, ""},
		{"legacy file gone, different model", changed, strings.Replace(changed, "grok-a", "grok-b", 1), "grok-b"},
		{"legacy file gone, routed model", changed, strings.Replace(changed, "grok-a", "xai/grok-b", 1), "grok-b"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			g := newGrokLayouts(t)
			g.writeLegacy(tc.legacy)
			want := map[string]int64{tc.model: 30}
			g.check("version 6", want)
			state := historyReadProfile(g.cache, "grok", g.a)
			state.GrokDecoder = 6
			for id, entry := range state.Entries {
				entry.GrokTurn = ""
				state.Entries[id] = entry
			}
			if !historySave(historyPath(g.cache, "grok", g.a), state) {
				t.Fatal("could not seed version 6 cache")
			}
			if tc.name != "legacy readable" {
				if err := os.Remove(filepath.Join(g.legacy, "usage.json")); err != nil {
					t.Fatal(err)
				}
			}
			g.writeAgent(tc.agent)
			g.check("upgraded", want)
			g.check("unchanged files", want)
			fixtureFile(t, filepath.Join(g.agent, "updates.jsonl"), "{}\n")
			g.check("agent excluded", want)
			g.check("after exclusion", want)
		})
	}
}

func TestGrokAgentMigrationDoesNotTruncateUnrelatedSessions(t *testing.T) {
	g := newGrokLayouts(t)
	var turns []string
	want := map[string]int64{}
	for i := 1; i <= 20; i++ {
		model := fmt.Sprintf("grok-old-%d", i)
		// Leave a match beyond the first lookup budget.
		turn := i
		if i == 20 {
			turn = 6000
		}
		turns = append(turns, fmt.Sprintf(`{"turnNumber":%d,"endedAt":"2026-10-23T10:00:00Z","totalTokens":1,"primaryModelId":%q}`, turn, model))
		want[model] = 1
	}
	g.writeLegacy(`{"turns":[` + strings.Join(turns, ",") + `]}`)
	g.check("legacy", want)
	state := historyReadProfile(g.cache, "grok", g.a)
	state.GrokDecoder = 6
	for id, entry := range state.Entries {
		entry.GrokTurn = ""
		state.Entries[id] = entry
	}
	if !historySave(historyPath(g.cache, "grok", g.a), state) {
		t.Fatal("could not seed version 6 cache")
	}
	if err := os.Remove(filepath.Join(g.legacy, "usage.json")); err != nil {
		t.Fatal(err)
	}
	g.agent = filepath.Join(filepath.Dir(g.agent), "unrelated")
	turns = nil
	for i := 1; i <= 6000; i++ {
		turns = append(turns, fmt.Sprintf(`{"turnNumber":%d,"endedAt":"2026-10-23T10:00:00Z","totalTokens":1,"primaryModelId":"grok-new"}`, i))
	}
	g.writeAgent(`{"turns":[` + strings.Join(turns, ",") + `]}`)
	want["grok-new"] = 6000
	g.check("unrelated agent session", want)
	g.check("unchanged files", want)
	// The matching session really does need more than one pass. The
	// first pass must leave the snapshot retryable and the next one finish.
	g.agent = filepath.Join(filepath.Dir(g.agent), "session")
	g.writeAgent(`{"turns":[` + strings.Join(turns, ",") + `]}`)
	g.check("migration deferred", want)
	state = historyReadProfile(g.cache, "grok", g.a)
	ref := historyHash(g.a.Key, "history/path/"+g.a.ProfileRef+"/grok", grokAgentPrefix+"session/usage.json")
	if cursor := state.Files[ref]; !cursor.Retry || cursor.GrokMigration == 0 {
		t.Fatal("deferred snapshot did not retain its retry and progress")
	}
	want["grok-new"] += 6000 - 20
	g.check("migration resumed", want)
	g.check("migration complete", want)
	state = historyReadProfile(g.cache, "grok", g.a)
	if cursor := state.Files[ref]; cursor.Retry || cursor.GrokMigration != 0 || state.BytesRead != 0 {
		t.Fatalf("completed snapshot: retry %t, progress %d, bytes read %d", cursor.Retry, cursor.GrokMigration, state.BytesRead)
	}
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
