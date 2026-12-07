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

const zcodeUsageSchema = `CREATE TABLE model_usage (id TEXT,session_id TEXT,model_id TEXT,started_at INTEGER,completed_at INTEGER,output_tokens INTEGER,input_tokens INTEGER,cache_read_input_tokens INTEGER,cache_creation_input_tokens INTEGER);`

// b10-owner-112: ZCode input_tokens (1000) includes the 990 cache-read tokens; with 50 output the
// call is 1050 tokens (ccusage zcode parser.rs:44-57), not 2040.
func TestZCodeCachedInputIsNotCountedTwice(t *testing.T) {
	utc(t)
	cache, home := t.TempDir(), t.TempDir()
	seedPerf(t, cache, t0.Add(-time.Minute))
	db := sqliteDB(t, ZCodeDB(home), zcodeUsageSchema)
	exec(t, db, `INSERT INTO model_usage VALUES ('a','s','glm-5.4',?,?,?,?,?,?)`, ms(t0), ms(t0.Add(time.Second)), 50, 1000, 990, 0)
	if err := ObserveZCode(cache, home, Ingest{}, t0.Add(10*time.Second)); err != nil {
		t.Fatal(err)
	}
	r := view(t, cache, t0.Add(10*time.Second)).Ledger.Rows[0]
	if *r.InputTokens != 10 || *r.CacheReadTokens != 990 || zcodeTotal(r.TokenKinds, r.ObservedOutputTokens) != 1050 {
		t.Fatalf("input %d read %d total %d, want 10, 990, 1050", *r.InputTokens, *r.CacheReadTokens, zcodeTotal(r.TokenKinds, r.ObservedOutputTokens))
	}
}

// downgradeZCode rewrites the saved ledgers as a build before the split wrote them: the parser /1,
// the input still including the cache, and no stamp on the long ledger.
func downgradeZCode(t *testing.T, cache string) {
	t.Helper()
	var l PerfLedger
	b, err := os.ReadFile(PerfPath(cache))
	if err != nil || json.Unmarshal(b, &l) != nil {
		t.Fatal(err)
	}
	inflate := func(k *TokenKinds) {
		if k != nil && k.InputTokens != nil && k.CacheReadTokens != nil {
			n := *k.InputTokens + *k.CacheReadTokens
			k.InputTokens = &n
		}
	}
	for i := range l.Rows {
		if l.Rows[i].Source == "zcode" {
			l.Rows[i].Parser = parserZCodeV1
			inflate(&l.Rows[i].TokenKinds)
		}
	}
	for i := range l.Hourly {
		if l.Hourly[i].Source == "zcode" {
			inflate(&l.Hourly[i].TokenKinds)
		}
	}
	for i := range l.Sessions {
		for j := range l.Sessions[i].Days {
			inflate(l.Sessions[i].Days[j].Kinds)
		}
	}
	b, _ = json.Marshal(l)
	if err := os.WriteFile(PerfPath(cache), b, 0o600); err != nil {
		t.Fatal(err)
	}
	var long LongLedger
	if lb, err := os.ReadFile(LongPath(cache)); err == nil && json.Unmarshal(lb, &long) == nil {
		long.ZCodeSplit = 0
		for i := range long.Rows {
			inflate(&long.Rows[i].TokenKinds)
		}
		lb, _ = json.Marshal(long)
		os.WriteFile(LongPath(cache), lb, 0o600)
	}
}

