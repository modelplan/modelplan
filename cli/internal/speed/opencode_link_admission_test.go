package speed

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/profile"
)

// claudeHistory writes a consent store, in a private home, whose Claude local history scope is allowed (from since on) or denied.
func claudeHistory(t testing.TB, allowed bool, since ...time.Time) {
	t.Helper()
	t.Setenv("HOME", t.TempDir())
	t.Setenv("XDG_CONFIG_HOME", "")
	t.Setenv(profile.RootEnv, t.TempDir())
	state := consent.Empty()
	state.StoreEpoch = "0123456789abcdef0123456789abcdef"
	record := consent.Record{Allowed: allowed, ConsentTextVersion: consent.TextVersion}
	for _, at := range since {
		record.At = at
	}
	state.Scopes[consent.ScopeClaudeLocalHistory] = record
	b, err := json.Marshal(state)
	if err != nil {
		t.Fatal(err)
	}
	p := consent.Path()
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, b, 0o600); err != nil {
		t.Fatal(err)
	}
}

type linkFixture struct {
	cache, home string
	db          *sql.DB
	msg         func(id, provider, content string, at time.Time, out int)
	link        func(id string)
}

func newLinkFixture(t *testing.T) linkFixture {
	t.Helper()
	cache, home := t.TempDir(), t.TempDir()
	t.Setenv("XDG_DATA_HOME", filepath.Join(home, "data"))
	seedPerf(t, cache, t0.Add(-time.Minute))
	db := sqliteDB(t, OpenCodeDB(home), `
		CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT NOT NULL);
		CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL);
		CREATE TABLE session_part (message_id TEXT, data TEXT);`)
	exec(t, db, `INSERT INTO session_v2 VALUES ('ses-a', '/redacted')`)
	return linkFixture{cache: cache, home: home, db: db,
		msg: func(id, provider, content string, at time.Time, out int) {
			data := fmt.Sprintf(`{"id":%q,"time":{"created":%d,"completed":%d},"model":{"id":"opus","providerID":%q},"content":%s,"tokens":{"input":1000,"output":%d,"reasoning":0,"cache":{"read":0,"write":0}}}`,
				id, ms(at), ms(at.Add(2*time.Second)), provider, content, out)
			exec(t, db, `INSERT INTO session_message VALUES (?, 'ses-a', 'assistant', ?)`, id, data)
		},
		link: func(id string) {
			exec(t, db, `INSERT INTO session_part VALUES (?, '{"type":"text","native":{"sessionID":"claude-x"}}')`, id)
		}}
}

func (f linkFixture) observe(t *testing.T, after time.Duration) {
	t.Helper()
	if err := ObserveOpenCode(f.cache, f.home, Ingest{}, t0.Add(after)); err != nil {
		t.Fatal(err)
	}
}

func (f linkFixture) totals(t *testing.T, after time.Duration) (reqs int, out int64) {
	t.Helper()
	for _, r := range view(t, f.cache, t0.Add(after)).Daily() {
		reqs += r.ObservedRequests
		out += r.ObservedOutputTokens
	}
	return
}

func TestOpenCodeForgetSkipsMalformedUserMessage(t *testing.T) {
	utc(t)
	claudeHistory(t, false)
	f := newLinkFixture(t)
	if err := consent.Transaction(consent.Path(), func(state *consent.State) error {
		state.Scopes[consent.ScopeOpenCodeGoLocalHistory] = consent.Record{Allowed: true, At: t0.Add(-time.Minute), ConsentTextVersion: consent.TextVersion}
		return nil
	}, nil); err != nil {
		t.Fatal(err)
	}
	f.msg("old", "openai", `[]`, t0.Add(-10*time.Second), 1000)
	if err := MarkCleared(f.cache, "opencodego", t0); err != nil {
		t.Fatal(err)
	}
	f.msg("first", "openai", `[]`, t0.Add(5*time.Second), 10)
	exec(t, f.db, `INSERT INTO session_message VALUES ('broken', 'ses-a', 'user', '{')`)
	f.msg("second", "openai", `[]`, t0.Add(10*time.Second), 80)
	for _, at := range []time.Duration{time.Minute, 2 * time.Minute} {
		f.observe(t, at)
		if requests, output := f.totals(t, at); requests != 2 || output != 90 {
			t.Fatalf("scan at %s: got %d requests and %d output tokens, want 2 and 90", at, requests, output)
		}
	}
}

