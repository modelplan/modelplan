// SPDX-License-Identifier: MIT
package speed

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

func TestClaudeSubagentOf(t *testing.T) {
	for path, want := range map[string]string{
		"/h/.claude/projects/p/s/subagents/agent-a.jsonl":                        "/h/.claude/projects/p/s.jsonl",
		"/h/.claude/projects/p/s/subagents/workflows/wf_1/agent-a.jsonl":         "/h/.claude/projects/p/s.jsonl",
		"/h/.claude/projects/p/s.jsonl":                                          "",
		"/h/projects/x/subagents/y/.claude/projects/p/s.jsonl":                   "",
		"/h/projects/x/subagents/y/.claude/projects/p/s/subagents/agent-a.jsonl": "/h/projects/x/subagents/y/.claude/projects/p/s.jsonl",
	} {
		if got := claudeSubagentOf(toolid.ClaudeCodeSource, filepath.FromSlash(path)); got != filepath.FromSlash(want) {
			t.Errorf("%s belongs to %q, want %q", path, got, want)
		}
		if got := claudeSubagentOf(toolid.Codex, filepath.FromSlash(path)); got != "" {
			t.Errorf("codex: %s belongs to %q", path, got)
		}
	}
}

// subagentLogs is a session with two turns and one request of a subagent, and a reader of them.
type subagentLogs struct {
	t           *testing.T
	cache       string
	main, agent string
}

func newSubagentLogs(t *testing.T) subagentLogs {
	utc(t)
	grantLocalHistory(t)
	dir := filepath.Join(t.TempDir(), "projects", "p")
	l := subagentLogs{t, t.TempDir(), filepath.Join(dir, "s.jsonl"), filepath.Join(dir, "s", "subagents", "agent-a.jsonl")}
	if err := os.MkdirAll(filepath.Dir(l.agent), 0o700); err != nil {
		t.Fatal(err)
	}
	return l
}

func (l subagentLogs) write(path string, at time.Time, rows ...agentRow) {
	l.t.Helper()
	var lines []string
	for _, r := range rows {
		r.session = "s"
		lines = append(lines, r.line())
	}
	writeLines(l.t, path, lines...)
	if err := os.Chtimes(path, at, at); err != nil {
		l.t.Fatal(err)
	}
}

func (l subagentLogs) observe(at time.Time) {
	l.t.Helper()
	if err := ObserveClaude(l.cache, l.main, false, Ingest{}, at); err != nil {
		l.t.Fatal(err)
	}
}

// accounted is the output of the responses the ledger holds, each once.
func (l subagentLogs) accounted() (requests int, output int64) {
	l.t.Helper()
	ledger, ok := loadAccounting(l.cache)
	if !ok {
		l.t.Fatal("unreadable accounting")
	}
	counted, _ := countedResponses(ledger, Cleared{})
	for _, r := range counted {
		requests++
		output += r.Output
	}
	return requests, output
}

func (l subagentLogs) long(day string) (output int64) {
	l.t.Helper()
	long, _ := LoadLong(l.cache)
	for _, d := range long.Subagents {
		if d.Day == day {
			output += d.ObservedOutputTokens
		}
	}
	return output
}

const daySeconds = 24 * 3600

// The hook names the main session's log only. The subagents' logs beside it are read with it, a link
// there is not followed.
func TestHookReadsTheSubagentsOfItsSession(t *testing.T) {
	l := newSubagentLogs(t)
	l.write(l.main, copiesNow, agentRow{id: "msg_1", request: "r1", input: 100, output: 50})
	l.write(l.agent, copiesNow, agentRow{side: true, id: "msg_2", request: "r2", input: 100, output: 7})
	outside := filepath.Join(t.TempDir(), "agent-x.jsonl")
	l.write(outside, copiesNow, agentRow{side: true, id: "msg_3", request: "r3", input: 100, output: 900})
	if err := os.Symlink(outside, filepath.Join(filepath.Dir(l.agent), "agent-x.jsonl")); err != nil {
		t.Fatal(err)
	}
	l.observe(copiesNow)
	if n, out := l.accounted(); n != 2 || out != 57 {
		t.Fatalf("%d requests, %d output; want 2, 57", n, out)
	}
}

