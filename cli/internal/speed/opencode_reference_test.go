// SPDX-License-Identifier: MIT
package speed

import (
	"fmt"
	"path/filepath"
	"testing"
)

func TestD507OpenCodeRemainderStaysOutOfGeneratedTokens(t *testing.T) {
	db := sqliteDB(t, filepath.Join(t.TempDir(), "opencode.db"), `CREATE TABLE session_message (session_id TEXT, type TEXT, data TEXT);`)
	for i, tokens := range []string{`{"total":123}`, `{"input":100,"output":20,"reasoning":5,"total":155,"cache":{"read":0,"write":0}}`} {
		doc := fmt.Sprintf(`{"id":"msg%d","modelID":"gpt-test","time":{"created":%d,"completed":%d},"tokens":%s}`, i, t0.UnixMilli(), t0.UnixMilli()+1000, tokens)
		if _, err := db.Exec(`INSERT INTO session_message VALUES ('fixture', 'assistant', ?)`, doc); err != nil {
			t.Fatal(err)
		}
	}
	rows, err := readOpenCode(db, 0, nil)
	if err != nil || len(rows) != 2 {
		t.Fatalf("read OpenCode fixture: %+v, %v", rows, err)
	}
	for i, want := range []struct{ out, total int64 }{{0, 123}, {25, 155}} {
		got := rows[i]
		if got.out != want.out || got.TotalTokens == nil || *got.TotalTokens != want.total {
			t.Fatalf("row %d = %+v, want output %d and total %d", i, got, want.out, want.total)
		}
	}
}

func TestD507OpenCodeUnclassifiedTokensRemainUnpriced(t *testing.T) {
	n := func(value int64) *int64 { return &value }
	row := PerfRow{Day: day(t0), Source: "opencode", Model: "gpt-test", ObservedOutputTokens: 25,
		TokenKinds: TokenKinds{InputTokens: n(100), CacheReadTokens: n(0), CacheWriteTokens: n(0), TotalTokens: n(155)}}
	view := PerfView{Ledger: PerfLedger{Rows: []PerfRow{row}}, OK: true, Recording: true, Now: t0}
	got := view.Costs(&fakePricer{models: map[string]bool{"gpt-test": true}})
	if len(got) != 1 || got[0].PricedTokens != 125 || got[0].UnpricedTokens != 30 || got[0].USD != 350 {
		t.Fatalf("unclassified tokens altered the estimate: %+v", got)
	}
}