// MP-03. Invariant: a linked request is left out of the OpenCode ledger only while the Claude usage that holds it is in
// the admitted view; with the Claude history denied the OpenCode usage the user allowed is kept.
func TestOpenCodeLinkedRequestIsKeptWhileClaudeHistoryIsDenied(t *testing.T) {
	utc(t)
	claudeHistory(t, false)
	f := newLinkFixture(t)
	f.msg("linked", "claude-agent", `[{"native":{"sessionID":"claude-a"}}]`, t0, 10)
	f.msg("plain", "openai", `[]`, t0.Add(10*time.Second), 80)
	f.observe(t, time.Minute)
	if reqs, out := f.totals(t, time.Minute); reqs != 2 || out != 90 {
		t.Fatalf("Claude denied: %d requests %d output, want the linked one kept (2, 90)", reqs, out)
	}
}

// The Claude ledger holds nothing from before its grant, so a linked request from before it stays OpenCode's own when
// the Claude history is allowed later; one from after it is the transcript's.
func TestOpenCodeLinkedRequestFromBeforeTheClaudeGrantIsKept(t *testing.T) {
	utc(t)
	claudeHistory(t, false)
	f := newLinkFixture(t)
	f.msg("before", "claude-agent", `[{"native":{"sessionID":"claude-a"}}]`, t0, 10)
	f.msg("plain", "openai", `[]`, t0.Add(10*time.Second), 80)
	f.observe(t, time.Minute)
	claudeHistory(t, true, t0.Add(5*time.Minute))
	f.msg("after", "claude-agent", `[{"native":{"sessionID":"claude-a"}}]`, t0.Add(10*time.Minute), 20)
	for _, at := range []time.Duration{11 * time.Minute, 12 * time.Minute} {
		f.observe(t, at)
		if reqs, out := f.totals(t, at); reqs != 2 || out != 90 {
			t.Fatalf("%v: %d requests %d output, want the earlier one kept and the later one left to Claude (2, 90)", at, reqs, out)
		}
	}
}

// The same when the link is written after the request was counted: the sweep takes nothing out while Claude is denied.
func TestOpenCodeLateLinkIsKeptWhileClaudeHistoryIsDenied(t *testing.T) {
	utc(t)
	claudeHistory(t, false)
	f := newLinkFixture(t)
	f.msg("late", "claude-agent", `[]`, t0, 10)
	f.msg("plain", "openai", `[]`, t0.Add(10*time.Second), 80)
	f.observe(t, time.Minute)
	f.link("late")
	f.observe(t, 2*time.Minute)
	if reqs, out := f.totals(t, 2*time.Minute); reqs != 2 || out != 90 {
		t.Fatalf("Claude denied: %d requests %d output, want the linked one kept (2, 90)", reqs, out)
	}
}

// A profile without a consent store: the Claude reader is on there by default, so the linked request is its.
func TestOpenCodeLinkedRequestIsLeftOutWithoutAConsentStore(t *testing.T) {
	utc(t)
	t.Setenv("HOME", t.TempDir())
	t.Setenv("XDG_CONFIG_HOME", "")
	t.Setenv(profile.RootEnv, t.TempDir())
	if !consent.Allowed("claude", consent.Local) {
		t.Fatal("setup: the Claude reader is off")
	}
	f := newLinkFixture(t)
	f.msg("linked", "claude-agent", `[{"native":{"sessionID":"claude-a"}}]`, t0, 10)
	f.msg("plain", "openai", `[]`, t0.Add(10*time.Second), 80)
	f.observe(t, time.Minute)
	if reqs, out := f.totals(t, time.Minute); reqs != 1 || out != 80 {
		t.Fatalf("no consent store: %d requests %d output, want the linked one left to Claude (1, 80)", reqs, out)
	}
}

