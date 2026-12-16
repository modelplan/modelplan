// SPDX-License-Identifier: MIT
package quota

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
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// #1641 review round 1 (ghsol, ZC-1..ZC-4). Invariants:
//   ZC-1: work started on account A never acquires account B's reference after a switch, in the
//         activity ring or in Destinations; work started on B binds to B.
//   ZC-2: the observer opens nothing of ZCode and binds nothing when production no longer selects a
//         ZCode route (another GLM source configured).
//   ZC-3: a subscription reference is never derived from a credential (D632): a sign-in named only by
//         the plaintext key mirror gets none.
//   ZC-4: a reading with no current window unlocks nothing; a fresh reading does again.

var b11Routes = []string{"zcode.provider_file_key", "zcode.signin"}

func b11ZCodeDB(t *testing.T, home string) *sql.DB {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(speed.ZCodeDB(home)), 0o700); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", "file:"+speed.ZCodeDB(home))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	for _, q := range []string{
		`CREATE TABLE model_usage (id TEXT PRIMARY KEY, session_id TEXT, turn_id TEXT, model_id TEXT, started_at INTEGER,
			completed_at INTEGER, duration_ms INTEGER, input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER,
			cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER, agent TEXT, mode TEXT)`,
		`CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, path TEXT, title TEXT, project_id TEXT)`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	return db
}

func b11Request(t *testing.T, db *sql.DB, id, session string, start time.Time) {
	t.Helper()
	_, _ = db.Exec(`INSERT OR IGNORE INTO session VALUES (?, ?, '', 't', ?)`, session, "/work/"+session, "prj-"+session)
	if _, err := db.Exec(`INSERT INTO model_usage (id, session_id, turn_id, model_id, started_at, completed_at, input_tokens, output_tokens, cache_read_input_tokens)
		VALUES (?, ?, 't', 'glm-5.4', ?, ?, 9000, 300, 7000)`, id, session, start.UnixMilli(), start.Add(5*time.Second).UnixMilli()); err != nil {
		t.Fatal(err)
	}
	// The observer notices a changed database by its metadata, as ZCode's own writes move it.
	home, _ := os.UserHomeDir()
	b11Touch(t, start.Add(5*time.Second), speed.ZCodeDB(home))
}

// b11Observe is what observeAgents (cmd/modelplan/main.go) does for ZCode.
func b11Observe(t *testing.T, cache, home string, now time.Time) {
	t.Helper()
	_, ref, since := ZCodeActivity(cache, consent.Capture(), now)
	if err := speed.ObserveZCode(cache, home, speed.Ingest{Subscription: ref, SubscriptionSince: since}, now); err != nil {
		t.Fatal(err)
	}
}

// b11SessionRefs: the subscription each ZCode perf session is filed under, by its first request's
// start offset (sessions are opaque; requests here start one per session).
func b11SessionRefs(t *testing.T, cache string) []string {
	t.Helper()
	l, _ := speed.LoadPerf(cache)
	out := []string{}
	for _, s := range l.Sessions {
		if s.Source == "zcode" {
			out = append(out, s.SubscriptionRef)
		}
	}
	return out
}

