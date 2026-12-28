// SPDX-License-Identifier: MIT
package localusage

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Pulse@bdbd4ca0 Tests/PulseTests/AgentStoreTests.swift, migrated request.
func TestKimiPulseMigratedRequest(t *testing.T) {
	home, custom := t.TempDir(), t.TempDir()
	t.Setenv("KIMI_DATA_DIR", "")
	t.Setenv("KIMI_CODE_HOME", custom)
	legacy := `{"timestamp":1789372800.25,"message":{"payload":{"token_usage":{"input_other":100,"output":15,"input_cache_read":300,"input_cache_creation":20}}}}
{"timestamp":1789372900.5,"message":{"payload":{"token_usage":{"input_other":7,"output":1,"input_cache_read":0,"input_cache_creation":0}}}}
`
	code := `{"type":"usage.record","time":1789372800250,"agentId":"main","model":"kimi-code/priced","usageScope":"turn","usage":{"inputOther":100,"output":15,"inputCacheRead":300,"inputCacheCreation":20}}
{"type":"context.append_loop_event","time":1789372800250,"agentId":"main","event":{"type":"step.end","step":1,"usage":{"inputOther":100,"output":15,"inputCacheRead":300,"inputCacheCreation":20}}}
{"type":"agent.message.appended","time":1789372800250,"kind":"event","message":{"meta":{"model":{"model":"agent-loop"},"usage":{"inputOther":100,"output":15,"inputCacheRead":300,"inputCacheCreation":20}}}}
`
	fixtureFile(t, filepath.Join(home, ".kimi", "sessions/hash/uuid/wire.jsonl"), legacy)
	fixtureFile(t, filepath.Join(custom, "sessions", kimiCodeWire), code)
	now := time.Unix(1789373000, 0).UTC()
	r := RefreshHistory(context.Background(), "kimi", kimiHistoryRoot(home), t.TempDir(), historyTestAccess(t), now)
	if len(r.Rows) != 2 || r.Rows[0].Model != "" || *r.Rows[0].Input != 7 || *r.Rows[0].Output != 1 ||
		r.Rows[1].Model != "priced" || *r.Rows[1].Input != 100 || *r.Rows[1].Output != 15 ||
		*r.Rows[1].CacheRead != 300 || *r.Rows[1].CacheWrite != 20 {
		t.Fatalf("expected one migrated turn and one legacy turn: %+v", r)
	}
}

// Pulse@0a220151 Tests/PulseTests/StoreCountValidationTests.swift, kimiInvalidCounts.
func TestKimiPulseInvalidCounts(t *testing.T) {
	a := historyTestAccess(t)
	home, custom, cache := t.TempDir(), t.TempDir(), t.TempDir()
	t.Setenv("KIMI_DATA_DIR", "")
	t.Setenv("KIMI_CODE_HOME", "  "+custom+"  ")
	code := `{"type":"usage.record","time":1789372800000,"model":"m","usage":{"inputOther":10}}
{"type":"usage.record","time":1789372801000,"model":"m","usage":{"inputOther":-5,"output":100}}
{"type":"usage.record","time":1789372802000,"model":"m","usage":{"inputOther":true,"output":100}}
{"type":"usage.record","time":1789372803000,"model":"m","usage":{"inputOther":100,"output":1.5}}
{"type":"usage.record","time":1789372804000,"model":"m","usage":{"inputOther":9223372036854775808,"output":100}}
{"type":"usage.record","time":1789372860000,"model":"m","usage":{"inputOther":2,"inputCacheCreation":1,"inputCacheRead":3,"output":4}}
`
	legacy := `{"timestamp":1789372900,"message":{"payload":{"token_usage":{"input_other":7}}}}
{"timestamp":1789372901,"message":{"payload":{"token_usage":{"input_other":-1,"output":50}}}}
`
	fixtureFile(t, filepath.Join(custom, "sessions", kimiCodeWire), code)
	fixtureFile(t, filepath.Join(home, ".kimi", "sessions/hash/uuid/wire.jsonl"), legacy)
	now := time.Unix(1789373000, 0).UTC()
	r := RefreshHistory(context.Background(), "kimi", kimiHistoryRoot(home), cache, a, now)
	if len(r.Rows) != 2 || kimiInputTotal(r) != 19 || r.Rows[0].Model != "" || r.Rows[1].Model != "m" {
		t.Fatalf("expected 27 tokens across both stores: %+v", r)
	}
	row := r.Rows[1]
	if *row.Output != 4 || *row.CacheRead != 3 || *row.CacheWrite != 1 {
		t.Fatalf("wrong Code buckets: %+v", row)
	}
}