func TestOpenCodeRecoversLinkedUsageFromLegacyCursor(t *testing.T) {
	utc(t)
	for _, tc := range []struct {
		name                string
		revokeBeforeUpgrade bool
		deletedRequest      bool
		prunedRequest       bool
	}{
		{name: "revoke before upgrade", revokeBeforeUpgrade: true},
		{name: "revoke after upgrade"},
		{name: "database lost a counted request", revokeBeforeUpgrade: true, deletedRequest: true},
		{name: "counted linked request aged out of Seen", revokeBeforeUpgrade: true, prunedRequest: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			claudeHistory(t, true, t0.Add(-time.Minute))
			f := newLinkFixture(t)
			setConsent := func(scope string, allowed bool, at time.Time) {
				t.Helper()
				if err := consent.Transaction(consent.Path(), func(state *consent.State) error {
					state.Scopes[scope] = consent.Record{Allowed: allowed, At: at, ConsentTextVersion: consent.TextVersion}
					if !allowed {
						state.RevokeScope(scope)
					}
					return nil
				}, nil); err != nil {
					t.Fatal(err)
				}
			}
			setConsent(consent.ScopeOpenCodeGoLocalHistory, true, t0.Add(-time.Minute))
			f.msg("cleared", "claude-agent", `[{"native":{"sessionID":"claude-a"}}]`, t0.Add(-time.Second), 50)
			if err := MarkCleared(f.cache, "opencodego", t0.Add(-time.Second)); err != nil {
				t.Fatal(err)
			}
			linkedAt, plainAt := t0, t0.Add(time.Second)
			wantBefore, outBefore, watermark := 1, int64(80), int64(3)
			beforeUpgrade := time.Minute
			if tc.prunedRequest {
				setConsent(consent.ScopeClaudeLocalHistory, true, t0.Add(time.Second))
				f.msg("counted", "claude-agent", `[{"native":{"sessionID":"claude-a"}}]`, t0, 20)
				linkedAt = t0.Add(2 * time.Second)
				plainAt = t0.Add(7 * time.Hour)
				wantBefore, outBefore, watermark = 2, 100, 4
				beforeUpgrade += 7 * time.Hour
			}
			f.msg("linked", "claude-agent", `[{"native":{"sessionID":"claude-a"}}]`, linkedAt, 10)
			if tc.deletedRequest {
				f.msg("deleted", "openai", `[]`, t0, 10)
				wantBefore, outBefore, watermark = 2, 90, 4
			}
			f.msg("plain", "openai", `[]`, plainAt, 80)
			check := func(after time.Duration, reqs int, out int64) {
				t.Helper()
				f.observe(t, after)
				l := view(t, f.cache, t0.Add(after)).Admitted(consent.Capture()).Ledger
				var daily, hourly, sessions int
				var dailyOut, hourlyOut, sessionOut int64
				for _, r := range l.Rows {
					daily += r.ObservedRequests
					dailyOut += r.ObservedOutputTokens
				}
				for _, r := range l.Hourly {
					hourly += r.ObservedRequests
					hourlyOut += r.ObservedOutputTokens
				}
				for _, s := range l.Sessions {
					for _, r := range s.Days {
						sessions += r.ObservedRequests
						sessionOut += r.ObservedOutputTokens
					}
				}
				if daily != reqs || dailyOut != out || hourly != reqs || hourlyOut != out || sessions != reqs || sessionOut != out {
					t.Fatalf("at %v: daily (%d, %d), hourly (%d, %d), sessions (%d, %d), want (%d, %d) in each",
						after, daily, dailyOut, hourly, hourlyOut, sessions, sessionOut, reqs, out)
				}
			}
			check(beforeUpgrade, wantBefore, outBefore)

			// Retain the cursor fields written by the reader before it tracked omissions.
			l, ok := loadPerf(f.cache)
			if !ok {
				t.Fatal("cannot load performance ledger")
			}
			key := "opencode:" + fileKey(OpenCodeDB(f.home))
			c := l.Stores[key]
			if c.RowID != watermark || c.More || len(c.Pending) != 0 {
				t.Fatalf("setup: expected a settled cursor at row %d, got %+v", watermark, c)
			}
			if _, seen := c.Seen[hashID("opencode:counted")]; tc.prunedRequest && seen {
				t.Fatal("setup: the counted request should have aged out of Seen")
			}
			l.Stores[key] = DBCursor{
				Sig: c.Sig, RowID: c.RowID, Mark: c.Mark, Seen: c.Seen,
				Day: c.Day, Checked: c.Checked, Anchor: c.Anchor, File: c.File,
			}
			b, err := json.Marshal(l)
			if err != nil {
				t.Fatal(err)
			}
			if err := write(PerfPath(f.cache), b); err != nil {
				t.Fatal(err)
			}

			if !tc.revokeBeforeUpgrade {
				check(2*time.Minute, 1, 80)
			}
			revokeAt := beforeUpgrade + 2*time.Minute
			setConsent(consent.ScopeClaudeLocalHistory, false, t0.Add(revokeAt))
			if tc.deletedRequest {
				exec(t, f.db, `DELETE FROM session_message WHERE id = 'deleted'`)
				check(revokeAt, wantBefore, outBefore)
				l, _ := loadPerf(f.cache)
				if l.Stores[key].RowID != watermark || l.Stores[key].Seen[hashID("opencode:deleted")] != ms(t0) {
					t.Fatal("the replay replaced the existing request with the recovered one")
				}
				return
			}
			check(revokeAt, wantBefore+1, outBefore+10)
			check(revokeAt+time.Minute, wantBefore+1, outBefore+10)
		})
	}
}

