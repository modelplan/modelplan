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
