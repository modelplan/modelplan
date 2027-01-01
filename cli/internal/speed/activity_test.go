// SPDX-License-Identifier: MIT
package speed

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

func TestActivityTransitionsAndRecordExpiry(t *testing.T) {
	now := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		source, body, phase string
		grace               time.Duration
	}{
		{"claude-code", `"type":"user","message":{"content":"[Request interrupted by user]"}`, "finished", 0},
		{"claude-code", `"type":"assistant","message":{}`, "model", 90 * time.Second},
		{"claude-code", `"type":"assistant","message":{"stop_reason":"tool_use"}`, "tool", 5 * time.Minute},
		{"codex", `"type":"event_msg","payload":{"type":"turn_aborted"}`, "finished", 0},
		{"codex", `"type":"response_item","payload":{"type":"function_call"}`, "tool", 5 * time.Minute},
		{"codex", `"type":"event_msg","payload":{"type":"task_started"}`, "model", 90 * time.Second},
	} {
		t.Run(tc.source+tc.phase, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "session.jsonl")
			body := fmt.Sprintf("{\"timestamp\":%q,%s}\n", now.Format(time.RFC3339Nano), tc.body)
			if err := os.WriteFile(path, []byte(body), 0600); err != nil {
				t.Fatal(err)
			}
			os.Chtimes(path, now, now)
			o := NewActivityObserver()
			logs := []LiveLog{{Path: path, Source: tc.source}}
			got := o.Observe(context.Background(), logs, nil, now)
			if len(got) != 1 || got[0].Phase != tc.phase || !got[0].RecordAt.Equal(now) {
				t.Fatalf("activity: %+v", got)
			}
			if tc.grace > 0 {
				// Unchanged files expire on cache hits too.
				got = o.Observe(context.Background(), logs, nil, now.Add(tc.grace))
				if len(got) != 1 || got[0].Phase != "finished" {
					t.Fatalf("expired: %+v", got)
				}
				// Touching a file cannot renew the original record's grace.
				os.Chtimes(path, now.Add(tc.grace), now.Add(tc.grace))
				got = o.Observe(context.Background(), logs, nil, now.Add(tc.grace))
				if len(got) != 1 || got[0].Phase != "finished" {
					t.Fatalf("mtime renewed record: %+v", got)
				}
			}
		})
	}
}

func TestClaudeSubagentWindow(t *testing.T) {
	now := time.Date(2027, 1, 7, 12, 0, 0, 0, time.UTC)
	if !recentClaudeSubagent(now.Add(-10*time.Minute+time.Second), now) ||
		recentClaudeSubagent(now.Add(-10*time.Minute-time.Second), now) {
		t.Fatal("expected a ten-minute running window")
	}
}

