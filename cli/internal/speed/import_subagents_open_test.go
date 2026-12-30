// SPDX-License-Identifier: MIT
package speed

import (
	"bytes"
	"compress/gzip"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// openImport is a home whose Claude Code logs can be unreadable or gone between two imports. All its
// responses are older than the 35 days of the response accounting, which therefore cannot help.
type openImport struct {
	*fixture
	adm     *consent.Admission
	project string
}

func newOpenImport(t *testing.T) *openImport {
	f := newFixture(t)
	grantLocalHistory(t)
	a := consent.Capture()
	seedPerf(t, f.cache, t0)
	t.Cleanup(func() { importOpen = os.Open })
	return &openImport{f, &a, filepath.Join(f.claude, "projects", canaryPath)}
}

// log writes a subagent's or, without a session's folder, a main log. at counts in days from t0.
func (o *openImport) log(name string, rows ...agentRow) string {
	o.t.Helper()
	path := filepath.Join(o.project, name)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		o.t.Fatal(err)
	}
	var lines []string
	for _, r := range rows {
		if r.session == "" {
			r.session = "s"
		}
		r.at = r.at*int(dayS) + int(t0.Sub(copiesNow).Seconds())
		lines = append(lines, r.line())
	}
	writeLines(o.t, path, lines...)
	os.Chtimes(path, o.now, o.now)
	return path
}

func (o *openImport) read(days int, blocked ...string) {
	o.t.Helper()
	importOpen = func(p string) (*os.File, error) {
		if slices.Contains(blocked, p) {
			return nil, os.ErrPermission
		}
		return os.Open(p)
	}
	o.run(days, o.adm)
}

func (o *openImport) gone(paths ...string) {
	o.t.Helper()
	for _, p := range paths {
		if err := os.Remove(p); err != nil {
			o.t.Fatal(err)
		}
	}
}

func (o *openImport) want(when string, requests int, output int64) {
	o.t.Helper()
	l, ok := LoadImported(o.cache)
	if !ok {
		o.t.Fatal("imported history unreadable")
	}
	n, out := 0, int64(0)
	for _, r := range l.Rows {
		if subagentImport(&r) {
			n, out = n+r.ObservedRequests, out+r.ObservedOutputTokens
			if want := int64(100 * r.ObservedRequests); r.InputTokens == nil || *r.InputTokens != want {
				o.t.Errorf("%s: %s holds %v input tokens, want %d", when, r.Day, r.InputTokens, want)
			}
		}
	}
	if n != requests || out != output {
		o.t.Errorf("%s: %d requests, %d output; want %d, %d", when, n, out, requests, output)
	}
}

func (o *openImport) settled(when string, want bool) {
	o.t.Helper()
	l, _ := LoadImported(o.cache)
	_, err := os.Stat(openSubagentsPath(o.cache))
	if c := l.Coverage[toolid.ClaudeCodeSource]; c.Subagents != want || (c.SubagentsOpen == "") != want || os.IsNotExist(err) != want {
		o.t.Errorf("%s: settled should be %t: %+v, records %v", when, want, c, err)
	}
}

func side(id, request string, at, output int) agentRow {
	return agentRow{side: true, id: id, request: request, at: at, input: 100, output: output}
}

func TestRetryKeepsSubagentsWhoseLogIsGone(t *testing.T) {
	o := newOpenImport(t)
	o.log("s.jsonl", agentRow{id: "msg_0", request: "r0", at: -41, input: 100, output: 1})
	a := o.log("s/subagents/agent-a.jsonl", side("msg_a", "ra", -40, 7), side("msg_both", "rb", -40, 20))
	b := o.log("s/subagents/agent-b.jsonl", side("msg_b", "rc", -40, 300), side("msg_both", "rb", -40, 20), side("msg_b2", "rd", -39, 4000))
	o.read(60, b)
	o.want("b unreadable", 2, 27)
	o.settled("b unreadable", false)
	o.read(60, b)
	o.want("b still unreadable", 2, 27)
	o.gone(a)
	o.read(60, b)
	o.want("a gone, b unreadable", 2, 27)
	for _, when := range []string{"b readable", "imported again"} {
		o.read(60)
		o.want(when, 4, 4327)
		o.settled(when, true)
	}
}