func TestReview2038LegacyReplayKeepsOtherDatabaseUsage(t *testing.T) {
	f, path, _ := legacyOpenCodeFixture(t)
	other := newLinkFixture(t)
	other.cache = f.cache
	otherPath := OpenCodeDB(other.home)
	t.Setenv("MODELPLAN_OPENCODE_DB", otherPath)
	other.msg("other", "openai", `[]`, t0.Add(2*time.Second), 1000)
	other.observe(t, 2*time.Minute)
	checkLegacyOpenCodeTotals(t, f, 2*time.Minute, 2, 1080)

	t.Setenv("MODELPLAN_OPENCODE_DB", path)
	revokeLegacyOpenCodeClaude(t)
	for _, at := range []time.Duration{3 * time.Minute, 4 * time.Minute} {
		f.observe(t, at)
		l := checkLegacyOpenCodeTotals(t, f, at, 2, 1080)
		for db, saved := range map[string]struct {
			row  int64
			seen string
		}{path: {2, "plain"}, otherPath: {1, "other"}} {
			c := l.Stores["opencode:"+fileKey(db)]
			if c.RowID != saved.row || c.Seen[hashID("opencode:"+saved.seen)] == 0 {
				t.Fatalf("cursor for %q lost watermark %d or counted request %q", db, saved.row, saved.seen)
			}
		}
	}
}

func TestReview2038LegacyReplayPreservesVersionOneTotals(t *testing.T) {
	f, _, l := legacyOpenCodeFixture(t)
	l.Rows[0].Parser, l.Rows[0].ObservedOutputTokens = parserOpenCodeV1, 200
	l.Hourly[0].ObservedOutputTokens = 200
	l.Sessions[0].Days[0].ObservedOutputTokens = 200
	writeLegacyOpenCodeFixture(t, f.cache, l)

	revokeLegacyOpenCodeClaude(t)
	for _, at := range []time.Duration{3 * time.Minute, 4 * time.Minute} {
		f.observe(t, at)
		l := checkLegacyOpenCodeTotals(t, f, at, 2, 210)
		parsers := map[string]int64{}
		for _, r := range l.Rows {
			parsers[r.Parser] += r.ObservedOutputTokens
		}
		if parsers[parserOpenCodeV1] != 200 || parsers[ParserOpenCode] != 10 {
			t.Fatalf("unexpected usage by parser: %v", parsers)
		}
	}
}

