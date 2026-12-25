// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// rhythmFixture is a saved Claude login whose provider answers from used, on a clock the test sets.
type rhythmFixture struct {
	t     *testing.T
	paths Paths
	used  float64
	calls int
	at    time.Time
}

func newRhythmFixture(t *testing.T, used float64) *rhythmFixture {
	f := &rhythmFixture{t: t, paths: claudeTestPaths(t), used: used}
	old := claudeAccountReader.Managed
	claudeAccountReader.Managed = func(_ context.Context, _ *http.Client, r readerContext) readerOutcome {
		f.calls++
		value := f.used
		return readerOutcome{Entry: readerEntry{Status: "ok", Account: &Account{Source: "claude-code", ObservedAt: r.Now, Windows: []Window{{Kind: "five_hour", UsedPercent: &value}}}}}
	}
	t.Cleanup(func() { claudeAccountReader.Managed = old })
	return f
}

// agentWrote records, as the local session observation does, that an agent wrote at that moment.
func (f *rhythmFixture) agentWrote(at time.Time) {
	path := filepath.Join(f.paths.Cache, "observed", "perf.json")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		f.t.Fatal(err)
	}
	stamp := at.Format(time.RFC3339)
	ledger := `{"schemaVersion":1,"since":"2026-01-01T00:00:00Z","rows":[],"live":[{"key":"k","ref":"r","source":"claude-code","model":"m","effort":"","speed":"","startedAt":"` + stamp + `","lastAt":"` + stamp + `"}]}`
	if err := os.WriteFile(path, []byte(ledger), 0o600); err != nil {
		f.t.Fatal(err)
	}
}

// read runs one pass and reports whether it asked the provider.
func (f *rhythmFixture) read(ctx context.Context, at time.Time) bool {
	f.t.Helper()
	before := f.calls
	if err := RefreshNative(ctx, f.paths, at); err != nil {
		f.t.Fatal(err)
	}
	return f.calls > before
}

func (f *rhythmFixture) shown(at time.Time) float64 {
	f.t.Helper()
	report := Report{}
	applyManaged(&report, f.paths, "claude", at)
	if len(report.Accounts) != 1 || len(report.Accounts[0].Windows) != 1 || report.Accounts[0].Windows[0].UsedPercent == nil {
		f.t.Fatalf("no single window: %+v", report.Accounts)
	}
	return *report.Accounts[0].Windows[0].UsedPercent
}

// The table of issue #3166: the login showed 99% for half an hour while nothing changed, the user
// then redeemed a reset and worked, and even their refresh was skipped as not due. The times are the
// issue's; the date and values are invented. This test uses no name that the old code lacks.
func TestIssue3166ResetShowsBeforeTheOldLadder(t *testing.T) {
	at := func(hour, minute, second int) time.Time { return time.Date(2026, 10, 27, hour, minute, second, 0, time.UTC) }
	// An hour of unchanged readings, every minute, ending with a read at 02:27:33.
	quiet := func(t *testing.T) *rhythmFixture {
		f := newRhythmFixture(t, 99)
		claudeClock = func() time.Time { return at(2, 27, 33) }
		var last time.Time
		for now := at(0, 27, 33); !now.After(at(2, 27, 33)); now = now.Add(time.Minute) {
			if f.read(context.Background(), now) {
				last = now
			}
		}
		if f.shown(at(2, 28, 0)) != 99 || at(2, 27, 33).Sub(last) >= 30*time.Minute {
			t.Fatalf("setup: last read %s", last)
		}
		f.used = 1
		return f
	}
	t.Run("agent activity makes the read due at the floor", func(t *testing.T) {
		f := quiet(t)
		f.agentWrote(at(2, 42, 49))
		if !f.read(context.Background(), at(2, 42, 49)) || f.shown(at(2, 43, 0)) != 1 {
			t.Fatal("an agent worked and the old reading stayed")
		}
	})
	t.Run("the refresh the user asks for reads", func(t *testing.T) {
		f := quiet(t)
		if !f.read(WithManualRefresh(context.Background()), at(2, 50, 17)) || f.shown(at(2, 50, 18)) != 1 {
			t.Fatal("an explicit refresh waited for the rhythm")
		}
	})
}

