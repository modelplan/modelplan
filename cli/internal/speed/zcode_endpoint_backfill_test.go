// SPDX-License-Identifier: MIT
package speed

import (
	"database/sql"
	"encoding/json"
	"testing"
	"time"
)

func TestMP05BackfillIndexedZCodeEndpoints(t *testing.T) {
	for _, tc := range []struct {
		name    string
		partial bool
		pruned  bool
	}{
		{name: "complete cohort"},
		{name: "partially priced cohort", partial: true},
		{name: "pruned cohort", pruned: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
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
				at := t0.Add(time.Duration(i) * time.Hour)
				exec(t, db, "INSERT INTO model_usage VALUES (?, '', 'glm-test', ?, ?, 17, 1000, 30, 5, ?)",
					i, ms(at), ms(at.Add(time.Second)), provider)
			}
			now := t0.Add(4 * time.Hour)
			// The old parser indexed the same SQLite rows with no regional data.
			if err := observePerf(cache, now, Ingest{}, func(l *PerfLedger) bool {
				return l.scanDB(path, "zcode", ParserZCode, zcodeAnchor, zcodePostClear, now, func(db *sql.DB, after int64, pending []int64) ([]dbRow, error) {
					rows, err := readZCode(zcodeTitles)(db, after, pending)
					for i := range rows {
						if !tc.partial || rows[i].priceProvider != "zhipuai" {
							rows[i].priceProvider = ""
						}
					}
					return rows, err
				})
			}); err != nil {
				t.Fatal(err)
			}
			before, ok := loadPerf(cache)
			initialSlots := 0
			if tc.partial {
				initialSlots = 1
			}
			if !ok || len(before.Rows) != 1 || before.Rows[0].ObservedRequests != 3 || len(before.Rows[0].Slots) != initialSlots {
				t.Fatal("fixture did not create an old three-request aggregate")
			}
			if tc.pruned {
				exec(t, db, "DELETE FROM model_usage WHERE id = '1'")
			}

			for _, elapsed := range []time.Duration{time.Minute, 2 * time.Minute} {
				if err := ObserveZCode(cache, home, Ingest{}, now.Add(elapsed)); err != nil {
					t.Fatal(err)
				}
				after, ok := loadPerf(cache)
				if !ok || len(after.Rows) != 1 || after.Rows[0].ObservedRequests != 3 || after.Rows[0].ObservedOutputTokens != 51 {
					t.Fatalf("backfill changed indexed usage: %+v", after.Rows)
				}
				wantSlots := 2
				if tc.pruned {
					wantSlots = 0
				}
				slots := after.Rows[0].Slots
				if len(slots) != wantSlots {
					t.Errorf("got %+v, want %d verified endpoint slots", slots, wantSlots)
				} else if wantSlots > 0 && (slots[0].Provider != "zai" || slots[1].Provider != "zhipuai" || slots[0].Input != 965 || slots[1].Output != 17) {
					t.Errorf("wrong regional buckets: %+v", slots)
				}
				before.Rows[0].Slots = nil
				after.Rows[0].Slots = nil
				for _, pair := range [][2]any{{before.Rows, after.Rows}, {before.Hourly, after.Hourly}, {before.Sessions, after.Sessions}} {
					left, _ := json.Marshal(pair[0])
					right, _ := json.Marshal(pair[1])
					if string(left) != string(right) {
						t.Error("price migration altered usage or session accounting")
					}
				}
			}
		})
	}
}