// A subagent's log alone makes no session, turn or speed figure.
func TestSubagentLogMakesNoSession(t *testing.T) {
	l := newSubagentLogs(t)
	seedPerf(t, l.cache, copiesNow.Add(-2*time.Hour))
	l.write(l.agent, copiesNow, agentRow{side: true, id: "msg_2", request: "r2", input: 100, output: 7})
	if err := ObserveClaude(l.cache, l.agent, false, Ingest{}, copiesNow); err != nil {
		t.Fatal(err)
	}
	v := view(t, l.cache, copiesNow)
	if len(v.Ledger.Sessions) != 0 || len(v.Ledger.Rows) != 0 || len(v.Ledger.Live) != 0 {
		t.Fatalf("sessions %v, rows %v, live %v", v.Ledger.Sessions, v.Ledger.Rows, v.Ledger.Live)
	}
	if got := v.Usage(nil).Today; got.Total.Total != 107 || got.OtherSessions.Tokens.Total != 107 || got.Sessions != 0 {
		t.Fatalf("usage today %+v", got)
	}
}

// Days that leave the response accounting stay in the long history, once, and the days in it are not
// taken from there.
func TestSubagentDaysOutliveTheAccounting(t *testing.T) {
	l := newSubagentLogs(t)
	seedPerf(t, l.cache, copiesNow.Add(-24*time.Hour))
	l.write(l.main, copiesNow, agentRow{id: "msg_1", request: "r1", input: 100, output: 50})
	l.write(l.agent, copiesNow, agentRow{side: true, id: "msg_2", request: "r2", input: 100, output: 7})
	l.observe(copiesNow)
	today := day(copiesNow)
	byDay := func(at time.Time) (output int64) {
		ledger, _ := LoadPerf(l.cache)
		long, ok := LoadLong(l.cache)
		for _, d := range (PerfView{Ledger: ledger, Long: long, LongOK: ok, OK: true, Recording: true, Now: at}).DailyLong() {
			if d.Day == today && d.Model == "claude-fixture" {
				output += d.ObservedOutputTokens
			}
		}
		return output
	}
	want := byDay(copiesNow)
	if want < 7 || l.long(today) != 0 {
		t.Fatalf("today %d, long history %d", want, l.long(today))
	}
	for _, days := range []int{34, 40, 41, 60} {
		at := copiesNow.AddDate(0, 0, days)
		l.write(l.main, at, agentRow{id: "msg_1", request: "r1", input: 100, output: 50}, agentRow{id: fmt.Sprint("msg_", days), request: "r9", at: days * daySeconds, input: 1, output: 1})
		l.observe(at)
		if got := byDay(at); got != want {
			t.Errorf("%d days later the day holds %d output, want %d", days, got, want)
		}
	}
	if got := l.long(today); got != 7 {
		t.Errorf("long history keeps %d output of the subagent, want 7", got)
	}
}

// A side question repeats the conversation with new times. The copy must not start to count when the
// original leaves the accounting, nor when the original is older than the recording.
func TestSideQuestionDoesNotOutliveItsOriginal(t *testing.T) {
	copyAt := 3 * daySeconds
	rows := func(l subagentLogs) {
		l.write(l.main, copiesNow, agentRow{id: "msg_1", request: "r1", input: 100, output: 50})
		l.write(l.agent, copiesNow.AddDate(0, 0, 3), agentRow{side: true, id: "msg_1", request: "r2", at: copyAt, input: 100, output: 50},
			agentRow{side: true, id: "msg_2", request: "r3", at: copyAt + 1, input: 100, output: 7})
	}
	t.Run("original leaves the accounting", func(t *testing.T) {
		l := newSubagentLogs(t)
		seedPerf(t, l.cache, copiesNow.Add(-24*time.Hour))
		rows(l)
		l.observe(copiesNow.AddDate(0, 0, 3))
		if n, out := l.accounted(); n != 2 || out != 57 {
			t.Fatalf("%d requests, %d output; want 2, 57", n, out)
		}
		l.observe(copiesNow.AddDate(0, 0, 36))
		if n, out := l.accounted(); n != 1 || out != 7 {
			t.Fatalf("after the original left: %d requests, %d output; want 1, 7", n, out)
		}
	})
	t.Run("original older than the recording", func(t *testing.T) {
		l := newSubagentLogs(t)
		seedPerf(t, l.cache, copiesNow.AddDate(0, 0, 2))
		rows(l)
		l.observe(copiesNow.AddDate(0, 0, 3))
		if n, out := l.accounted(); n != 1 || out != 7 {
			t.Fatalf("%d requests, %d output; want 1, 7", n, out)
		}
	})
}