// macrevb-1561-3: two saved requests, the database now holds only one of them: both stay, normalised
// in place, in every saved view; nothing changes on the next runs.
func TestZCodeSavedHistoryIsNormalisedInPlaceNotReplayed(t *testing.T) {
	utc(t)
	cache, home := t.TempDir(), t.TempDir()
	seedPerf(t, cache, t0.Add(-time.Minute))
	db := sqliteDB(t, ZCodeDB(home), zcodeUsageSchema)
	for _, id := range []string{"a", "b"} {
		exec(t, db, `INSERT INTO model_usage VALUES (?,'s','glm-5.4',?,?,?,?,?,?)`, id, ms(t0), ms(t0.Add(time.Second)), 50, 1000, 990, 0)
	}
	now := t0.Add(10 * time.Second)
	if err := ObserveZCode(cache, home, Ingest{}, now); err != nil {
		t.Fatal(err)
	}
	downgradeZCode(t, cache)
	exec(t, db, `DELETE FROM model_usage WHERE id = 'b'`) // a pruned database holds one of the two
	check := func(label string, at time.Time) {
		t.Helper()
		v := view(t, cache, at)
		long, _ := LoadLong(cache)
		v.Long = long
		rows := v.Ledger.Rows
		if len(rows) != 1 || rows[0].Parser != ParserZCode || rows[0].ObservedRequests != 2 || *rows[0].InputTokens != 20 || zcodeTotal(rows[0].TokenKinds, rows[0].ObservedOutputTokens) != 2100 {
			t.Fatalf("%s: live rows %+v", label, rows)
		}
		for name, d := range map[string][]Daily{"long ledger": long.Rows, "exported daily": v.DailyLong()} {
			if len(d) != 1 || d[0].ObservedRequests != 2 || *d[0].InputTokens != 20 || zcodeTotal(d[0].TokenKinds, d[0].ObservedOutputTokens) != 2100 {
				t.Fatalf("%s: %s %+v", label, name, d)
			}
		}
		for _, h := range v.Ledger.Hourly {
			if h.Source == "zcode" && *h.InputTokens != 20 {
				t.Fatalf("%s: hourly input %d", label, *h.InputTokens)
			}
		}
		for _, s := range v.Ledger.Sessions {
			for _, d := range s.Days {
				if d.Kinds != nil && d.Kinds.InputTokens != nil && *d.Kinds.InputTokens != 20 {
					t.Fatalf("%s: session input %d", label, *d.Kinds.InputTokens)
				}
			}
		}
	}
	check("read before any write", now) // readers see it at once
	for i := 1; i <= 3; i++ {
		ObserveZCode(cache, home, Ingest{}, now.Add(time.Duration(i)*time.Hour))
		check(fmt.Sprintf("observation %d", i), now.Add(time.Duration(i)*time.Hour))
	}
}

// A missing database and a cutoff-style control: saved usage is still shown, normalised.
func TestZCodeSavedHistorySurvivesAMissingDatabase(t *testing.T) {
	utc(t)
	cache, home := t.TempDir(), t.TempDir()
	seedPerf(t, cache, t0.Add(-time.Minute))
	db := sqliteDB(t, ZCodeDB(home), zcodeUsageSchema)
	exec(t, db, `INSERT INTO model_usage VALUES ('a','s','glm-5.4',?,?,?,?,?,?)`, ms(t0), ms(t0.Add(time.Second)), 50, 1000, 990, 0)
	now := t0.Add(10 * time.Second)
	ObserveZCode(cache, home, Ingest{}, now)
	downgradeZCode(t, cache)
	db.Close()
	os.Remove(ZCodeDB(home))
	ObserveZCode(cache, home, Ingest{}, now.Add(time.Hour))
	rows := view(t, cache, now).Ledger.Rows
	if len(rows) != 1 || rows[0].ObservedRequests != 1 || *rows[0].InputTokens != 10 || rows[0].Parser != ParserZCode {
		t.Fatalf("%+v", rows)
	}
}

// Input below the cache it would lose is already uncached input (a build that had the split): untouched.
func TestZCodeSplitLeavesUncachedInputAlone(t *testing.T) {
	n := func(v int64) *int64 { return &v }
	k := TokenKinds{InputTokens: n(10), CacheReadTokens: n(990)}
	if splitZCodeKinds(&k) || *k.InputTokens != 10 {
		t.Fatal(k)
	}
	k = TokenKinds{InputTokens: n(1000), CacheReadTokens: n(990)}
	if !splitZCodeKinds(&k) || *k.InputTokens != 10 || splitZCodeKinds(&k) && *k.InputTokens != 10 {
		t.Fatal(k)
	}
}

