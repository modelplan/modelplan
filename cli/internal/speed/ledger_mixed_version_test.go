// SPDX-License-Identifier: MIT
package speed

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

// Mixed versions on one profile (audit A02, then #1641 ZC-1b). This build writes schema 4: perf.json holds
// permanent unbinding and its reason across local-history sources, which schema 3 writers could erase. The older loaders
// below must refuse both ledgers, so those engines neither read nor write them.

// v0582LoadPerf and v0582LoadLong are the loaders of v0.5.82, copied from cli/internal/speed/perf.go
// (loadPerfUpTo) and daily.go (LoadLong) at tag v0.5.82 (splitZCodeV1 and splitZCodeDaily are unchanged since).
// They accept schema 1 only; ok false means that engine neither reads nor updates the profile's history.
func v0582LoadPerf(b []byte) (l PerfLedger, ok bool) {
	if json.Unmarshal(b, &l) != nil || l.SchemaVersion != 1 || l.Since.IsZero() {
		return PerfLedger{}, false
	}
	l.zsplit = l.splitZCodeV1()
	return l, true
}

func v0582LoadLong(b []byte) (l LongLedger, ok bool) {
	if json.Unmarshal(b, &l) != nil || l.SchemaVersion != 1 || l.Since.IsZero() {
		return LongLedger{}, false
	}
	if l.ZCodeSplit < 2 {
		l.splitZCodeDaily()
		l.ZCodeSplit, l.zsplit = 2, true
	}
	return l, true
}

// v0589Accepts is the schema check both loaders share at tags v0.5.83 to v0.5.89: they read 1 and 2 and write 1
// back, so schema 2 does not stop them.
func v0589Accepts(b []byte) bool {
	var l struct {
		SchemaVersion int       `json:"schemaVersion"`
		Since         time.Time `json:"since"`
	}
	return json.Unmarshal(b, &l) == nil && (l.SchemaVersion == 1 || l.SchemaVersion == 2) && !l.Since.IsZero()
}

// schema3Accepts reproduces the preceding engine's shared schema check in loadPerfUpTo and LoadLong.
func schema3Accepts(b []byte) bool {
	var l struct {
		SchemaVersion int       `json:"schemaVersion"`
		Since         time.Time `json:"since"`
	}
	return json.Unmarshal(b, &l) == nil && l.SchemaVersion >= 1 && l.SchemaVersion <= 3 && !l.Since.IsZero()
}

// assertOlderEnginesRefuse: older engines cannot read or overwrite either ledger.
func assertOlderEnginesRefuse(t *testing.T, cache string) {
	t.Helper()
	for _, p := range []string{PerfPath(cache), LongPath(cache)} {
		if v := schemaOf(t, p); v != LedgerSchema || v0589Accepts(mustRead(t, p)) || schema3Accepts(mustRead(t, p)) {
			t.Fatalf("%s is schema %d: an older engine reads it and could overwrite the unbind mark", filepath.Base(p), v)
		}
	}
	if _, ok := v0582LoadPerf(mustRead(t, PerfPath(cache))); ok {
		t.Fatal("v0.5.82 reads perf.json")
	}
	if _, ok := v0582LoadLong(mustRead(t, LongPath(cache))); ok {
		t.Fatal("v0.5.82 reads daily-long.json")
	}
}

// zcodeInput sums the stored ZCode input of the live rows and of the long ledger's days.
func zcodeInput(perf PerfLedger, long LongLedger) (live, daily int64) {
	for _, r := range perf.Rows {
		if r.Source == "zcode" && r.InputTokens != nil {
			live += *r.InputTokens
		}
	}
	for _, r := range long.Rows {
		if r.Source == "zcode" && r.InputTokens != nil {
			daily += *r.InputTokens
		}
	}
	return live, daily
}

