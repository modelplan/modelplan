// SPDX-License-Identifier: MIT
package speed

import (
	"fmt"
	"slices"
	"testing"
	"time"
)

// forkLog is a synthetic rollout as one read of it is stored.
func forkLog(lines ...string) usageFile {
	p := newAccountingParser("codex", "file")
	for _, line := range lines {
		p.line(0, 0, []byte(line))
	}
	return usageFile{Source: "codex", Session: usageHash(p.session), Parent: p.parent, Started: p.started, Ownership: ownershipRead, Records: p.records}
}

func forkRecord(offset time.Duration, id, thread string, input int) string {
	return forkLine(offset, "token_usage_record", fmt.Sprintf(`{"thread_id":%q,"response_id":%q,"usage":{"input_tokens":%d,"output_tokens":1}}`, thread, id, input))
}

// What a fork keeps under the replay rules of ccusage 9ac3e355 (#2741). ccusage 20.1.4 counts the same
// for each of these logs.
func TestAccountingForkReferenceRules(t *testing.T) {
	const ms = time.Millisecond
	header := func(fields string) string {
		return forkLine(0, "session_meta", `{"id":"child",`+fields+`}`)
	}
	fork := forkMeta(0, "child", "parent")
	spawned := header(`"source":{"subagent":{"thread_spawn":{"parent_thread_id":"parent"}}}`)
	parent := []string{forkMeta(-time.Hour, "parent", ""), forkCount(-3*time.Minute, 10), forkCount(-2*time.Minute, 20)}
	with := func(lines ...string) []string { return append(slices.Clone(parent), lines...) }
	replay := []string{forkCount(10*ms, 10), forkCount(20*ms, 20), forkCount(time.Minute, 40)}
	compaction := append(forkCompaction(time.Second, "resp", 30), forkCount(time.Minute, 40))
	for _, tc := range []struct {
		name          string
		parent, child []string
		want          []int64 // input tokens of the responses the fork keeps
	}{
		// A fork with a history_base object copies nothing, whatever its markers say.
		{"history base", parent, append([]string{header(`"forked_from_id":"parent","history_base":{"thread_id":"parent"}`)}, replay...), []int64{10, 20, 40}},
		{"empty history base", parent, append([]string{header(`"forked_from_id":"parent","history_base":{}`)}, replay...), []int64{10, 20, 40}},
		{"history base null", parent, append([]string{header(`"forked_from_id":"parent","history_base":null`)}, replay...), []int64{40}},
		{"history base, not an object", parent, append([]string{header(`"forked_from_id":"parent","history_base":"parent"`)}, replay...), []int64{40}},
		{"history base with another thread's marker", parent, []string{header(`"forked_from_id":"parent","history_base":{}`),
			forkOwner(5*ms, "parent"), forkCount(10*ms, 50), forkOwner(20*ms, "child"), forkCount(time.Minute, 40)}, []int64{50, 40}},

		// The parent's compaction responses, by ID and up to the fork.
		{"compaction before the fork", with(forkCompaction(-time.Minute, "resp", 30)...), append([]string{fork}, compaction...), []int64{40}},
		{"compaction at the fork", with(forkCompaction(0, "resp", 30)...), append([]string{fork}, compaction...), []int64{40}},
		{"compaction after the fork", with(forkCompaction(2*time.Second, "resp", 30)...), append([]string{fork}, compaction...), []int64{30, 40}},
		{"compaction before the fork that the fork names as its own", with(forkCompaction(-time.Minute, "resp", 30)...),
			append([]string{fork, forkOwner(5*ms, "child")}, compaction...), []int64{40}},

		// The parent's usage ends at its first record later than the fork.
		{"parent's prefix ends at the fork", with(forkCount(time.Minute, 30)),
			[]string{fork, forkCount(10*ms, 10), forkCount(20*ms, 20), forkCount(30*ms, 30)}, []int64{30}},
		{"nothing of the parent after its first later record", []string{parent[0], parent[1], forkCount(time.Minute, 90), parent[2], forkCount(-time.Minute, 30)},
			[]string{fork, forkCount(10*ms, 10), forkCount(20*ms, 20), forkCount(30*ms, 30)}, []int64{20, 30}},
		{"fork without a time, parent's suffix", with(forkCount(time.Minute, 30)),
			[]string{`{"type":"session_meta","payload":{"id":"child","forked_from_id":"parent"}}`, forkCount(10*ms, 20), forkCount(20*ms, 30), forkCount(time.Minute, 40)}, []int64{40}},

		// A typed usage record without a thread is a spawned subagent's own, and only a subagent's.
		{"spawned, record without a thread", parent, []string{spawned, forkRecord(100*ms, "resp", "", 10), forkCount(110*ms, 10), forkCount(time.Minute, 20)}, []int64{10, 20}},
		{"spawned, record without a thread after the replay", parent, []string{spawned, forkCount(10*ms, 10), forkRecord(time.Second, "resp", "", 20), forkCount(1100*ms, 20)}, []int64{20}},
		{"spawned, record without a thread proves no copy", parent, []string{spawned, forkOwner(5*ms, "parent"), forkCount(10*ms, 50), forkRecord(time.Second, "resp", "", 10), forkCount(1100*ms, 10)}, []int64{50, 10}},
		{"spawned, settings without a thread", parent, []string{spawned, forkOwner(5*ms, ""), forkCount(10*ms, 10)}, nil},
		{"not spawned, record without a thread", parent, []string{fork, forkRecord(time.Second, "resp", "", 10), forkCount(1100*ms, 10)}, nil},

		// A usage record wrapped in an event is no marker.
		{"wrapped record naming the fork", parent, []string{fork,
			forkLine(time.Second, "event_msg", `{"type":"token_usage_record","thread_id":"child","response_id":"resp","usage":{"input_tokens":10,"output_tokens":1}}`), forkCount(1100*ms, 10)}, nil},
		{"wrapped record naming the parent", parent, []string{fork,
			forkLine(5*ms, "event_msg", `{"type":"token_usage_record","thread_id":"parent","response_id":"resp","usage":{"input_tokens":5,"output_tokens":1}}`),
			forkCount(10*ms, 50), forkOwner(time.Second, "child"), forkCount(time.Minute, 40)}, []int64{50, 40}},

		// Known cost: without the parent's log nothing shows which responses are copies.
		{"copies of a parent that is not stored", []string{forkMeta(-time.Hour, "other", "")}, append([]string{fork}, replay...), []int64{10, 20, 40}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			child := forkLog(tc.child...)
			var got []int64
			for _, r := range withoutForkReplay(child, accountingLedger{Files: map[string]usageFile{"p": forkLog(tc.parent...), "c": child}}) {
				got = append(got, r.Input)
			}
			if !slices.Equal(got, tc.want) {
				t.Fatalf("the fork keeps %v, want %v", got, tc.want)
			}
		})
	}
}