// The main log grows as its original leaves the accounting, while the log with the copy is unchanged or
// gone. Reading the main log again must not lose sight of the original before the copy went with it.
func TestReplayGoesWhenItsTranscriptIsReadAgain(t *testing.T) {
	for _, mainFirst := range []bool{true, false} {
		t.Run(fmt.Sprintf("live, main log first %t", mainFirst), func(t *testing.T) {
			l := newSubagentLogs(t)
			seedPerf(t, l.cache, copiesNow.Add(-24*time.Hour))
			original := agentRow{id: "msg_1", request: "r1", input: 100, output: 50}
			l.write(l.main, copiesNow, original)
			l.write(l.agent, copiesNow.AddDate(0, 0, 3), agentRow{side: true, id: "msg_1", request: "r2", at: 3 * daySeconds, input: 100, output: 50},
				agentRow{side: true, id: "msg_2", request: "r3", at: 3*daySeconds + 1, input: 100, output: 7})
			paths := []string{l.main, l.agent}
			if !mainFirst {
				paths = []string{l.agent, l.main}
			}
			read := func(days, requests int, output int64) {
				t.Helper()
				if err := observeAccounting(l.cache, toolid.ClaudeCodeSource, "", paths, copiesNow.AddDate(0, 0, days)); err != nil {
					t.Fatal(err)
				}
				if n, out := l.accounted(); n != requests || out != output {
					t.Fatalf("day %d: %d requests, %d output; want %d, %d", days, n, out, requests, output)
				}
			}
			read(3, 2, 57)
			l.write(l.main, copiesNow.AddDate(0, 0, 36), original, agentRow{id: "msg_3", request: "r4", at: 36 * daySeconds, input: 1, output: 1})
			read(36, 2, 8)
			read(36, 2, 8)
		})
	}
	// Both records come from an import; then the live reader or a second import reads the main log again.
	for _, live := range []bool{true, false} {
		t.Run(fmt.Sprintf("imported, read again live %t", live), func(t *testing.T) {
			o := newOpenImport(t)
			original := agentRow{id: "msg_1", request: "r1", at: -3, input: 100, output: 50}
			o.log("s.jsonl", original)
			agent := o.log("s/subagents/agent-a.jsonl", side("msg_1", "r2", -1, 50), side("msg_2", "r3", -1, 7))
			o.read(60)
			l := subagentLogs{t: t, cache: o.cache}
			if n, out := l.accounted(); n != 2 || out != 57 {
				t.Fatalf("imported: %d requests, %d output; want 2, 57", n, out)
			}
			o.now = t0.AddDate(0, 0, 32)
			main := o.log("s.jsonl", original, agentRow{id: "msg_3", request: "r4", at: 31, input: 1, output: 1})
			o.gone(agent)
			want := int64(8)
			if live {
				if err := observeAccounting(o.cache, toolid.ClaudeCodeSource, "", []string{main}, o.now); err != nil {
					t.Fatal(err)
				}
			} else {
				led, _ := LoadImported(o.cache)
				c := led.Coverage[toolid.ClaudeCodeSource]
				c.AccountingVersion = responseAccounting
				led.Coverage[toolid.ClaudeCodeSource] = c
				if err := writeImported(o.cache, led); err != nil {
					t.Fatal(err)
				}
				o.read(60)
				want = 7 // the new response is the live reader's
			}
			if _, out := l.accounted(); out != want {
				t.Fatalf("%d output, want %d", out, want)
			}
		})
	}
}

