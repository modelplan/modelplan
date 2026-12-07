// SPDX-License-Identifier: MIT
package speed

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

func zcodeTotal(k TokenKinds, out int64) int64 {
	n := func(p *int64) int64 {
		if p == nil {
			return 0
		}
		return *p
	}
	return n(k.InputTokens) + n(k.CacheReadTokens) + n(k.CacheWriteTokens) + out
}

// b10-owner-112: ZCode's input_tokens (1000) includes the 990 cache-read tokens; with 50 output the
// call is 1050 tokens (ccusage zcode parser.rs:44-57), not 2040.
func TestZCodeCachedInputIsNotCountedTwice(t *testing.T) {
	utc(t)
	cache, home := t.TempDir(), t.TempDir()
	seedPerf(t, cache, t0.Add(-time.Minute))
	db := sqliteDB(t, ZCodeDB(home), `CREATE TABLE model_usage (id TEXT,session_id TEXT,model_id TEXT,started_at INTEGER,completed_at INTEGER,output_tokens INTEGER,input_tokens INTEGER,cache_read_input_tokens INTEGER,cache_creation_input_tokens INTEGER);`)
	exec(t, db, `INSERT INTO model_usage VALUES ('a','s','glm-5.4',?,?,?,?,?,?)`, ms(t0), ms(t0.Add(time.Second)), 50, 1000, 990, 0)
	if err := ObserveZCode(cache, home, Ingest{}, t0.Add(10*time.Second)); err != nil {
		t.Fatal(err)
	}
	r := view(t, cache, t0.Add(10*time.Second)).Ledger.Rows[0]
	if *r.InputTokens != 10 || *r.CacheReadTokens != 990 || zcodeTotal(r.TokenKinds, r.ObservedOutputTokens) != 1050 {
		t.Fatalf("input %d read %d total %d, want 10, 990, 1050", *r.InputTokens, *r.CacheReadTokens, zcodeTotal(r.TokenKinds, r.ObservedOutputTokens))
	}
}