// Imported history saved as /1: normalised in place, both requests kept when the database holds one.
func TestZCodeImportedHistoryIsNormalisedInPlace(t *testing.T) {
	f := newFixture(t)
	home := t.TempDir()
	db := sqliteDB(t, ZCodeDB(home), zcodeSchema)
	for _, id := range []string{"a", "b"} {
		exec(t, db, `INSERT INTO model_usage (id, session_id, turn_id, model_id, started_at, completed_at, input_tokens, output_tokens, cache_read_input_tokens)
			VALUES (?, 's', 't', 'glm-5.4', ?, ?, 1000, 50, 990)`, id, ms(t0.Add(-48*time.Hour)), ms(t0.Add(-48*time.Hour+time.Second)))
	}
	seedPerf(t, f.cache, t0)
	adm := admitted(consent.ScopeZaiLocalHistory)
	imp := func() {
		t.Helper()
		if _, err := Import(context.Background(), f.cache, ImportOptions{Days: 30, ZCode: &ImportRoot{Dir: ZCodeDB(home)}, Now: f.now, Admission: adm}); err != nil {
			t.Fatal(err)
		}
	}
	imp()
	var led ImportLedger
	b, _ := os.ReadFile(ImportPath(f.cache))
	json.Unmarshal(b, &led)
	for i := range led.Rows {
		raw := *led.Rows[i].InputTokens + *led.Rows[i].CacheReadTokens
		led.Rows[i].Parser, led.Rows[i].InputTokens = parserZCodeV1, &raw
	}
	b, _ = json.Marshal(led)
	os.WriteFile(ImportPath(f.cache), b, 0o600)
	exec(t, db, `DELETE FROM model_usage WHERE id = 'b'`)
	want := func(label string) {
		t.Helper()
		l, _ := LoadImported(f.cache)
		if len(l.Rows) != 1 || l.Rows[0].Parser != ParserZCode || l.Rows[0].ObservedRequests != 2 || *l.Rows[0].InputTokens != 20 || zcodeTotal(l.Rows[0].TokenKinds, l.Rows[0].ObservedOutputTokens) != 2100 {
			t.Fatalf("%s: %+v", label, l.Rows)
		}
	}
	want("load")
	imp()
	want("after an import against the pruned database")
	imp()
	want("repeat")
}

// The long ledger is normalised even when perf.json cannot be rewritten (its cursors alone are over
// the file limit, so prune gives up and the old file stays).
func TestZCodeLongDailyIsNormalisedWhenPerfCannotBeWritten(t *testing.T) {
	utc(t)
	cache, home := t.TempDir(), t.TempDir()
	seedPerf(t, cache, t0.Add(-time.Minute))
	db := sqliteDB(t, ZCodeDB(home), zcodeUsageSchema)
	exec(t, db, `INSERT INTO model_usage VALUES ('a','s','glm-5.4',?,?,?,?,?,?)`, ms(t0), ms(t0.Add(time.Second)), 50, 1000, 990, 0)
	now := t0.Add(10 * time.Second)
	ObserveZCode(cache, home, Ingest{}, now)
	downgradeZCode(t, cache)
	var l PerfLedger
	b, _ := os.ReadFile(PerfPath(cache))
	json.Unmarshal(b, &l)
	l.Files = map[string]Cursor{}
	for i := 0; i < 40000; i++ {
		l.Files[fmt.Sprintf("%064d", i)] = Cursor{Seen: "2999-01-01"}
	}
	b, _ = json.Marshal(l)
	os.WriteFile(PerfPath(cache), b, 0o600)
	ObserveZCode(cache, home, Ingest{}, now.Add(time.Hour))
	var long LongLedger
	lb, _ := os.ReadFile(LongPath(cache))
	json.Unmarshal(lb, &long)
	if len(long.Rows) != 1 || *long.Rows[0].InputTokens != 10 || long.ZCodeSplit != 2 {
		t.Fatalf("long ledger: %+v", long)
	}
}

// Cross-tool: input is uncached input, so total = input + cache read + cache write + output.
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