func TestB11ZC1AccountSwitchNeverMovesWorkToTheNewAccount(t *testing.T) {
	for _, route := range b11Routes {
		t.Run(route, func(t *testing.T) {
			t.Cleanup(lcRestart)
			r := zcodeActivityRoute(t, route)
			t.Setenv("MODELPLAN_HISTORY", "")
			home, _ := os.UserHomeDir()
			writeZCodeCLIConfig(t, home, "https://api.z.ai/api/coding/paas/v4")
			_ = ProductionPathsWithAdmission(r.cache, "1.0.0", consent.Capture())
			s := func(d time.Duration) time.Time { return r.at.Add(d) }
			log := filepath.Join(home, ".zcode", "cli", "log", "2026-12-09.jsonl")
			_ = os.MkdirAll(filepath.Dir(log), 0o700)
			body := ""
			o := speed.NewActivityObserver()
			write := func(lines string, now time.Time) {
				body += lines
				_ = os.WriteFile(log, []byte(body), 0o600)
				b11Touch(t, now, log)
			}
			db := b11ZCodeDB(t, home)
			b11Observe(t, r.cache, home, r.at) // the ledger starts

			// Account A works: a turn in flight and a completed request the DB observer has not read yet.
			write(zcodeLogLine("turn.started", "sA", "turnA", s(10*time.Second)), s(11*time.Second))
			_, refA, running := zcodeActivityRow(t, o, r.cache, s(12*time.Second))
			if refA == "" || !running {
				t.Fatalf("setup: A's turn does not run on A (ref %q, running %v)", refA, running)
			}
			b11Request(t, db, "a1", "zA", s(30*time.Second))

			// The user switches to B; A's turn goes on (a tool call) and B is read.
			r.switchAccount(s(60 * time.Second))
			write(zcodeLogLine("tool.call.started", "sA", "turnA", s(70*time.Second)), s(70*time.Second))
			r.read(s(120 * time.Second))
			_ = ProductionPathsWithAdmission(r.cache, "1.0.0", consent.Capture())
			_, refB, running := zcodeActivityRow(t, o, r.cache, s(125*time.Second))
			if refB == "" || refB == refA {
				t.Fatalf("setup: no new account after the switch (A %q, B %q)", refA, refB)
			}
			if running {
				t.Fatal("A's turn, started before the switch, runs on B's row")
			}
			b11Observe(t, r.cache, home, s(125*time.Second))
			for _, ref := range b11SessionRefs(t, r.cache) {
				if ref == refB {
					t.Fatal("A's request, started before the switch, is filed under B in Destinations")
				}
			}
			// Work started on B binds to B.
			write(zcodeLogLine("turn.started", "sB", "turnB", s(130*time.Second)), s(131*time.Second))
			if _, _, running := zcodeActivityRow(t, o, r.cache, s(132*time.Second)); !running {
				t.Fatal("B's own turn does not run on B")
			}
			b11Request(t, db, "b1", "zB", s(140*time.Second))
			b11Observe(t, r.cache, home, s(200*time.Second)) // past the DB observer's own interval (dbEvery)
			found := false
			for _, ref := range b11SessionRefs(t, r.cache) {
				found = found || ref == refB
			}
			if !found {
				l, ok := speed.LoadPerf(r.cache)
				t.Fatalf("B's request is not filed under B: %v (ledger ok %v rows %+v sessions %+v)", b11SessionRefs(t, r.cache), ok, l.Rows, l.Sessions)
			}
		})
	}
}

func TestB11ZC2AnotherConfiguredGLMSourceClosesZCode(t *testing.T) {
	for _, route := range b11Routes {
		t.Run(route, func(t *testing.T) {
			t.Cleanup(lcRestart)
			r := zcodeActivityRoute(t, route)
			home, _ := os.UserHomeDir()
			writeZCodeCLIConfig(t, home, "https://api.z.ai/api/coding/paas/v4")
			_ = ProductionPathsWithAdmission(r.cache, "1.0.0", consent.Capture())
			now := r.at.Add(30 * time.Second)
			if root, ref, _ := ZCodeActivity(r.cache, consent.Capture(), now); root == "" || ref == "" {
				t.Fatal("setup: the route does not bind")
			}
			// The user selects another GLM source in ModelPlan's connections file; ZCode's cache stays warm.
			file := profile.ConfigFile(home, "connections.json")
			_ = os.MkdirAll(filepath.Dir(file), 0o700)
			if err := os.WriteFile(file, []byte(`{"schemaVersion":1,"quotaSources":[{"provider":"zai","backend":"native","enabled":true}]}`), 0o600); err != nil {
				t.Fatal(err)
			}
			if root, ref, _ := ZCodeActivity(r.cache, consent.Capture(), now); root != "" || ref != "" {
				t.Fatalf("a GLM source chosen elsewhere still opens ZCode (root %q) or binds (ref %q)", root, ref)
			}
			if ref := ZCodeSubscription(r.cache, consent.Capture(), now); ref != "" {
				t.Fatalf("the DB ingest would still bind ZCode sessions to %q", ref)
			}
		})
	}
}