func TestClaudeActivityAfterParentTurn(t *testing.T) {
	now := time.Date(2027, 1, 7, 12, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name, message, meta, want string
		age                       time.Duration
	}{
		{"missing", "", "", "finished", 0},
		{"working", `{"stop_reason":"tool_use"}`, "", "tool", time.Minute},
		{"generating", `{}`, "", "model", time.Minute},
		{"still generating", `{}`, "", "model", 2*time.Minute - time.Second},
		{"finished", `{"stop_reason":"end_turn"}`, "", "finished", time.Minute},
		{"metadata finished", `{}`, `{"finished":true}`, "finished", time.Minute},
		{"older", `{}`, "", "finished", 3 * time.Minute},
		{"child write predates parent record", `{}`, "", "finished", time.Minute},
		{"stale", `{}`, "", "finished", 11 * time.Minute},
	} {
		t.Run(tc.name, func(t *testing.T) {
			home := t.TempDir()
			t.Setenv("CLAUDE_CONFIG_DIR", home)
			project := filepath.Join(home, "projects", "p")
			parent := filepath.Join(project, "s.jsonl")
			child := filepath.Join(project, "s", "subagents", "agent-a.jsonl")
			if err := os.MkdirAll(filepath.Dir(child), 0700); err != nil {
				t.Fatal(err)
			}
			write := func(path, message string, at time.Time) {
				t.Helper()
				record := fmt.Sprintf(`{"timestamp":%q,"type":"assistant","message":%s}`+"\n", at.Format(time.RFC3339Nano), message)
				if err := os.WriteFile(path, []byte(record), 0600); err != nil {
					t.Fatal(err)
				}
				if err := os.Chtimes(path, at, at); err != nil {
					t.Fatal(err)
				}
			}
			write(parent, `{"stop_reason":"end_turn"}`, now.Add(-2*time.Minute))
			if tc.name == "child write predates parent record" {
				write(parent, `{"stop_reason":"end_turn"}`, now)
				earlier := now.Add(-2 * time.Minute)
				if err := os.Chtimes(parent, earlier, earlier); err != nil {
					t.Fatal(err)
				}
			}
			observer := NewActivityObserver()
			logs := []LiveLog{{Path: parent, Source: "claude-code"}}
			check := func(want string) {
				t.Helper()
				got := observer.Observe(context.Background(), logs, nil, now)
				if len(got) != 1 || got[0].Phase != want || got[0].SessionKey != fileKey(parent) {
					t.Fatalf("want parent %s, got %+v", want, got)
				}
			}
			check("finished")
			if tc.message != "" {
				write(child, tc.message, now.Add(-tc.age))
			}
			if tc.meta != "" {
				if err := os.WriteFile(filepath.Join(filepath.Dir(child), "agent-a.meta.json"), []byte(tc.meta), 0600); err != nil {
					t.Fatal(err)
				}
			}
			check(tc.want)
			if tc.want != "finished" {
				if err := os.WriteFile(filepath.Join(filepath.Dir(child), "agent-a.meta.json"), []byte(`{"finished":true}`), 0600); err != nil {
					t.Fatal(err)
				}
				check("finished")
				if err := os.Remove(filepath.Join(filepath.Dir(child), "agent-a.meta.json")); err != nil {
					t.Fatal(err)
				}
			}
			calls := 0
			if got := observer.ObserveAdmitted(context.Background(), func() bool {
				calls++
				return calls == 1
			}, logs, nil, now, nil); len(got) != 0 {
				t.Fatalf("revoked: %+v", got)
			}
			write(child, `{"stop_reason":"end_turn"}`, now)
			check("finished")
		})
	}
}

func TestClaudeActivityOutlivesParentDiscovery(t *testing.T) {
	home := t.TempDir()
	t.Setenv("CLAUDE_CONFIG_DIR", home)
	project := filepath.Join(home, "projects", "p")
	parent := filepath.Join(project, "s.jsonl")
	child := filepath.Join(project, "s", "subagents", "agent-a.jsonl")
	if err := os.MkdirAll(filepath.Dir(child), 0700); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Truncate(time.Second)
	start := now.Add(-time.Hour)
	write := func(path, message string, at time.Time) {
		t.Helper()
		record := fmt.Sprintf(`{"timestamp":%q,"type":"assistant","message":%s}`+"\n", at.Format(time.RFC3339Nano), message)
		if err := os.WriteFile(path, []byte(record), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, at, at); err != nil {
			t.Fatal(err)
		}
	}
	write(parent, `{"stop_reason":"end_turn"}`, start)
	write(child, `{}`, now)
	binding := ActivityBinding{Source: "claude-code", Key: fileKey(parent), SubscriptionRef: "aaaaaaaaaaaaaaaa", Verified: true}
	var index ActivityLogIndex
	observer := NewActivityObserver()
	check := func(age time.Duration, want bool) {
		t.Helper()
		at := now.Add(age)
		logs := index.Logs(home, "", "", consent.Fence{}, at, at)
		for _, v := range observer.Observe(context.Background(), logs, []ActivityBinding{binding}, at) {
			if v.SessionKey != binding.Key {
				continue
			}
			if !want || v.Phase != "model" || !v.RecordAt.Equal(start) || v.SubagentAt == nil || !v.SubagentAt.Equal(now) || v.SubscriptionRef != binding.SubscriptionRef {
				t.Fatalf("at %s: parent %+v", age, v)
			}
			return
		}
		if want {
			t.Fatalf("at %s: missing parent in %v", age, logs)
		}
	}
	check(0, true)
	check(6*time.Minute, true)
	binding.NotBefore = start.Add(time.Second)
	logs := index.Logs(home, "", "", consent.Fence{}, now.Add(6*time.Minute), now.Add(6*time.Minute))
	for _, v := range observer.Observe(context.Background(), logs, []ActivityBinding{binding}, now.Add(6*time.Minute)) {
		if v.SessionKey == binding.Key && v.SubscriptionRef != "" {
			t.Fatal("the child's write must not revive a parent from before the grant")
		}
	}
	check(10*time.Minute, false)
	write(child, `{"stop_reason":"end_turn"}`, now.Add(11*time.Minute))
	check(11*time.Minute, false)
}

