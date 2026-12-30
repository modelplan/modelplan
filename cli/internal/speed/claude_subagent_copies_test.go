// SPDX-License-Identifier: MIT
package speed

import (
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// #4282, item 2 of "Wanted": the rules that keep a subagent log's copies apart from its own requests.
// The accounting reads each log here directly, one at a time and in every order.
// The expected counts are those of ccusage 20.1.7 for the same logs.

// agentRow is one synthetic usage record. A side row lies in a log under <session>/subagents.
type agentRow struct {
	session     string
	side        bool
	id, request string
	at          int // seconds after 11:00
	input       int
	output      int
	progress    bool // the main session's progress record of a subagent's response; side marks the message in it
}

func (r agentRow) line() string {
	at := copiesNow.Add(-time.Hour + time.Duration(r.at)*time.Second).Format(time.RFC3339)
	request := ""
	if r.request != "" {
		request = fmt.Sprintf(`"requestId":%q,`, r.request)
	}
	message := fmt.Sprintf(`"timestamp":%q,%s"message":{"id":%q,"model":"claude-fixture","usage":{"input_tokens":%d,"output_tokens":%d}}`, at, request, r.id, r.input, r.output)
	if r.progress {
		if r.side {
			message = `"isSidechain":true,` + message
		}
		return fmt.Sprintf(`{"type":"progress","timestamp":%q,"sessionId":%q,"data":{"type":"agent_progress","message":{"type":"assistant",%s}}}`, at, r.session, message)
	}
	return fmt.Sprintf(`{"type":"assistant","isSidechain":%t,"sessionId":%q,%s}`, r.side, r.session, message)
}

var agentCopyCases = []struct {
	name     string
	rows     []agentRow
	today    []string // what the code before the change counts, over every order of the logs
	want     string
	upstream string // the ccusage commit with the rule
}{
	{"side question with a new request ID and time", []agentRow{
		{session: "s", id: "msg_1", request: "r1", input: 100, output: 50},
		{session: "s", side: true, id: "msg_1", request: "r2", at: 60, input: 100, output: 50},
	}, []string{"2 requests, 200 input, 100 output"}, "1 requests, 100 input, 50 output", "2f5b067f"},
	{"side question repeated in a second session", []agentRow{
		{session: "s", id: "msg_1", request: "r1", input: 100, output: 50},
		{session: "s", side: true, id: "msg_1", request: "r2", at: 60, input: 100, output: 50},
		{session: "t", side: true, id: "msg_1", request: "r2", at: 60, input: 100, output: 50},
	}, []string{"2 requests, 200 input, 100 output"}, "1 requests, 100 input, 50 output", "2f5b067f"},
	{"one message ID, no request ID, other input", []agentRow{
		{session: "s", id: "msg_1", input: 100, output: 10},
		{session: "s", id: "msg_1", at: 10, input: 200, output: 20},
		{session: "s", side: true, id: "msg_1", at: 20, input: 300, output: 30},
	}, []string{"1 requests, 200 input, 20 output"}, "3 requests, 600 input, 60 output", "3c85bd7e"},
	{"one message ID, no request ID, equal input and time", []agentRow{
		{session: "s", id: "msg_1", input: 100, output: 50},
		{session: "s", side: true, id: "msg_1", input: 100, output: 50},
	}, []string{"1 requests, 100 input, 50 output"}, "1 requests, 100 input, 50 output", "3c85bd7e"},
	{"no request ID beside another session's request", []agentRow{
		{session: "s", id: "msg_1", at: 4, input: 107, output: 43},
		{session: "s", side: true, id: "msg_1", request: "r2", at: 2, input: 100},
		{session: "t", id: "msg_1", request: "r1", input: 100, output: 5},
		{session: "t", side: true, id: "msg_1", request: "r2", input: 100, output: 5},
		{session: "u", side: true, id: "msg_1", request: "r2", at: 2, input: 100},
	}, []string{"2 requests, 207 input, 48 output", "3 requests, 307 input, 48 output"}, "2 requests, 207 input, 48 output", "9bf13595"},
	{"one message ID, own request IDs", []agentRow{
		{session: "s", id: "msg_1", request: "r1", input: 100, output: 10},
		{session: "s", id: "msg_1", request: "r2", at: 10, input: 200, output: 20},
		{session: "s", side: true, id: "msg_1", request: "r3", at: 20, input: 300, output: 30},
	}, []string{"3 requests, 600 input, 60 output"}, "3 requests, 600 input, 60 output", "3c85bd7e"},
	{"progress copy and full response", []agentRow{
		{session: "s", id: "msg_1", request: "r1", input: 100, output: 1, progress: true},
		{session: "s", side: true, id: "msg_1", request: "r1", at: 2, input: 100, output: 41},
	}, []string{"1 requests, 100 input, 1 output"}, "1 requests, 100 input, 41 output", "9ab770a3"},
}

// agentLogs groups the rows by log, as Claude Code lays them out below the project's folder.
func agentLogs(rows []agentRow) (names []string, lines map[string][]string) {
	lines = map[string][]string{}
	for _, r := range rows {
		name := r.session + ".jsonl"
		if r.side {
			name = filepath.Join(r.session, "subagents", "agent-a.jsonl")
		}
		if lines[name] == nil {
			names = append(names, name)
		}
		lines[name] = append(lines[name], r.line())
	}
	return names, lines
}

// orders calls f with every order of the names.
func orders(names []string, n int, f func([]string)) {
	if n == len(names) {
		f(names)
		return
	}
	for i := n; i < len(names); i++ {
		names[n], names[i] = names[i], names[n]
		orders(names, n+1, f)
		names[n], names[i] = names[i], names[n]
	}
}

// projectInOrder names a project folder under which the ledger holds the logs in the given order: it
// goes through them by a hash of their path.
func projectInOrder(root string, names []string) string {
	for n := 0; ; n++ {
		project := filepath.Join(root, "projects", fmt.Sprint("p", n))
		if slices.IsSortedFunc(names, func(a, b string) int {
			return strings.Compare(fileKey(filepath.Join(project, a)), fileKey(filepath.Join(project, b)))
		}) {
			return project
		}
	}
}

func TestSubagentCopiesCountOnce(t *testing.T) {
	for _, tc := range agentCopyCases {
		t.Run(tc.name, func(t *testing.T) {
			utc(t)
			grantLocalHistory(t)
			seen := map[string]bool{}
			names, lines := agentLogs(tc.rows)
			orders(names, 0, func(names []string) {
				cache, project := t.TempDir(), projectInOrder(t.TempDir(), names)
				for _, name := range names {
					path := filepath.Join(project, name)
					if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
						t.Fatal(err)
					}
					writeLines(t, path, lines[name]...)
					if err := ObserveClaude(cache, path, false, Ingest{}, copiesNow); err != nil {
						t.Fatal(err)
					}
				}
				in, out, _, requests := todaySums(t, cache)
				seen[fmt.Sprintf("%d requests, %d input, %d output", requests, in, out)] = true
			})
			got := slices.Sorted(maps.Keys(seen))
			switch {
			case slices.Equal(got, []string{tc.want}):
			case slices.Equal(got, tc.today):
				t.Errorf("counts %q as before the change, want %q in every order (ccusage %s)", got, tc.want, tc.upstream)
			default:
				t.Errorf("counts %q, want %q in every order (ccusage %s); before the change %q", got, tc.want, tc.upstream, tc.today)
			}
		})
	}
}

