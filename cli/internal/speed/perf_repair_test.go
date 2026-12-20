// SPDX-License-Identifier: MIT
package speed

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestUsageRepairDryRun(t *testing.T) {
	checkUsageRepair(t, false)
}

func TestUsageRepairApply(t *testing.T) {
	checkUsageRepair(t, true)
}

func checkUsageRepair(t *testing.T, apply bool) {
	utc(t)
	cache, home := t.TempDir(), t.TempDir()
	t.Setenv("MODELPLAN_OPENCODE_DB", filepath.Join(home, "opencode.db"))
	t.Setenv("MODELPLAN_ZCODE_DB", filepath.Join(home, "zcode.sqlite"))
	seedPerf(t, cache, t0.Add(-time.Minute))
	open := sqliteDB(t, OpenCodeDB(home), `CREATE TABLE session_message (session_id TEXT, type TEXT, data TEXT);`)
	exec(t, open, `INSERT INTO session_message VALUES ('session-a','assistant',?)`, fmt.Sprintf(
		`{"id":"message-a","time":{"created":%d,"completed":%d},"model":{"id":"model-a"},"tokens":{"input":100,"output":12,"total":452}}`,
		ms(t0), ms(t0.Add(time.Second))))
	zcode := sqliteDB(t, ZCodeDB(home), zcodeUsageSchema)
	exec(t, zcode, `INSERT INTO model_usage VALUES ('a','session-b','model-b',?,?,?,?,?,?)`, ms(t0), ms(t0.Add(time.Second)), 50, 5000, 0, 0)
	exec(t, zcode, `INSERT INTO model_usage VALUES ('b','session-b','model-b',?,?,?,?,?,?)`, ms(t0), ms(t0.Add(time.Second)), 50, 50500, 50000, 0)
	now := t0.Add(10 * time.Second)
	for _, observe := range []func(string, string, Ingest, time.Time) error{ObserveOpenCode, ObserveZCode} {
		if err := observe(cache, home, Ingest{}, now); err != nil {
			t.Fatal(err)
		}
	}
	l := readPerfFile(t, cache)
	for i := range l.Rows {
		r := &l.Rows[i]
		if r.Source == "opencode" {
			r.Parser, r.ObservedOutputTokens, r.TotalTokens = parserOpenCodeV1, 352, nil
			continue
		}
		if r.InputTokens == nil || *r.InputTokens != 5500 {
			t.Fatalf("expected mixed-cache fixture to have 5500 uncached input: %+v", r)
		}
		splitZCodeKinds(&r.TokenKinds)
	}
	for i := range l.Hourly {
		h := &l.Hourly[i]
		if h.Source == "opencode" {
			h.ObservedOutputTokens, h.TotalTokens = 352, nil
		} else {
			splitZCodeKinds(&h.TokenKinds)
		}
	}
	for i := range l.Sessions {
		s := &l.Sessions[i]
		for j := range s.Days {
			d := &s.Days[j]
			if s.Source == "opencode" {
				d.ObservedOutputTokens, d.Kinds.TotalTokens = 352, nil
			} else {
				splitZCodeKinds(d.Kinds)
			}
		}
	}
	writePerfFile(t, cache, l)
	long, ok := LoadLong(cache)
	if !ok {
		t.Fatal("load long ledger")
	}
	long.Rows = rollup(l.Rows, "")
	data, err := json.Marshal(long)
	if err != nil {
		t.Fatal(err)
	}
	if err := write(LongPath(cache), data); err != nil {
		t.Fatal(err)
	}
	data, err = json.Marshal(ImportLedger{SchemaVersion: 1, Rows: []PerfRow{{
		Source: "zcode", Origin: "import", Parser: ParserZCode, Day: day(t0), ObservedRequests: 2,
	}}})
	if err != nil {
		t.Fatal(err)
	}
	if err := write(ImportPath(cache), data); err != nil {
		t.Fatal(err)
	}
	read := func(path string) []byte {
		t.Helper()
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	files := map[string][]byte{}
	for _, path := range []string{PerfPath(cache), LongPath(cache), ImportPath(cache), OpenCodeDB(home), ZCodeDB(home)} {
		files[path] = read(path)
	}
	check := func(want UsageRepairReport) {
		t.Helper()
		if got, err := DryRunUsageRepair(cache, home); err != nil || got != want {
			t.Fatalf("report %+v, error %v, want %+v", got, err, want)
		}
	}
	want := UsageRepairReport{ProvenRows: 2, WrongRows: 2, ProvenRequests: 3, UnverifiedImportedRows: 1}
	check(want)
	check(want)
	for path, before := range files {
		if !bytes.Equal(before, read(path)) {
			t.Errorf("dry run changed %s", filepath.Base(path))
		}
	}
	if apply {
		refused := errors.New("could not write report")
		if _, err := ApplyUsageRepair(cache, home, func(UsageRepairReport) error { return refused }); !errors.Is(err, refused) {
			t.Fatalf("apply with failed report: %v", err)
		}
		if _, err := ApplyUsageRepair(cache, home, func(report UsageRepairReport) error {
			if report != want || !bytes.Equal(files[PerfPath(cache)], read(PerfPath(cache))) ||
				!bytes.Equal(files[LongPath(cache)], read(LongPath(cache))) {
				t.Fatal("the report must arrive before either ledger changes")
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		l := readPerfFile(t, cache)
		checkTotals := func(source string, out int64, kinds TokenKinds) {
			t.Helper()
			if source == "opencode" && (out != 12 || kinds.TotalTokens == nil || *kinds.TotalTokens != 452) ||
				source == "zcode" && (out != 100 || kinds.InputTokens == nil || *kinds.InputTokens != 5500) {
				t.Fatalf("%s: output %d, kinds %+v", source, out, kinds)
			}
		}
		for _, r := range l.Rows {
			checkTotals(r.Source, r.ObservedOutputTokens, r.TokenKinds)
		}
		for _, h := range l.Hourly {
			checkTotals(h.Source, h.ObservedOutputTokens, h.TokenKinds)
		}
		for _, s := range l.Sessions {
			for _, d := range s.Days {
				checkTotals(s.Source, d.ObservedOutputTokens, *d.Kinds)
			}
		}
		if long, ok := LoadLong(cache); !ok || len(long.Rows) != 2 {
			t.Fatal("could not read both long rows")
		} else {
			for _, d := range long.Rows {
				checkTotals(d.Source, d.ObservedOutputTokens, d.TokenKinds)
			}
		}
		perf, daily := read(PerfPath(cache)), read(LongPath(cache))
		if !bytes.Equal(files[ImportPath(cache)], read(ImportPath(cache))) {
			t.Fatal("apply changed unverified imported history")
		}
		if report, err := ApplyUsageRepair(cache, home, func(UsageRepairReport) error { return nil }); err != nil || report.WrongRows != 0 ||
			!bytes.Equal(perf, read(PerfPath(cache))) || !bytes.Equal(daily, read(LongPath(cache))) {
			t.Fatalf("repeat rewrote the ledger: %+v, %v", report, err)
		}
		return
	}
	// Keep the watermark, dates, session, token sums and number of rows.
	// Changing a request's identity invalidates the proof anyway.
	exec(t, zcode, `UPDATE model_usage SET id = 'replacement' WHERE id = 'a'`)
	key := "zcode:" + fileKey(ZCodeDB(home))
	cursor := l.Stores[key]
	cursor.Sig = dbSig(ZCodeDB(home)) // emulate a later scan retaining its hashes and anchor
	l.Stores[key] = cursor
	writePerfFile(t, cache, l)
	check(UsageRepairReport{ProvenRows: 1, WrongRows: 1, ProvenRequests: 1, UnverifiedRows: 1, UnverifiedImportedRows: 1})
	t.Setenv("MODELPLAN_HISTORY", "off")
	check(UsageRepairReport{})
}
