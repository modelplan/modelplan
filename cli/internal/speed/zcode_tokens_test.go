// SPDX-License-Identifier: MIT
package speed

import (
	"path/filepath"
	"testing"
)

// ZCode's input_tokens includes the cache counters (ccusage zcode parser.rs:45-59, Pulse
// ZCodeReader.swift:17-21): the cache is split out so it is not counted twice.
func TestZCodeKindsSplitCacheOutOfInput(t *testing.T) {
	n := func(v int64) *int64 { return &v }
	cases := []struct {
		name                 string
		in, read, write      *int64
		wantIn, wantR, wantW *int64
	}{
		{"split", n(10000), n(7000), n(1000), n(2000), n(7000), n(1000)},
		{"read only", n(500), n(300), nil, n(200), n(300), nil},
		{"cache beyond input", n(100), n(400), n(50), n(0), n(100), n(0)},
		{"no input column", nil, n(5), nil, nil, n(5), nil},
	}
	eq := func(a, b *int64) bool { return (a == nil) == (b == nil) && (a == nil || *a == *b) }
	for _, c := range cases {
		k := zcodeKinds(c.in, c.read, c.write)
		if !eq(k.InputTokens, c.wantIn) || !eq(k.CacheReadTokens, c.wantR) || !eq(k.CacheWriteTokens, c.wantW) {
			t.Errorf("%s: %+v", c.name, k)
		}
	}
}

// Only completed requests count; a failed or running one reads as unfinished (end 0).
func TestReadZCodeCountsCompletedOnly(t *testing.T) {
	db := sqliteDB(t, filepath.Join(t.TempDir(), "db.sqlite"), `
		CREATE TABLE model_usage (id TEXT PRIMARY KEY, session_id TEXT, model_id TEXT, status TEXT, started_at INTEGER,
			completed_at INTEGER, input_tokens INTEGER, output_tokens INTEGER, cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER);`)
	for _, r := range []struct{ id, status string }{{"ok", "completed"}, {"bad", "failed"}, {"run", "running"}} {
		exec(t, db, `INSERT INTO model_usage VALUES (?, 's', 'glm-5.3', ?, 1000, 2000, 9000, 40, 7000, 500)`, r.id, r.status)
	}
	rows, err := readZCode(zcodeTitles)(db, 0, nil)
	if err != nil || len(rows) != 3 {
		t.Fatalf("%v %+v", err, rows)
	}
	for _, r := range rows {
		done := r.key == "zcode:ok"
		if done != (r.end > 0) {
			t.Errorf("%s end %d", r.key, r.end)
		}
		if *r.InputTokens != 1500 || *r.CacheReadTokens != 7000 || *r.CacheWriteTokens != 500 {
			t.Errorf("%s kinds %d/%d/%d", r.key, *r.InputTokens, *r.CacheReadTokens, *r.CacheWriteTokens)
		}
	}
}

func TestD507ZCodeComputedTotalDoesNotBecomeOutput(t *testing.T) {
	db := sqliteDB(t, filepath.Join(t.TempDir(), "db.sqlite"), `
		CREATE TABLE model_usage (id TEXT PRIMARY KEY, session_id TEXT, model_id TEXT, status TEXT, started_at INTEGER,
			completed_at INTEGER, input_tokens INTEGER, output_tokens INTEGER, cache_read_input_tokens INTEGER,
			cache_creation_input_tokens INTEGER, computed_total_tokens INTEGER);`)
	exec(t, db, `INSERT INTO model_usage VALUES ('recorded-output', 's', 'glm-5', 'completed', 1000, 2000, 100, 20, 30, 10, 150),
		('total-only', 's', 'glm-5', 'completed', 1000, 2000, 0, 0, 0, 0, 123),
		('short-total', 's', 'glm-5', 'completed', 1000, 2000, 100, 10, 30, 10, 80)`)
	rows, err := readZCode(zcodeTitles)(db, 0, nil)
	if err != nil || len(rows) != 3 {
		t.Fatalf("read ZCode usage: %v, %+v", err, rows)
	}
	for i, want := range []struct{ out, total int64 }{{20, 150}, {0, 123}, {10, 110}} {
		r := rows[i]
		if r.out != want.out || r.TotalTokens == nil || *r.TotalTokens != want.total {
			t.Fatalf("row %d: %+v, want output %d and total %d", i, r, want.out, want.total)
		}
	}
}