func TestB11ZC3MirrorOnlySignInGetsNoReference(t *testing.T) {
	t.Cleanup(lcRestart)
	cache, home, dir, read := d632SignIn(t, "")
	// A legacy Coding Plan sign-in: no stored profile identity, the key only in the plaintext mirror.
	review1284Edit(t, dir, "config.json", func(m map[string]any) {
		for _, p := range m["provider"].(map[string]any) {
			p.(map[string]any)["options"].(map[string]any)["apiKey"] = "mirror-key-canary"
		}
	})
	if err := os.WriteFile(filepath.Join(dir, "credentials.json"), []byte(`{}`), 0o600); err != nil {
		t.Fatal(err)
	}
	at := b11After()
	newZCodeServer(t, b11QuotaBody(at), 200, "api.z.ai")
	read(at)
	s := loadZaiConfigState(cache)
	if s.Good == nil || s.Good.Status != "ok" {
		t.Fatalf("setup: the mirror-only sign-in did not read: %+v", s)
	}
	if s.Good.SubscriptionRef != "" {
		t.Fatalf("a reference (%q) was derived from the key mirror", s.Good.SubscriptionRef)
	}
	b, _ := os.ReadFile(subscriptionsPath(cache))
	var m subscriptionMap
	_ = json.Unmarshal(b, &m)
	for _, item := range m.Refs {
		if item.Basis == zcodeLoginBasis {
			t.Fatalf("a sign-in reference was allocated from the key mirror: %+v", item)
		}
	}
	_ = ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
	if ref := ZCodeSubscription(cache, consent.Capture(), at.Add(time.Minute)); ref != "" {
		t.Fatalf("the mirror-only sign-in binds %q", ref)
	}
	_ = home
}

func TestB11ZC4ExpiredReadingUnlocksNothing(t *testing.T) {
	for _, route := range b11Routes {
		t.Run(route, func(t *testing.T) {
			t.Cleanup(lcRestart)
			r := zcodeActivityRoute(t, route)
			home, _ := os.UserHomeDir()
			writeZCodeCLIConfig(t, home, "https://api.z.ai/api/coding/paas/v4")
			_ = ProductionPathsWithAdmission(r.cache, "1.0.0", consent.Capture())
			if root, _, _ := ZCodeActivity(r.cache, consent.Capture(), r.at.Add(time.Hour)); root == "" {
				t.Fatal("setup: a current reading does not bind")
			}
			// The only window reset (b11QuotaBody: at + 3 h) and no refresh came.
			later := r.at.Add(3*time.Hour + time.Minute)
			if root, ref, _ := ZCodeActivity(r.cache, consent.Capture(), later); root != "" || ref != "" {
				t.Fatalf("an expired reading still opens ZCode (root %q) or binds (ref %q)", root, ref)
			}
			// A fresh reading restores the binding.
			r.read(later)
			_ = ProductionPathsWithAdmission(r.cache, "1.0.0", consent.Capture())
			if root, ref, _ := ZCodeActivity(r.cache, consent.Capture(), later.Add(time.Minute)); root == "" || ref == "" {
				t.Fatal(fmt.Sprintf("a fresh reading does not restore the binding (root %q, ref %q)", root, ref))
			}
		})
	}
}

// #1641 review round 2 (ghsol; coordinator ruling 1641b). Invariants:
//   ZC-1:  after A -> unverified B -> A, B's work (an active turn, an unread request) never binds to A;
//          A's new work does.
//   ZC-1b: a ZCode session with requests on both sides of an account cutoff, or under two
//          references, is shown under no account; a session wholly on B's side binds to B.

// b11RouteFile is the file the route's account lives in (what switchAccount rewrites).
func b11RouteFile(route, home string) string {
	if route == "zcode.signin" {
		return filepath.Join(ZCodeLoginDir(home), "credentials.json")
	}
	return ZCodeProviderConfig(home)
}

