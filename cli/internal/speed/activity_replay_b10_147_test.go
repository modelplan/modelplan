// SPDX-License-Identifier: MIT
package speed

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// b10-owner-147 (owner, 2026-12-08, test build 10): while ZCode and Codex were working, neither ring
// turned and the cockpit said no session was running. These replays drive the activity observer with
// logs in the shape the tools write today (ZCode cli/log 2026-12-07, Codex 0.169 rollouts), so each
// step of the chain (log -> verdict -> session binding) is checked on its own.

// A Codex session whose first turn was recorded while no Codex account reading was known keeps an empty
// subscription in history. Its next turn in flight must bind to the account signed in now; before the
// fix the live record copied the empty reference and the turn never reached the ring or the cockpit.
func TestB10Owner147UnboundSessionTakesTheCurrentAccount(t *testing.T) {
	utc(t)
	cache, dir := t.TempDir(), t.TempDir()
	seedPerf(t, cache, t0.Add(-time.Hour))
	p := filepath.Join(dir, "rollout.jsonl")
	writeLines(t, p, cxTurnLines(1, high, 5, req{40, 1, 2})...)
	observeCx(t, cache, t0.Add(10*time.Second), p) // no account reading yet: recorded unbound
	if l, _ := LoadPerf(cache); len(l.Sessions) != 1 || l.Sessions[0].SubscriptionRef != "" {
		t.Fatalf("setup: one unbound session expected: %+v", l.Sessions)
	}
	// The second turn is in flight: a tool call after the turn started.
	writeLines(t, p, cx(20, "event_msg", `{"type":"task_started"}`), cx(20, "turn_context", high),
		cx(22, "response_item", `{"type":"custom_tool_call","call_id":"c2","name":"apply_patch"}`))
	now := t0.Add(25 * time.Second)
	os.Chtimes(p, now, now)
	const account = "aaaaaaaaaaaaaaaa"
	if err := ObserveLive(cache, []LiveLog{{Path: p, Source: "codex"}}, false, map[string]string{"codex": account}, now); err != nil {
		t.Fatal(err)
	}
	l, _ := LoadPerf(cache)
	var bindings []ActivityBinding
	for _, r := range l.Live {
		bindings = append(bindings, ActivityBinding{Source: r.Source, Key: r.Key, SubscriptionRef: r.SubscriptionRef, SessionRef: r.Ref, Verified: true})
	}
	got := NewActivityObserver().Observe(context.Background(), []LiveLog{{Path: p, Source: "codex"}}, bindings, now)
	if len(got) != 1 || got[0].Phase != "tool" || got[0].SubscriptionRef != account {
		t.Fatalf("the turn in flight is not bound to the signed-in account: %+v (live %+v)", got, l.Live)
	}
	// Review ACT-2: the same turn in flight never moves to an account learned later (B after A).
	if err := ObserveLive(cache, []LiveLog{{Path: p, Source: "codex"}}, false, map[string]string{"codex": "cccccccccccccccc"}, now.Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	if l, _ = LoadPerf(cache); len(l.Live) != 1 || l.Live[0].SubscriptionRef != account {
		t.Fatalf("the turn in flight moved account: %+v", l.Live)
	}
	// A session recorded under one account stays that account's (the recorded session is the authority).
	l.Sessions[0].SubscriptionRef = "bbbbbbbbbbbbbbbb"
	l.Live = nil
	writePerfFile(t, cache, l)
	if err := ObserveLive(cache, []LiveLog{{Path: p, Source: "codex"}}, false, map[string]string{"codex": account}, now); err != nil {
		t.Fatal(err)
	}
	if l, _ = LoadPerf(cache); len(l.Live) != 1 || l.Live[0].SubscriptionRef != "bbbbbbbbbbbbbbbb" {
		t.Fatalf("a bound session moved account: %+v", l.Live)
	}
}

// Pulse@e66568f AgentActivity.swift verdict(in:provider:) .codex: tool search calls hand the turn to a
// tool, their output hands it back to the model.
func TestB10Owner147CodexToolSearchPhases(t *testing.T) {
	now := time.Date(2026, 12, 8, 5, 59, 0, 0, time.UTC)
	for body, phase := range map[string]string{
		`"type":"response_item","payload":{"type":"tool_search_call"}`:   "tool",
		`"type":"response_item","payload":{"type":"tool_search_output"}`: "model",
	} {
		path := filepath.Join(t.TempDir(), "rollout.jsonl")
		os.WriteFile(path, []byte(fmt.Sprintf("{\"timestamp\":%q,%s}\n", now.Format(time.RFC3339Nano), body)), 0o600)
		os.Chtimes(path, now, now)
		got := NewActivityObserver().Observe(context.Background(), []LiveLog{{Path: path, Source: "codex"}}, nil, now)
		if len(got) != 1 || got[0].Phase != phase {
			t.Fatalf("%s: %+v, want %s", body, got, phase)
		}
	}
}

// zcodeRecord is one line in the shape ZCode's cli/log writes (2026-12-07): level, module, a string
// message, trace ids and a context object beside the lifecycle fields. No content is reproduced.
func zcodeRecord(at time.Time, event, session, turn string) string {
	turnField := ""
	if turn != "" {
		turnField = fmt.Sprintf(`,"turnId":%q`, turn)
	}
	return fmt.Sprintf(`{"timestamp":%q,"level":"info","event":%q,"module":"core.runtime","message":"m","sessionId":%q%s,"traceId":"t","spanId":"s","parentSpanId":"p","status":"started","context":{"queryId":"q","turnNumber":0}}`,
		at.UTC().Format("2006-01-02T15:04:05.000Z"), event, session, turnField)
}

// The ZCode log during a long turn: the turn started minutes ago, model requests and tool calls follow,
// each request brings its ttft and persistence records, and idle records from another session land in
// between. While the turn runs the verdict is working; its completion ends it.
func TestB10Owner147ZCodeRealShapeReplay(t *testing.T) {
	start := time.Date(2026, 12, 8, 5, 40, 0, 0, time.UTC)
	const sess, turn = "sess_1", "turn_1"
	lines := []string{zcodeRecord(start, "bootstrap.app.startup.completed", sess, ""), zcodeRecord(start, "turn.started", sess, turn)}
	at := start
	for i := 0; i < 60; i++ { // about 18 minutes of work
		at = at.Add(18 * time.Second)
		for _, e := range []string{"model.request.started", "ttft.model.request_started", "ttft.model.first_content", "model.sdk.stream.completed",
			"model.network.completed", "model.response.diagnostics", "model.request.completed", "session.event.persistence.started",
			"session.event.persistence.completed", "tool.call.started"} {
			lines = append(lines, zcodeRecord(at, e, sess, turn))
		}
		lines = append(lines, zcodeRecord(at.Add(5*time.Second), "tool.call.completed", sess, turn),
			zcodeRecord(at.Add(6*time.Second), "dynamic_workflow.service.closed", "sess_idle", ""))
	}
	path := filepath.Join(t.TempDir(), "zcode-2026-12-08.jsonl")
	write := func(ls []string, mod time.Time) {
		os.WriteFile(path, []byte(strings.Join(ls, "\n")+"\n"), 0o600)
		os.Chtimes(path, mod, mod)
	}
	now := at.Add(30 * time.Second)
	write(lines, now)
	o := NewActivityObserver()
	got := o.Observe(context.Background(), []LiveLog{{Path: path, Source: "zcode"}}, nil, now)
	if len(got) != 1 || got[0].Phase != "model" || got[0].SessionKey != fileKey("zcode:"+sess) {
		t.Fatalf("a turn in flight is not working: %+v", got)
	}
	lines = append(lines, zcodeRecord(now.Add(time.Second), "turn.completed", sess, turn))
	write(lines, now.Add(time.Second))
	got = o.Observe(context.Background(), []LiveLog{{Path: path, Source: "zcode"}}, nil, now.Add(2*time.Second))
	if len(got) != 1 || got[0].Phase != "finished" {
		t.Fatalf("a completed turn still works: %+v", got)
	}
}

// D507 item 11 (Token Monitor@282dbc6 src/shared/providers/claude/sessionMetadata.js:215-300, from
// 2f95c454): a local slash command (/model, /compact) writes a meta caveat, the command and its output
// as plain user records. No model answers them, so they must not read as a turn the model is working on.
// A command sent without a caveat goes to the model and stays a prompt.
func TestB10Owner147ClaudeLocalCommandsAreNotATurn(t *testing.T) {
	now := time.Date(2026, 12, 8, 6, 0, 0, 0, time.UTC)
	at := now.Add(-5 * time.Second).Format(time.RFC3339Nano)
	rec := func(body string) string { return fmt.Sprintf("{\"timestamp\":%q,%s}", at, body) }
	ended := rec(`"type":"assistant","message":{"stop_reason":"end_turn"}`)
	caveat := rec(`"type":"user","isMeta":true,"message":{"role":"user","content":"<local-command-caveat>Caveat: x</local-command-caveat>"}`)
	command := rec(`"type":"user","message":{"role":"user","content":"<command-name>/model</command-name>"}`)
	stdout := rec(`"type":"user","message":{"role":"user","content":"  <local-command-stdout>Set model</local-command-stdout>"}`)
	stderr := rec(`"type":"user","message":{"role":"user","content":"<local-command-stderr>x</local-command-stderr>"}`)
	meta := rec(`"type":"user","isMeta":true,"message":{"role":"user","content":"anything"}`)
	summary := rec(`"type":"user","isCompactSummary":true,"message":{"role":"user","content":"summary"}`)
	prompt := rec(`"type":"user","message":{"role":"user","content":"<command-name>/review</command-name>"}`)
	for name, tc := range map[string]struct {
		lines []string
		phase string
	}{
		"command output":            {[]string{ended, caveat, command, stdout}, "finished"},
		"command error output":      {[]string{ended, caveat, command, stderr}, "finished"},
		"command after its caveat":  {[]string{ended, caveat, command}, "finished"},
		"meta record":               {[]string{ended, meta}, "finished"},
		"compact summary":           {[]string{ended, summary}, "finished"},
		"command sent to the model": {[]string{ended, prompt}, "model"},
	} {
		path := filepath.Join(t.TempDir(), "session.jsonl")
		os.WriteFile(path, []byte(strings.Join(tc.lines, "\n")+"\n"), 0o600)
		os.Chtimes(path, now, now)
		got := NewActivityObserver().Observe(context.Background(), []LiveLog{{Path: path, Source: "claude-code"}}, nil, now)
		if len(got) != 1 || got[0].Phase != tc.phase {
			t.Fatalf("%s: %+v, want %s", name, got, tc.phase)
		}
	}
}
