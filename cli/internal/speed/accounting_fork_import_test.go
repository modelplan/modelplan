// SPDX-License-Identifier: MIT
package speed

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// One fork log read by both the live observer and the history import counts each response once, in
// daily and session totals. The import ends where live recording starts; the observer goes back to the
// start of that day, so what lies between the two is read by both.
func TestAccountingForkLiveAndImported(t *testing.T) {
	const ms = time.Millisecond
	a, b, c := forkCount(-3*time.Minute, 10), forkCount(-2*time.Minute, 20), forkCount(-time.Minute, 30)
	parent := []string{forkMeta(-time.Hour, "parent", ""), a, b}
	compacted := append(append([]string{forkMeta(-time.Hour, "parent", ""), a}, forkCompaction(-2*time.Minute, "resp_compaction", 20)...), c)
	fork, own := forkMeta(0, "child", "parent"), forkCount(5*time.Minute, 40)
	const parentID, childID = "019a0000-0000-7000-8000-00000000000a", "019a0000-0000-7000-8000-00000000000c"
	named := []string{forkMeta(-time.Hour, parentID, ""), a, b}
	rotated := "rollout-2026-11-16T12-00-00-" + childID + "_019a0000-0000-7000-8000-000000000003.jsonl"
	both, nextDay := forkAt.Add(time.Hour), forkAt.AddDate(0, 0, 1)
	for _, tc := range []struct {
		name                       string
		parent, child              []string
		since                      time.Time // live recording starts
		day, parentUsed, childUsed [2]int64
	}{
		{"sibling review replay", reviewRollout("first", 0,
			forkRecord(time.Second, "r1", "first", 10), reviewCount(2*time.Second, 10)),
			reviewRollout("second", 3*time.Second, reviewCount(4*time.Second, 10),
				forkRecord(5*time.Second, "r2", "second", 10), reviewCount(6*time.Second, 20)), both,
			[2]int64{2, 22}, [2]int64{1, 11}, [2]int64{1, 11}},
		{"full prefix", parent, []string{fork, forkCount(10*ms, 10), forkCount(20*ms, 20), own}, both,
			[2]int64{3, 73}, [2]int64{2, 32}, [2]int64{1, 41}},
		{"full prefix rewritten to one instant", parent, []string{fork, forkCount(0, 10), forkCount(0, 20), own}, both,
			[2]int64{3, 73}, [2]int64{2, 32}, [2]int64{1, 41}},
		{"live recording starts between the copies and the own response", parent, []string{fork, forkCount(10*ms, 10), forkCount(20*ms, 20), own}, forkAt.Add(time.Minute),
			[2]int64{3, 73}, [2]int64{2, 32}, [2]int64{1, 41}},
		{"slow replay, then the own marker", parent, []string{fork, forkCount(10*ms, 10), forkCount(2010*ms, 20), forkOwner(3*time.Second, "child"), own}, both,
			[2]int64{3, 73}, [2]int64{2, 32}, [2]int64{1, 41}},
		{"burst without a parent match", parent, []string{fork, forkCount(10*ms, 50), forkCount(20*ms, 60), own}, both,
			[2]int64{5, 185}, [2]int64{2, 32}, [2]int64{3, 153}},
		{rotated, named, []string{forkMeta(0, childID, parentID), forkCount(10*ms, 10), forkCount(20*ms, 20), own}, both,
			[2]int64{5, 105}, [2]int64{2, 32}, [2]int64{3, 73}},
		{"the parent, read twice, does not match an own response as its second copy", parent,
			[]string{fork, forkCount(10*ms, 10), forkCount(20*ms, 20), forkCount(30*ms, 10)}, both,
			[2]int64{3, 43}, [2]int64{2, 32}, [2]int64{1, 11}},
		{"fork on an earlier day than live recording", parent, []string{fork, forkCount(10*ms, 10), forkCount(20*ms, 20), forkCount(24*time.Hour, 40)}, nextDay.Add(time.Hour),
			[2]int64{3, 73}, [2]int64{2, 32}, [2]int64{1, 41}},
		{"parent on both sides of the first live day", []string{parent[0], a, forkCount(23*time.Hour, 20)},
			[]string{forkMeta(24*time.Hour, "child", "parent"), forkCount(24*time.Hour+10*ms, 10), forkCount(24*time.Hour+20*ms, 20), forkCount(25*time.Hour, 40)}, nextDay.Add(2 * time.Hour),
			[2]int64{3, 73}, [2]int64{2, 32}, [2]int64{1, 41}},
		// The three cases of #2658; the first is a known cost since #2741.
		{"later response with the counters of the parent's first record is taken for its copy", parent, []string{fork, forkCount(5*time.Minute, 10)}, both,
			[2]int64{2, 32}, [2]int64{2, 32}, [2]int64{0, 0}},
		{"single replayed record from the parent's suffix", parent, []string{fork, forkCount(10*ms, 20), own}, both,
			[2]int64{3, 73}, [2]int64{2, 32}, [2]int64{1, 41}},
		{"replay across a compaction", compacted,
			append(append([]string{fork, forkCount(10*ms, 10)}, forkCompaction(20*ms, "resp_compaction", 20)...), forkCount(30*ms, 30), own), both,
			[2]int64{4, 104}, [2]int64{3, 63}, [2]int64{1, 41}},
	} {
		for _, order := range []string{"live first", "import first"} {
			t.Run(tc.name+"/"+order, func(t *testing.T) {
				utc(t)
				grantLocalHistory(t)
				cache, codex := t.TempDir(), t.TempDir()
				seedPerf(t, cache, tc.since)
				now := tc.since.Add(time.Hour)
				dir := filepath.Join(codex, "sessions")
				if err := os.MkdirAll(dir, 0o700); err != nil {
					t.Fatal(err)
				}
				parentPath, childPath := filepath.Join(dir, "rollout-parent.jsonl"), filepath.Join(dir, "rollout-child.jsonl")
				if tc.name == rotated {
					childPath = filepath.Join(dir, rotated)
				}
				for path, lines := range map[string][]string{parentPath: tc.parent, childPath: tc.child} {
					if err := os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0o600); err != nil {
						t.Fatal(err)
					}
					if err := os.Chtimes(path, now, now); err != nil {
						t.Fatal(err)
					}
				}
				check := func(step string) {
					t.Helper()
					var day, parentUsed, childUsed [2]int64
					rows, _, sessions := accountingRowsBySession(cache)
					for _, r := range rows {
						day[0] += int64(r.ObservedRequests)
						day[1] += *r.TotalTokens
					}
					for path, n := range map[string]*[2]int64{parentPath: &parentUsed, childPath: &childUsed} {
						for _, r := range sessions[fileKey(path)] {
							n[0]++
							n[1] += r.Buckets.Sum()
						}
					}
					if day != tc.day || parentUsed != tc.parentUsed || childUsed != tc.childUsed {
						t.Errorf("%s, [responses tokens]: day %v, parent %v, child %v; want %v, %v, %v", step, day, parentUsed, childUsed, tc.day, tc.parentUsed, tc.childUsed)
					}
				}
				observe := func() { observeCx(t, cache, now, parentPath, childPath) }
				if order == "live first" {
					observe()
				}
				res, err := Import(context.Background(), cache, ImportOptions{Days: 7, Codex: &ImportRoot{Dir: codex}, Now: now})
				if err != nil {
					t.Fatal(err)
				}
				for _, s := range res.Sources {
					if s.Source == "codex" && s.Status == StatusNoConsent {
						t.Fatalf("nothing imported: %+v", s)
					}
				}
				if order == "import first" {
					observe()
				}
				l, _ := loadAccounting(cache)
				live, imported := 0, 0
				for _, path := range []string{parentPath, childPath} {
					for _, r := range l.Files[fileKey(path)].Records {
						if r.Imported {
							imported++
						} else {
							live++
						}
					}
				}
				if live == 0 || imported == 0 {
					t.Fatalf("%d live and %d imported records: the test needs both", live, imported)
				}
				check("after both reads")
				accountingMemo.forget() // as a new process reads it from the file
				check("loaded again")
			})
		}
	}
}

// Without proof of ownership a log's counted usage does not shrink: its two copies keep the rule
// they were counted under until the log is read again. Once it is read, a response with the
// parent's counters and no marker of its own is taken for a copy.
func TestAccountingForkLiveAndImportedOwnershipUnknown(t *testing.T) {
	record := func(imported bool) usageRecord {
		return usageRecord{Key: "own", At: forkAt.Add(5 * time.Minute), Imported: imported, usageBuckets: usageBuckets{Input: 10}}
	}
	parent := usageFile{Source: "codex", Session: "parent", Records: []usageRecord{{Key: "a", At: forkAt.Add(-time.Minute), usageBuckets: usageBuckets{Input: 10}}}}
	for ownership, want := range map[int]int{ownershipUnread: 1, ownershipPartial: 1, ownershipRead: 0} {
		f := usageFile{Source: "codex", Session: "child", Parent: "parent", Started: forkAt, Ownership: ownership, LiveObserved: true, Records: []usageRecord{record(true), record(false)}}
		if got := len(withoutForkReplay(f, accountingLedger{Files: map[string]usageFile{"p": parent, "c": f}})); got != want {
			t.Errorf("ownership %d: %d records kept, want %d", ownership, got, want)
		}
	}
}
