// SPDX-License-Identifier: MIT
package speed

import (
	"fmt"
	"testing"
	"time"
)

func TestD507CodexThreadMarkersProveCopiedUsage(t *testing.T) {
	const at = "2026-12-02T12:00:00Z"
	line := func(kind, payload string) []byte {
		return []byte(fmt.Sprintf(`{"timestamp":%q,"type":%q,"payload":%s}`, at, kind, payload))
	}
	settings := func(id string) []byte {
		return line("event_msg", fmt.Sprintf(`{"type":"thread_settings_applied","thread_id":%q,"thread_settings":{"service_tier":"ultrafast"}}`, id))
	}
	count := func(in int) []byte {
		return line("event_msg", fmt.Sprintf(`{"type":"token_count","info":{"last_token_usage":{"input_tokens":%d,"output_tokens":10}}}`, in))
	}
	for _, tc := range []struct {
		name string
		own  bool
		want int
	}{
		{"owned boundary", true, 1}, {"foreign only", false, 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := newAccountingParser("codex", "child")
			p.line(0, 0, line("session_meta", `{"id":"child","forked_from_id":"parent"}`))
			p.line(0, 0, settings("parent"))
			p.line(0, 0, count(40))
			if tc.own {
				p.line(0, 0, settings("child"))
			}
			p.line(0, 0, count(50))
			f := usageFile{Source: "codex", Session: usageHash(p.session), Parent: p.parent, Started: p.started, ThreadMarked: p.threadMarked, Records: p.records}
			got := withoutForkReplay(f, accountingLedger{})
			if len(got) != tc.want || got[len(got)-1].Input != 50 {
				t.Fatalf("usage after the replay boundary = %+v, want %d records ending with 50 input tokens", got, tc.want)
			}
		})
	}
}

func TestD507CodexLegacyReplayUsesPreForkParentSuffix(t *testing.T) {
	base := time.Date(2026, 12, 2, 12, 0, 0, 0, time.UTC)
	r := func(minute int, input int64) usageRecord {
		return usageRecord{At: base.Add(time.Duration(minute) * time.Minute), usageBuckets: usageBuckets{Input: input}}
	}
	child := usageFile{Source: "codex", Session: "child", Parent: "parent", Started: base.Add(5 * time.Minute),
		Records: []usageRecord{r(5, 20), r(5, 30), r(5, 40)}}
	if got := withoutForkReplay(child, accountingLedger{}); len(got) != 3 {
		t.Fatalf("missing parent lost same-second usage: %+v", got)
	}
	parent := usageFile{Source: "codex", Session: "parent", Records: []usageRecord{r(1, 10), r(2, 20), r(3, 30), r(6, 40)}}
	got := withoutForkReplay(child, accountingLedger{Files: map[string]usageFile{"p": parent}})
	if len(got) != 1 || got[0].Input != 40 {
		t.Fatalf("pre-fork suffix accounting = %+v, want only new 40-token record", got)
	}
}

func TestD507CodexLegacyChildResponseAfterFork(t *testing.T) {
	started := time.Date(2026, 12, 2, 12, 0, 0, 0, time.UTC)
	record := func(key string, offset time.Duration, output int64) usageRecord {
		return usageRecord{Key: key, At: started.Add(offset), usageBuckets: usageBuckets{Output: output}}
	}
	parent := usageFile{Source: "codex", Session: "parent", Records: []usageRecord{
		record("parent-first", -2*time.Minute, 10),
		record("parent-last", -time.Minute, 20),
	}}
	child := usageFile{Source: "codex", Session: "child", Parent: "parent", Started: started, Records: []usageRecord{
		record("child-own", 5*time.Minute, 20),
	}}
	ledger := accountingLedger{Files: map[string]usageFile{"parent": parent, "child": child}}
	rows, _, sessions := usageRows(ledger, Cleared{}, nil)
	if len(rows) != 1 || rows[0].ObservedRequests != 3 || rows[0].ObservedOutputTokens != 50 {
		t.Errorf("daily usage = %+v, want 3 responses and 50 output tokens", rows)
	}
	if len(sessions["parent"]) != 2 || len(sessions["child"]) != 1 || sessions["child"][0].Buckets.Output != 20 {
		t.Errorf("session usage = %+v, want both parent responses and the independent 20-token child response", sessions)
	}
}