func TestB11ZC1ReturnToANeverTakesBsWork(t *testing.T) {
	for _, route := range b11Routes {
		t.Run(route, func(t *testing.T) {
			t.Cleanup(lcRestart)
			r := zcodeActivityRoute(t, route)
			t.Setenv("MODELPLAN_HISTORY", "")
			home, _ := os.UserHomeDir()
			writeZCodeCLIConfig(t, home, "https://api.z.ai/api/coding/paas/v4")
			_ = ProductionPathsWithAdmission(r.cache, "1.0.0", consent.Capture())
			s := func(d time.Duration) time.Time { return r.at.Add(d) }
			log := filepath.Join(home, ".zcode", "cli", "log", "2026-12-09.jsonl")
			_ = os.MkdirAll(filepath.Dir(log), 0o700)
			body := ""
			o := speed.NewActivityObserver()
			write := func(lines string, now time.Time) {
				body += lines
				_ = os.WriteFile(log, []byte(body), 0o600)
				b11Touch(t, now, log)
			}
			db := b11ZCodeDB(t, home)
			b11Observe(t, r.cache, home, r.at) // the ledger starts

			// A works and is verified: the binding memo holds A's cutoff.
			write(zcodeLogLine("turn.started", "sA", "turnA", s(10*time.Second)), s(11*time.Second))
			_, refA, running := zcodeActivityRow(t, o, r.cache, s(12*time.Second))
			if refA == "" || !running {
				t.Fatalf("setup: A's turn does not run on A (ref %q, running %v)", refA, running)
			}
			write(zcodeLogLine("turn.completed", "sA", "turnA", s(20*time.Second)), s(20*time.Second))
			aFile := b11RouteFile(route, home)
			aBytes, err := os.ReadFile(aFile)
			if err != nil {
				t.Fatal(err)
			}

			// The user switches to B; ModelPlan has no verified B reading, so the gate is closed.
			r.switchAccount(s(60 * time.Second))
			_ = ProductionPathsWithAdmission(r.cache, "1.0.0", consent.Capture())
			if root, ref, _ := zcodeActivityRow(t, o, r.cache, s(62*time.Second)); root != "" || ref != "" {
				t.Fatalf("setup: an unverified B opens the gate (root %q, ref %q)", root, ref)
			}
			// B works: a turn still running at the return, and a request the DB observer has not read.
			write(zcodeLogLine("turn.started", "sB", "turnB", s(70*time.Second)), s(70*time.Second))
			b11Request(t, db, "b1", "zB", s(75*time.Second))

			// The user signs in to A again: the same account, reference and reading generation.
			if err := os.WriteFile(aFile, aBytes, 0o600); err != nil {
				t.Fatal(err)
			}
			b11Touch(t, s(110*time.Second), aFile)
			if route == "zcode.provider_file_key" {
				r.read(s(112 * time.Second)) // the key route keeps no reading across a key change
			}
			_ = ProductionPathsWithAdmission(r.cache, "1.0.0", consent.Capture())
			_, ref, running := zcodeActivityRow(t, o, r.cache, s(115*time.Second))
			if ref != refA {
				t.Fatalf("setup: back on A the row binds %q, want A %q", ref, refA)
			}
			if running {
				t.Fatal("B's turn, started while B was signed in, runs on A's row after the return")
			}
			b11Observe(t, r.cache, home, s(120*time.Second))
			for _, got := range b11SessionRefs(t, r.cache) {
				if got == refA {
					t.Fatal("B's request, made while B was signed in, is filed under A in Destinations")
				}
			}
			// A's new work binds to A.
			write(zcodeLogLine("turn.started", "sA2", "turnA2", s(130*time.Second)), s(131*time.Second))
			if _, _, running := zcodeActivityRow(t, o, r.cache, s(132*time.Second)); !running {
				t.Fatal("A's new turn does not run on A")
			}
			b11Request(t, db, "a2", "zA2", s(140*time.Second))
			b11Observe(t, r.cache, home, s(200*time.Second))
			found := false
			for _, got := range b11SessionRefs(t, r.cache) {
				found = found || got == refA
			}
			if !found {
				t.Fatalf("A's new request is not filed under A: %v", b11SessionRefs(t, r.cache))
			}
		})
	}
}

// b11TokenRequest is one ZCode request with its own turn and output token count, so a test can tell
// opaque sessions apart by their totals.
func b11TokenRequest(t *testing.T, db *sql.DB, id, session string, start time.Time, output int) {
	t.Helper()
	_, _ = db.Exec(`INSERT OR IGNORE INTO session VALUES (?, ?, '', 't', ?)`, session, "/work/"+session, "prj-"+session)
	if _, err := db.Exec(`INSERT INTO model_usage (id, session_id, turn_id, model_id, started_at, completed_at, input_tokens, output_tokens, cache_read_input_tokens)
		VALUES (?, ?, ?, 'glm-5.4', ?, ?, 9000, ?, 7000)`, id, session, "turn-"+id, start.UnixMilli(), start.Add(5*time.Second).UnixMilli(), output); err != nil {
		t.Fatal(err)
	}
	home, _ := os.UserHomeDir()
	b11Touch(t, start.Add(5*time.Second), speed.ZCodeDB(home))
}

