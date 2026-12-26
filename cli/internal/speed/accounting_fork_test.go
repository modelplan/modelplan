// SPDX-License-Identifier: MIT
package speed

import (
	"fmt"
	"math/rand"
	"os"
	"path/filepath"
	"slices"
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
	return fmt.Sprintf(`{"timestamp":%q,"type":%q,"payload":%s}`, forkAt.Add(offset).Format("2006-01-02T15:04:05.000Z"), kind, payload) // as Codex writes it
}
func forkMeta(offset time.Duration, id, parent string) string {
	return forkLine(offset, "session_meta", fmt.Sprintf(`{"id":%q,"forked_from_id":%q}`, id, parent))
}
func forkCount(offset time.Duration, input int) string {
	return forkLine(offset, "event_msg", fmt.Sprintf(`{"type":"token_count","info":{"last_token_usage":{"input_tokens":%d,"output_tokens":1}}}`, input))
}

// forkOwner is a settings marker naming the thread that wrote it.
func forkOwner(offset time.Duration, thread string) string {
	return forkLine(offset, "event_msg", fmt.Sprintf(`{"type":"thread_settings_applied","thread_id":%q,"thread_settings":{}}`, thread))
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
		// Known cost of having no time window, as in ccusage: without a marker nothing tells this
		// response from a copy.
		{"later response with the counters of the parent's first record is taken for its copy",
			parent, []string{fork, forkCount(5*time.Minute, 10)},
			[2]int64{2, 32}, [2]int64{2, 32}, [2]int64{0, 0}},
		{"own responses within a second of the fork, no parent match",
			parent, []string{fork, forkCount(10*ms, 40), forkCount(20*ms, 50)},
			[2]int64{4, 124}, [2]int64{2, 32}, [2]int64{2, 92}},
		{"parent's prefix up to the fork only",
			append(slices.Clone(parent), forkCount(time.Minute, 30)), []string{fork, forkCount(10*ms, 10), forkCount(20*ms, 20), forkCount(2*time.Minute, 30)},
			[2]int64{4, 94}, [2]int64{3, 63}, [2]int64{1, 31}},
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
		{"own marker, then an own response equal to the parent's first record",
			parent, []string{fork, forkOwner(10*ms, "child"), forkCount(20*ms, 10)},
			[2]int64{3, 43}, [2]int64{2, 32}, [2]int64{1, 11}},
		{"own marker, then an own response equal to the parent's last record",
			parent, []string{fork, forkOwner(10*ms, "child"), forkCount(20*ms, 20)},
			[2]int64{3, 53}, [2]int64{2, 32}, [2]int64{1, 21}},
		{"own marker between a copy and an own response that continues the match",
			parent, []string{fork, forkOwner(10*ms, "parent"), forkCount(20*ms, 10), forkOwner(30*ms, "child"), forkCount(40*ms, 20)},
			[2]int64{3, 53}, [2]int64{2, 32}, [2]int64{1, 21}},
		{"own typed usage record and its notice",
			parent, []string{fork,
				forkLine(10*ms, "token_usage_record", `{"thread_id":"child","response_id":"resp_own","usage":{"input_tokens":10,"output_tokens":1}}`), forkCount(20*ms, 10)},
			[2]int64{3, 43}, [2]int64{2, 32}, [2]int64{1, 11}},
		{"own compaction response, then an own response",
			parent, []string{fork,
				forkLine(10*ms, "token_usage_record", `{"thread_id":"child","response_id":"resp_own","usage":{"input_tokens":50,"output_tokens":1}}`),
				forkLine(10*ms, "compacted", `{"compaction_response_id":"resp_own"}`), forkCount(20*ms, 10)},
			[2]int64{4, 94}, [2]int64{2, 32}, [2]int64{2, 62}},
		{"own burst after the marker, no parent match",
			parent, []string{fork, forkOwner(10*ms, "child"), forkCount(20*ms, 40), forkCount(30*ms, 50)},
			[2]int64{4, 124}, [2]int64{2, 32}, [2]int64{2, 92}},
		{"burst before the own marker without a parent match stays counted",
			parent, []string{fork, forkCount(10*ms, 40), forkCount(20*ms, 50), forkOwner(30*ms, "child"), forkCount(40*ms, 60)},
			[2]int64{5, 185}, [2]int64{2, 32}, [2]int64{3, 153}},
		{"parent's header copied into the fork",
			parent, []string{fork, forkMeta(5*ms, "parent", "grandparent"), forkCount(10*ms, 10), forkCount(20*ms, 20), forkOwner(30*ms, "child"), forkCount(40*ms, 10)},
			[2]int64{3, 43}, [2]int64{2, 32}, [2]int64{1, 11}},
		{"replay slower than the time bound, then the own marker",
			parent, []string{fork, forkCount(10*ms, 10), forkCount(2010*ms, 20), forkOwner(3*time.Second, "child"), forkCount(4*time.Second, 40)},
			[2]int64{3, 73}, [2]int64{2, 32}, [2]int64{1, 41}},
		{"slow replay between several markers, then own responses with the parent's counters",
			parent, []string{fork, forkOwner(5*ms, "parent"), forkCount(10*ms, 10), forkOwner(2*time.Second, "parent"), forkCount(2010*ms, 20),
				forkOwner(3*time.Second, "child"), forkCount(4*time.Second, 20), forkOwner(5*time.Second, "child"), forkCount(6*time.Second, 10)},
			[2]int64{4, 64}, [2]int64{2, 32}, [2]int64{2, 32}},
		{"slow replay without markers",
			parent, []string{fork, forkCount(10*ms, 10), forkCount(2010*ms, 20), forkCount(4*time.Second, 40)},
			[2]int64{3, 73}, [2]int64{2, 32}, [2]int64{1, 41}},
		{"slow replay, own marker, no own response yet",
			parent, []string{fork, forkCount(10*ms, 10), forkCount(2010*ms, 20), forkOwner(3*time.Second, "child")},
			[2]int64{2, 32}, [2]int64{2, 32}, [2]int64{0, 0}},
		{"slow replay, only the parent's marker so far",
			parent, []string{fork, forkOwner(5*ms, "parent"), forkCount(10*ms, 10), forkCount(2010*ms, 20)},
			[2]int64{2, 32}, [2]int64{2, 32}, [2]int64{0, 0}},
		{"slow replay of the parent's suffix, then the own marker",
			parent, []string{fork, forkCount(2010*ms, 20), forkOwner(3*time.Second, "child"), forkCount(4*time.Second, 40)},
			[2]int64{3, 73}, [2]int64{2, 32}, [2]int64{1, 41}},
		{"slow copies between the parent's and the own marker, no parent match",
			parent, []string{fork, forkOwner(5*ms, "parent"), forkCount(10*ms, 50), forkCount(2010*ms, 60), forkOwner(3*time.Second, "child"), forkCount(4*time.Second, 40)},
			[2]int64{3, 73}, [2]int64{2, 32}, [2]int64{1, 41}},
		{"unmatched usage with only the parent's marker stays counted",
			parent, []string{fork, forkOwner(5*ms, "parent"), forkCount(2010*ms, 50)},
			[2]int64{3, 83}, [2]int64{2, 32}, [2]int64{1, 51}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			day, parentUsed, childUsed := forkUsage(t, tc.parent, tc.child)
			if day != tc.day || parentUsed != tc.parentUsed || childUsed != tc.childUsed {
				t.Fatalf("[responses tokens]: day %v, parent %v, child %v; want %v, %v, %v", day, parentUsed, childUsed, tc.day, tc.parentUsed, tc.childUsed)
			}
		})
	}
}