func legacyOpenCodeFixture(t *testing.T) (linkFixture, string, PerfLedger) {
	t.Helper()
	utc(t)
	t.Setenv("MODELPLAN_OPENCODE_DB", "")
	claudeHistory(t, true, t0.Add(-time.Minute))
	if err := consent.Transaction(consent.Path(), func(state *consent.State) error {
		state.Scopes[consent.ScopeOpenCodeGoLocalHistory] = consent.Record{Allowed: true, At: t0.Add(-time.Minute), ConsentTextVersion: consent.TextVersion}
		return nil
	}, nil); err != nil {
		t.Fatal(err)
	}
	f := newLinkFixture(t)
	path := OpenCodeDB(f.home)
	f.msg("linked", "claude-agent", `[{"native":{"sessionID":"claude-a"}}]`, t0, 10)
	f.msg("plain", "openai", `[]`, t0.Add(time.Second), 80)
	f.observe(t, time.Minute)
	l := checkLegacyOpenCodeTotals(t, f, time.Minute, 1, 80)
	key := "opencode:" + fileKey(path)
	c := l.Stores[key]
	l.Stores[key] = DBCursor{
		Sig: c.Sig, RowID: c.RowID, Mark: c.Mark, Seen: c.Seen,
		Day: c.Day, Checked: c.Checked, Anchor: c.Anchor,
	}
	writeLegacyOpenCodeFixture(t, f.cache, l)
	return f, path, l
}

func writeLegacyOpenCodeFixture(t *testing.T, cache string, l PerfLedger) {
	t.Helper()
	b, err := json.Marshal(l)
	if err != nil {
		t.Fatal(err)
	}
	if err := write(PerfPath(cache), b); err != nil {
		t.Fatal(err)
	}
}

func revokeLegacyOpenCodeClaude(t *testing.T) {
	t.Helper()
	if err := consent.Transaction(consent.Path(), func(state *consent.State) error {
		state.Scopes[consent.ScopeClaudeLocalHistory] = consent.Record{At: t0.Add(3 * time.Minute), ConsentTextVersion: consent.TextVersion}
		state.RevokeScope(consent.ScopeClaudeLocalHistory)
		return nil
	}, nil); err != nil {
		t.Fatal(err)
	}
}

func checkLegacyOpenCodeTotals(t *testing.T, f linkFixture, at time.Duration, wantRequests int, wantOutput int64) PerfLedger {
	t.Helper()
	l := view(t, f.cache, t0.Add(at)).Admitted(consent.Capture()).Ledger
	type totals struct {
		requests int
		output   int64
	}
	var daily, hourly, sessions totals
	for _, r := range l.Rows {
		daily.requests += r.ObservedRequests
		daily.output += r.ObservedOutputTokens
	}
	for _, r := range l.Hourly {
		hourly.requests += r.ObservedRequests
		hourly.output += r.ObservedOutputTokens
	}
	for _, s := range l.Sessions {
		for _, r := range s.Days {
			sessions.requests += r.ObservedRequests
			sessions.output += r.ObservedOutputTokens
		}
	}
	want := totals{wantRequests, wantOutput}
	if daily != want || hourly != want || sessions != want {
		t.Fatalf("at %v: daily %+v, hourly %+v, sessions %+v, want %+v in each", at, daily, hourly, sessions, want)
	}
	raw, ok := loadPerf(f.cache)
	if !ok {
		t.Fatal("cannot load performance ledger")
	}
	return raw
}

