// SPDX-License-Identifier: MIT
package speed

import (
	"fmt"
	"slices"
	"strings"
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

func TestAccountingForkMiddleReplay(t *testing.T) {
	count := func(at time.Duration, total, last int) string {
		return forkLine(at, "event_msg", fmt.Sprintf(`{"type":"token_count","info":{"total_token_usage":{"input_tokens":%d,"output_tokens":%d},"last_token_usage":{"input_tokens":%d,"output_tokens":%d}}}`, total, total/10, last, last/10))
	}
	parent := []string{forkMeta(-time.Hour, "parent", ""), count(-6*time.Minute, 10, 10),
		count(-5*time.Minute, 30, 20), count(-4*time.Minute, 60, 30), count(-3*time.Minute, 100, 40),
		count(-2*time.Minute, 150, 50), count(-time.Minute, 210, 60), count(-time.Second, 280, 70)}
	fork := forkMeta(0, "child", "parent")
	ms := time.Millisecond
	a, b := count(10*ms, 30, 20), count(20*ms, 60, 30)
	own := count(time.Minute, 100, 40)
	t.Run("stored usage", func(t *testing.T) {
		_, _, child := forkUsage(t, parent, []string{fork, a, b, own})
		if child != [2]int64{1, 44} {
			t.Fatalf("fork requests and tokens %v, want [1 44]", child)
		}
	})
	for _, tc := range []struct {
		name string
		head []string
		want []int64
	}{
		{"one", []string{a}, nil},
		{"two then own", []string{a, b, own}, []int64{40}},
		{"four", []string{a, b, count(30*ms, 100, 40), count(40*ms, 150, 50)}, nil},
		{"five", []string{a, b, count(30*ms, 100, 40), count(40*ms, 150, 50), count(50*ms, 210, 60)}, []int64{20, 30, 40, 50, 60}},
		{"same deltas", []string{count(10*ms, 20, 20), count(20*ms, 50, 30)}, []int64{20, 30}},
		{"different output totals", []string{strings.Replace(a, `"output_tokens":3`, `"output_tokens":4`, 1)}, []int64{20}},
		{"missing totals", []string{forkCount(10*ms, 20), forkCount(20*ms, 30)}, []int64{20, 30}},
		{"different successor", []string{a, b, count(time.Minute, 90, 40)}, []int64{20, 30, 40}},
		{"gap", []string{a, count(20*ms, 100, 40)}, []int64{20, 40}},
		{"ambiguous position", []string{a}, []int64{20}},
		{"parent after fork", []string{a}, []int64{20}},
		{"outside burst", []string{a, count(10*ms+time.Second, 60, 30)}, []int64{30}},
		{"marker", []string{a, b, forkOwner(30*ms, "child"), own}, []int64{20, 30, 40}},
		{"foreign marker", []string{forkOwner(5*ms, "parent"), a, b}, []int64{20, 30}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			child := forkLog(append([]string{fork}, tc.head...)...)
			files := map[string]usageFile{"p": forkLog(parent...), "c": child}
			switch tc.name {
			case "ambiguous position":
				files["p"] = forkLog(append(parent, count(-time.Millisecond, 30, 20), count(0, 80, 50))...)
			case "parent after fork":
				files["p"] = forkLog(parent[0], parent[1], count(time.Minute, 30, 20), parent[3])
			}
			var got []int64
			for _, r := range withoutForkReplay(child, accountingLedger{Files: files}) {
				got = append(got, r.Input)
			}
			if !slices.Equal(got, tc.want) {
				t.Fatalf("the fork keeps %v, want %v", got, tc.want)
			}
		})
	}
}

// What a fork keeps under the replay rules of ccusage 9ac3e355 (#2741). Each case was derived from that
// commit's source: observe_marker and resolve_leading (parser/replay_filter.rs), ownership_marker
// (parser.rs), replay_prefix, is_replayed_compaction and session_metadata_from_line (replay.rs). The whole
// program was not built at that commit; its published release 20.1.4 counts the same for each log here.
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
	// A local compaction: its response record, the count that repeats it, then the marker.
	paired := func(at time.Duration) []string {
		lines := forkCompaction(at, "resp", 30)
		return []string{lines[0], forkCount(at+200*ms, 30), lines[1]}
	}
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
		{"compaction the parent paired with its count", with(paired(-time.Minute)...), append([]string{fork}, compaction...), []int64{40}},
		{"compaction recorded before the fork and counted after it", with(paired(-100 * ms)...), append([]string{fork}, compaction...), []int64{40}},
		{"compaction the parent paired after the fork", with(paired(2 * time.Second)...), append([]string{fork}, compaction...), []int64{30, 40}},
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

		{"spawned, record with a blank thread", parent, []string{spawned, forkRecord(100*ms, "resp", " ", 10), forkCount(110*ms, 10)}, []int64{10}},

		// The first line is the header, with or without an ID.
		{"header after another line", parent, append([]string{forkLine(0, "turn_context", `{"model":"gpt-5"}`), fork}, replay...), []int64{10, 20, 40}},
		{"header without an ID, then the parent's", parent, append([]string{forkLine(0, "session_meta", `{"forked_from_id":"parent"}`), forkMeta(0, "parent", "grandparent")}, replay...), []int64{40}},
		{"header without an ID, spawned, record without a thread", parent, []string{forkLine(0, "session_meta", `{"source":{"subagent":{"thread_spawn":{"parent_thread_id":"parent"}}}}`),
			forkCount(10*ms, 10), forkRecord(100*ms, "resp", "", 20), forkCount(110*ms, 20)}, []int64{20}},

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