// The log that becomes readable repeats a main response whose transcript is gone by then.
func TestRetryKnowsTheCopiesOfALogThatIsGone(t *testing.T) {
	o := newOpenImport(t)
	main := o.log("s.jsonl", agentRow{id: "msg_1", request: "r1", at: -41, input: 100, output: 50})
	b := o.log("s/subagents/agent-b.jsonl", side("msg_1", "r2", -40, 50), side("msg_2", "r3", -40, 7))
	o.read(60, b)
	o.want("b unreadable", 0, 0)
	o.gone(main)
	o.read(60)
	o.want("b readable", 1, 7)
	o.settled("b readable", true)
}

// A wider import that leaves a log open touches only the time it added.
func TestOpenRangeLeavesEarlierDaysAlone(t *testing.T) {
	o := newOpenImport(t)
	o.log("s.jsonl", agentRow{id: "msg_0", request: "r0", at: -41, input: 100, output: 1})
	a := o.log("s/subagents/agent-a.jsonl", side("msg_a", "ra", -40, 7))
	o.log("s/subagents/agent-d.jsonl", side("msg_d", "rd", -39, 20)) // stays readable
	o.read(60)
	o.want("first import", 2, 27)
	o.gone(a)
	b := o.log("s/subagents/agent-b.jsonl", side("msg_b", "rb", -80, 300))
	c := o.log("s/subagents/agent-c.jsonl", side("msg_c", "rc", -80, 4000))
	o.read(120, b)
	o.want("wider import, b unreadable", 3, 4027)
	o.gone(c)
	o.read(120)
	o.want("b readable", 4, 4327)
	o.settled("b readable", true)
}

// Without the kept records, as after an older version wrote the span, a day keeps the larger count.
func TestRescanWithoutRecordsKeepsTheLargerDay(t *testing.T) {
	o := newOpenImport(t)
	o.log("s.jsonl", agentRow{id: "msg_0", request: "r0", at: -41, input: 100, output: 1})
	a := o.log("s/subagents/agent-a.jsonl", side("msg_a", "ra", -40, 7), side("msg_a2", "ra2", -40, 20))
	o.log("s/subagents/agent-b.jsonl", side("msg_b", "rb", -40, 300), side("msg_b2", "rb2", -39, 4000))
	o.read(60)
	o.want("first import", 4, 4327)
	o.gone(a)
	for _, version := range []int{responseAccounting, importAccounting} {
		l, _ := LoadImported(o.cache)
		c := l.Coverage[toolid.ClaudeCodeSource]
		c.Subagents, c.AccountingVersion = false, version
		l.Coverage[toolid.ClaudeCodeSource] = c
		if err := writeImported(o.cache, l); err != nil {
			t.Fatal(err)
		}
		o.read(60)
		o.want(fmt.Sprint("version ", version), 4, 4327)
		o.settled(fmt.Sprint("version ", version), true)
	}
}

// Removing or clearing the history takes the kept records with it.
func TestOpenRecordsGoWithTheHistory(t *testing.T) {
	for name, erase := range map[string]func(o *openImport) error{
		"remove": func(o *openImport) error { return RemoveImportedUnder(o.cache, *o.adm) },
		"forget": func(o *openImport) error { return ForgetAccountingLocked(o.cache, "claude") },
	} {
		t.Run(name, func(t *testing.T) {
			o := newOpenImport(t)
			o.log("s/subagents/agent-a.jsonl", side("msg_a", "ra", -40, 7))
			b := o.log("s/subagents/agent-b.jsonl", side("msg_b", "rb", -40, 300))
			o.read(60, b)
			o.settled("b unreadable", false)
			if err := ForgetAccountingLocked(o.cache, "codex"); err != nil {
				t.Fatal(err)
			}
			if _, err := os.Stat(openSubagentsPath(o.cache)); err != nil {
				t.Fatal("clearing another tool removed the records")
			}
			if err := erase(o); err != nil {
				t.Fatal(err)
			}
			if _, err := os.Stat(openSubagentsPath(o.cache)); !os.IsNotExist(err) {
				t.Fatalf("the records are still there: %v", err)
			}
		})
	}
}

// openText is the stored form of the kept records.
func (o *openImport) openText() string {
	o.t.Helper()
	b, err := os.ReadFile(openSubagentsPath(o.cache))
	if err != nil {
		o.t.Fatal(err)
	}
	z, err := gzip.NewReader(bytes.NewReader(b))
	if err != nil {
		o.t.Fatal(err)
	}
	if b, err = io.ReadAll(z); err != nil {
		o.t.Fatal(err)
	}
	return string(b)
}