func TestOpenCodeReconcilesLinkedRequestsAfterClaudeConsentChanges(t *testing.T) {
	utc(t)
	for _, order := range []string{
		"deny then regrant", "forget then regrant", "forget and regrant before next scan",
		"deny beyond the cursor deduplication window", "OpenCode deny then regrant", "OpenCode forget then regrant",
	} {
		t.Run(order, func(t *testing.T) {
			claudeHistory(t, true, t0.Add(-time.Minute))
			f := newLinkFixture(t)
			setConsent := func(scope string, allowed bool, at time.Time) {
				t.Helper()
				err := consent.Transaction(consent.Path(), func(state *consent.State) error {
					state.Scopes[scope] = consent.Record{Allowed: allowed, At: at, ConsentTextVersion: consent.TextVersion}
					if !allowed {
						state.RevokeScope(scope)
					}
					return nil
				}, nil)
				if err != nil {
					t.Fatal(err)
				}
			}
			check := func(at time.Duration, wantRequests int, wantOutput int64) {
				t.Helper()
				f.observe(t, at)
				admission := consent.Capture()
				var requests int
				var output int64
				for _, r := range view(t, f.cache, t0.Add(at)).Admitted(admission).Daily() {
					if r.Source == "opencode" {
						requests += r.ObservedRequests
						output += r.ObservedOutputTokens
					}
				}
				if requests != wantRequests || output != wantOutput {
					t.Errorf("at %v: got (%d, %d), want (%d, %d)", at, requests, output, wantRequests, wantOutput)
				}
			}

			setConsent(consent.ScopeOpenCodeGoLocalHistory, true, t0.Add(-time.Minute))
			f.msg("linked", "claude-agent", `[{"native":{"sessionID":"claude-a"}}]`, t0, 10)
			f.msg("late", "claude-agent", `[]`, t0.Add(5*time.Second), 20)
			f.msg("plain", "openai", `[]`, t0.Add(10*time.Second), 80)
			check(time.Minute, 2, 100)
			f.link("late")
			check(2*time.Minute, 1, 80)

			clear := func(tool string) {
				t.Helper()
				if err := MarkCleared(f.cache, tool, t0.Add(2*time.Minute)); err != nil {
					t.Fatal(err)
				}
			}
			switch order {
			case "deny beyond the cursor deduplication window":
				f.msg("recent", "openai", `[]`, t0.Add(7*time.Hour), 40)
				check(7*time.Hour+time.Minute, 2, 120)
				setConsent(consent.ScopeClaudeLocalHistory, false, t0.Add(7*time.Hour+2*time.Minute))
				check(7*time.Hour+2*time.Minute, 4, 150)
				check(7*time.Hour+3*time.Minute, 4, 150)
			case "OpenCode deny then regrant", "OpenCode forget then regrant":
				if order == "OpenCode forget then regrant" {
					clear("opencodego")
				}
				setConsent(consent.ScopeOpenCodeGoLocalHistory, false, t0.Add(3*time.Minute))
				setConsent(consent.ScopeClaudeLocalHistory, false, t0.Add(3*time.Minute))
				check(3*time.Minute, 0, 0)
				setConsent(consent.ScopeOpenCodeGoLocalHistory, true, t0.Add(4*time.Minute))
				f.msg("new", "openai", `[]`, t0.Add(5*time.Minute), 40)
				check(6*time.Minute, 1, 40)
			default:
				if order != "deny then regrant" {
					clear("claude")
				}
				if order != "forget and regrant before next scan" {
					setConsent(consent.ScopeClaudeLocalHistory, false, t0.Add(3*time.Minute))
					check(3*time.Minute, 3, 110)
					check(4*time.Minute, 3, 110)
				}
				setConsent(consent.ScopeClaudeLocalHistory, true, t0.Add(5*time.Minute))
				check(6*time.Minute, 3, 110)
				f.msg("new-linked", "claude-agent", `[{"native":{"sessionID":"claude-a"}}]`, t0.Add(6*time.Minute), 40)
				check(7*time.Minute, 3, 110)
			}
		})
	}
}