// assertV0582Reads opens the profile's ledgers with the v0.5.82 loaders: both must be accepted and neither split
// again (the saved ZCode input stays wantInput in both).
func assertV0582Reads(t *testing.T, cache string, wantInput int64) {
	t.Helper()
	pb, err := os.ReadFile(PerfPath(cache))
	if err != nil {
		t.Fatal(err)
	}
	lb, err := os.ReadFile(LongPath(cache))
	if err != nil {
		t.Fatal(err)
	}
	perf, ok := v0582LoadPerf(pb)
	if !ok {
		t.Fatalf("v0.5.82 refuses perf.json (schemaVersion %d): the app stops reading and updating this history", schemaOf(t, PerfPath(cache)))
	}
	long, ok := v0582LoadLong(lb)
	if !ok {
		t.Fatalf("v0.5.82 refuses daily-long.json (schemaVersion %d)", schemaOf(t, LongPath(cache)))
	}
	if perf.zsplit || long.zsplit {
		t.Fatalf("v0.5.82 would split saved ZCode usage again (perf %v, long %v)", perf.zsplit, long.zsplit)
	}
	if live, daily := zcodeInput(perf, long); live != wantInput || daily != wantInput {
		t.Fatalf("ZCode input as v0.5.82 reads it: live %d, daily %d, want %d", live, daily, wantInput)
	}
}