// The kept records name a log by its key only: no home folder, project folder or session.
func TestOpenRecordsHoldNoPath(t *testing.T) {
	o := newOpenImport(t)
	const session = "canary-session-name"
	main := o.log(session+".jsonl", agentRow{session: session, id: "msg_0", request: "r0", at: -41, input: 100, output: 1})
	a, b := side("msg_a", "ra", -40, 7), side("msg_b", "rb", -40, 300)
	a.session, b.session = session, session
	agent := o.log(session+"/subagents/agent-a.jsonl", a)
	blocked := o.log(session+"/subagents/agent-b.jsonl", b)
	o.read(60, blocked)
	text := o.openText()
	for _, raw := range []string{o.claude, filepath.Dir(o.claude), canaryPath, session, "agent-a", ".jsonl", "msg_a"} {
		if strings.Contains(text, raw) {
			t.Errorf("the kept records hold %q", raw)
		}
	}
	for _, path := range []string{main, agent} {
		if !strings.Contains(text, fileKey(path)) {
			t.Errorf("the kept records lack the key of %s", filepath.Base(path))
		}
	}
}

// A build of this change before its release stored paths. The live reader removes that file, and an
// import does not use it.
func TestOpenRecordsWithPathsAreRemoved(t *testing.T) {
	o := newOpenImport(t)
	o.log("s/subagents/agent-a.jsonl", side("msg_a", "ra", -40, 7))
	b := o.log("s/subagents/agent-b.jsonl", side("msg_b", "rb", -40, 300))
	o.read(60, b)
	observe := func() {
		t.Helper()
		if err := observeAccounting(o.cache, toolid.ClaudeCodeSource, "", nil, o.now); err != nil {
			t.Fatal(err)
		}
	}
	observe()
	text := o.openText() // the present form stays
	var old bytes.Buffer
	z := gzip.NewWriter(&old)
	fmt.Fprint(z, strings.Replace(text, `{"version":2,`, `{"version":1,`, 1))
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(openSubagentsPath(o.cache), old.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	l, _ := LoadImported(o.cache)
	if loadOpenSubagents(o.cache, l.Coverage[toolid.ClaudeCodeSource]) != nil {
		t.Error("the old form is still used")
	}
	observe()
	if _, err := os.Stat(openSubagentsPath(o.cache)); !os.IsNotExist(err) {
		t.Fatalf("the old form is still there: %v", err)
	}
	o.read(60)
	o.want("both logs readable", 2, 307)
	o.settled("both logs readable", true)
}

// A bounded import lists a recent subagent's log but not its session's older transcript. The transcript
// is still read to tell a copy from a request, and gives no usage or row of its own.
func TestBoundedImportKnowsCopiesOfAnOlderTranscript(t *testing.T) {
	start := func(t *testing.T) (o *openImport, main string) {
		o = newOpenImport(t)
		main = o.log("s.jsonl", agentRow{id: "msg_1", request: "r1", at: -38, input: 100, output: 50})
		old := o.now.AddDate(0, 0, -40)
		if err := os.Chtimes(main, old, old); err != nil {
			t.Fatal(err)
		}
		o.log("s/subagents/agent-a.jsonl", side("msg_1", "r2", -1, 50), side("msg_2", "r3", -1, 7))
		return o, main
	}
	// want counts all rows, so that one of the original would show, and what the accounting took over.
	want := func(o *openImport, requests int, output int64) {
		o.t.Helper()
		o.want("subagents", requests, output)
		l, _ := LoadImported(o.cache)
		if n, out := total(l, toolid.ClaudeCodeSource); n != requests || out != output {
			o.t.Errorf("all rows: %d requests, %d output; want %d, %d", n, out, requests, output)
		}
		if n, out := (subagentLogs{t: o.t, cache: o.cache}).accounted(); n != requests || out != output {
			o.t.Errorf("accounting: %d requests, %d output; want %d, %d", n, out, requests, output)
		}
	}
	t.Run("older transcript", func(t *testing.T) {
		o, _ := start(t)
		for range 2 {
			o.read(30)
			want(o, 1, 7)
			o.settled("transcript read", true)
		}
	})
	t.Run("transcript deleted", func(t *testing.T) {
		o, main := start(t)
		o.gone(main)
		o.read(30)
		want(o, 2, 57) // nothing proves the copy
		o.settled("transcript deleted", true)
		if l, _ := LoadImported(o.cache); !l.Coverage[toolid.ClaudeCodeSource].Complete {
			t.Error("the import is not complete")
		}
	})
	t.Run("transcript unreadable at first", func(t *testing.T) {
		o, main := start(t)
		o.read(30, main)
		o.settled("transcript unreadable", false)
		o.read(30)
		o.want("transcript readable", 1, 7)
		o.settled("transcript readable", true)
	})
}
