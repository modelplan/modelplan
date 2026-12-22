// SPDX-License-Identifier: MIT
package speed

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// forkUsage writes synthetic rollouts, observes them as the live reader does, and returns the
// daily and the per-session response counts and tokens.
func forkUsage(t *testing.T, parent, child []string) (day, parentUsage, childUsage [2]int64) {
	t.Helper()
	utc(t)
	grantLocalHistory(t)
	cache, dir := t.TempDir(), t.TempDir()
	seedPerf(t, cache, forkAt.Add(-6*time.Hour))
	write := func(name string, lines []string) string {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	parentPath, childPath := write("rollout-parent.jsonl", parent), write("rollout-child.jsonl", child)
	observeCx(t, cache, forkAt.Add(time.Hour), parentPath)
	observeCx(t, cache, forkAt.Add(time.Hour), childPath)
	rows, _, sessions := accountingRowsBySession(cache)
	for _, r := range rows {
		day[0] += int64(r.ObservedRequests)
		day[1] += *r.TotalTokens
	}
	sum := func(path string) (n [2]int64) {
		for _, r := range sessions[fileKey(path)] {
			n[0]++
			n[1] += r.Buckets.Sum()
		}
		return n
	}
	parentUsage, childUsage = sum(parentPath), sum(childPath)
	if got := [2]int64{parentUsage[0] + childUsage[0], parentUsage[1] + childUsage[1]}; got != day {
		t.Errorf("session totals %v disagree with the daily total %v", got, day)
	}
	return day, parentUsage, childUsage
}

var forkAt = time.Date(2026, 11, 16, 12, 0, 0, 0, time.UTC)

func forkLine(offset time.Duration, kind, payload string) string {
	return fmt.Sprintf(`{"timestamp":%q,"type":%q,"payload":%s}`, forkAt.Add(offset).Format(time.RFC3339Nano), kind, payload)
}
func forkMeta(offset time.Duration, id, parent string) string {
	return forkLine(offset, "session_meta", fmt.Sprintf(`{"id":%q,"forked_from_id":%q}`, id, parent))
}
func forkCount(offset time.Duration, input int) string {
	return forkLine(offset, "event_msg", fmt.Sprintf(`{"type":"token_count","info":{"last_token_usage":{"input_tokens":%d,"output_tokens":1}}}`, input))
}

// forkCompaction is a compaction whose response has no token_count notice.
func forkCompaction(offset time.Duration, id string, input int) []string {
	return []string{
		forkLine(offset, "token_usage_record", fmt.Sprintf(`{"response_id":%q,"usage":{"input_tokens":%d,"output_tokens":1}}`, id, input)),
		forkLine(offset, "compacted", fmt.Sprintf(`{"compaction_response_id":%q}`, id)),
	}
}

func TestAccountingForkReplay(t *testing.T) {
	const ms = time.Millisecond
	a, b, c := forkCount(-3*time.Minute, 10), forkCount(-2*time.Minute, 20), forkCount(-time.Minute, 30)
	parent := []string{forkMeta(-time.Hour, "parent", ""), a, b}
	compacted := append(append([]string{forkMeta(-time.Hour, "parent", ""), a}, forkCompaction(-2*time.Minute, "resp_compaction", 20)...), c)
	fork := forkMeta(0, "child", "parent")
	// Longer than the one-second tolerance in total, never between two events.
	var long, longCopy []string
	for i := range 5 {
		long = append(long, forkCount(time.Duration(i-10)*time.Minute, 100+i))
		longCopy = append(longCopy, forkCount(time.Duration(i)*600*ms, 100+i))
	}
	for _, tc := range []struct {
		name                       string
		parent, child              []string
		day, parentUsed, childUsed [2]int64
	}{
		{"independent later response with the counters of the parent's first record",
			parent, []string{fork, forkCount(5*time.Minute, 10)},
			[2]int64{3, 43}, [2]int64{2, 32}, [2]int64{1, 11}},
		{"single replayed record from the parent's suffix",
			parent, []string{fork, forkCount(10*ms, 20), forkCount(time.Minute, 40)},
			[2]int64{3, 73}, [2]int64{2, 32}, [2]int64{1, 41}},
		{"replay across a compaction, original times",
			compacted, append(append([]string{fork, a}, forkCompaction(-2*time.Minute, "resp_compaction", 20)...), c, forkCount(time.Minute, 40)),
			[2]int64{4, 104}, [2]int64{3, 63}, [2]int64{1, 41}},
		{"replay across a compaction, times rewritten to the fork",
			compacted, append(append([]string{fork, forkCount(10*ms, 10)}, forkCompaction(20*ms, "resp_compaction", 20)...), forkCount(30*ms, 30), forkCount(time.Minute, 40)),
			[2]int64{4, 104}, [2]int64{3, 63}, [2]int64{1, 41}},
		{"full prefix, then an independent response with the parent's first counters",
			parent, []string{fork, forkCount(10*ms, 10), forkCount(20*ms, 20), forkCount(time.Minute, 10)},
			[2]int64{3, 43}, [2]int64{2, 32}, [2]int64{1, 11}},
		{"full prefix in a burst longer than one second",
			append([]string{forkMeta(-time.Hour, "parent", "")}, long...), append(append([]string{fork}, longCopy...), forkCount(time.Minute, 40)),
			[2]int64{6, 556}, [2]int64{5, 515}, [2]int64{1, 41}},
		{"fork from an earlier parent response",
			parent, []string{fork, forkCount(10*ms, 10), forkCount(time.Minute, 40)},
			[2]int64{3, 73}, [2]int64{2, 32}, [2]int64{1, 41}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			day, parentUsed, childUsed := forkUsage(t, tc.parent, tc.child)
			if day != tc.day || parentUsed != tc.parentUsed || childUsed != tc.childUsed {
				t.Fatalf("[responses tokens]: day %v, parent %v, child %v; want %v, %v, %v", day, parentUsed, childUsed, tc.day, tc.parentUsed, tc.childUsed)
			}
		})
	}
}