// Pulse@0a220151 Tests/PulseTests/StoreCountValidationTests.swift, kimiBoundedCounts.
func TestKimiPulseBoundedCounts(t *testing.T) {
	a := historyTestAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	lines := `{"type":"usage.record","time":1789372800000,"model":"m","usage":{"inputOther":5000000000000000000,"output":0}}
{"type":"usage.record","time":1789372801000,"model":"m","usage":{"inputOther":5000000000000000000,"output":5000000000000000000}}
{"type":"usage.record","time":1789372802000,"model":"m","usage":{"inputOther":5000000000000000000,"output":0}}
{"type":"usage.record","time":1789372803000,"model":"m","usage":{"inputOther":4,"output":0}}
`
	fixtureFile(t, filepath.Join(root, kimiCodeWire), lines)
	now := time.Unix(1789373000, 0).UTC()
	for _, r := range []HistoryResult{
		RefreshHistory(context.Background(), "kimi", root, cache, a, now),
		ReadHistoryCache(cache, "kimi", a, now),
	} {
		if r.Availability != "partial" || len(r.Rows) != 1 || kimiInputTotal(r) != 5_000_000_000_000_000_004 {
			t.Fatalf("overflow lost valid neighbours: %+v", r)
		}
	}
}

func TestKimiPulseCountTypes(t *testing.T) {
	for _, count := range []string{`" 12 "`, "12.0", "1.2e1"} {
		line := strings.Replace(kimiCodeRecord("turn", "m", testNow, 12, 1, 0, 0), "12,", count+",", 1)
		rows, err := decodeHistory("kimi", []byte(line), true, &historyDecodeState{})
		if err != nil || len(rows) != 1 || *rows[0].Counts.Input != 12 {
			t.Fatalf("whole count %s: %+v, %v", count, rows, err)
		}
	}
}

func TestKimiPulseReplayDropsPartiallyStoredTurn(t *testing.T) {
	a := historyTestAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	at := testNow.Add(-time.Hour)
	wire := filepath.Join(root, kimiCodeWire)
	valid := kimiCodeRecord("turn", "m", at, 10, 2, 0, 0)
	fixtureFile(t, wire, valid)
	RefreshHistory(context.Background(), "kimi", root, cache, a, testNow)
	s := historyReadState(cache, "kimi", a)
	s.KimiDecoder = 3
	for _, entry := range s.Entries {
		// Version 3 discarded the negative input but kept the output.
		entry.Input = nil
		row := historyDatum{KimiCode: true, Model: "m", At: at.Add(time.Minute)}
		entry.At = row.At
		id := historyHash(a.Key, "history/entry/"+a.ProfileRef+"/kimi", entry.File+"\x00"+kimiTurnID(row, entry.HistoryCounts, int64(len(valid))))
		s.Entries[id] = entry
		break
	}
	if len(s.Entries) != 2 || !historySave(historyPath(cache, "kimi", a), s) {
		t.Fatal("seed previous cache")
	}
	fixtureFile(t, wire, valid+kimiCodeRecord("turn", "m", at.Add(time.Minute), -5, 2, 0, 0))
	r := RefreshHistory(context.Background(), "kimi", root, cache, a, testNow.Add(time.Hour))
	if len(r.Rows) != 1 || *r.Rows[0].Output != 2 || len(historyReadState(cache, "kimi", a).Entries) != 1 {
		t.Fatalf("replay kept the invalid turn: %+v", r)
	}
}