// Item 4 of "Wanted" (ccusage c6f5f11f): a restored log's newest usage stands in a progress record
// under an older outer time. The bounded import must not skip the log for that outer time.
func TestImportFindsRecentUsageUnderAnOlderOuterTime(t *testing.T) {
	inner, outer := t0.Add(-24*time.Hour), t0.Add(-20*24*time.Hour)
	line := strings.Replace(agentRow{session: "s", id: "msg_1", request: "r1", input: 100, output: 50, progress: true}.line(),
		copiesNow.Add(-time.Hour).Format(time.RFC3339), outer.Format(time.RFC3339), 1)
	line = strings.Replace(line, copiesNow.Add(-time.Hour).Format(time.RFC3339), inner.Format(time.RFC3339), 1)
	for _, tc := range []struct {
		name     string
		modified time.Time
	}{{"log written recently", t0}, {"log last written before the window", outer}} {
		t.Run(tc.name, func(t *testing.T) {
			f := newFixture(t)
			path := filepath.Join(f.claude, "projects", canaryPath, "restored.jsonl")
			writeLines(t, path, line)
			if err := os.Chtimes(path, tc.modified, tc.modified); err != nil {
				t.Fatal(err)
			}
			seedPerf(t, f.cache, t0)
			f.run(7, both())
			if got := accountingImportedOutput(t, f, "claude-code"); got != 50 {
				t.Errorf("a 7-day import counts %d output tokens, want the 50 of the request one day before its end", got)
			}
		})
	}
}