func TestReview1955RebuiltDBKeepsDeferredIdentity(t *testing.T) {
	utc(t)
	claudeHistory(t, true)
	f := newLinkFixture(t)
	f.msg("linked", "claude-agent", `[{"native":{"sessionID":"claude-a"}}]`, t0, 10)
	f.msg("plain", "openai", `[]`, t0.Add(time.Second), 80)
	f.msg("watermark", "openai", `[]`, t0.Add(2*time.Second), 40)
	f.observe(t, time.Minute)
	if n, out := f.totals(t, time.Minute); n != 2 || out != 120 {
		t.Fatalf("before rebuild: (%d, %d), want (2, 120)", n, out)
	}

	exec(t, f.db, `BEGIN;
		ALTER TABLE session_message RENAME TO old_message;
		CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL);
		INSERT INTO session_message SELECT * FROM old_message ORDER BY CASE id WHEN 'plain' THEN 1 WHEN 'linked' THEN 2 ELSE 3 END;
		DROP TABLE old_message;
		COMMIT;`)
	claudeHistory(t, false)
	for _, at := range []time.Duration{2 * time.Minute, 3 * time.Minute} {
		f.observe(t, at)
		if n, out := f.totals(t, at); n != 3 || out != 130 {
			t.Fatalf("after rebuild at %v: (%d, %d), want (3, 130)", at, n, out)
		}
	}
}

func TestReview1955DeferredCapacity(t *testing.T) {
	utc(t)
	claudeHistory(t, true)
	f := newLinkFixture(t)
	setClaude := func(allowed bool) {
		t.Helper()
		if err := consent.Transaction(consent.Path(), func(state *consent.State) error {
			state.Scopes[consent.ScopeClaudeLocalHistory] = consent.Record{Allowed: allowed, ConsentTextVersion: consent.TextVersion}
			if !allowed {
				state.RevokeScope(consent.ScopeClaudeLocalHistory)
			}
			return nil
		}, nil); err != nil {
			t.Fatal(err)
		}
	}
	if err := consent.Transaction(consent.Path(), func(state *consent.State) error {
		state.Scopes[consent.ScopeOpenCodeGoLocalHistory] = consent.Record{Allowed: true, At: t0, ConsentTextVersion: consent.TextVersion}
		return nil
	}, nil); err != nil {
		t.Fatal(err)
	}
	if err := MarkCleared(f.cache, "opencodego", t0.Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	const link = `[{"native":{"sessionID":"claude-a"}}]`
	f.msg("before-grant", "claude-agent", link, t0.Add(-time.Second), 1000)
	f.msg("before-clear", "claude-agent", link, t0, 1000)
	f.msg("plain", "openai", `[]`, t0.Add(4*time.Second), 80)

	const eligible = 20001
	exec(t, f.db, `WITH RECURSIVE ids(n) AS (
		VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n < ?
	) INSERT INTO session_message
	SELECT 'linked-'||n, 'ses-a', 'assistant',
		json_object('id', 'linked-'||n, 'time', json_object('created', ?, 'completed', ?),
			'model', json_object('id', 'opus', 'providerID', 'claude-agent'),
			'content', json(?), 'tokens', json_object('output', 10))
	FROM ids`, eligible, ms(t0.Add(3*time.Second)), ms(t0.Add(5*time.Second)), link)
	scans := (eligible+3)/dbBatch + 1
	for i := 1; i <= scans; i++ {
		f.observe(t, time.Duration(i)*time.Minute)
	}
	if n, out := f.totals(t, time.Duration(scans)*time.Minute); n != 1 || out != 80 {
		t.Fatalf("before denial: (%d, %d), want (1, 80)", n, out)
	}

	setClaude(false)
	last := 1
	for i := 1; i <= scans+2; i++ {
		at := time.Duration(scans+i) * time.Minute
		f.observe(t, at)
		n, out := f.totals(t, at)
		if n < last || n-last > dbBatch || n > eligible+1 || out != int64(80+10*(n-1)) {
			t.Fatalf("scan %d: (%d, %d) after %d requests, want bounded, exact recovery", i, n, out, last)
		}
		if i >= scans && n != eligible+1 {
			t.Fatalf("scan %d: recovered %d of %d eligible requests", i, n-1, eligible)
		}
		last = n
	}
}
