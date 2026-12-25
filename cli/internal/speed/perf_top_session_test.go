// SPDX-License-Identifier: MIT
package speed

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// topFixture is two Claude Code sessions recorded by the live observer.
type topFixture struct {
	t          *testing.T
	cache, dir string
	from, now  time.Time
}

func newTopFixture(t *testing.T) topFixture {
	t.Helper()
	utc(t)
	grantLocalHistory(t)
	now := time.Date(2026, 11, 16, 12, 0, 0, 0, time.UTC)
	return topFixture{t: t, cache: t.TempDir(), dir: t.TempDir(), from: now.Add(-3 * time.Hour), now: now}
}

// observe records one turn of tokens output ending at at in the log name, under the account ref.
func (f topFixture) observe(name, ref string, at time.Time, tokens int, sidechain bool) string {
	f.t.Helper()
	path := filepath.Join(f.dir, name+".jsonl")
	lines := strings.Join([]string{
		fmt.Sprintf(`{"isSidechain":%t,"type":"user","sessionId":%q,"message":{"role":"user","content":"CANARY-PROMPT"},"timestamp":%q}`, sidechain, name, at.Add(-5*time.Second).Format(time.RFC3339Nano)),
		fmt.Sprintf(`{"isSidechain":%t,"type":"assistant","sessionId":%q,"requestId":"r-%s-%d","message":{"id":"m-%s-%d","model":"claude-opus-5-5","role":"assistant","content":[{"type":"text","text":"x"}],"stop_reason":"end_turn","usage":{"input_tokens":1,"output_tokens":%d,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}},"timestamp":%q}`, sidechain, name, name, at.Unix(), name, at.Unix(), tokens, at.Format(time.RFC3339Nano)),
	}, "\n") + "\n"
	old, _ := os.ReadFile(path)
	if err := os.WriteFile(path, append(old, lines...), 0o600); err != nil {
		f.t.Fatal(err)
	}
	if err := ObserveClaude(f.cache, path, false, Ingest{Subscription: ref, Endpoint: ClaudeEndpointOwn}, at.Add(time.Minute)); err != nil {
		f.t.Fatal(err)
	}
	return path
}

func (f topFixture) top(log, ref string) string {
	f.t.Helper()
	top, ok := TopSessionSince(f.cache, "claude-code", log, ref, f.from, consent.Capture(), f.now)
	switch {
	case !ok:
		return "unknown"
	case top.This:
		return "this"
	}
	return "other " + top.FirstAt.UTC().Format("15:04")
}

func (f topFixture) want(what, log, ref, want string) {
	f.t.Helper()
	if got := f.top(log, ref); got != want {
		f.t.Fatalf("%s: %q, want %q", what, got, want)
	}
}

func TestTopSessionComparesUseSinceTheWindowBegan(t *testing.T) {
	f := newTopFixture(t)
	const acct = "acct-1"
	// Before the window the small session used far more; that does not count.
	small := f.observe("small", acct, f.from.Add(-2*time.Hour), 90000, false)
	f.want("no use in the window", small, acct, "unknown")
	f.observe("small", acct, f.from.Add(time.Hour), 100, false)
	big := f.observe("big", acct, f.from.Add(time.Hour), 5000, false)
	f.want("the session that used most", big, acct, "this")
	f.want("the other session", small, acct, "other 09:59")
	f.want("a session with no use yet", filepath.Join(f.dir, "new.jsonl"), acct, "other 09:59")
	f.want("no account", big, "", "unknown")
	f.want("another account", big, "acct-2", "unknown")
	f.want("no log", "", acct, "unknown")
	// A subagent's log is not a session of its own, however much it used.
	f.observe("agent", acct, f.from.Add(80*time.Minute), 70000, true)
	f.want("a subagent's use", big, acct, "this")
	// Another account's session never counts against this one.
	f.observe("elsewhere", "acct-2", f.from.Add(85*time.Minute), 80000, false)
	f.want("another account's session", big, acct, "this")
	// Equal use names no one.
	f.observe("small", acct, f.from.Add(90*time.Minute), 4899, false)
	f.want("a tie", big, acct, "unknown")
	// The largest use belongs to a session with no known account.
	f.observe("unbound", "", f.from.Add(100*time.Minute), 60000, false)
	f.want("largest use has no account", big, acct, "unknown")
}

func TestTopSessionUnknownWhenTheLedgersCannotTell(t *testing.T) {
	const acct = "acct-1"
	setup := func(t *testing.T) (topFixture, string) {
		f := newTopFixture(t)
		big := f.observe("big", acct, f.from.Add(-time.Hour), 10, false)
		f.observe("big", acct, f.from.Add(time.Hour), 5000, false)
		f.want("control", big, acct, "this")
		return f, big
	}
	t.Run("recording off", func(t *testing.T) {
		f, big := setup(t)
		t.Setenv("MODELPLAN_HISTORY", "off")
		f.want("off", big, acct, "unknown")
	})
	t.Run("readers off", func(t *testing.T) {
		f, big := setup(t)
		t.Setenv("MODELPLAN_READERS", "off")
		f.want("off", big, acct, "unknown")
	})
	t.Run("cleared in the window", func(t *testing.T) {
		f, big := setup(t)
		if err := MarkCleared(f.cache, "claude", f.from.Add(time.Minute)); err != nil {
			t.Fatal(err)
		}
		f.want("cleared", big, acct, "unknown")
	})
	t.Run("recording began in the window", func(t *testing.T) {
		f := newTopFixture(t)
		big := f.observe("big", acct, f.from.Add(time.Hour), 5000, false)
		f.want("late", big, acct, "unknown")
	})
	t.Run("a Codex log that is not in the ledgers", func(t *testing.T) {
		f, _ := setup(t)
		if _, ok := TopSessionSince(f.cache, "codex", filepath.Join(f.dir, "rollout-x.jsonl"), acct, f.from, consent.Capture(), f.now); ok {
			t.Fatal("named a session")
		}
	})
}