// b11RefsByOutput: each ZCode session's subscription, by the session's total output tokens.
func b11RefsByOutput(t *testing.T, cache string) map[int64]string {
	t.Helper()
	l, _ := speed.LoadPerf(cache)
	out := map[int64]string{}
	for _, s := range l.Sessions {
		if s.Source != "zcode" {
			continue
		}
		var n int64
		for _, d := range s.Days {
			n += d.ObservedOutputTokens
		}
		out[n] = s.SubscriptionRef
	}
	return out
}

func TestB11ZC1bMixedAccountSessionStaysUnbound(t *testing.T) {
	t.Cleanup(lcRestart)
	r := zcodeActivityRoute(t, "zcode.provider_file_key") // consent and a ZCode home; the references below are explicit
	t.Setenv("MODELPLAN_HISTORY", "")
	home, _ := os.UserHomeDir()
	db := b11ZCodeDB(t, home)
	s := func(d time.Duration) time.Time { return r.at.Add(d) }
	observe := func(ref string, since, now time.Time) {
		t.Helper()
		if err := speed.ObserveZCode(r.cache, home, speed.Ingest{Subscription: ref, SubscriptionSince: since}, now); err != nil {
			t.Fatal(err)
		}
	}
	const refA, refB = "aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb"
	observe("", time.Time{}, r.at) // the ledger starts
	cutA, cutB := r.at, s(3*time.Minute)

	// Initially bound: an A request on A's side of its cutoff.
	b11TokenRequest(t, db, "x1", "zMixBound", s(time.Minute), 101)
	observe(refA, cutA, s(2*time.Minute))
	if got := b11RefsByOutput(t, r.cache)[101]; got != refA {
		t.Fatalf("setup: A's session is filed under %q, want A", got)
	}
	// Initially unbound: an A request read only after the switch to B, before B's cutoff.
	b11TokenRequest(t, db, "y1", "zMixUnbound", s(2*time.Minute+30*time.Second), 1001)
	observe(refB, cutB, s(4*time.Minute))
	if got := b11RefsByOutput(t, r.cache)[1001]; got != "" {
		t.Fatalf("setup: a request before B's cutoff is filed under %q", got)
	}

	// The user switched to B at cutB and resumes both sessions; a new session runs on B only.
	b11TokenRequest(t, db, "x2", "zMixBound", s(5*time.Minute), 202)
	b11TokenRequest(t, db, "y2", "zMixUnbound", s(5*time.Minute+10*time.Second), 2002)
	b11TokenRequest(t, db, "z1", "zBOnly", s(5*time.Minute+20*time.Second), 5000)
	observe(refB, cutB, s(7*time.Minute))
	refs := b11RefsByOutput(t, r.cache)
	if got, ok := refs[303]; !ok || got != "" {
		t.Fatalf("a session bound to A that resumed on B is filed under %q (present %v), want no account: %v", got, ok, refs)
	}
	if got, ok := refs[3003]; !ok || got != "" {
		t.Fatalf("a session with A's request before B's cutoff is filed under %q (present %v), want no account: %v", got, ok, refs)
	}
	if got := refs[5000]; got != refB {
		t.Fatalf("a session wholly on B is filed under %q, want B: %v", got, refs)
	}
	// Returning to A does not rebind either mixed session.
	b11TokenRequest(t, db, "x3", "zMixBound", s(9*time.Minute), 10000)
	observe(refA, s(8*time.Minute), s(10*time.Minute))
	if got := b11RefsByOutput(t, r.cache)[10303]; got != "" {
		t.Fatalf("a mixed session is rebound to %q after the return to A", got)
	}
}