// Before a log's ownership is read, its replay is matched against one parent log: of the same tool,
// and the same one on every run.
func TestAccountingForkUnprovenParentChoice(t *testing.T) {
	parent := func(source string, inputs ...int64) usageFile {
		f := usageFile{Source: source, Session: "parent"}
		for _, n := range inputs {
			f.Records = append(f.Records, usageRecord{At: forkAt.Add(-time.Minute), usageBuckets: usageBuckets{Input: n}})
		}
		return f
	}
	child := parent("codex", 10, 20, 30)
	child.Session, child.Parent, child.Started = "child", "parent", forkAt
	files := map[string]usageFile{"a": parent("claude-code", 10, 20, 30), "b": parent("codex", 10), "c": parent("codex", 10, 20), "d": child}
	for range 100 { // map order differs between runs
		if got := len(withoutForkReplay(child, accountingLedger{Files: files})); got != 2 {
			t.Fatalf("%d responses kept, want 2", got)
		}
	}
}

// A log stored under the older header and marker rules is read once more while it is there.
func TestAccountingForkStoredUnderOlderMarkerRules(t *testing.T) {
	utc(t)
	grantLocalHistory(t)
	cache, dir := t.TempDir(), t.TempDir()
	seedPerf(t, cache, forkAt.Add(-6*time.Hour))
	parentPath, childPath := dir+"/rollout-parent.jsonl", dir+"/rollout-child.jsonl"
	writeLines(t, parentPath, forkMeta(-time.Hour, "parent", ""), forkCount(-3*time.Minute, 10), forkCount(-2*time.Minute, 20))
	writeLines(t, childPath, forkLine(0, "session_meta", `{"id":"child","forked_from_id":"parent","history_base":{}}`), forkCount(time.Second, 10), forkCount(time.Minute, 40))
	now := forkAt.Add(time.Hour)
	observeCx(t, cache, now, parentPath, childPath)
	editStoredLogs(t, cache, func(f map[string]any) {
		delete(f, "markers")
		if f["session"] == usageHash("child") {
			f["parent"] = usageHash("parent")
			for _, r := range f["records"].([]any) {
				delete(r.(map[string]any), "own") // the older rules found no proof in a fork without markers
			}
		}
	})
	responses := func() int {
		_, _, sessions := accountingRowsBySession(cache)
		return len(sessions[fileKey(childPath)])
	}
	if n := responses(); n != 1 {
		t.Fatalf("stored log counts %d responses, want 1", n)
	}
	observeCx(t, cache, now, parentPath, childPath)
	if n := responses(); n != 2 {
		t.Errorf("read again: %d responses, want 2", n)
	}
	reads := liveReads.full.Load() + liveReads.resumed.Load()
	observeCx(t, cache, now, parentPath, childPath)
	if n := liveReads.full.Load() + liveReads.resumed.Load() - reads; n != 0 {
		t.Errorf("unchanged logs were read %d more times", n)
	}
}