// A subagent's log grows when its session's transcript is no longer there to tell a copy from a request.
// What an earlier read of the log left out stays out, what it kept stays, and the new response counts.
func TestSubagentLogGrowsWithoutItsTranscript(t *testing.T) {
	copied := agentRow{side: true, id: "msg_1", request: "r2", at: 3 * daySeconds, input: 100, output: 50}
	own := agentRow{side: true, id: "msg_2", request: "r3", at: 3*daySeconds + 1, input: 100, output: 7}
	grown := agentRow{side: true, id: "msg_3", request: "r4", at: 37 * daySeconds, input: 100, output: 9}
	start := func(t *testing.T) (subagentLogs, func(days, requests int, output int64, paths ...string)) {
		l := newSubagentLogs(t)
		seedPerf(t, l.cache, copiesNow.Add(-24*time.Hour))
		return l, func(days, requests int, output int64, paths ...string) {
			t.Helper()
			if err := observeAccounting(l.cache, toolid.ClaudeCodeSource, "", paths, copiesNow.AddDate(0, 0, days)); err != nil {
				t.Fatal(err)
			}
			if n, out := l.accounted(); n != requests || out != output {
				t.Fatalf("day %d: %d requests, %d output; want %d, %d", days, n, out, requests, output)
			}
		}
	}
	for _, tc := range []struct {
		name string
		lose func(t *testing.T, main string)
	}{
		{"transcript deleted", func(t *testing.T, main string) {
			if err := os.Remove(main); err != nil {
				t.Fatal(err)
			}
		}},
		{"transcript unreadable", func(t *testing.T, main string) {
			open := importOpen
			t.Cleanup(func() { importOpen = open })
			importOpen = func(path string) (*os.File, error) {
				if path == main {
					return nil, os.ErrPermission
				}
				return open(path)
			}
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			l, read := start(t)
			l.write(l.main, copiesNow, agentRow{id: "msg_1", request: "r1", input: 100, output: 50})
			l.write(l.agent, copiesNow.AddDate(0, 0, 3), copied, own)
			read(3, 2, 57, l.main, l.agent)
			read(36, 1, 7, l.main, l.agent) // the original leaves, and the copy with it
			tc.lose(t, l.main)
			l.write(l.agent, copiesNow.AddDate(0, 0, 37), copied, own, grown)
			read(37, 2, 16, l.agent)
			l.write(l.agent, copiesNow.AddDate(0, 0, 37).Add(time.Minute), copied, own, grown) // read again
			read(37, 2, 16, l.agent)
		})
	}
	t.Run("ordinary log", func(t *testing.T) {
		l, read := start(t)
		first := agentRow{side: true, id: "msg_1", request: "r2", at: 3*daySeconds - 60, input: 100, output: 50}
		l.write(l.agent, copiesNow.AddDate(0, 0, 3), first, own)
		read(3, 2, 57, l.agent)
		l.write(l.agent, copiesNow.AddDate(0, 0, 37), first, own, grown)
		read(37, 3, 66, l.agent)
	})
}

// Only the main session's transcript is left. A progress record marked as a side record is a subagent's too;
// any other side record there is not.
func TestSideRecordsOfTheTranscriptAlone(t *testing.T) {
	for _, tc := range []struct {
		name     string
		progress bool
	}{{"progress record", true}, {"no progress record", false}} {
		t.Run(tc.name, func(t *testing.T) {
			l := newSubagentLogs(t)
			seedPerf(t, l.cache, copiesNow.Add(-2*time.Hour))
			l.write(l.main, copiesNow, agentRow{id: "msg_1", request: "r1", input: 100, output: 50},
				agentRow{side: true, id: "msg_2", request: "r2", input: 100, output: 7, progress: tc.progress})
			l.observe(copiesNow)
			_, _, sessions := accountingRowsBySession(l.cache)
			found := 0
			for _, responses := range sessions {
				for _, r := range responses {
					if r.Buckets.Output != 7 {
						continue
					}
					if found++; r.agent != tc.progress {
						t.Errorf("agent %t, want %t", r.agent, tc.progress)
					}
				}
			}
			if found != 1 {
				t.Errorf("counted %d times: %+v", found, sessions)
			}
		})
	}
}