// seedV0582 copies the ledgers v0.5.82 itself wrote (testdata/ledger-v0.5.82: one ZCode request, 1000 input of which
// 990 cache read, saved split as 10) into a fresh profile.
func seedV0582(t *testing.T, cache string) {
	t.Helper()
	os.MkdirAll(filepath.Join(cache, "observed"), 0o700)
	for _, p := range []string{PerfPath(cache), LongPath(cache)} {
		b, err := os.ReadFile(filepath.Join("testdata", "ledger-v0.5.82", filepath.Base(p)))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

// What v0.5.82 wrote (schema 1), and the same ledgers stamped schema 2 or 3, move to this build's schema on the next
// observation: the saved ZCode usage is kept and never split again, and the older engines refuse the result.
func TestOlderLedgersMoveToThisSchemaAndOlderEnginesRefuseThem(t *testing.T) {
	for _, from := range []int{1, 2, 3} {
		t.Run(strconv.Itoa(from), func(t *testing.T) {
			utc(t)
			cache, home := t.TempDir(), t.TempDir()
			seedV0582(t, cache)
			assertV0582Reads(t, cache, 10) // the fixture as written
			for _, p := range []string{PerfPath(cache), LongPath(cache)} {
				var m map[string]any
				if json.Unmarshal(mustRead(t, p), &m) != nil {
					t.Fatal("fixture unreadable")
				}
				m["schemaVersion"] = from
				b, _ := json.Marshal(m)
				os.WriteFile(p, b, 0o600)
			}
			db := sqliteDB(t, ZCodeDB(home), zcodeUsageSchema)
			exec(t, db, `INSERT INTO model_usage VALUES ('b','s','glm-5.4',?,?,?,?,?,?)`, ms(t0.Add(time.Minute)), ms(t0.Add(time.Minute+time.Second)), 50, 1000, 990, 0)
			if err := ObserveZCode(cache, home, Ingest{}, t0.Add(2*time.Minute)); err != nil {
				t.Fatal(err)
			}
			assertOlderEnginesRefuse(t, cache)
			perf, ok := LoadPerf(cache)
			long, lok := LoadLong(cache)
			if live, daily := zcodeInput(perf, long); !ok || !lok || live != 20 || daily != 20 { // 10 saved + 10 new
				t.Fatalf("this build reads live %d, daily %d (ok %v, %v), want 20", live, daily, ok, lok)
			}
		})
	}
}

// #1641 ZC-1b: usage read while no account was verified stays under no account for good. The mark that says so is in
// a ledger no older engine can rewrite, and a session an older engine recorded, which has no mark, is treated as marked.
func TestZC1bUnboundSessionSurvivesOlderEngines(t *testing.T) {
	const ref = "aaaaaaaaaaaaaaaa"
	for _, olderWrote := range []bool{false, true} {
		t.Run(map[bool]string{false: "this engine read it", true: "an older engine read it"}[olderWrote], func(t *testing.T) {
			utc(t)
			cache, home := t.TempDir(), t.TempDir()
			seedPerf(t, cache, t0.Add(-time.Minute))
			db := sqliteDB(t, ZCodeDB(home), zcodeUsageSchema)
			add := func(id, session string, at time.Time, output int) {
				exec(t, db, `INSERT INTO model_usage VALUES (?,?,'glm-5.4',?,?,?,?,?,?)`, id, session, ms(at), ms(at.Add(time.Second)), output, 1000, 990, 0)
			}
			add("a", "old", t0, 50)
			if err := ObserveZCode(cache, home, Ingest{}, t0.Add(10*time.Second)); err != nil { // no verified account
				t.Fatal(err)
			}
			if olderWrote {
				// The file as v0.5.89 writes it: schema 1 and no mark.
				l := readPerfFile(t, cache)
				l.SchemaVersion = 1
				for i := range l.Sessions {
					l.Sessions[i].Unbound = false
				}
				writePerfFile(t, cache, l)
			} else {
				assertOlderEnginesRefuse(t, cache)
			}
			// The account is verified with no route file touched: the cutoff is before the first request.
			add("b", "old", t0.Add(time.Hour), 500)
			add("c", "fresh", t0.Add(time.Hour), 7)
			if err := ObserveZCode(cache, home, Ingest{Subscription: ref, SubscriptionSince: t0.Add(-time.Hour)}, t0.Add(2*time.Hour)); err != nil {
				t.Fatal(err)
			}
			l, _ := LoadPerf(cache)
			got := map[int64]string{}
			for _, s := range l.Sessions {
				var n int64
				for _, d := range s.Days {
					n += d.ObservedOutputTokens
				}
				got[n] = s.SubscriptionRef
			}
			if r, ok := got[550]; !ok || r != "" {
				t.Fatalf("usage read with no verified account is filed under %q (present %v): %v", r, ok, got)
			}
			if got[7] != ref {
				t.Fatalf("a fresh session does not bind: %v", got)
			}
		})
	}
}

// Schema 3 writers knew the ZCode unbind mark but could rebind a Codex or Claude session.
func TestSchema3CannotOverwriteSessionBindingReasons(t *testing.T) {
	utc(t)
	cache := t.TempDir()
	seedPerf(t, cache, t0.Add(-time.Minute))
	l := readPerfFile(t, cache)
	l.SchemaVersion = 3
	writePerfFile(t, cache, l)
	if !schema3Accepts(mustRead(t, PerfPath(cache))) {
		t.Fatal("schema 3 engine must accept the original ledger")
	}
	const ref = "aaaaaaaaaaaaaaaa"
	if err := observePerf(cache, t0, Ingest{Subscription: ref}, func(l *PerfLedger) bool {
		for _, source := range []string{"codex", "claude"} {
			s := PerfSession{Source: source, SubscriptionRef: "bbbbbbbbbbbbbbbb", FirstAt: t0, LastAt: t0,
				Days: []SessionDay{{Day: day(t0), ObservedRequests: 1, ObservedOutputTokens: 1}}}
			l.bindSession(&s, t0, false, false)
			l.Sessions = append(l.Sessions, s)
		}
		return true
	}); err != nil {
		t.Fatal(err)
	}
	assertOlderEnginesRefuse(t, cache)
	l, ok := LoadPerf(cache)
	if !ok || len(l.Sessions) != 2 {
		t.Fatalf("session history lost: %+v", l.Sessions)
	}
	for _, s := range l.Sessions {
		if !s.Unbound || s.BindingReason != TwoAccounts || s.SubscriptionRef != "" {
			t.Fatalf("%s binding was not persisted: %+v", s.Source, s)
		}
	}
}

func mustRead(t *testing.T, p string) []byte {
	t.Helper()
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	return b
}