func TestActivityBindingCannotReviveAnEarlierGrantEpoch(t *testing.T) {
	state := consent.Empty()
	state.StoreEpoch = "0123456789abcdef0123456789abcdef"
	state.Scopes[consent.ScopeCodexLocalHistory] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
	admission := consent.NewAdmission(state, consent.Automatic)
	cache := t.TempDir()
	ledger := PerfLedger{SchemaVersion: 1, Since: time.Now(), Sessions: []PerfSession{
		{Source: "codex", Key: "current", SubscriptionRef: "aaaaaaaaaaaaaaaa", GrantEpoch: currentEpoch(admission, "codex")},
		{Source: "codex", Key: "legacy", SubscriptionRef: "bbbbbbbbbbbbbbbb"},
	}}
	data, err := json.Marshal(ledger)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.MkdirAll(filepath.Dir(PerfPath(cache)), 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(PerfPath(cache), data, 0600); err != nil {
		t.Fatal(err)
	}
	got := ExistingActivityBindings(cache, admission)
	if len(got) != 1 || got[0].Key != "current" {
		t.Fatalf("unadmitted binding: %+v", got)
	}
	state.Revoked[consent.ScopeCodexLocalHistory] = 2
	state.Scopes[consent.ScopeCodexLocalHistory] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion, At: time.Now()}
	if got = ExistingActivityBindings(cache, consent.NewAdmission(state, consent.Automatic)); len(got) != 0 {
		t.Fatal("old activity binding survived revoke/regrant")
	}
}

func TestActivityPartialMalformedAndCachedTail(t *testing.T) {
	now := time.Now().UTC()
	path := filepath.Join(t.TempDir(), "s.jsonl")
	valid := fmt.Sprintf("{\"timestamp\":%q,\"type\":\"event_msg\",\"payload\":{\"type\":\"turn_aborted\"}}\n{\"type\":", now.Format(time.RFC3339Nano))
	os.WriteFile(path, []byte(valid), 0600)
	os.Chtimes(path, now, now)
	o := NewActivityObserver()
	logs := []LiveLog{{Path: path, Source: "codex"}}
	got := o.Observe(context.Background(), logs, nil, now)
	if len(got) != 1 || got[0].Phase != "finished" {
		t.Fatalf("partial must not hide terminal record: %+v", got)
	}
	// Same mtime/size must use the cached verdict, rather than reopening this file.
	os.WriteFile(path, []byte("x"+valid[1:]), 0600)
	os.Chtimes(path, now, now)
	got = o.Observe(context.Background(), logs, nil, now)
	if len(got) != 1 || got[0].Phase != "finished" {
		t.Fatal("cache reopened unchanged signature")
	}
	os.WriteFile(path, []byte("malformed\n"), 0600)
	os.Chtimes(path, now, now)
	got = o.Observe(context.Background(), logs, nil, now)
	if len(got) != 1 || got[0].Phase != "fallback" {
		t.Fatalf("fallback: %+v", got)
	}
	got = o.Observe(context.Background(), logs, nil, now.Add(30*time.Second))
	if len(got) != 1 || got[0].Phase != "finished" {
		t.Fatalf("fallback expiry: %+v", got)
	}
}

func TestZCodeHeartbeatDoesNotStartOrExtendATurn(t *testing.T) {
	now := time.Now().UTC()
	path := filepath.Join(t.TempDir(), "zcode.jsonl")
	line := func(at time.Time, event string) string {
		return fmt.Sprintf("{\"timestamp\":%q,\"event\":%q,\"sessionId\":\"synthetic\",\"turnId\":\"a\"}\n", at.Format(time.RFC3339Nano), event)
	}
	write := func(at time.Time, body string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, at, at); err != nil {
			t.Fatal(err)
		}
	}
	o := NewActivityObserver()
	logs := []LiveLog{{Path: path, Source: "zcode"}}
	write(now, line(now, "session.heartbeat"))
	if got := o.Observe(context.Background(), logs, nil, now); len(got) != 0 {
		t.Fatalf("idle heartbeat appeared as work: %+v", got)
	}
	next := now.Add(time.Second)
	turn := line(now, "turn.started") + line(next, "model.request.completed")
	write(next, turn)
	if got := o.Observe(context.Background(), logs, nil, next); len(got) != 1 || got[0].Phase != "model" || !got[0].RecordAt.Equal(next) {
		t.Fatalf("an in-flight turn needs its latest work event: %+v", got)
	}
	idle := next.Add(91 * time.Second)
	write(idle, turn+line(idle, "session.heartbeat"))
	if got := o.Observe(context.Background(), logs, nil, idle); len(got) != 1 || got[0].Phase != "finished" {
		t.Fatalf("heartbeat extended an idle turn: %+v", got)
	}
}