func TestKimiPulseReplayRestoresLargeCounterOnce(t *testing.T) {
	for _, key := range []string{"version-three", "imported"} {
		t.Run(key, func(t *testing.T) {
			a := historyTestAccess(t)
			root, cache := t.TempDir(), t.TempDir()
			at := testNow.Add(-time.Hour)
			wire := filepath.Join(root, kimiCodeWire)
			const large = 1_000_000_000_000_001
			fixtureFile(t, wire, kimiCodeRecord("turn", "m", at, large, 2, 0, 0))
			RefreshHistory(context.Background(), "kimi", root, cache, a, testNow)
			s := historyReadState(cache, "kimi", a)
			s.KimiDecoder = 3
			if len(s.Entries) != 1 {
				t.Fatal("expected one initial turn")
			}
			for id, entry := range s.Entries {
				delete(s.Entries, id)
				entry.Input = nil
				oldID := "imported-turn"
				if key == "version-three" {
					row := historyDatum{KimiCode: true, Model: "m", At: at}
					oldID = historyHash(a.Key, "history/entry/"+a.ProfileRef+"/kimi", entry.File+"\x00"+kimiTurnID(row, entry.HistoryCounts, 0))
				}
				s.Entries[oldID] = entry
				break
			}
			if !historySave(historyPath(cache, "kimi", a), s) {
				t.Fatal("seed version-three cache")
			}
			now := testNow.Add(time.Hour)
			for _, r := range []HistoryResult{
				RefreshHistory(context.Background(), "kimi", root, cache, a, now),
				ReadHistoryCache(cache, "kimi", a, now),
			} {
				if len(r.Rows) != 1 || r.Rows[0].Input == nil || r.Rows[0].Output == nil {
					t.Fatalf("expected one restored turn: %+v", r.Rows)
				}
				if input, output := *r.Rows[0].Input, *r.Rows[0].Output; input != large || output != 2 {
					t.Fatalf("restored input=%d output=%d, want %d and 2", input, output, large)
				}
			}
			if got := len(historyReadState(cache, "kimi", a).Entries); got != 1 {
				t.Fatalf("stored %d turns, want 1", got)
			}
		})
	}
}

func TestKimiPulseReplayReservesExactTurnsBeforeMatchingPartialCounts(t *testing.T) {
	input, output := int64(1_000_000_000_000_001), int64(2)
	partial := historyStored{At: testNow, HistoryCounts: HistoryCounts{Output: &output}}
	restored := partial
	restored.Input = &input
	entries := map[string]historyStored{"unchanged": partial, "old": partial, "gone": partial}
	pending := &kimiReplay{
		Entries:     map[string]historyStored{"unchanged": partial, "restored": restored},
		PreviousIDs: map[string]string{"restored": "old"},
	}
	if !finishKimiReplay(entries, pending, []string{"unchanged", "old", "gone"}) {
		t.Fatal("replay failed")
	}
	if _, kept := entries["gone"]; !kept || len(entries) != 3 || entries["restored"].Input == nil {
		t.Fatalf("replay replaced a different turn: %+v", entries)
	}
	if _, kept := entries["old"]; kept {
		t.Fatal("old partial entry survived")
	}
}

func TestD507KimiLegacyTotalDoesNotBecomeOutput(t *testing.T) {
	at := testNow.Add(-time.Hour)
	b := []byte(fmt.Sprintf(`{"timestamp":%d,"message":{"type":"StatusUpdate","payload":{"message_id":"turn","token_usage":{"input_other":100,"total":150}}}}`, at.Unix()))
	rows, err := decodeHistory("kimi", b, true, &historyDecodeState{})
	if err != nil || len(rows) != 1 || rows[0].Counts.Total == nil || *rows[0].Counts.Total != 150 || rows[0].Counts.Output != nil {
		t.Fatalf("legacy Kimi total lost or promoted to output: %+v, %v", rows, err)
	}
}

func TestD507KimiPrefersRecordedOutputForMigratedCopy(t *testing.T) {
	a := historyTestAccess(t)
	legacy, code, cache := t.TempDir(), t.TempDir(), t.TempDir()
	at := testNow.Add(-time.Hour)
	fixtureFile(t, filepath.Join(legacy, "group/session/wire.jsonl"), fmt.Sprintf(`{"timestamp":%d,"message":{"type":"StatusUpdate","payload":{"message_id":"turn","token_usage":{"input_other":100,"input_cache_read":5,"input_cache_creation":0,"total":155}}}}`+"\n", at.Unix()))
	fixtureFile(t, filepath.Join(code, kimiCodeWire), kimiCodeRecord("turn", "vendor/k3", at, 100, 50, 5, 0))
	r := RefreshHistory(context.Background(), "kimi", legacy+string(filepath.ListSeparator)+code, cache, a, testNow)
	if len(r.Rows) != 1 || r.Rows[0].Total == nil || *r.Rows[0].Total != 155 || r.Rows[0].Output == nil || *r.Rows[0].Output != 50 {
		t.Fatalf("legacy and recorded copies were not reconciled: %+v", r.Rows)
	}
}
