// SPDX-License-Identifier: MIT
package speed

import (
	"bufio"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"
)

// #4254: how often a running session has a live figure, on recorded sessions, under the engine's
// rule and under the candidate rules it was chosen from. It only reads the logs and prints shares: no counts, names, paths
// or content. It is skipped unless a log directory is named:
//
//	MODELPLAN_LIVE_SHARE_CLAUDE="$HOME/.claude/projects" MODELPLAN_LIVE_SHARE_CODEX="$HOME/.codex/sessions" \
//	  go test ./internal/speed -run 'Test4254LiveShare$' -v -count=1
//
// A reading is one moment, every shareStep, inside a turn of a recorded session. A moment more than
// LiveWithin after the turn last logged anything is not one: the session no longer reads as running.
// Each log is read whole. The engine reads a log's end and keeps the requests of the last LiveWithin
// across its passes, so for a session it first reads late the engine row is an upper bound.
const (
	shareStep   = 5 * time.Second
	shareTokens = 100 // the candidates' floor on the pooled output tokens
)

var shareRules = []struct {
	name   string
	tokens int64         // output tokens the eligible requests within reach must hold, at least one request
	reach  time.Duration // how far back they may have ended
}{
	{name: "the engine's rule, as built"},
	{"1 request in 60 s", 1, time.Minute},
	{"1 request in 5 min", 1, LiveWithin},
	{"100 output tokens in 2 min", shareTokens, 2 * time.Minute},
	{"100 output tokens in 5 min", shareTokens, LiveWithin},
	{name: "ceiling: any eligible request of this configuration so far"},
}

type shareCount struct {
	requests, timed, eligible int
	readings, late            int // late: a minute or more into the turn
	has, hasLate              []int
}

// engineHasFigure asks the engine's own session view, so this row follows the rule in live.go.
func engineHasFigure(now time.Time, recent []request) bool {
	r := LiveRecord{Source: "codex", Model: "m", LastAt: now, Running: true}
	for _, q := range recent {
		r.Samples = append(r.Samples, liveSample{At: q.end, Out: q.out, GenMs: q.gen.Milliseconds(), Eligible: q.eligible()})
	}
	got := PerfView{OK: true, Recording: true, Now: now, Ledger: PerfLedger{Live: []LiveRecord{r}}}.LiveSessions()
	return len(got) == 1 && got[0].Rate.Value != nil
}

// add counts one session's turns.
func (c *shareCount) add(source string, turns []turn) {
	if c.has == nil {
		c.has, c.hasLate = make([]int, len(shareRules)), make([]int, len(shareRules))
	}
	var all []request
	for _, t := range turns {
		all = append(all, t.all...)
	}
	sort.SliceStable(all, func(i, j int) bool { return all[i].end.Before(all[j].end) })
	first := map[config]time.Time{} // the first eligible request of each configuration
	for _, q := range all {
		c.requests++
		if q.gen > 0 {
			c.timed++
		}
		if !q.eligible() {
			continue
		}
		c.eligible++
		if _, ok := first[q.cfg]; !ok {
			first[q.cfg] = q.end
		}
	}
	for _, t := range turns {
		if t.cfg.model == "" || autoReview(t.cfg.model) || t.dur > maxTurn {
			continue
		}
		for now := t.at.Add(shareStep); !now.After(t.at.Add(t.dur)); now = now.Add(shareStep) {
			seen := t.at
			for _, q := range t.all {
				if !q.end.After(now) {
					seen = later(seen, q.end)
				}
			}
			if now.Sub(seen) > LiveWithin {
				continue
			}
			late := now.Sub(t.at) >= time.Minute
			c.readings++
			if late {
				c.late++
			}
			n := sort.Search(len(all), func(i int) bool { return all[i].end.After(now) })
			// Codex names the configuration when the turn starts; Claude Code only with a reply.
			cfg := t.cfg
			if source != "codex" {
				if n == 0 {
					continue
				}
				cfg = all[n-1].cfg
			}
			var recent []request // of cfg, newest first, ended within LiveWithin
			for i := n - 1; i >= 0 && all[i].end.After(now.Add(-LiveWithin)); i-- {
				if all[i].cfg == cfg {
					recent = append(recent, all[i])
				}
			}
			for i, rule := range shareRules {
				var has bool
				switch {
				case i == 0:
					has = engineHasFigure(now, recent)
				case i == len(shareRules)-1:
					at, ok := first[cfg]
					has = ok && !at.After(now)
				default:
					var tokens int64
					for _, q := range recent {
						if q.eligible() && q.end.After(now.Add(-rule.reach)) {
							tokens += q.out
						}
					}
					has = tokens >= rule.tokens
				}
				if has {
					c.has[i]++
					if late {
						c.hasLate[i]++
					}
				}
			}
		}
	}
}

func share(n, of int) string {
	if of == 0 {
		return "n/a"
	}
	return fmt.Sprintf("%.0f%%", 100*float64(n)/float64(of))
}

func (c shareCount) report(source string) []string {
	if c.readings == 0 {
		return []string{source + ": no running readings in these logs"}
	}
	out := []string{fmt.Sprintf("%s: requests with a first-token time %s, eligible as a sample %s", source, share(c.timed, c.requests), share(c.eligible, c.requests))}
	for i, rule := range shareRules {
		out = append(out, fmt.Sprintf("%s: %s: all running readings %s, a minute or more into a turn %s", source, rule.name, share(c.has[i], c.readings), share(c.hasLate[i], c.late)))
	}
	return out
}

