// SPDX-License-Identifier: MIT
package speed

import (
	"path/filepath"
	"testing"
	"time"
)

// ZCode speed, two tiers (Tokei docs/output-speed.md, usage.30s.py:14034-14097): with the request
// duration and the time to the first token the generation time is duration - ttft; without, the
// request's start to end is recorded as end to end, wait included, and is not a generation sample.

const zcodeTimedSchema = `CREATE TABLE model_usage (id TEXT PRIMARY KEY, session_id TEXT, model_id TEXT, status TEXT, started_at INTEGER,
	first_token_at INTEGER, completed_at INTEGER, duration_ms INTEGER, time_to_first_token_ms INTEGER, input_tokens INTEGER, output_tokens INTEGER);`

func TestZCode_D540_ReadsTimingColumns(t *testing.T) {
	db := sqliteDB(t, filepath.Join(t.TempDir(), "db.sqlite"), zcodeTimedSchema)
	exec(t, db, `INSERT INTO model_usage VALUES ('a', 's', 'glm-5', 'completed', 1000, 3000, 13000, 12000, 2000, 10, 600)`)
	rows, err := readZCode(zcodeTitles)(db, 0, nil)
	if err != nil || len(rows) != 1 {
		t.Fatalf("%v %+v", err, rows)
	}
	if r := rows[0]; !r.timed || r.durMs != 12000 || r.ttftMs != 2000 || r.firstAt != 3000 {
		t.Fatalf("timing not read: %+v", r)
	}
}

func zcodeLedgerRow(t *testing.T, r dbRow) PerfRow {
	t.Helper()
	l := &PerfLedger{}
	l.addDBRow("zcode", ParserZCode, r)
	if len(l.Rows) != 1 {
		t.Fatalf("rows %+v", l.Rows)
	}
	return l.Rows[0]
}

func TestZCode_D540_GenerationSpeedIsDurationMinusFirstToken(t *testing.T) {
	now := time.Now().UnixMilli()
	row := zcodeLedgerRow(t, dbRow{key: "zcode:a", session: "s", model: "glm-5", start: now, end: now + 12000, out: 600, timed: true, durMs: 12000, ttftMs: 2000})
	if row.EligibleRequests != 1 || row.GenMs != 10000 || row.EligibleOutputTokens != 600 {
		t.Fatalf("generation sample: %+v", row)
	}
	if row.EndToEndRequests != 0 {
		t.Fatalf("a first-token row is not also end to end: %+v", row)
	}
}

func TestZCodeFirstTokenAtGivesTheWaitWhenTheDurationColumnsAreEmpty(t *testing.T) {
	now := time.Now().UnixMilli()
	row := zcodeLedgerRow(t, dbRow{key: "zcode:a", session: "s", model: "glm-5", start: now, end: now + 12000, out: 600, timed: true, firstAt: now + 2000})
	if row.EligibleRequests != 1 || row.GenMs != 10000 {
		t.Fatalf("generation sample from first_token_at: %+v", row)
	}
}

func TestZCodeWithoutFirstTokenIsEndToEndAndNotAGenerationSample(t *testing.T) {
	now := time.Now().UnixMilli()
	row := zcodeLedgerRow(t, dbRow{key: "zcode:a", session: "s", model: "glm-5", start: now, end: now + 12000, out: 600, timed: true})
	if row.EligibleRequests != 0 || row.GenMs != 0 {
		t.Fatalf("end to end must not be a generation sample: %+v", row)
	}
	if row.EndToEndRequests != 1 || row.EndToEndMs != 12000 || row.EndToEndOutputTokens != 600 {
		t.Fatalf("end to end not recorded: %+v", row)
	}
}

func TestZCodeFirstTokenAfterEndFallsBackToEndToEnd(t *testing.T) {
	now := time.Now().UnixMilli()
	row := zcodeLedgerRow(t, dbRow{key: "zcode:a", session: "s", model: "glm-5", start: now, end: now + 1000, out: 600, timed: true, durMs: 1000, ttftMs: 5000})
	if row.EligibleRequests != 0 || row.EndToEndRequests != 1 {
		t.Fatalf("an impossible first token gives no generation sample: %+v", row)
	}
}

func TestOtherDatabasesStayWithoutSpeedSamples(t *testing.T) {
	now := time.Now().UnixMilli()
	row := zcodeLedgerRow(t, dbRow{key: "opencode:a", session: "s", model: "glm-5", start: now, end: now + 12000, out: 600})
	if row.EligibleRequests != 0 || row.EndToEndRequests != 0 {
		t.Fatalf("an untimed database: %+v", row)
	}
}

func TestZCodeTimingReadsOlderDatabasesWithoutTheColumns(t *testing.T) {
	db := sqliteDB(t, filepath.Join(t.TempDir(), "db.sqlite"), `CREATE TABLE model_usage (id TEXT PRIMARY KEY, session_id TEXT, model_id TEXT, status TEXT, started_at INTEGER,
		completed_at INTEGER, output_tokens INTEGER);`)
	exec(t, db, `INSERT INTO model_usage VALUES ('a', 's', 'glm-5', 'completed', 1000, 2000, 50)`)
	rows, err := readZCode(zcodeTitles)(db, 0, nil)
	if err != nil || len(rows) != 1 || rows[0].ttftMs != 0 || rows[0].firstAt != 0 {
		t.Fatalf("%v %+v", err, rows)
	}
}