func TestReadRhythm(t *testing.T) {
	f := newRhythmFixture(t, 50)
	start := claudeTestNow
	minute := func(m int) time.Time { return start.Add(time.Duration(m) * time.Minute) }
	due := func(change func(*Paths), at time.Time) bool {
		p := f.paths
		if change != nil {
			change(&p)
		}
		return NativeDue(p, at)
	}
	// dueFrom: not due one second before at, due at it.
	dueFrom := func(name string, change func(*Paths), at time.Time) {
		t.Helper()
		if due(change, at.Add(-time.Second)) || !due(change, at) {
			t.Fatalf("%s: not due exactly from %s", name, at.Sub(start))
		}
	}
	read := func(name string, ctx context.Context, at time.Time) {
		t.Helper()
		if !f.read(ctx, at) {
			t.Fatalf("%s: not read at %s", name, at.Sub(start))
		}
	}
	read("first", context.Background(), start)
	dueFrom("a number just moved", nil, minute(5))
	// Idle: the same number five hours later.
	read("idle", context.Background(), minute(300))
	dueFrom("idle", nil, minute(330))
	dueFrom("looked", func(p *Paths) { p.LookedAt = minute(301) }, minute(305))
	dueFrom("looked later", func(p *Paths) { p.LookedAt = minute(310) }, minute(310))
	dueFrom("woke", func(p *Paths) { p.WokeAt = minute(312) }, minute(305))
	f.agentWrote(minute(302))
	dueFrom("active", nil, minute(305))
	if err := os.Remove(filepath.Join(f.paths.Cache, "observed", "perf.json")); err != nil {
		t.Fatal(err)
	}

	// A window of the stored reading resets while nothing else happens.
	s, err := loadReaderState(f.paths.Cache, "claude")
	if err != nil {
		t.Fatal(err)
	}
	reset := minute(317)
	s.Entries[0].Account.Windows[0].ResetsAt = &reset
	if err := saveReaderState(f.paths.Cache, s); err != nil {
		t.Fatal(err)
	}
	dueFrom("reset passed", nil, reset)

	// The user's refresh waits for the floor alone.
	if f.read(WithManualRefresh(context.Background()), minute(305).Add(-time.Second)) {
		t.Fatal("a refresh went under the floor")
	}
	read("explicit refresh", WithManualRefresh(context.Background()), minute(305))

	// Retry-After holds every read, on success and on failure.
	base := claudeAccountReader.Managed
	for i, status := range []string{"ok", "error"} {
		asked := minute(600 + 100*i)
		until := asked.Add(40 * time.Minute)
		claudeAccountReader.Managed = func(ctx context.Context, c *http.Client, r readerContext) readerOutcome {
			out := base(ctx, c, r)
			if status == "error" {
				out.Entry = readerEntry{Status: "error", ErrorCode: "http_429"}
			}
			out.RetryAfter = until
			return out
		}
		read("limited "+status, context.Background(), asked)
		claudeAccountReader.Managed = base
		agent := func(p *Paths) { p.LookedAt, p.WokeAt = asked.Add(time.Minute), asked.Add(time.Minute) }
		if due(agent, until.Add(-time.Second)) || f.read(WithManualRefresh(context.Background()), until.Add(-time.Second)) {
			t.Fatalf("%s: read before Retry-After", status)
		}
		read("after Retry-After "+status, WithManualRefresh(context.Background()), until)
	}
}

// The rhythm is the automatic schedule only: after a failure its back-off stays, and the user's
// refresh alone goes at the floor.
func TestReadRhythmKeepsFailureBackOff(t *testing.T) {
	f := newRhythmFixture(t, 50)
	claudeAccountReader.Managed = func(_ context.Context, _ *http.Client, _ readerContext) readerOutcome {
		f.calls++
		return readerOutcome{Entry: readerEntry{Status: "error", ErrorCode: "http_500"}}
	}
	start := claudeTestNow
	if !f.read(context.Background(), start) {
		t.Fatal("not read")
	}
	p := f.paths
	p.LookedAt, p.WokeAt = start.Add(time.Minute), start.Add(time.Minute)
	f.agentWrote(start.Add(time.Minute))
	if NativeDue(p, start.Add(10*time.Minute-time.Second)) || !NativeDue(p, start.Add(10*time.Minute)) {
		t.Fatal("a signal changed the failure back-off")
	}
	if !f.read(WithManualRefresh(context.Background()), start.Add(5*time.Minute)) {
		t.Fatal("an explicit refresh waited for the back-off")
	}
}

// `quota --refresh-account` goes through this: the user's refresh of the saved logins, at the floor.
func TestRefreshSavedLoginsAsksAtTheFloor(t *testing.T) {
	f := newRhythmFixture(t, 50)
	start := claudeTestNow
	if !f.read(context.Background(), start) {
		t.Fatal("not read")
	}
	for _, c := range []struct {
		after time.Duration
		calls int
	}{{5*time.Minute - time.Second, 1}, {5 * time.Minute, 2}} {
		if err := RefreshSavedLogins(context.Background(), f.paths, start.Add(c.after)); err != nil {
			t.Fatal(err)
		}
		if f.calls != c.calls {
			t.Fatalf("at +%s: %d reads, want %d", c.after, f.calls, c.calls)
		}
	}
}
