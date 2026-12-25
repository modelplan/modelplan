// SPDX-License-Identifier: MIT
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/advise"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/idlework"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

const topNoticeRef = "0123456789abcdef"

type topNoticeTest struct {
	quotaHookTest
	dir string
	now time.Time
}

// newTopNoticeTest: a Claude Code window that began three hours ago and runs out early, with
// recording on since before it.
func newTopNoticeTest(t *testing.T, lang string) topNoticeTest {
	h := topNoticeTest{newQuotaHookTest(t, "claude-code", lang), t.TempDir(), time.Date(2026, 10, 24, 12, 0, 0, 0, time.UTC)}
	zone := time.Local
	time.Local = time.UTC
	t.Cleanup(func() { time.Local = zone })
	t.Setenv("MODELPLAN_HISTORY", "")
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	w := hookWindow("five_hour", 40, h.now.Add(3*time.Hour))
	w.ObservedAt = h.now
	data := map[string]any{"schemaVersion": 1, "admission": state.CaptureStamp(consent.ScopeClaudeLocalHistory), "observedAt": h.now, "windows": []quota.Window{w},
		"identity": map[string]any{"subscriptionRef": topNoticeRef, "observedAt": h.now},
		"recent":   map[string][]quota.Sample{"five_hour": {{At: h.now.Add(-30 * time.Minute), Used: 40, ResetsAt: w.ResetsAt}}}}
	p := filepath.Join(h.st.Dir, "observed", "claude-code.json")
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, publicationJSON(t, data), 0o600); err != nil {
		t.Fatal(err)
	}
	return h
}

func (h topNoticeTest) log(name string) string {
	return filepath.Join(h.dir, "SECRET-PROJECT", name+".jsonl")
}

// turn records one finished turn of the session at the given time.
func (h topNoticeTest) turn(name string, at time.Time, tokens int) {
	h.t.Helper()
	stamp := func(t time.Time) string { return t.Format(time.RFC3339Nano) }
	lines := fmt.Sprintf(`{"type":"summary","summary":"SECRET-TITLE"}
{"type":"user","sessionId":%[1]q,"cwd":"/SECRET-PATH","message":{"role":"user","content":"SECRET-PROMPT"},"timestamp":%[2]q}
{"type":"assistant","sessionId":%[1]q,"cwd":"/SECRET-PATH","requestId":"r-%[1]s-%[4]d","message":{"id":"m-%[1]s-%[4]d","model":"claude-opus-5-5","role":"assistant","content":[{"type":"text","text":"SECRET-REPLY"}],"stop_reason":"end_turn","usage":{"input_tokens":1,"output_tokens":%[5]d,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}},"timestamp":%[3]q}
`, name, stamp(at.Add(-5*time.Second)), stamp(at), at.Unix(), tokens)
	p := h.log(name)
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		h.t.Fatal(err)
	}
	old, _ := os.ReadFile(p)
	if err := os.WriteFile(p, append(old, lines...), 0o600); err != nil {
		h.t.Fatal(err)
	}
	if err := speed.ObserveClaude(h.st.Dir, p, false, speed.Ingest{Labels: true, Subscription: topNoticeRef, Endpoint: speed.ClaudeEndpointOwn}, at.Add(time.Minute)); err != nil {
		h.t.Fatal(err)
	}
}

// say sends a prompt from the session and returns what the model gets.
func (h topNoticeTest) say(name string) string {
	h.t.Helper()
	var out bytes.Buffer
	in := publicationJSON(h.t, map[string]string{"session_id": name, "transcript_path": h.log(name), "hook_event_name": "UserPromptSubmit"})
	if code := adviseHookAt(bytes.NewReader(in), &out, h.style, h.st, nil, common{offline: true}, h.harness, "user-only", "", h.now); code != 0 {
		h.t.Fatalf("hook exit %d", code)
	}
	if strings.Contains(out.String(), "SECRET") || strings.Contains(out.String(), h.dir) {
		h.t.Fatalf("notice carries session content: %s", out.String())
	}
	var result struct {
		Hook struct {
			Context string `json:"additionalContext"`
		} `json:"hookSpecificOutput"`
	}
	if err := json.Unmarshal(out.Bytes(), &result); err != nil {
		h.t.Fatalf("%s: %v", out.String(), err)
	}
	return result.Hook.Context
}

const (
	topFactsEN = "5-hour quota: at the current pace it runs out in about 1 hour, 2 hours before the reset (resets in 3 hours)."
	topFactsZH = "5小时额度：按现在的速度，约 1 小时后用完，比重置早 2 小时（3 小时后重置）。"
)