// The fork rule for every short rollout, as ccusage 9ac3e355 documents and tests it
// (filter_follows_the_documented_fork_rule_for_every_short_rollout in parser/replay_filter/tests.rs):
// the same lines, parents and values, read here through the parser and the stored records.
func TestAccountingForkEveryShortRollout(t *testing.T) {
	const count, ownSettings, foreignSettings, ownRecord, untaggedRecord = 'c', 's', 'f', 'r', 'u'
	parents := map[string][]int{"missing": nil, "unrelated": {7, 14, 21}, "prefix": {100, 101, 102}, "suffix": {99, 100, 101}}
	copies := map[string]int{"prefix": 3, "suffix": 2}
	logs := map[string]usageFile{}
	for name, inputs := range parents {
		lines := []string{forkMeta(-time.Hour, "parent", "")}
		for i, n := range inputs {
			lines = append(lines, forkCount(time.Duration(i-10)*time.Minute, n))
		}
		if name != "missing" {
			logs[name] = forkLog(lines...)
		}
	}
	check := func(rollout, parent string, spawned, known bool) {
		header := `"forked_from_id":"parent"`
		if spawned {
			header = `"source":{"subagent":{"thread_spawn":{"parent_thread_id":"parent"}}}`
		}
		if known {
			header += `,"id":"child"`
		}
		lines := []string{forkLine(0, "session_meta", "{"+header+"}")}
		// The rule: the first proof of ownership, a usage record, resolves the replay. The window it leaves
		// ends at the fork's first own marker.
		resolved, boundary, foreign := len(rollout), -1, -1
		for i, l := range rollout {
			own := known && (l == ownSettings || l == ownRecord)
			if own && boundary < 0 {
				boundary = i
			}
			if known && l == foreignSettings && foreign < 0 && boundary < 0 {
				foreign = i
			}
			if known && l == ownRecord || spawned && l == untaggedRecord {
				resolved = i
				break
			}
		}
		end := boundary
		if boundary < 0 {
			end = resolved
		}
		type used struct{ line, input int }
		var usage []used
		var window []int
		plain := 0
		for i, l := range rollout {
			at, id := time.Duration(i+1)*time.Second, fmt.Sprint("r", i)
			switch l {
			case count:
				n := 1000 + i
				if plain < copies[parent] {
					n = 100 + plain
				}
				plain++
				usage = append(usage, used{i, n})
				lines = append(lines, forkCount(at, n))
			case ownRecord:
				usage = append(usage, used{i, 5000 + i})
				lines = append(lines, forkRecord(at, id, "child", 5000+i), forkCount(at, 5000+i))
			case ownSettings:
				lines = append(lines, forkOwner(at, "child"))
			case foreignSettings:
				lines = append(lines, forkOwner(at, "parent"))
			case untaggedRecord:
				lines = append(lines, forkLine(at, "token_usage_record", `{}`))
			}
		}
		for _, u := range usage {
			if u.line < end {
				window = append(window, u.input)
			}
		}
		matched, from := 0, parents[parent]
		for n := range min(len(from), len(window)) + 1 {
			if slices.Equal(from[:n], window[:n]) || slices.Equal(from[len(from)-n:], window[:n]) {
				matched = n
			}
		}
		var want, got []int
		for i, u := range usage {
			copied := boundary >= 0 && foreign >= 0 && foreign < u.line && u.line < boundary
			if !(u.line < end && i < matched) && !copied {
				want = append(want, u.input)
			}
		}
		child := forkLog(lines...)
		files := map[string]usageFile{"c": child}
		if log, stored := logs[parent]; stored {
			files["p"] = log
		}
		for _, r := range withoutForkReplay(child, accountingLedger{Files: files}) {
			got = append(got, int(r.Input))
		}
		if !slices.Equal(got, want) {
			t.Errorf("rollout %q, parent %s, spawned %v, ID known %v: the fork keeps %v, want %v", rollout, parent, spawned, known, got, want)
		}
	}
	rollouts := []string{""}
	for from := 0; len(rollouts) < 1+5+25+125+625; {
		for _, r := range rollouts[from:] {
			from++
			for _, l := range []rune{count, ownSettings, foreignSettings, ownRecord, untaggedRecord} {
				rollouts = append(rollouts, r+string(l))
			}
		}
	}
	for _, r := range rollouts {
		for parent := range parents {
			for _, spawned := range []bool{false, true} {
				check(r, parent, spawned, false)
				check(r, parent, spawned, true)
			}
		}
	}
}

func TestAccountingForkRotatedRolloutName(t *testing.T) {
	const thread, rollout = "019a0000-0000-7000-8000-00000000000c", "019a0000-0000-7000-8000-000000000003"
	for name, want := range map[string]bool{
		"rollout-2026-11-16T12-00-00-" + thread + "_" + rollout + ".jsonl":     true,
		"rollout-2026-11-16T12-00-00-" + thread + "_" + rollout + ".jsonl.zst": true,
		"rollout-2026-11-16T12-00-00-" + thread + ".jsonl":                     false,
		"rollout-2026-11-16T12-00-00-" + thread + "_" + thread + ".jsonl":      false,
		"rollout-2026-11-16T12-00-00-" + rollout + "_" + thread + ".jsonl":     false,
		"rollout-2026-11-16T12-00-00-" + thread + "_1.jsonl":                   false,
		"rollout-backup-" + thread + "_" + rollout + ".jsonl":                  false,
		"backup-" + thread + "_" + rollout + ".jsonl":                          false,
		"rollout-2026-11-16T12-00-00-" + thread + "_" + rollout + ".jsonl.bak": false,
	} {
		if got := isRotatedRollout(name, thread); got != want {
			t.Errorf("%s: rotated = %v, want %v", name, got, want)
		}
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