// Imported subagents' usage grows with the imported range, never by importing again, and goes with
// "Remove imported history".
func TestImportOfSubagentsIsRepeatable(t *testing.T) {
	f := newFixture(t)
	grantLocalHistory(t)
	a := consent.Capture()
	seedPerf(t, f.cache, t0)
	project := filepath.Join(f.claude, "projects", canaryPath)
	line := func(days float64, r agentRow) string {
		r.session, r.at = "s", int(days*dayS)+int(t0.Sub(copiesNow.Add(-time.Hour)).Seconds())
		return r.line()
	}
	writeLines(t, filepath.Join(project, "s.jsonl"),
		append(claudeTurnAt(-20*dayS, "old", "claude-fixture"),
			line(-10, agentRow{id: "msg_1", request: "r1", input: 100, output: 50}))...)
	if err := os.MkdirAll(filepath.Join(project, "s", "subagents"), 0o700); err != nil {
		t.Fatal(err)
	}
	agent := filepath.Join(project, "s", "subagents", "agent-a.jsonl")
	writeLines(t, agent,
		line(-60, agentRow{side: true, id: "msg_2", request: "r2", input: 100, output: 1000}),
		line(-3, agentRow{side: true, id: "msg_1", request: "r3", input: 100, output: 50}), // copies a response before the first range
		line(-2, agentRow{side: true, id: "msg_3", request: "r4", input: 100, output: 7}))
	count := func() (requests int, output int64) {
		l, _ := LoadImported(f.cache)
		for _, r := range l.Rows {
			if subagentImport(&r) {
				if r.Turns != 0 || r.TTFTMs != nil || r.EligibleRequests != 0 {
					t.Errorf("a subagent's row holds speed figures: %+v", r)
				}
				requests, output = requests+r.ObservedRequests, output+r.ObservedOutputTokens
			}
		}
		return requests, output
	}
	for _, step := range []struct {
		days     int
		requests int
		output   int64
	}{{7, 1, 7}, {7, 1, 7}, {30, 1, 7}, {90, 2, 1007}, {90, 2, 1007}} {
		f.run(step.days, &a)
		if n, out := count(); n != step.requests || out != step.output {
			t.Fatalf("%d days: %d requests, %d output; want %d, %d", step.days, n, out, step.requests, step.output)
		}
	}
	l, _ := LoadImported(f.cache)
	if !l.Coverage[toolid.ClaudeCodeSource].Subagents {
		t.Fatal("the span does not say that it covers subagents")
	}
	// An older version's span is read once more for the subagents alone.
	c := l.Coverage[toolid.ClaudeCodeSource]
	c.Subagents = false
	l.Coverage[toolid.ClaudeCodeSource] = c
	kept := l.Rows[:0]
	for _, r := range l.Rows {
		if !subagentImport(&r) {
			kept = append(kept, r)
		}
	}
	l.Rows = kept
	requests, output := total(l, toolid.ClaudeCodeSource)
	if err := writeImported(f.cache, l); err != nil {
		t.Fatal(err)
	}
	f.run(90, &a)
	l, _ = LoadImported(f.cache)
	if n, out := total(l, toolid.ClaudeCodeSource); n != requests+2 || out != output+1007 {
		t.Fatalf("after the update %d requests, %d output; want %d, %d", n, out, requests+2, output+1007)
	}
	// A log that cannot be read leaves the source owed, and the next run counts it once.
	c = l.Coverage[toolid.ClaudeCodeSource]
	c.Subagents = false
	l.Coverage[toolid.ClaudeCodeSource] = c
	if err := writeImported(f.cache, l); err != nil {
		t.Fatal(err)
	}
	open := importOpen
	importOpen = func(path string) (*os.File, error) {
		if path == agent {
			return nil, os.ErrPermission
		}
		return open(path)
	}
	defer func() { importOpen = open }()
	f.run(90, &a)
	if l, _ = LoadImported(f.cache); l.Coverage[toolid.ClaudeCodeSource].Subagents {
		t.Fatal("an unreadable subagent's log counts as read")
	}
	importOpen = open
	f.run(90, &a)
	if n, out := count(); n != 2 || out != 1007 {
		t.Fatalf("after the retry %d requests, %d output; want 2, 1007", n, out)
	}
	if err := RemoveImportedUnder(f.cache, a); err != nil {
		t.Fatal(err)
	}
	if n, _ := count(); n != 0 || accountingImportedOutput(t, f, toolid.ClaudeCodeSource) != 0 {
		t.Fatal("removed imported history still holds subagents' usage")
	}
}

