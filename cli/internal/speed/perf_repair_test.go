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

// repairShape describes one saved ledger and the database it is checked against.
type repairShape struct {
	source string
	// cacheA is the cache-read counter of the smaller ZCode request (input 5000). Above 5000 it
	// exceeds its input: v0.5.81 saved it raw, the current reader clamps it.
	cacheA int
	// save edits the saved views after the current reader wrote them; kinds is never nil.
	save func(out *int64, kinds *TokenKinds)
	// shape edits the whole ledger after save, before it is written.
	shape func(*PerfLedger)
	// change is run on the database after the ledger was saved.
	change string
	// long edits the saved long rows.
	long func(*TokenKinds)
}

type repairCase struct {
	t           *testing.T
	cache, home string
}

func count64(n int64) *int64 { return &n }

// zcodeV0581 is what v0.5.81 saved for the fixture's two requests, after the upgrade split it once:
// raw cache sums, the input clamped on the aggregate, and no total.
func zcodeV0581(input, cacheRead int64) func(*int64, *TokenKinds) {
	return func(_ *int64, k *TokenKinds) {
		*k = TokenKinds{InputTokens: count64(input), CacheReadTokens: count64(cacheRead), CacheWriteTokens: count64(0)}
		splitZCodeKinds(k)
	}
}

// openCodeV1 is what v0.5.81 saved: the unexplained part of the total as output, and no total.
func openCodeV1(out *int64, k *TokenKinds) { *out, k.TotalTokens = 352, nil }

func newRepairCase(t *testing.T, c repairShape) repairCase {
	t.Helper()
	utc(t)
	cache, home := t.TempDir(), t.TempDir()
	t.Setenv("MODELPLAN_OPENCODE_DB", filepath.Join(home, "opencode.db"))
	t.Setenv("MODELPLAN_ZCODE_DB", filepath.Join(home, "zcode.sqlite"))
	seedPerf(t, cache, t0.Add(-time.Minute))
	start, end := ms(t0), ms(t0.Add(time.Second))
	path, observe := OpenCodeDB(home), ObserveOpenCode
	if c.source == "zcode" {
		path, observe = ZCodeDB(home), ObserveZCode
	}
	schema := `CREATE TABLE session_message (session_id TEXT, type TEXT, data TEXT);`
	if c.source == "zcode" {
		schema = zcodeUsageSchema + `ALTER TABLE model_usage ADD COLUMN computed_total_tokens INTEGER;`
	}
	db := sqliteDB(t, path, schema)
	if c.source == "zcode" {
		exec(t, db, `INSERT INTO model_usage VALUES ('a','s','m',?,?,50,5000,?,0,5050)`, start, end, c.cacheA)
		exec(t, db, `INSERT INTO model_usage VALUES ('b','s','m',?,?,50,50500,50000,0,50550)`, start, end)
	} else {
		exec(t, db, `INSERT INTO session_message VALUES ('s','assistant',?)`, fmt.Sprintf(
			`{"id":"a","time":{"created":%d,"completed":%d},"model":{"id":"m"},"tokens":{"input":100,"output":12,"cache":{"read":30,"write":0},"total":482}}`, start, end))
	}
	if err := observe(cache, home, Ingest{}, t0.Add(10*time.Second)); err != nil {
		t.Fatal(err)
	}
	l := readPerfFile(t, cache)
	if len(l.Rows) != 1 || len(l.Hourly) != 1 || len(l.Sessions) != 1 || len(l.Sessions[0].Days) != 1 {
		t.Fatalf("fixture views: %+v", l)
	}
	d := &l.Sessions[0].Days[0]
	c.save(&l.Rows[0].ObservedOutputTokens, &l.Rows[0].TokenKinds)
	c.save(&l.Hourly[0].ObservedOutputTokens, &l.Hourly[0].TokenKinds)
	c.save(&d.ObservedOutputTokens, d.Kinds)
	if c.source == "opencode" {
		l.Rows[0].Parser = parserOpenCodeV1
	}
	l.Rows[0].Slots, d.Slots = nil, nil // v0.5.81 kept no pricing slots, so they prove nothing here
	long, ok := LoadLong(cache)
	if !ok {
		t.Fatal("load long ledger")
	}
	long.Rows = rollup(l.Rows, "")
	if c.long != nil {
		c.long(&long.Rows[0].TokenKinds)
	}
	if c.shape != nil {
		c.shape(&l)
	}
	if c.change != "" {
		exec(t, db, c.change)
		key := c.source + ":" + fileKey(path)
		cursor := l.Stores[key]
		cursor.Sig = dbSig(path) // a later scan retains its hashes and anchor
		l.Stores[key] = cursor
	}
	writePerfFile(t, cache, l)
	data, err := json.Marshal(long)
	if err != nil {
		t.Fatal(err)
	}
	if err := write(LongPath(cache), data); err != nil {
		t.Fatal(err)
	}
	return repairCase{t, cache, home}
}