// shareTurns reads one whole log with the engine's parser. counted skips the requests a resumed
// Claude Code session copied from an earlier transcript.
func shareTurns(path, source string, counted map[string]bool, now time.Time) []turn {
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	cc, cx := newClaude(now), newCodex()
	var p parser = cx
	if source != "codex" {
		cc.sidechains = filepath.Base(filepath.Dir(path)) == "subagents"
		cc.prior, cc.mine = counted, map[string]bool{}
		p = cc
	}
	r := bufio.NewReaderSize(f, 256<<10)
	var off int64
	for {
		line, n, err := readLine(r)
		if err != nil {
			break
		}
		if line != nil {
			p.line(off, off+n, line)
		}
		off += n
	}
	if source != "codex" {
		cc.close() // the last turn counts even when the log ends inside it
		for id := range cc.mine {
			counted[id] = true
		}
		done, _ := cc.finish()
		return done
	}
	done, _ := cx.finish()
	if t := cx.cur; t != nil && len(t.reqs) > 0 {
		open := turn{cfg: t.cfg, at: t.at, dur: t.reqs[len(t.reqs)-1].end.Sub(t.at)}
		for _, q := range t.reqs {
			q.cfg = t.cfg
			open.all = append(open.all, q)
		}
		done = append(done, open)
	}
	return done
}

func shareOfLogs(root, source string, now time.Time) (shareCount, error) {
	var c shareCount
	root, err := filepath.EvalSymlinks(root)
	if err != nil {
		return c, err
	}
	counted := map[string]bool{}
	err = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err == nil && d.Type().IsRegular() && strings.HasSuffix(path, ".jsonl") {
			c.add(source, shareTurns(path, source, counted, now))
		}
		return nil
	})
	return c, err
}

func Test4254LiveShare(t *testing.T) {
	logs := []struct{ source, env string }{
		{"claude-code", "MODELPLAN_LIVE_SHARE_CLAUDE"},
		{"codex", "MODELPLAN_LIVE_SHARE_CODEX"},
	}
	named := false
	for _, l := range logs {
		root := os.Getenv(l.env)
		if root == "" {
			continue
		}
		named = true
		c, err := shareOfLogs(root, l.source, time.Now())
		if err != nil {
			t.Errorf("%s: cannot read the directory in %s", l.source, l.env) // the error would name the path
			continue
		}
		for _, line := range c.report(l.source) {
			t.Log(line)
		}
	}
	if !named {
		t.Skip("set MODELPLAN_LIVE_SHARE_CLAUDE or MODELPLAN_LIVE_SHARE_CODEX to a log directory")
	}
}

// The measurement itself, on logs whose shares are known.
func Test4254LiveShareOfKnownLogs(t *testing.T) {
	firstToken := func(s float64) string {
		return cx(s, "event_msg", fmt.Sprintf(`{"type":"item_completed","item":{"type":"Reasoning"},"started_at_ms":%d}`, t0.UnixMilli()+int64(s*1000)))
	}
	usage := func(s float64) string { return cx(s, "token_usage_record", `{"usage":{"output_tokens":3600}}`) }
	// Five short answers in one minute-long turn: one of them already holds more than the token floor.
	short := []string{cx(0, "event_msg", `{"type":"task_started"}`), cx(0, "turn_context", `{"model":"m","effort":"high"}`)}
	for _, s := range []float64{0, 10, 20, 30, 40} {
		short = append(short, cx(s, "response_item", `{"type":"function_call_output"}`), firstToken(s+2), usage(s+4))
	}
	short = append(short, cx(60, "event_msg", `{"type":"task_complete"}`))
	for _, c := range []struct {
		source         string
		lines          []string
		readings, late int
		has            []int
	}{
		// Two long answers in one three-minute turn: the last minute alone rarely holds one.
		{"codex", []string{
			cx(0, "event_msg", `{"type":"task_started"}`), cx(0, "turn_context", `{"model":"m","effort":"high"}`),
			firstToken(1), usage(90),
			cx(91, "response_item", `{"type":"function_call_output"}`), firstToken(92), usage(180),
			cx(180, "event_msg", `{"type":"task_complete"}`),
		}, 36, 25, []int{19, 13, 19, 19, 19, 19}},
		{"codex", short, 12, 1, []int{12, 12, 12, 12, 12, 12}},
		{"claude-code", []string{ccPrompt(0), ccReply(10, "r", "m", "high", "", 200, 8000, "end_turn", false)}, 2, 0, []int{1, 1, 1, 1, 1, 1}},
	} {
		dir := t.TempDir()
		writeLines(t, filepath.Join(dir, "a.jsonl"), c.lines...)
		got, err := shareOfLogs(dir, c.source, t0.Add(time.Hour))
		if err != nil {
			t.Fatal(err)
		}
		if got.readings != c.readings || got.late != c.late || fmt.Sprint(got.has) != fmt.Sprint(c.has) {
			t.Errorf("%s: readings %d late %d has %v, want %d %d %v", c.source, got.readings, got.late, got.has, c.readings, c.late, c.has)
		}
	}
}