func TestD507CodexPairsUsageByTypedResponseID(t *testing.T) {
	const at = "2026-12-02T12:00:00Z"
	file := func(session, owner, response string) usageFile {
		p := newAccountingParser("codex", session)
		p.line(0, 0, []byte(fmt.Sprintf(`{"timestamp":%q,"type":"session_meta","payload":{"id":%q}}`, at, session)))
		p.line(0, 0, []byte(fmt.Sprintf(`{"timestamp":%q,"type":"token_usage_record","payload":{"thread_id":%q,"response_id":%q,"usage":{"input_tokens":40,"output_tokens":10}}}`, at, owner, response)))
		p.line(0, 0, []byte(fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":40,"output_tokens":10}}}}`, at)))
		return usageFile{Source: "codex", Session: usageHash(session), Records: p.records}
	}
	ledger := accountingLedger{Files: map[string]usageFile{
		"a-copy":    file("resumed", "original", "resp_real"),
		"b-origin":  file("original", "original", "resp_real"),
		"c-sibling": file("sibling", "sibling", "resp_other"),
	}}
	rows, _, sessions := usageRows(ledger, Cleared{}, nil)
	if len(rows) != 1 || rows[0].ObservedRequests != 2 || *rows[0].TotalTokens != 100 {
		t.Fatalf("usage for two distinct response IDs = %+v", rows)
	}
	if len(sessions["a-copy"]) != 0 || len(sessions["b-origin"]) != 1 || len(sessions["c-sibling"]) != 1 {
		t.Fatalf("usage credited to wrong sessions: %+v", sessions)
	}
}

func TestD507CodexUltrafastSettingsSurviveCursor(t *testing.T) {
	p := newCodex()
	p.line(0, 0, []byte(`{"timestamp":"2026-12-02T12:00:00Z","type":"event_msg","payload":{"type":"thread_settings_applied","thread_id":"owner","thread_settings":{"service_tier":"ultrafast"}}}`))
	var cursor Cursor
	p.carry(&cursor, -1)
	p = newCodex()
	p.resume(cursor)
	p.line(0, 0, []byte(`{"timestamp":"2026-12-02T12:01:00Z","type":"event_msg","payload":{"type":"task_started"}}`))
	p.line(0, 0, []byte(`{"timestamp":"2026-12-02T12:01:00Z","type":"turn_context","payload":{"model":"gpt-6.2-sol"}}`))
	p.line(0, 0, []byte(`{"timestamp":"2026-12-02T12:01:02Z","type":"event_msg","payload":{"type":"task_complete"}}`))
	if len(p.done) != 1 || p.done[0].cfg.speed != "ultrafast" {
		t.Fatalf("resumed usage lost Ultrafast tier: %+v", p.done)
	}
}

func TestD507CodexCumulativeUsageSurvivesDamagedEnvelope(t *testing.T) {
	p := newAccountingParser("codex", "synthetic")
	p.line(0, 0, []byte(`{"timestamp":"unknown","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":40,"output_tokens":10}}}}`))
	p.line(0, 0, []byte(`{"timestamp":"2026-12-02T12:00:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":55,"output_tokens":13}}}}`))
	if len(p.records) != 1 || p.records[0].Input != 15 || p.records[0].Output != 3 {
		t.Fatalf("damaged first row leaked into the next delta: %+v", p.records)
	}
}

func TestD507CodexStandInCreditsRecorderAndKeepsDescendant(t *testing.T) {
	const at = "2026-12-02T12:00:00Z"
	file := func(session, parent, response string) usageFile {
		p := newAccountingParser("codex", session)
		p.line(0, 0, []byte(fmt.Sprintf(`{"timestamp":%q,"type":"session_meta","payload":{"id":%q,"forked_from_id":%q}}`, at, session, parent)))
		if response != "" {
			p.line(0, 0, []byte(fmt.Sprintf(`{"timestamp":%q,"type":"token_usage_record","payload":{"thread_id":%q,"response_id":%q,"usage":{"input_tokens":40,"output_tokens":10}}}`, at, session, response)))
		}
		p.line(0, 0, []byte(fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":40,"output_tokens":10}}}}`, at)))
		return usageFile{Source: "codex", Session: usageHash(session), Parent: p.parent, ThreadMarked: true, Records: p.records}
	}
	ledger := accountingLedger{Files: map[string]usageFile{
		"a-copy":       file("archive", "", ""),
		"b-origin":     file("owner", "", "resp_real"),
		"c-descendant": file("fork", "owner", ""),
	}}
	rows, _, sessions := usageRows(ledger, Cleared{}, nil)
	if len(rows) != 1 || rows[0].ObservedRequests != 2 || *rows[0].TotalTokens != 100 {
		t.Fatalf("standing copies and fresh child usage = %+v", rows)
	}
	if len(sessions["a-copy"]) != 0 || len(sessions["b-origin"]) != 1 || len(sessions["c-descendant"]) != 1 {
		t.Fatalf("usage credited to wrong sessions: %+v", sessions)
	}
}
