// SPDX-License-Identifier: MIT
package speed

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// storeWithoutOwnership rewrites the ledger as an engine that did not read ownership stored it.
func storeWithoutOwnership(t *testing.T, cache string, imported bool) {
	t.Helper()
	editStoredLogs(t, cache, func(f map[string]any) {
		delete(f, "ownership")
		delete(f, "markers")
		if imported {
			delete(f, "liveObserved")
		}
		for _, record := range f["records"].([]any) {
			r := record.(map[string]any)
			for _, field := range []string{"own", "prior", "copied"} {
				delete(r, field)
			}
			if imported {
				r["imported"] = true
			}
		}
	})
}

// editStoredLogs changes each stored log of the ledger file, as another engine could have written it.
func editStoredLogs(t *testing.T, cache string, edit func(map[string]any)) {
	t.Helper()
	raw, err := os.ReadFile(accountingPath(cache))
	if err != nil {
		t.Fatal(err)
	}
	z, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	if raw, err = io.ReadAll(z); err != nil {
		t.Fatal(err)
	}
	var ledger map[string]any
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber() // file times do not fit a float
	if err := decoder.Decode(&ledger); err != nil {
		t.Fatal(err)
	}
	for _, file := range ledger["files"].(map[string]any) {
		edit(file.(map[string]any))
	}
	if raw, err = json.Marshal(ledger); err != nil {
		t.Fatal(err)
	}
	var b bytes.Buffer
	w := gzip.NewWriter(&b)
	w.Write(raw)
	w.Close()
	if err := os.WriteFile(accountingPath(cache), b.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	accountingMemo.forget()
	forgetLiveCursors("") // the upgrade starts a new process
}

// A log scanned before ownership was read has no proof of its own responses. Its counted usage
// must not shrink, and it is read again while its source file is there.
func TestAccountingForkCachedWithoutOwnership(t *testing.T) {
	const ms = time.Millisecond
	fork, own := forkMeta(0, "child", "parent"), forkOwner(10*ms, "child")
	slow := []string{fork, forkCount(10*ms, 10), forkCount(2010*ms, 20), forkOwner(3*time.Second, "child"), forkCount(4*time.Second, 40)}
	for _, tc := range []struct {
		name                      string
		child                     []string // after the parent's responses of 10 and 20 input tokens
		imported, gone            bool
		cached, observed, tokens2 int64
	}{
		{"own response equal to the parent's last, source present", []string{fork, own, forkCount(20*ms, 20)}, false, false, 3, 3, 53},
		{"own response equal to the parent's last, source gone", []string{fork, own, forkCount(20*ms, 20)}, false, true, 3, 3, 53},
		{"imported, source present", []string{fork, own, forkCount(20*ms, 20)}, true, false, 3, 3, 53},
		{"imported, source gone", []string{fork, own, forkCount(20*ms, 20)}, true, true, 3, 3, 53},
		// The old rule drops this own response: reading the log again must bring it back.
		{"own response equal to the parent's first, source present", []string{fork, own, forkCount(20*ms, 10)}, false, false, 2, 3, 43},
		{"own response equal to the parent's first, source gone", []string{fork, own, forkCount(20*ms, 10)}, false, true, 2, 2, 32},
		// The old rule has no time bound for the parent's prefix. Reading the log again must not
		// count its slow copy.
		{"slow replay, source present", slow, false, false, 3, 3, 73},
		{"slow replay, source gone", slow, false, true, 3, 3, 73},
	} {
		t.Run(tc.name, func(t *testing.T) {
			utc(t)
			grantLocalHistory(t)
			cache, dir := t.TempDir(), t.TempDir()
			seedPerf(t, cache, forkAt.Add(-6*time.Hour))
			parentPath, childPath := filepath.Join(dir, "rollout-parent.jsonl"), filepath.Join(dir, "rollout-child.jsonl")
			for path, lines := range map[string][]string{
				parentPath: {forkMeta(-time.Hour, "parent", ""), forkCount(-3*time.Minute, 10), forkCount(-2*time.Minute, 20)},
				childPath:  tc.child,
			} {
				if err := os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			now := forkAt.Add(time.Hour)
			usage := func() (requests, tokens int64) {
				rows, _, sessions := accountingRowsBySession(cache)
				for _, r := range rows {
					requests += int64(r.ObservedRequests)
					tokens += *r.TotalTokens
				}
				counted := 0
				for _, s := range sessions {
					counted += len(s)
				}
				if int64(counted) != requests {
					t.Errorf("sessions hold %d responses, the day %d", counted, requests)
				}
				return requests, tokens
			}
			observeCx(t, cache, now, parentPath)
			observeCx(t, cache, now, childPath)
			storeWithoutOwnership(t, cache, tc.imported)
			if got, _ := usage(); got != tc.cached {
				t.Errorf("cached log counts %d responses before it is read again, want %d", got, tc.cached)
			}
			if tc.gone {
				if err := os.Remove(childPath); err != nil {
					t.Fatal(err)
				}
			}
			for range 2 {
				observeCx(t, cache, now, parentPath)
				observeCx(t, cache, now, childPath)
				if got, tokens := usage(); got != tc.observed || tokens != tc.tokens2 {
					t.Errorf("after observing: %d responses, %d tokens; want %d, %d", got, tokens, tc.observed, tc.tokens2)
				}
			}
			reads := liveReads.full.Load() + liveReads.resumed.Load()
			observeCx(t, cache, now, childPath)
			if n := liveReads.full.Load() + liveReads.resumed.Load() - reads; n != 0 {
				t.Errorf("an unchanged log was read %d more times", n)
			}
		})
	}
}

// Imported records older than the live window stay beside a new live scan of the same log. The
// scan gives them their ownership.
func TestAccountingForkImportedRecordsGainOwnership(t *testing.T) {
	const ms = time.Millisecond
	fork, own := forkMeta(0, "child", "parent"), forkOwner(3*time.Second, "child")
	for name, child := range map[string][]string{
		"own response equal to the parent's": {fork, forkOwner(10*ms, "child"), forkCount(20*ms, 20)},
		"slow replay":                        {fork, forkCount(10*ms, 10), forkCount(2010*ms, 20), own, forkCount(4*time.Second, 40)},
		"slow copies without a match":        {fork, forkOwner(5*ms, "parent"), forkCount(10*ms, 50), forkCount(2010*ms, 60), own, forkCount(4*time.Second, 40)},
	} {
		t.Run(name, func(t *testing.T) {
			utc(t)
			grantLocalHistory(t)
			cache, dir := t.TempDir(), t.TempDir()
			seedPerf(t, cache, forkAt.Add(-6*time.Hour))
			parentPath, childPath := filepath.Join(dir, "rollout-parent.jsonl"), filepath.Join(dir, "rollout-child.jsonl")
			write := func(path string, lines ...string) {
				if err := os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			write(parentPath, forkMeta(-time.Hour, "parent", ""), forkCount(-3*time.Minute, 10), forkCount(-2*time.Minute, 20))
			write(childPath, child...)
			observeCx(t, cache, forkAt.Add(time.Hour), parentPath)
			observeCx(t, cache, forkAt.Add(time.Hour), childPath)
			storeWithoutOwnership(t, cache, true)
			// Recording starts the next day: the live scan itself finds nothing to count.
			next := forkAt.AddDate(0, 0, 1)
			seedPerf(t, cache, next)
			observeCx(t, cache, next.Add(time.Hour), childPath)
			rows, _ := accountingRows(cache)
			if len(rows) != 1 || rows[0].ObservedRequests != 3 {
				t.Fatalf("want 3 responses after a live scan of imported records: %+v", rows)
			}
		})
	}
}

// A partial re-import keeps records it did not read. While their ownership is unknown the log
// keeps its counted usage.
func TestAccountingForkPartialReimportKeepsCountedUsage(t *testing.T) {
	record := func(key string, offset time.Duration, input int64, own bool) usageRecord {
		return usageRecord{Key: key, At: forkAt.Add(offset), Imported: true, Own: own, usageBuckets: usageBuckets{Input: input}}
	}
	parent := usageFile{Source: "codex", Session: "parent", Records: []usageRecord{record("a", -3*time.Minute, 10, false), record("b", -2*time.Minute, 20, false)}}
	file := func(records ...usageRecord) usageFile {
		return usageFile{Source: "codex", Session: "child", Parent: "parent", Started: forkAt, Records: records}
	}
	count := func(f usageFile) int {
		return len(withoutForkReplay(f, accountingLedger{Files: map[string]usageFile{"p": parent, "c": f}}))
	}
	first, later := record("own", time.Millisecond, 20, false), record("later", 24*time.Hour, 30, false)
	stored := file(first, later)
	if got := count(stored); got != 2 {
		t.Fatalf("stored log counts %d responses, want 2", got)
	}
	day := []span{{lo: forkAt.Add(12 * time.Hour), hi: forkAt.Add(48 * time.Hour)}}
	later.Own = true
	if got := count(mergeImportedUsage(stored, file(later), day)); got != 2 {
		t.Errorf("after a partial re-import: %d responses, want 2", got)
	}
	live := stored
	live.LiveObserved = true
	live.Records = []usageRecord{first, later}
	for i := range live.Records {
		live.Records[i].Imported = false
	}
	if got := count(mergeImportedUsage(live, file(later), day)); got < 2 {
		t.Errorf("an import beside an old live scan left %d responses, want at least 2", got)
	}
}

func TestAccountingReviewStoredDays(t *testing.T) {
	utc(t)
	grantLocalHistory(t)
	cache, dir := t.TempDir(), t.TempDir()
	seedPerf(t, cache, forkAt.Add(-time.Hour))
	first, second := filepath.Join(dir, "rollout-first.jsonl"), filepath.Join(dir, "rollout-second.jsonl")
	const next = 24 * time.Hour
	writeLines(t, first, reviewRollout("first", 0,
		forkRecord(time.Second, "r1", "first", 10), reviewCount(2*time.Second, 10))...)
	writeLines(t, second, reviewRollout("second", next,
		reviewCount(next+time.Second, 10), forkRecord(next+2*time.Second, "r2", "second", 10),
		reviewCount(next+3*time.Second, 20))...)
	now := forkAt.Add(next + time.Hour)
	observeCx(t, cache, now, first, second)
	editStoredLogs(t, cache, func(f map[string]any) {
		delete(f, "reviewScanned")
		for _, record := range f["records"].([]any) {
			r := record.(map[string]any)
			delete(r, "review")
			delete(r, "reviewHead")
		}
	})
	check := func(want int64) {
		t.Helper()
		rows, _ := accountingRows(cache)
		totals := map[string]int64{}
		for _, row := range rows {
			totals[row.Day] += *row.TotalTokens
		}
		if totals[day(forkAt)] != 11 || totals[day(now)] != want {
			t.Fatalf("daily tokens = %v, want 11 and %d", totals, want)
		}
	}
	check(22)
	observeCx(t, cache, now, second, first)
	accountingMemo.forget()
	check(11)
}