func TestPaceNoticeNamesTheSessionThatUsedMost(t *testing.T) {
	for lang, want := range map[string][2]string{
		"en": {topFactsEN + "\nOf the sessions recorded on this computer, this one used the most tokens since the window began (subagents not counted).",
			topFactsEN + " Another session on this computer, first recorded 2026-10-24 10:59, used the most tokens since the window began (subagents not counted)."},
		"zh": {topFactsZH + "\n在本机记录的会话中，本会话自该窗口开始以来用的 token 最多（不含子代理）。",
			topFactsZH + "自该窗口开始以来，本机用 token 最多的是另一个会话（首次记录于 2026-10-24 10:59），不含子代理。"},
	} {
		t.Run(lang, func(t *testing.T) {
			h := newTopNoticeTest(t, lang)
			h.turn("big", h.now.Add(-3*time.Hour), 10) // before the window began: recording was on
			h.turn("big", h.now.Add(-time.Hour), 9000)
			h.turn("small", h.now.Add(-30*time.Minute), 50)
			if got := h.say("big"); got != want[0] {
				t.Fatalf("the session that used most:\ngot  %q\nwant %q", got, want[0])
			}
			for _, name := range []string{"small", "new"} {
				got := h.say(name)
				if got != want[1] || strings.Contains(got, "\n") {
					t.Fatalf("%s session:\ngot  %q\nwant %q", name, got, want[1])
				}
			}
			if got := h.say("big"); got != "" {
				t.Fatalf("repeat: %q", got)
			}
		})
	}
}

// Unknown use, refused history and a spent time budget leave the notice as it is without names.
func TestPaceNoticeStaysAsItIsWhenUseIsUnknown(t *testing.T) {
	t.Run("recording began inside the window", func(t *testing.T) {
		h := newTopNoticeTest(t, "en")
		h.turn("big", h.now.Add(-time.Hour), 9000)
		if got := h.say("big"); got != topFactsEN {
			t.Fatalf("got %q", got)
		}
	})
	t.Run("history refused", func(t *testing.T) {
		h := newTopNoticeTest(t, "en")
		h.turn("big", h.now.Add(-3*time.Hour), 10)
		h.turn("big", h.now.Add(-time.Hour), 9000)
		s, _ := consent.Load(consent.Path())
		hooks := consent.GrantHooks{
			Admit: func(consent.ScopeDefinition) (consent.Record, error) {
				return consent.Record{}, nil
			},
			Cleanup: func(string, bool) error { return nil },
		}
		if _, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "deny", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation, ConsentTextVersion: consent.TextVersion, Deny: []string{consent.ScopeClaudeLocalHistory}}, hooks); err != nil {
			t.Fatal(err)
		}
		ns := []advise.QuotaNotice{{Kind: "runout", Window: "five_hour", Began: h.now.Add(-2 * time.Hour)}}
		if got := nameTopSession(h.st, "claude-code", h.log("big"), "", ns, h.now, time.Now().Add(time.Minute)); got[0].Most != "" {
			t.Fatalf("named from refused history: %+v", got)
		}
	})
	t.Run("another endpoint", func(t *testing.T) {
		h := newTopNoticeTest(t, "en")
		h.turn("big", h.now.Add(-3*time.Hour), 10)
		h.turn("big", h.now.Add(-time.Hour), 9000)
		ns := []advise.QuotaNotice{{Kind: "runout", Window: "five_hour", Began: h.now.Add(-2 * time.Hour)}}
		if got := nameTopSession(h.st, "claude-code", h.log("big"), "https://example.invalid", ns, h.now, time.Now().Add(time.Minute)); got[0].Most != "" {
			t.Fatalf("another endpoint's window was compared with this account's sessions: %+v", got)
		}
	})
	t.Run("no time left", func(t *testing.T) {
		h := newTopNoticeTest(t, "en")
		h.turn("big", h.now.Add(-3*time.Hour), 10)
		h.turn("big", h.now.Add(-time.Hour), 9000)
		ns := []advise.QuotaNotice{{Kind: "runout", Window: "five_hour", Began: h.now.Add(-2 * time.Hour)}}
		if got := nameTopSession(h.st, "claude-code", h.log("big"), "", ns, h.now, time.Now().Add(time.Minute)); got[0].Most != advise.MostThis {
			t.Fatalf("control: %+v", got)
		}
		if got := nameTopSession(h.st, "claude-code", h.log("big"), "", ns, h.now, time.Now()); got[0].Most != "" {
			t.Fatalf("named past the deadline: %+v", got)
		}
	})
}

// A subagent start states the prompt's facts once per session and cycle, inside the hook's 3 s
// limit, and never opens the ledgers the prompt compares sessions from.
func TestSubagentStartStatesThePaceFactsOnce(t *testing.T) {
	h := newTopNoticeTest(t, "en")
	h.turn("big", h.now.Add(-3*time.Hour), 10)
	h.turn("big", h.now.Add(-time.Hour), 9000)
	if got := h.say("big"); !strings.HasPrefix(got, topFactsEN) {
		t.Fatalf("prompt: %q", got)
	}
	before, began := idlework.Snapshot(), time.Now()
	if u, m := h.spawn("big", "", "", h.now); u != topFactsEN || m != topFactsEN {
		t.Fatalf("first subagent: %q %q", u, m)
	}
	if d := idlework.Snapshot().Since(before); d.Opens != 0 || d.Decodes != 0 {
		t.Fatalf("the subagent hook read a ledger or a log: %+v", d)
	}
	if u, m := h.spawn("big", "", "", h.now); u != "" || m != "" {
		t.Fatalf("second subagent in the cycle: %q %q", u, m)
	}
	if took := time.Since(began); took >= 3*time.Second {
		t.Fatalf("two subagent hooks took %s, over the 3 s limit", took)
	}
	if u, _ := h.spawn("other", "", "", h.now); u != topFactsEN {
		t.Fatalf("another session's first subagent: %q", u)
	}
}
