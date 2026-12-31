// SPDX-License-Identifier: MIT
package speed

import (
	"context"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// The records in testdata/import-before-4163 were written by the importer of the commit before #4163.
// It imported three Codex logs (a and b start on one day, c on the day before), the span was set back to
// version 0, and the importer read it again while some logs could not be opened, then once more after
// they could. The keys of the logs, which hash their paths, are written as KEY-A, KEY-B and KEY-C.
type recount struct {
	*fixture
	a, b, c string
}

func newRecount(t *testing.T, record string) *recount {
	t.Helper()
	r := &recount{fixture: newFixture(t)}
	r.a, r.b, r.c = r.log("rollout-a.jsonl", -1, 30, 300), r.log("rollout-b.jsonl", -1, 41, 500), r.log("rollout-c.jsonl", -2, 52, 700)
	t.Cleanup(func() { importOpen = os.Open })
	if record == "" {
		return r
	}
	raw, err := os.ReadFile(filepath.Join("testdata", "import-before-4163", record+".json"))
	if err != nil {
		t.Fatal(err)
	}
	s := strings.NewReplacer("KEY-A", RetryKey(r.a), "KEY-B", RetryKey(r.b), "KEY-C", RetryKey(r.c)).Replace(string(raw))
	if err := os.MkdirAll(filepath.Dir(ImportPath(r.cache)), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(ImportPath(r.cache), []byte(s), 0o600); err != nil {
		t.Fatal(err)
	}
	return r
}

func (r *recount) log(name string, offset, seconds, tokens float64) string {
	p := r.codexLog(name)
	writeLines(r.t, p, cxTurnLines(offset*dayS, `{"model":"codex-fixture","effort":"high","cwd":"/work/codex-proj"}`, seconds, req{out: tokens, gen: 10, ttft: 1})...)
	os.Chtimes(p, r.now, r.now)
	return p
}

func (r *recount) block(paths ...string) {
	importOpen = func(p string) (*os.File, error) {
		if slices.Contains(paths, p) {
			return nil, fs.ErrPermission
		}
		return os.Open(p)
	}
}

func (r *recount) codex() SourceResult {
	r.t.Helper()
	return r.run(30, both()).Sources[1]
}

// want checks the requests, tokens and milliseconds of each day.
func (r *recount) want(when string, days map[string]dayCount) {
	r.t.Helper()
	l, ok := LoadImported(r.cache)
	if !ok {
		r.t.Fatal("imported history unreadable")
	}
	got := countDays(slices.DeleteFunc(l.Rows, func(x PerfRow) bool { return x.Source != "codex" }))
	for d, w := range days {
		if got[d] != w {
			r.t.Errorf("%s: %s counts %+v, want %+v", when, d, got[d], w)
		}
	}
	if len(got) != len(days) {
		r.t.Errorf("%s: days %v", when, got)
	}
}

func (r *recount) settled(when string) {
	r.t.Helper()
	l, _ := LoadImported(r.cache)
	if c := l.Coverage["codex"]; c.AccountingVersion != importAccounting || !c.Complete || len(c.Retry) != 0 {
		r.t.Errorf("%s: not settled: %+v", when, c)
	}
}

var (
	dayC, dayAB = day(t0.AddDate(0, 0, -2)), day(t0.AddDate(0, 0, -1))
	countA      = dayCount{1, 1, 300, 30000}
	countB      = dayCount{1, 1, 500, 41000}
	countC      = dayCount{1, 1, 700, 52000}
	once        = map[string]dayCount{dayC: countC, dayAB: countA.plus(countB)}
)

func TestRecountOfARecordFromBefore4163(t *testing.T) {
	for _, record := range []string{"one-open", "one-added", "one-open-beside-a-read-log", "two-open", "two-open-one-added", "two-added"} {
		t.Run(record, func(t *testing.T) {
			r := newRecount(t, record)
			for _, when := range []string{"first import", "second import"} {
				if got := r.codex(); got.Status != StatusImported || got.Reason != "" {
					t.Errorf("%s: %+v", when, got)
				}
				r.want(when, once)
				r.settled(when)
			}
		})
	}
}

// An older version could count other tokens for the same turns; their milliseconds still tell.
func TestRecountOfADayWithOlderTokenCounts(t *testing.T) {
	r := newRecount(t, "two-added")
	l, _ := LoadImported(r.cache)
	for i := range l.Rows {
		if l.Rows[i].Day == dayAB {
			l.Rows[i].ObservedOutputTokens -= 7
		}
	}
	if err := writeImported(r.cache, l); err != nil {
		t.Fatal(err)
	}
	r.codex()
	r.want("recount", once)
}

func TestRecountWhileALogStaysUnreadable(t *testing.T) {
	for record, days := range map[string]map[string]dayCount{
		"one-open":           once,
		"two-open":           once,
		"two-open-one-added": {dayC: countC, dayAB: countA.plus(countB).plus(countA)},
	} {
		t.Run(record, func(t *testing.T) {
			r := newRecount(t, record)
			if record == "one-open" {
				r.block(r.c)
			} else {
				r.block(r.b)
			}
			for i := 0; i < 2; i++ {
				if got := r.codex(); got.Status != StatusIncomplete || got.Reason != IncompleteRead {
					t.Errorf("unreadable log: %+v", got)
				}
				r.want("still unreadable", days)
			}
			r.block()
			r.codex()
			r.want("readable again", once)
			r.settled("readable again")
		})
	}
}

// A retry adds to the days that this version wrote.
func TestRetryAddsToADayOfTheNewVersion(t *testing.T) {
	r := newRecount(t, "one-open-beside-a-read-log")
	r.block(r.a)
	r.codex()
	r.want("a still unreadable", map[string]dayCount{dayC: countC, dayAB: countB})
	if l, _ := LoadImported(r.cache); l.Coverage["codex"].AccountingVersion != importAccounting || len(l.Coverage["codex"].Retry) != 1 {
		t.Errorf("every day was read anew, but the record says %+v", l.Coverage["codex"])
	}
	r.block()
	r.codex()
	r.want("a readable", once)
	r.settled("a readable")
}

func TestCancelledRecountChangesNothing(t *testing.T) {
	for _, record := range []string{"two-open", "two-open-one-added", "two-added"} {
		t.Run(record, func(t *testing.T) {
			r := newRecount(t, record)
			before, _ := os.ReadFile(ImportPath(r.cache))
			ctx, cancel := context.WithCancel(context.Background())
			opt := ImportOptions{Days: 30, Codex: &ImportRoot{Dir: r.home}, Now: r.now, Admission: both()}
			opt.Progress = func(done, _ int) {
				if done == 2 {
					cancel()
				}
			}
			if res, err := Import(ctx, r.cache, opt); err != nil || !res.Cancelled {
				t.Fatalf("cancel: %+v %v", res, err)
			}
			if after, _ := os.ReadFile(ImportPath(r.cache)); string(after) != string(before) {
				t.Fatal("a cancelled import changed the record")
			}
			r.codex()
			r.want("after the cancelled import", once)
			r.settled("after the cancelled import")
		})
	}
}

// Logs that are gone cannot be read again: a day that lost some keeps the numbers it has.
func TestRecountKeepsADayThatLostLogs(t *testing.T) {
	r := newRecount(t, "two-open") // its rows count each log once
	for _, p := range []string{r.a, r.c} {
		if err := os.Remove(p); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 2; i++ {
		if got := r.codex(); got.Status != StatusImported {
			t.Errorf("%+v", got)
		}
		r.want("logs gone", once)
		r.settled("logs gone")
	}
}

func TestRecountCountsProjectsOnce(t *testing.T) {
	r := newRecount(t, "")
	r.codex()
	first, _ := LoadImported(r.cache)
	if len(first.Projects) == 0 {
		t.Fatal("no projects in the fixture")
	}
	c := first.Coverage["codex"]
	c.AccountingVersion = responseAccounting
	first.Coverage["codex"] = c
	if err := writeImported(r.cache, first); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(r.a); err != nil { // its day is kept, the other is replaced
		t.Fatal(err)
	}
	r.codex()
	r.want("recount", once)
	l, _ := LoadImported(r.cache)
	sum := func(ps []ImportProject) (n int) {
		for _, p := range ps {
			n += p.Turns
		}
		return
	}
	if sum(l.Projects) != sum(first.Projects) {
		t.Errorf("projects %+v, want %+v", l.Projects, first.Projects)
	}
}

// The engine recounts on its own, also when it had used up its retries under the old version.
func TestOldRecordIsOwedOnce(t *testing.T) {
	r := newRecount(t, "two-added")
	adm := both()
	l, _ := LoadImported(r.cache)
	l.AutoRan = &t0
	l.Attempts = map[string]ImportAttempt{"codex": {N: OwedRetryMax, Next: r.now.Add(time.Hour), Epoch: currentEpoch(*adm, "codex")}}
	if err := writeImported(r.cache, l); err != nil {
		t.Fatal(err)
	}
	owed := func() bool { return slices.Contains(OwedSourcesAt(r.cache, *adm, r.now), "codex") }
	if !owed() {
		t.Fatal("a record of the old version is not owed")
	}
	r.codex()
	r.want("recount", once)
	if owed() {
		t.Error("still owed after the recount")
	}
}