func TestZCodeOverlappingTurns(t *testing.T) {
	now := time.Now().UTC()
	dir := t.TempDir()
	path := filepath.Join(dir, "z.jsonl")
	line := func(event, turn string) string {
		return fmt.Sprintf("{\"timestamp\":%q,\"event\":%q,\"sessionId\":\"synthetic\",\"turnId\":%q}\n", now.Format(time.RFC3339Nano), event, turn)
	}
	os.WriteFile(path, []byte(line("turn.started", "a")+line("turn.started", "b")+line("turn.completed", "a")), 0600)
	os.Chtimes(path, now, now)
	o := NewActivityObserver()
	logs := []LiveLog{{Path: path, Source: "zcode"}}
	got := o.Observe(context.Background(), logs, nil, now)
	if len(got) != 1 || got[0].Phase != "model" {
		t.Fatalf("turn b remains active: %+v", got)
	}
	f, _ := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0600)
	f.WriteString(line("turn.failed", "b"))
	f.Close()
	os.Chtimes(path, now, now)
	got = o.Observe(context.Background(), logs, nil, now)
	if len(got) != 1 || got[0].Phase != "finished" {
		t.Fatalf("both ended: %+v", got)
	}
}

func TestActivityRequiresExactUnambiguousSessionBinding(t *testing.T) {
	now := time.Now().UTC()
	dir := t.TempDir()
	logs := []LiveLog{}
	for _, name := range []string{"one", "two"} {
		p := filepath.Join(dir, name+".jsonl")
		os.WriteFile(p, []byte(fmt.Sprintf("{\"timestamp\":%q,\"type\":\"event_msg\",\"payload\":{\"type\":\"task_started\"}}\n", now.Format(time.RFC3339Nano))), 0600)
		os.Chtimes(p, now, now)
		logs = append(logs, LiveLog{Path: p, Source: "codex"})
	}
	b := []ActivityBinding{{Source: "codex", Key: fileKey(logs[0].Path), SubscriptionRef: "aaaaaaaaaaaaaaaa", SessionRef: "dddddddddddddddd", Verified: true}, {Source: "codex", Key: fileKey(logs[1].Path), SubscriptionRef: "bbbbbbbbbbbbbbbb", Verified: true}}
	o := NewActivityObserver()
	got := o.Observe(context.Background(), logs, b, now)
	if len(got) != 2 || got[0].SubscriptionRef == got[1].SubscriptionRef {
		t.Fatalf("accounts collapsed: %+v", got)
	}
	for _, v := range got {
		if v.SubscriptionRef == "aaaaaaaaaaaaaaaa" && v.SessionRef != "dddddddddddddddd" {
			t.Fatalf("activity did not retain the history session's reference: %+v", v)
		}
	}
	b[0].NotBefore = now.Add(time.Second)
	got = o.Observe(context.Background(), logs, b, now)
	for _, v := range got {
		if v.SessionKey == fileKey(logs[0].Path) && v.SubscriptionRef != "" {
			t.Fatal("a pre-grant record acquired the new binding")
		}
		if v.SessionKey == fileKey(logs[1].Path) && v.SubscriptionRef != "bbbbbbbbbbbbbbbb" {
			t.Fatal("an unrelated current binding was lost")
		}
	}
	b[0].NotBefore = time.Time{}
	b = append(b, ActivityBinding{Source: "codex", Key: fileKey(logs[0].Path), SubscriptionRef: "cccccccccccccccc", Verified: true})
	got = o.Observe(context.Background(), logs, b, now)
	for _, v := range got {
		if v.SessionKey == fileKey(logs[0].Path) && v.SubscriptionRef != "" {
			t.Fatal("ambiguous binding exported")
		}
	}
}