// Forks that carry the parent's header can write equal responses at the same instant. Each belongs
// to the thread that recorded it; a copy no thread claims is still the same response.
func TestAccountingForkSiblingsKeepOwnResponses(t *testing.T) {
	file := func(session, header, owner string) usageFile {
		p := newAccountingParser("codex", session)
		lines := []string{forkMeta(0, session, "parent"), forkMeta(0, header, "")}
		if session == header {
			lines = lines[1:]
		}
		if owner != "" {
			lines = append(lines, forkOwner(0, owner))
		}
		for _, line := range append(lines, forkCount(time.Minute, 10)) {
			p.line(0, 0, []byte(line))
		}
		return usageFile{Source: "codex", Session: usageHash(p.session), Parent: p.parent, Started: p.started, Ownership: ownershipRead, Records: p.records}
	}
	first, second := file("first", "parent", "first"), file("second", "parent", "second")
	copied := first
	copied.Records = append([]usageRecord(nil), first.Records...)
	root := file("parent", "parent", "")
	unclaimed := file("unclaimed", "parent", "")
	for _, tc := range []struct {
		name  string
		files map[string]usageFile
		want  map[string]int
	}{
		{"siblings", map[string]usageFile{"a": first, "b": second}, map[string]int{"a": 1, "b": 1}},
		{"parent without markers", map[string]usageFile{"a": root, "b": second}, map[string]int{"a": 1, "b": 1}},
		{"two logs of one thread", map[string]usageFile{"a": first, "b": copied}, map[string]int{"a": 1}},
		{"unclaimed copy read first", map[string]usageFile{"a": unclaimed, "b": first, "c": second}, map[string]int{"b": 1, "c": 1}},
		{"unclaimed copy read last", map[string]usageFile{"a": first, "b": second, "c": unclaimed}, map[string]int{"a": 1, "b": 1}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cache := t.TempDir()
			if err := os.MkdirAll(filepath.Dir(accountingPath(cache)), 0o700); err != nil {
				t.Fatal(err)
			}
			if err := saveAccounting(cache, accountingLedger{Version: 1, Files: tc.files}); err != nil {
				t.Fatal(err)
			}
			rows, _, sessions := accountingRowsBySession(cache)
			requests, want := 0, 0
			for _, r := range rows {
				requests += r.ObservedRequests
			}
			for key := range tc.files {
				want += tc.want[key]
				if len(sessions[key]) != tc.want[key] {
					t.Errorf("log %s has %d responses, want %d", key, len(sessions[key]), tc.want[key])
				}
			}
			if requests != want {
				t.Errorf("daily responses = %d, want %d", requests, want)
			}
		})
	}
}