// #1641 review round 3 (ghsol; coordinator ruling 1641c). Invariant: a ZCode session whose usage
// was read while no account was verified (the gate closed: empty subscription) is filed under no
// account from then on, whatever is read later; a new session wholly on A still binds to A.
func TestB11ZC1bClosedGateIngestUnbindsTheSessionForGood(t *testing.T) {
	for _, route := range b11Routes {
		t.Run(route, func(t *testing.T) {
			t.Cleanup(lcRestart)
			r := zcodeActivityRoute(t, route)
			t.Setenv("MODELPLAN_HISTORY", "")
			home, _ := os.UserHomeDir()
			writeZCodeCLIConfig(t, home, "https://api.z.ai/api/coding/paas/v4")
			_ = ProductionPathsWithAdmission(r.cache, "1.0.0", consent.Capture())
			s := func(d time.Duration) time.Time { return r.at.Add(d) }
			o := speed.NewActivityObserver()
			db := b11ZCodeDB(t, home)
			b11Observe(t, r.cache, home, r.at) // the ledger starts
			_, refA, _ := zcodeActivityRow(t, o, r.cache, s(5*time.Second))
			if refA == "" {
				t.Fatal("setup: A is not verified")
			}

			// A's request binds the session to A.
			b11TokenRequest(t, db, "a1", "zShared", s(10*time.Second), 101)
			b11Observe(t, r.cache, home, s(40*time.Second))
			if got := b11RefsByOutput(t, r.cache)[101]; got != refA {
				t.Fatalf("setup: A's session is filed under %q, want A %q", got, refA)
			}
			aFile := b11RouteFile(route, home)
			aBytes, err := os.ReadFile(aFile)
			if err != nil {
				t.Fatal(err)
			}

			// Switch to B with no verified B reading; B resumes the same session and the DB observer
			// reads B's completed request while the gate is closed.
			r.switchAccount(s(60 * time.Second))
			_ = ProductionPathsWithAdmission(r.cache, "1.0.0", consent.Capture())
			if _, ref, _ := ZCodeActivity(r.cache, consent.Capture(), s(70*time.Second)); ref != "" {
				t.Fatalf("setup: an unverified B opens the gate (ref %q)", ref)
			}
			b11TokenRequest(t, db, "b1", "zShared", s(75*time.Second), 1000)
			b11Observe(t, r.cache, home, s(90*time.Second))
			refs := b11RefsByOutput(t, r.cache)
			if got, ok := refs[1101]; !ok || got != "" {
				t.Fatalf("after B's request is read with the gate closed, the mixed session is filed under %q (present %v), want no account: %v", got, ok, refs)
			}
			for _, b := range speed.ExistingActivityBindings(r.cache, consent.Capture()) {
				if b.Source == "zcode" && b.SubscriptionRef == refA {
					t.Fatalf("the mixed session's activity binding still names A: %+v", b)
				}
			}

			// Back to A (same account, reference and generation); A resumes the same session.
			if err := os.WriteFile(aFile, aBytes, 0o600); err != nil {
				t.Fatal(err)
			}
			b11Touch(t, s(110*time.Second), aFile)
			if route == "zcode.provider_file_key" {
				r.read(s(112 * time.Second))
			}
			_ = ProductionPathsWithAdmission(r.cache, "1.0.0", consent.Capture())
			if _, ref, _ := ZCodeActivity(r.cache, consent.Capture(), s(115*time.Second)); ref != refA {
				t.Fatalf("setup: back on A the gate binds %q, want A %q", ref, refA)
			}
			b11TokenRequest(t, db, "a2", "zShared", s(120*time.Second), 10000)
			b11TokenRequest(t, db, "a3", "zAOnly", s(125*time.Second), 50000)
			b11Observe(t, r.cache, home, s(160*time.Second))
			refs = b11RefsByOutput(t, r.cache)
			if got, ok := refs[11101]; !ok || got != "" {
				t.Fatalf("a later A request rebinds the mixed session to %q (present %v), want no account: %v", got, ok, refs)
			}
			if got := refs[50000]; got != refA {
				t.Fatalf("a new A-only session is filed under %q, want A %q: %v", got, refA, refs)
			}
			for _, b := range speed.ExistingActivityBindings(r.cache, consent.Capture()) {
				if b.Source == "zcode" && b.SubscriptionRef == refA && b.Key == b11SessionKey(t, r.cache, 11101) {
					t.Fatalf("the mixed session's activity binding names A after the return: %+v", b)
				}
			}
		})
	}
}

// b11SessionKey: the ledger key of the ZCode session with the given total output tokens.
func b11SessionKey(t *testing.T, cache string, output int64) string {
	t.Helper()
	l, _ := speed.LoadPerf(cache)
	for _, s := range l.Sessions {
		var n int64
		for _, d := range s.Days {
			n += d.ObservedOutputTokens
		}
		if s.Source == "zcode" && n == output {
			return s.Key
		}
	}
	return ""
}