// Two orders in which a progress copy and the full response can stand; ccusage 20.1.7 counts the same.
func TestProgressCopyBetweenTheLinesOfAResponse(t *testing.T) {
	for _, tc := range []struct {
		name        string
		main, agent []agentRow
		output      int64
	}{
		{"progress copy between two lines of the subagent",
			[]agentRow{{id: "msg_1", request: "r1", at: 10, input: 100, output: 1, progress: true}},
			[]agentRow{{side: true, id: "msg_1", request: "r1", input: 100, output: 41}, {side: true, id: "msg_1", request: "r1", at: 20, input: 100, output: 41}}, 41},
		{"a fuller copy without a request ID",
			[]agentRow{{id: "msg_1", request: "r1", at: 10, input: 100, output: 5, progress: true}, {id: "msg_1", at: 20, input: 100, output: 50}},
			[]agentRow{{side: true, id: "msg_1", request: "r1", at: 20, input: 100, output: 43}}, 50},
	} {
		t.Run(tc.name, func(t *testing.T) {
			l := newSubagentLogs(t)
			l.write(l.main, copiesNow, tc.main...)
			l.write(l.agent, copiesNow, tc.agent...)
			l.observe(copiesNow)
			if n, out := l.accounted(); n != 1 || out != tc.output {
				t.Fatalf("%d requests, %d output; want 1, %d", n, out, tc.output)
			}
		})
	}
}

// The main session's progress record can hold as many tokens as the subagent's own, or be all that is
// left. The request stays the subagent's: filed under its session, for the account seen when it was read.
func TestProgressCopyKeepsTheSubagentsAccount(t *testing.T) {
	progress := agentRow{id: "msg_2", request: "r2", input: 100, output: 7, progress: true}
	for _, tc := range []struct {
		name    string
		agent   []agentRow
		account string
	}{
		{"equal output", []agentRow{{side: true, id: "msg_2", request: "r2", input: 100, output: 7}}, "0123456789abcdef"},
		{"less output", []agentRow{{side: true, id: "msg_2", request: "r2", input: 100, output: 3}}, "0123456789abcdef"},
		{"no request ID", []agentRow{{side: true, id: "msg_2", input: 100, output: 7}}, "0123456789abcdef"},
		{"no log of the subagent", nil, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			l := newSubagentLogs(t)
			seedPerf(t, l.cache, copiesNow.Add(-2*time.Hour))
			l.write(l.main, copiesNow, agentRow{id: "msg_1", request: "r1", input: 100, output: 50}, progress)
			if tc.agent != nil {
				l.write(l.agent, copiesNow, tc.agent...)
			}
			if err := ObserveClaude(l.cache, l.main, false, Ingest{Subscription: "0123456789abcdef"}, copiesNow); err != nil {
				t.Fatal(err)
			}
			_, _, sessions := accountingRowsBySession(l.cache)
			found := 0
			for _, r := range sessions[fileKey(l.main)] {
				if r.Buckets.Output != 7 {
					continue
				}
				found++
				if !r.agent || !r.untimed || r.account != tc.account {
					t.Errorf("agent %t, untimed %t, account %q; want a subagent's for %q", r.agent, r.untimed, r.account, tc.account)
				}
			}
			if found != 1 {
				t.Errorf("found %d times under its session: %+v", found, sessions)
			}
		})
	}
}