// The one-pass match finds what comparing every length finds, also when counters repeat.
func TestAccountingForkMatchesLongestReplay(t *testing.T) {
	random := rand.New(rand.NewSource(1))
	for range 5000 {
		usage := func(n int, at time.Time, step time.Duration) (records []usageRecord, inputs []int64) {
			for i := range n {
				input := int64(1 + random.Intn(2))
				inputs = append(inputs, input)
				records = append(records, usageRecord{At: at.Add(time.Duration(i) * step), usageBuckets: usageBuckets{Input: input}})
			}
			return records, inputs
		}
		history, parent := usage(random.Intn(9), forkAt.Add(-time.Hour), time.Minute)
		replay, child := usage(1+random.Intn(9), forkAt, time.Millisecond)
		want := 0
		for n := 1; n <= min(len(parent), len(child)); n++ {
			if slices.Equal(child[:n], parent[:n]) || slices.Equal(child[:n], parent[len(parent)-n:]) {
				want = n
			}
		}
		f := usageFile{Source: "codex", Session: "child", Parent: "parent", Started: forkAt, Ownership: ownershipRead, Records: replay}
		l := accountingLedger{Files: map[string]usageFile{"p": {Source: "codex", Session: "parent", Records: history}}}
		if got := len(replay) - len(withoutForkReplay(f, l)); got != want {
			t.Fatalf("parent %v, child %v: %d records taken as replay, want %d", parent, child, got, want)
		}
	}
}

func reviewRollout(id string, start time.Duration, lines ...string) []string {
	return append([]string{forkMeta(start, id, "parent"), forkLine(start, "turn_context", autoReviewCfg)}, lines...)
}

func reviewCount(at time.Duration, total int) string {
	return forkLine(at, "event_msg", fmt.Sprintf(`{"type":"token_count","info":{"total_token_usage":{"input_tokens":%d,"output_tokens":%d},"last_token_usage":{"input_tokens":10,"output_tokens":1}}}`, total, total/10))
}

func TestAccountingReviewSiblingReplay(t *testing.T) {
	first := reviewRollout("first", 0,
		forkRecord(time.Second, "r1", "first", 10), reviewCount(2*time.Second, 10))
	second := reviewRollout("second", 3*time.Second,
		reviewCount(4*time.Second, 10),
		forkRecord(5*time.Second, "r2", "second", 10), reviewCount(6*time.Second, 20))
	day, a, b := forkUsage(t, first, second)
	if day != [2]int64{2, 22} || a != [2]int64{1, 11} || b != [2]int64{1, 11} {
		t.Fatalf("requests and tokens for day, first review, second review = %v, %v, %v", day, a, b)
	}
}

func TestAccountingReviewIndependentCounts(t *testing.T) {
	const sec = time.Second
	first := reviewRollout("first", 0, forkRecord(sec, "r1", "first", 10), reviewCount(2*sec, 20))
	head := reviewCount(4*sec, 20)
	for _, tc := range []struct {
		name   string
		second []string
		want   int64
	}{
		{"inherited snapshot alone", reviewRollout("second", 3*sec, head), 0},
		{"same time", reviewRollout("second", 0, reviewCount(2*sec, 20)), 1},
		{"different cumulative counters", reviewRollout("second", 3*sec, reviewCount(4*sec, 30)), 1},
		{"different parent", append([]string{forkMeta(3*sec, "second", "other")}, reviewRollout("second", 3*sec, head)[1:]...), 1},
		{"same thread", reviewRollout("first", 3*sec, head), 1},
		{"identified request", reviewRollout("second", 3*sec, forkRecord(3*sec, "r2", "second", 10), head), 1},
		{"request boundary", reviewRollout("second", 3*sec, forkLine(3*sec, "event_msg", `{"type":"user_message"}`), head), 1},
		{"next request starts a new total", reviewRollout("second", 3*sec, head, forkRecord(5*sec, "r2", "second", 10), reviewCount(6*sec, 10)), 2},
		{"other model", []string{forkMeta(3*sec, "second", "parent"), forkLine(3*sec, "turn_context", `{"model":"gpt-5"}`), head}, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, _, got := forkUsage(t, first, tc.second)
			if got != [2]int64{tc.want, 11 * tc.want} {
				t.Fatalf("second review requests and tokens = %v, want %d requests", got, tc.want)
			}
		})
	}
}