func (c repairCase) bytes() string {
	c.t.Helper()
	var all []byte
	for _, path := range []string{PerfPath(c.cache), LongPath(c.cache)} {
		b, err := os.ReadFile(path)
		if err != nil {
			c.t.Fatal(err)
		}
		all = append(all, b...)
	}
	return string(all)
}

func (c repairCase) apply(want UsageRepairReport) {
	c.t.Helper()
	got, err := ApplyUsageRepair(c.cache, c.home, func(UsageRepairReport) error { return nil })
	if err != nil || got != want {
		c.t.Fatalf("report %+v, error %v, want %+v", got, err, want)
	}
}

// refused: the record is reported as unverified and neither ledger changes.
func (c repairCase) refused() {
	c.t.Helper()
	before := c.bytes()
	c.apply(UsageRepairReport{UnverifiedRows: 1})
	if c.bytes() != before {
		c.t.Fatal("a refused repair changed a ledger")
	}
}

// repaired: the wrong row is corrected, and a second repair finds it proven and writes nothing.
func (c repairCase) repaired(requests int) PerfLedger {
	c.t.Helper()
	c.apply(UsageRepairReport{ProvenRows: 1, WrongRows: 1, ProvenRequests: requests})
	after := c.bytes()
	c.apply(UsageRepairReport{ProvenRows: 1, ProvenRequests: requests})
	if c.bytes() != after {
		c.t.Fatal("a repeated repair rewrote a ledger")
	}
	return readPerfFile(c.t, c.cache)
}

// #2518: the request changed in the database after it was saved. Its count, output and input still
// agree, another bucket does not, so the two are different versions of the request.
func TestUsageRepairRefusesAChangedRequestVersion(t *testing.T) {
	doubleSplit := func(_ *int64, k *TokenKinds) { splitZCodeKinds(k) }
	for name, c := range map[string]repairShape{
		"zcode cache read": {source: "zcode", save: doubleSplit,
			change: `UPDATE model_usage SET input_tokens = 50600, cache_read_input_tokens = 50100 WHERE id = 'b'`},
		"zcode cache write": {source: "zcode", save: doubleSplit,
			change: `UPDATE model_usage SET input_tokens = 50507, cache_creation_input_tokens = 7 WHERE id = 'b'`},
		"zcode cache write became unknown": {source: "zcode", save: doubleSplit,
			change: `UPDATE model_usage SET cache_creation_input_tokens = NULL WHERE id = 'b'`},
		"opencode cache read": {source: "opencode", save: openCodeV1,
			change: `UPDATE session_message SET data = json_set(data, '$.tokens.cache.read', 40, '$.tokens.total', 492)`},
		"opencode input": {source: "opencode", save: openCodeV1,
			change: `UPDATE session_message SET data = json_set(data, '$.tokens.input', 110, '$.tokens.total', 492)`},
		"opencode cache write became unknown": {source: "opencode", save: openCodeV1,
			change: `UPDATE session_message SET data = json_remove(data, '$.tokens.cache.write')`},
	} {
		t.Run(name, func(t *testing.T) { newRepairCase(t, c).refused() })
	}
}

// A known ZCode total that differs from the database is another version of the request.
func TestUsageRepairZCodeTotal(t *testing.T) {
	for name, total := range map[string]*int64{"missing": nil, "same": count64(55600), "different": count64(55601), "zero": count64(0)} {
		t.Run(name, func(t *testing.T) {
			c := newRepairCase(t, repairShape{source: "zcode", save: func(_ *int64, k *TokenKinds) {
				splitZCodeKinds(k)
				k.TotalTokens = total
			}})
			if name == "different" || name == "zero" {
				c.refused()
				return
			}
			l := c.repaired(2)
			if got := l.Rows[0].TokenKinds; *got.InputTokens != 5500 || !sameCount(got.TotalTokens, total) {
				t.Fatalf("kinds %+v", got)
			}
		})
	}
}

