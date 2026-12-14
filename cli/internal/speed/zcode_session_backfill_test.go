// SPDX-License-Identifier: MIT
package speed

import (
	"database/sql"
	"testing"
	"time"
)

// b15-audit1212-f04. Invariant: the verified-endpoint backfill that recovers a day row's regional
// prices also recovers the session days (and so the project rows) built from the same requests;
// the usage counts of both stay as they were.
func TestF04BackfillRecoversSessionAndProjectEndpoints(t *testing.T) {
	for _, prior := range []bool{false, true} {
		t.Run(map[bool]string{false: "first backfill", true: "after a day-only backfill"}[prior], func(t *testing.T) { f04(t, prior) })
	}
}

func f04(t *testing.T, priorRelease bool) {
	utc(t)
	t.Setenv("HOME", t.TempDir())
	t.Setenv("USERPROFILE", t.TempDir())
	t.Setenv("MODELPLAN_HISTORY", "")
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_ZCODE_DB", "")
	cache, home := t.TempDir(), t.TempDir()
	seedPerf(t, cache, t0.Add(-48*time.Hour))
	path := ZCodeDB(home)
	db := sqliteDB(t, path, `
		CREATE TABLE model_usage (
			id TEXT PRIMARY KEY, session_id TEXT, model_id TEXT, started_at INTEGER, completed_at INTEGER,
			output_tokens INTEGER, input_tokens INTEGER, cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER,
			provider_id TEXT
		);`)
	for i, provider := range []string{"account:zai-individual-coding-plan", "account:bigmodel-individual-coding-plan", "custom-host"} {
		at := t0.Add(time.Duration(i) * time.Minute)
		exec(t, db, "INSERT INTO model_usage VALUES (?, 'session-one', 'glm-test', ?, ?, 17, 1000, 30, 5, ?)",
			i, ms(at), ms(at.Add(time.Second)), provider)
	}
	now := t0.Add(4 * time.Hour)
	// The old parser indexed the same rows with no regional data.
	if err := observePerf(cache, now, Ingest{}, func(l *PerfLedger) bool {
		return l.scanDB(path, "zcode", ParserZCode, zcodeAnchor, zcodePostClear, now, func(db *sql.DB, after int64, pending []int64) ([]dbRow, error) {
			rows, err := readZCode(zcodeTitles)(db, after, pending)
			for i := range rows {
				rows[i].priceProvider = ""
			}
			return rows, err
		})
	}); err != nil {
		t.Fatal(err)
	}
	before, ok := loadPerf(cache)
	if !ok || len(before.Sessions) != 1 || len(before.Sessions[0].Days) != 1 || before.Sessions[0].Days[0].ObservedRequests != 3 || len(before.Sessions[0].Days[0].EndpointBuckets) != 0 {
		t.Fatalf("fixture did not create an old session without endpoints: %+v", before.Sessions)
	}
	if priorRelease {
		// A release that ran only the day-row backfill saved its cursor as complete.
		if err := observePerf(cache, now, Ingest{}, func(l *PerfLedger) bool {
			for k, c := range l.Stores {
				c.ZCodeEndpoints = true
				l.Stores[k] = c
			}
			return true
		}); err != nil {
			t.Fatal(err)
		}
	}
	for _, at := range []time.Duration{time.Minute, 2 * time.Minute} {
		if err := ObserveZCode(cache, home, Ingest{}, now.Add(at)); err != nil {
			t.Fatal(err)
		}
	}
	after, ok := loadPerf(cache)
	if !ok || len(after.Rows) != 1 || len(after.Rows[0].Slots) != 2 {
		t.Fatalf("day row was not backfilled: %+v", after.Rows)
	}
	day := after.Sessions[0].Days[0]
	if len(day.EndpointBuckets) != 2 || day.EndpointBuckets[0].Provider != "zai" || day.EndpointBuckets[1].Provider != "zhipuai" || day.EndpointBuckets[0].Input != 965 || day.EndpointBuckets[1].Output != 17 {
		t.Fatalf("session day kept no verified endpoints: %+v", day.EndpointBuckets)
	}
	if day.ObservedRequests != 3 || day.ObservedOutputTokens != 51 {
		t.Fatalf("backfill changed session usage: %+v", day)
	}
}