// A ledger written by a build that kept ZCode's raw input_tokens is read again from the database,
// so stored history stops showing the doubled total.
func TestZCodeHistoryRecordedBeforeTheSplitIsReadAgain(t *testing.T) {
	utc(t)
	cache, home := t.TempDir(), t.TempDir()
	seedPerf(t, cache, t0.Add(-time.Minute))
	db := sqliteDB(t, ZCodeDB(home), `CREATE TABLE model_usage (id TEXT,session_id TEXT,model_id TEXT,started_at INTEGER,completed_at INTEGER,output_tokens INTEGER,input_tokens INTEGER,cache_read_input_tokens INTEGER,cache_creation_input_tokens INTEGER);`)
	exec(t, db, `INSERT INTO model_usage VALUES ('a','s','glm-5.4',?,?,?,?,?,?)`, ms(t0), ms(t0.Add(time.Second)), 50, 1000, 990, 0)
	now := t0.Add(10 * time.Second)
	if err := ObserveZCode(cache, home, Ingest{}, now); err != nil {
		t.Fatal(err)
	}
	// Downgrade the stored ledger to what the old build wrote: raw input, the old parser.
	l, ok := LoadPerf(cache)
	if !ok || len(l.Rows) != 1 {
		t.Fatal(l)
	}
	raw := int64(1000)
	l.Rows[0].Parser, l.Rows[0].InputTokens = "zcode-db/1", &raw
	for i := range l.Hourly {
		l.Hourly[i].InputTokens = &raw
	}
	b, _ := json.Marshal(l)
	if err := os.WriteFile(PerfPath(cache), b, 0o600); err != nil {
		t.Fatal(err)
	}
	later := now.Add(time.Hour)
	if err := ObserveZCode(cache, home, Ingest{}, later); err != nil {
		t.Fatal(err)
	}
	l = view(t, cache, later).Ledger
	if len(l.Rows) != 1 {
		t.Fatalf("rows %+v", l.Rows)
	}
	r := l.Rows[0]
	if r.Parser != ParserZCode || *r.InputTokens != 10 || zcodeTotal(r.TokenKinds, r.ObservedOutputTokens) != 1050 || r.ObservedRequests != 1 {
		t.Fatalf("parser %s input %d total %d requests %d", r.Parser, *r.InputTokens, zcodeTotal(r.TokenKinds, r.ObservedOutputTokens), r.ObservedRequests)
	}
	for _, h := range l.Hourly {
		if h.Source == "zcode" && *h.InputTokens != 10 {
			t.Fatalf("hourly input %d", *h.InputTokens)
		}
	}
	// A third run does not read it again (no double count).
	if err := ObserveZCode(cache, home, Ingest{}, later.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if got := view(t, cache, later).Ledger.Rows[0].ObservedRequests; got != 1 {
		t.Fatalf("requests %d", got)
	}
}

// Cross-tool: input is uncached input, so total = input + cache read + cache write + output, with
// the cache never in input and in the total once. Each reader gets a call of 1000 input tokens
// as its tool reports them, 990 of which were served from the cache, and 50 output.
func TestReaderTotalsReconcile(t *testing.T) {
	n := func(v int64) *int64 { return &v }
	cases := []struct {
		name string
		k    TokenKinds
		want int64
	}{
		{"zcode (input includes cache)", zcodeKinds(n(1000), n(990), n(0)), 1050},
		{"codex (input includes cached)", (&cxUsage{Input: count(1000), Cached: count(990), Output: count(50)}).kinds(), 1050},
		{"claude/opencode/kimi (separate buckets)", TokenKinds{InputTokens: n(10), CacheReadTokens: n(990), CacheWriteTokens: n(0)}, 1050},
	}
	for _, c := range cases {
		if got := zcodeTotal(c.k, 50); got != c.want {
			t.Errorf("%s: total %d, want %d", c.name, got, c.want)
		}
	}
}

// History imported before the split is imported again, not kept with the doubled input.
func TestZCodeImportedHistoryFromBeforeTheSplitIsImportedAgain(t *testing.T) {
	f := newFixture(t)
	home := t.TempDir()
	db := sqliteDB(t, ZCodeDB(home), zcodeSchema)
	exec(t, db, `INSERT INTO model_usage (id, session_id, turn_id, model_id, started_at, completed_at, input_tokens, output_tokens, cache_read_input_tokens)
		VALUES ('a', 's', 't', 'glm-5.4', ?, ?, 1000, 50, 990)`, ms(t0.Add(-48*time.Hour)), ms(t0.Add(-48*time.Hour+time.Second)))
	seedPerf(t, f.cache, t0)
	adm := admitted(consent.ScopeZaiLocalHistory)
	imp := func() {
		t.Helper()
		if _, err := Import(context.Background(), f.cache, ImportOptions{Days: 30, ZCode: &ImportRoot{Dir: ZCodeDB(home)}, Now: f.now, Admission: adm}); err != nil {
			t.Fatal(err)
		}
	}
	imp()
	led, _ := LoadImported(f.cache)
	raw := int64(1000)
	for i := range led.Rows {
		led.Rows[i].Parser, led.Rows[i].InputTokens = parserZCodeV1, &raw
	}
	if err := writeImported(f.cache, led); err != nil {
		t.Fatal(err)
	}
	imp()
	led, _ = LoadImported(f.cache)
	if len(led.Rows) != 1 || led.Rows[0].Parser != ParserZCode || *led.Rows[0].InputTokens != 10 || zcodeTotal(led.Rows[0].TokenKinds, led.Rows[0].ObservedOutputTokens) != 1050 {
		t.Fatalf("%+v", led.Rows)
	}
}

// b10-owner-112 round 1: saved /1 usage is dropped only once the replacement was read. An unreadable
// or missing database keeps it, and a later healthy scan replaces it once.
func TestZCodeSavedHistorySurvivesAnUnreadableDatabase(t *testing.T) {
	utc(t)
	cache, home := t.TempDir(), t.TempDir()
	seedPerf(t, cache, t0.Add(-time.Minute))
	db := sqliteDB(t, ZCodeDB(home), `CREATE TABLE model_usage (id TEXT,session_id TEXT,model_id TEXT,started_at INTEGER,completed_at INTEGER,output_tokens INTEGER,input_tokens INTEGER,cache_read_input_tokens INTEGER,cache_creation_input_tokens INTEGER);`)
	exec(t, db, `INSERT INTO model_usage VALUES ('a','s','glm-5.4',?,?,?,?,?,?)`, ms(t0), ms(t0.Add(time.Second)), 50, 1000, 990, 0)
	now := t0.Add(10 * time.Second)
	if err := ObserveZCode(cache, home, Ingest{}, now); err != nil {
		t.Fatal(err)
	}
	db.Close()
	l, _ := LoadPerf(cache)
	raw := int64(1000)
	l.Rows[0].Parser, l.Rows[0].InputTokens = parserZCodeV1, &raw
	b, _ := json.Marshal(l)
	if err := os.WriteFile(PerfPath(cache), b, 0o600); err != nil {
		t.Fatal(err)
	}
	good, err := os.ReadFile(ZCodeDB(home))
	if err != nil {
		t.Fatal(err)
	}
	kept := func(label string) {
		t.Helper()
		rows := view(t, cache, now).Ledger.Rows
		if len(rows) != 1 || rows[0].Parser != parserZCodeV1 || rows[0].ObservedRequests != 1 {
			t.Fatalf("%s: saved usage lost: %+v", label, rows)
		}
	}
	if err := os.WriteFile(ZCodeDB(home), []byte("this is not a database, padded to look like one......................................................"), 0o600); err != nil {
		t.Fatal(err)
	}
	ObserveZCode(cache, home, Ingest{}, now.Add(time.Hour))
	kept("unreadable")
	os.Remove(ZCodeDB(home))
	ObserveZCode(cache, home, Ingest{}, now.Add(2*time.Hour))
	kept("missing")
	if err := os.WriteFile(ZCodeDB(home), good, 0o600); err != nil {
		t.Fatal(err)
	}
	ObserveZCode(cache, home, Ingest{}, now.Add(3*time.Hour))
	ObserveZCode(cache, home, Ingest{}, now.Add(4*time.Hour))
	rows := view(t, cache, now).Ledger.Rows
	if len(rows) != 1 || rows[0].Parser != ParserZCode || *rows[0].InputTokens != 10 || rows[0].ObservedRequests != 1 {
		t.Fatalf("after the retry: %+v", rows)
	}
}

func TestZCodeImportedHistorySurvivesAMissingDatabase(t *testing.T) {
	f := newFixture(t)
	home := t.TempDir()
	db := sqliteDB(t, ZCodeDB(home), zcodeSchema)
	exec(t, db, `INSERT INTO model_usage (id, session_id, turn_id, model_id, started_at, completed_at, input_tokens, output_tokens, cache_read_input_tokens)
		VALUES ('a', 's', 't', 'glm-5.4', ?, ?, 1000, 50, 990)`, ms(t0.Add(-48*time.Hour)), ms(t0.Add(-48*time.Hour+time.Second)))
	db.Close()
	seedPerf(t, f.cache, t0)
	adm := admitted(consent.ScopeZaiLocalHistory)
	imp := func() {
		t.Helper()
		if _, err := Import(context.Background(), f.cache, ImportOptions{Days: 30, ZCode: &ImportRoot{Dir: ZCodeDB(home)}, Now: f.now, Admission: adm}); err != nil {
			t.Fatal(err)
		}
	}
	imp()
	led, _ := LoadImported(f.cache)
	raw := int64(1000)
	for i := range led.Rows {
		led.Rows[i].Parser, led.Rows[i].InputTokens = parserZCodeV1, &raw
	}
	if err := writeImported(f.cache, led); err != nil {
		t.Fatal(err)
	}
	good, _ := os.ReadFile(ZCodeDB(home))
	os.Remove(ZCodeDB(home))
	imp()
	if led, _ = LoadImported(f.cache); len(led.Rows) != 1 || led.Rows[0].Parser != parserZCodeV1 {
		t.Fatalf("saved import lost: %+v", led.Rows)
	}
	os.WriteFile(ZCodeDB(home), good, 0o600)
	imp()
	if led, _ = LoadImported(f.cache); len(led.Rows) != 1 || led.Rows[0].Parser != ParserZCode || *led.Rows[0].InputTokens != 10 {
		t.Fatalf("after the retry: %+v", led.Rows)
	}
}

// macrevb-1561-1: the long daily ledger and the exported long view stop showing the doubled input.
func TestZCodeLongDailyRollupIsReplaced(t *testing.T) {
	utc(t)
	cache, home := t.TempDir(), t.TempDir()
	seedPerf(t, cache, t0.Add(-time.Minute))
	db := sqliteDB(t, ZCodeDB(home), `CREATE TABLE model_usage (id TEXT,session_id TEXT,model_id TEXT,started_at INTEGER,completed_at INTEGER,output_tokens INTEGER,input_tokens INTEGER,cache_read_input_tokens INTEGER,cache_creation_input_tokens INTEGER);`)
	exec(t, db, `INSERT INTO model_usage VALUES ('a','s','glm-5.4',?,?,?,?,?,?)`, ms(t0), ms(t0.Add(time.Second)), 50, 1000, 990, 0)
	now := t0.Add(10 * time.Second)
	if err := ObserveZCode(cache, home, Ingest{}, now); err != nil {
		t.Fatal(err)
	}
	raw := int64(1000)
	l, _ := LoadPerf(cache)
	l.Rows[0].Parser, l.Rows[0].InputTokens = parserZCodeV1, &raw
	b, _ := json.Marshal(l)
	os.WriteFile(PerfPath(cache), b, 0o600)
	long, ok := LoadLong(cache)
	if !ok || len(long.Rows) == 0 {
		t.Fatalf("no long ledger: %+v", long)
	}
	for i := range long.Rows {
		long.Rows[i].InputTokens = &raw
	}
	lb, _ := json.Marshal(long)
	os.WriteFile(LongPath(cache), lb, 0o600)
	check := func(label string, at time.Time) {
		t.Helper()
		long, _ := LoadLong(cache)
		v := view(t, cache, at)
		v.Long = long
		for name, rows := range map[string][]Daily{"long ledger": long.Rows, "exported daily": v.DailyLong()} {
			if len(rows) != 1 || *rows[0].InputTokens != 10 || zcodeTotal(rows[0].TokenKinds, rows[0].ObservedOutputTokens) != 1050 {
				t.Fatalf("%s: %s: %+v", label, name, rows)
			}
		}
	}
	ObserveZCode(cache, home, Ingest{}, now.Add(time.Hour))
	check("replay", now.Add(time.Hour))
	ObserveZCode(cache, home, Ingest{}, now.Add(2*time.Hour))
	check("repeat", now.Add(2*time.Hour))
}

// macrevb-1561-2: a completed import recorded as /1 is owed once on launch, not when the grant was
// withdrawn or the history removed, and not after its replacement.
func TestZCodeImportRecordedBeforeTheSplitIsOwedOnLaunch(t *testing.T) {
	f := newFixture(t)
	home := t.TempDir()
	db := sqliteDB(t, ZCodeDB(home), zcodeSchema)
	exec(t, db, `INSERT INTO model_usage (id, session_id, turn_id, model_id, started_at, completed_at, input_tokens, output_tokens, cache_read_input_tokens)
		VALUES ('a', 's', 't', 'glm-5.4', ?, ?, 1000, 50, 990)`, ms(t0.Add(-48*time.Hour)), ms(t0.Add(-48*time.Hour+time.Second)))
	seedPerf(t, f.cache, t0)
	adm := admitted(consent.ScopeZaiLocalHistory)
	if err := MarkAutoRequested(f.cache, f.now); err != nil {
		t.Fatal(err)
	}
	imp := func() {
		t.Helper()
		if _, err := Import(context.Background(), f.cache, ImportOptions{Days: 30, ZCode: &ImportRoot{Dir: ZCodeDB(home)}, Now: f.now, Admission: adm}); err != nil {
			t.Fatal(err)
		}
	}
	imp()
	if got := OwedSources(f.cache, *adm); len(got) != 0 {
		t.Fatalf("current import owed: %v", got)
	}
	led, _ := LoadImported(f.cache)
	raw := int64(1000)
	for i := range led.Rows {
		led.Rows[i].Parser, led.Rows[i].InputTokens = parserZCodeV1, &raw
	}
	writeImported(f.cache, led)
	if got := OwedSources(f.cache, *adm); len(got) != 1 || got[0] != "zcode" {
		t.Fatalf("pre-split import not owed: %v", got)
	}
	if got := OwedSources(f.cache, *admitted()); len(got) != 0 {
		t.Fatalf("owed without a grant: %v", got)
	}
	imp()
	if got := OwedSources(f.cache, *adm); len(got) != 0 {
		t.Fatalf("still owed after the replacement: %v", got)
	}
	led, _ = LoadImported(f.cache)
	if len(led.Rows) != 1 || led.Rows[0].Parser != ParserZCode || *led.Rows[0].InputTokens != 10 {
		t.Fatalf("%+v", led.Rows)
	}
	// Removed history stays removed.
	for i := range led.Rows {
		led.Rows[i].Parser = parserZCodeV1
	}
	writeImported(f.cache, led)
	if err := RemoveImportedUnder(f.cache, *adm); err != nil {
		t.Fatal(err)
	}
	if got := OwedSources(f.cache, *adm); len(got) != 0 {
		t.Fatalf("owed after removal: %v", got)
	}
}

// The replacement reaches the long ledger even when perf.json cannot be rewritten (its cursors alone
// are over the file limit, so prune gives up and the old file stays): the long ledger is not left
// with the doubled input.
func TestZCodeLongDailyIsReplacedWhenPerfCannotBeWritten(t *testing.T) {
	utc(t)
	cache, home := t.TempDir(), t.TempDir()
	seedPerf(t, cache, t0.Add(-time.Minute))
	db := sqliteDB(t, ZCodeDB(home), `CREATE TABLE model_usage (id TEXT,session_id TEXT,model_id TEXT,started_at INTEGER,completed_at INTEGER,output_tokens INTEGER,input_tokens INTEGER,cache_read_input_tokens INTEGER,cache_creation_input_tokens INTEGER);`)
	exec(t, db, `INSERT INTO model_usage VALUES ('a','s','glm-5.4',?,?,?,?,?,?)`, ms(t0), ms(t0.Add(time.Second)), 50, 1000, 990, 0)
	now := t0.Add(10 * time.Second)
	if err := ObserveZCode(cache, home, Ingest{}, now); err != nil {
		t.Fatal(err)
	}
	raw := int64(1000)
	l, _ := LoadPerf(cache)
	l.Rows[0].Parser, l.Rows[0].InputTokens = parserZCodeV1, &raw
	l.Files = map[string]Cursor{}
	for i := 0; i < 40000; i++ {
		l.Files[fmt.Sprintf("%064d", i)] = Cursor{Seen: "2999-01-01"}
	}
	b, _ := json.Marshal(l)
	if err := os.WriteFile(PerfPath(cache), b, 0o600); err != nil {
		t.Fatal(err)
	}
	long, _ := LoadLong(cache)
	for i := range long.Rows {
		long.Rows[i].InputTokens = &raw
	}
	lb, _ := json.Marshal(long)
	os.WriteFile(LongPath(cache), lb, 0o600)
	ObserveZCode(cache, home, Ingest{}, now.Add(time.Hour))
	long, _ = LoadLong(cache)
	if len(long.Rows) != 1 || *long.Rows[0].InputTokens != 10 {
		t.Fatalf("long ledger: %+v", long.Rows)
	}
}