// v0.5.81 saved a request's cache raw even when it exceeded the request's input. That sum still
// identifies the same requests; any other one does not.
func TestUsageRepairZCodeCacheSavedByOldReader(t *testing.T) {
	c := newRepairCase(t, repairShape{source: "zcode", cacheA: 6000, save: zcodeV0581(55500, 56000)})
	l := c.repaired(2)
	long, _ := LoadLong(c.cache)
	for name, k := range map[string]TokenKinds{"row": l.Rows[0].TokenKinds, "hour": l.Hourly[0].TokenKinds,
		"session day": *l.Sessions[0].Days[0].Kinds, "long row": long.Rows[0].TokenKinds} {
		if *k.InputTokens != 500 || *k.CacheReadTokens != 56000 || *k.CacheWriteTokens != 0 || k.TotalTokens != nil {
			t.Errorf("%s: %+v", name, k)
		}
	}
	t.Run("another sum", func(t *testing.T) {
		newRepairCase(t, repairShape{source: "zcode", cacheA: 6000, save: zcodeV0581(55500, 56001)}).refused()
	})
}

// The upgrade subtracted the raw cache sum from the raw input sum, once per saved view. With 5200
// cache on the 5000-token request it left 55500-55200 = 300, where the request-by-request input is 500.
func TestUsageRepairZCodeInputLeftByTheMigration(t *testing.T) {
	t.Run("same requests", func(t *testing.T) {
		c := newRepairCase(t, repairShape{source: "zcode", cacheA: 5200, save: zcodeV0581(55500, 55200)})
		if got := readPerfFile(t, c.cache).Rows[0].InputTokens; *got != 300 {
			t.Fatalf("migrated input %d, want 300", *got)
		}
		l := c.repaired(2)
		long, _ := LoadLong(c.cache)
		for name, k := range map[string]TokenKinds{"row": l.Rows[0].TokenKinds, "hour": l.Hourly[0].TokenKinds,
			"session day": *l.Sessions[0].Days[0].Kinds, "long row": long.Rows[0].TokenKinds} {
			if *k.InputTokens != 500 || *k.CacheReadTokens != 55200 {
				t.Errorf("%s: %+v", name, k)
			}
		}
	})
	// The second request had 50000 input when it was saved, so the migration left zero. The database
	// now says 50500; its cache and output are unchanged and no total was saved.
	t.Run("input changed since", func(t *testing.T) {
		c := newRepairCase(t, repairShape{source: "zcode", cacheA: 5200, save: zcodeV0581(55000, 55200)})
		if got := readPerfFile(t, c.cache).Rows[0].InputTokens; *got != 0 {
			t.Fatalf("migrated input %d, want 0", *got)
		}
		c.refused()
	})
	t.Run("view input changed since", func(t *testing.T) {
		newRepairCase(t, repairShape{source: "zcode", cacheA: 5200, save: zcodeV0581(55500, 55200),
			shape: func(l *PerfLedger) { l.Hourly[0].InputTokens = count64(0) }}).refused()
	})
}

// A ZCode row v0.5.81 saved correctly stays proven, although it has no total.
func TestUsageRepairZCodeCorrectRowStaysProven(t *testing.T) {
	c := newRepairCase(t, repairShape{source: "zcode", save: zcodeV0581(55500, 50000)})
	before := c.bytes()
	c.apply(UsageRepairReport{ProvenRows: 1, ProvenRequests: 2})
	if c.bytes() != before {
		t.Fatal("a proven row was rewritten")
	}
}

