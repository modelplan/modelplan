// SPDX-License-Identifier: MIT
package localusage

import (
	"context"
	"fmt"
	"path/filepath"
	"testing"
	"time"
)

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