func TestUsageRepairOpenCodeHour(t *testing.T) {
	compact := func(l *PerfLedger) { l.Hourly = compactHourly(l.Hourly, "9999", t0.Add(100*time.Hour)) }
	t.Run("not compacted", func(t *testing.T) {
		l := newRepairCase(t, repairShape{source: "opencode", save: openCodeV1}).repaired(1)
		if h := l.Hourly[0]; h.ObservedOutputTokens != 12 || *h.TotalTokens != 482 || *h.CacheReadTokens != 30 {
			t.Fatalf("hour %+v", h)
		}
	})
	t.Run("compacted", func(t *testing.T) {
		l := newRepairCase(t, repairShape{source: "opencode", save: openCodeV1, shape: compact}).repaired(1)
		if h := l.Hourly[0]; h.Model != "" || h.ObservedOutputTokens != 12 || h.TokenKinds != (TokenKinds{}) {
			t.Fatalf("hour %+v", h)
		}
	})
	for name, change := range map[string]func(*Hourly){
		"compacted, other output": func(h *Hourly) { h.ObservedOutputTokens++ },
		"compacted, other count":  func(h *Hourly) { h.ObservedRequests++ },
	} {
		t.Run(name, func(t *testing.T) {
			newRepairCase(t, repairShape{source: "opencode", save: openCodeV1, shape: func(l *PerfLedger) {
				compact(l)
				change(&l.Hourly[0])
			}}).refused()
		})
	}
}

// Session days begun before buckets were kept have none, or only unknown ones.
func TestUsageRepairSessionDayWithoutBuckets(t *testing.T) {
	for _, source := range []string{"opencode", "zcode"} {
		save, requests, output := openCodeV1, 1, int64(12)
		if source == "zcode" {
			save, requests, output = func(_ *int64, k *TokenKinds) { splitZCodeKinds(k) }, 2, 100
		}
		for name, kinds := range map[string]*TokenKinds{"absent": nil, "all unknown": {}} {
			t.Run(source+" "+name, func(t *testing.T) {
				l := newRepairCase(t, repairShape{source: source, save: save,
					shape: func(l *PerfLedger) { l.Sessions[0].Days[0].Kinds = kinds }}).repaired(requests)
				d := l.Sessions[0].Days[0]
				if d.ObservedOutputTokens != output || d.Kinds != nil && *d.Kinds != (TokenKinds{}) {
					t.Fatalf("day %+v", d)
				}
			})
		}
		t.Run(source+" other output", func(t *testing.T) {
			newRepairCase(t, repairShape{source: source, save: save, shape: func(l *PerfLedger) {
				l.Sessions[0].Days[0].Kinds = nil
				l.Sessions[0].Days[0].ObservedOutputTokens++
			}}).refused()
		})
	}
}

// The row agrees, one saved view of it does not: nothing is repaired.
func TestUsageRepairRefusesAViewOfAnotherVersion(t *testing.T) {
	for _, source := range []string{"opencode", "zcode"} {
		save := openCodeV1
		if source == "zcode" {
			save = func(_ *int64, k *TokenKinds) { splitZCodeKinds(k) }
		}
		other := func(k *TokenKinds) { k.CacheReadTokens = count64(*k.CacheReadTokens + 1) }
		unknown := func(k *TokenKinds) { k.CacheWriteTokens = nil } // saved unknown, database zero
		for name, c := range map[string]repairShape{
			"hour":                 {shape: func(l *PerfLedger) { other(&l.Hourly[0].TokenKinds) }},
			"session day":          {shape: func(l *PerfLedger) { other(l.Sessions[0].Days[0].Kinds) }},
			"long row":             {long: other},
			"hour, unknown":        {shape: func(l *PerfLedger) { unknown(&l.Hourly[0].TokenKinds) }},
			"session day, unknown": {shape: func(l *PerfLedger) { unknown(l.Sessions[0].Days[0].Kinds) }},
		} {
			c.source, c.save = source, save
			t.Run(source+" "+name, func(t *testing.T) { newRepairCase(t, c).refused() })
		}
	}
}

// Compaction merges an hour's models and leaves ZCode nothing to correct there: an hour that also
// holds another model does not block the repair, one with another output for the same requests does.
func TestUsageRepairZCodeCompactedHour(t *testing.T) {
	for name, c := range map[string]struct {
		requests int
		output   int64
		refused  bool
	}{"same requests": {2, 100, false}, "other model too": {3, 140, false}, "other output": {2, 101, true}, "fewer requests": {1, 50, true}} {
		t.Run(name, func(t *testing.T) {
			r := newRepairCase(t, repairShape{source: "zcode", save: func(_ *int64, k *TokenKinds) { splitZCodeKinds(k) },
				shape: func(l *PerfLedger) {
					l.Hourly = compactHourly(l.Hourly, "9999", t0.Add(100*time.Hour))
					l.Hourly[0].ObservedRequests, l.Hourly[0].ObservedOutputTokens = c.requests, c.output
				}})
			if c.refused {
				r.refused()
				return
			}
			r.repaired(2)
		})
	}
}
