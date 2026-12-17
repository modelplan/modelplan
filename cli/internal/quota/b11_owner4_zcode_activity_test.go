// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// b11-owner-4 (owner, 2026-12-09): ZCode usage reads, but the widget ring does not spin and the
// cockpit lists no running ZCode session while ZCode works (Pulse spins). One replay per ZCode
// route, from the route's own reading through the activity gate (ZCodeActivity), the 2-second
// observer and the stamping app_activity.go does, to the ZCode row the widget and the cockpit
// strip both project: the account the reading names, current, with verified activity working now
// (applyCockpitActivity's "running" condition).
//
// Invariant: while ZCode runs a turn on a consented GLM plan account, whichever ZCode route read it,
// that account's row reports the turn as working; heartbeats alone, a finished turn, a non-GLM
// endpoint or missing local-history consent never do, and then ZCode's log is not opened.

// zcodeRoute is one ZCode route set up with a good reading taken at at. read takes another good
// reading at a given time (its window current then); switchAccount makes the route name another
// account, its files written at the given time, as ZCode does when the user switches.
type zcodeRoute struct {
	cache         string
	at            time.Time
	read          func(at time.Time)
	switchAccount func(at time.Time)
}

func zcodeActivityRoute(t *testing.T, route string) zcodeRoute {
	t.Helper()
	switch route {
	case "zcode.provider_file_key":
		isolateHome(t)
		t.Setenv("Z_AI_API_KEY", "")
		home, _ := os.UserHomeDir()
		writeZCodeProviders(t, home, zcodeTemplateProvider)
		b11LocalHistory(t, true) // the user allowed ZCode's local history before the reading
		r := zcodeRoute{cache: t.TempDir(), at: b11After()}
		r.read = func(at time.Time) {
			t.Helper()
			newZCodeServer(t, b11QuotaBody(at), 200, "api.z.ai", "open.bigmodel.cn")
			lcElapse()
			if err := ExecuteScopeRefresh(context.Background(), ProductionPathsWithAdmission(r.cache, "1.0.0", consent.Capture()), consent.ScopeZaiAccountUsageAPIKey, at); err != nil {
				t.Fatal(err)
			}
		}
		r.switchAccount = func(at time.Time) {
			t.Helper()
			writeZCodeProviders(t, home, strings.ReplaceAll(zcodeTemplateProvider, "zcode-key-canary", "zcode-key-canary-b"))
			b11Touch(t, at, ZCodeProviderConfig(home))
		}
		r.read(r.at)
		return r
	case "zcode.signin":
		cache, home, dir, read := d632SignIn(t, "")
		b11LocalHistory(t, true)
		r := zcodeRoute{cache: cache, at: b11After()}
		r.read = func(at time.Time) {
			t.Helper()
			newZCodeServer(t, b11QuotaBody(at), 200, "api.z.ai")
			read(at)
		}
		r.switchAccount = func(at time.Time) {
			t.Helper()
			review1284Edit(t, dir, "credentials.json", func(m map[string]any) {
				profile, _ := json.Marshal(map[string]any{"user_id": "user-other-b11"})
				m["oauth:zai:user_info"] = zcodeTestEncrypt(t, string(profile), zcodeTestSecret)
				m["account-provider:coding-plan:account:zai-individual-coding-plan:account:user-other-b11:api-key"] = zcodeTestEncrypt(t, zcodeAccountCanary+"-b11", zcodeTestSecret)
			})
			b11Touch(t, at, filepath.Join(ZCodeLoginDir(home), "credentials.json"))
		}
		r.read(r.at)
		return r
	}
	t.Fatalf("route %s", route)
	return zcodeRoute{}
}

func b11Touch(t *testing.T, at time.Time, paths ...string) {
	t.Helper()
	for _, p := range paths {
		if err := os.Chtimes(p, at, at); err != nil {
			t.Fatal(err)
		}
	}
}

// b11After is a time after the consent decisions the setup recorded (their time is the real clock):
// ZCode records older than the local-history grant are never attributed.
func b11After() time.Time { return time.Now().UTC().Add(time.Minute).Truncate(time.Second) }

// b11QuotaBody is a Coding Plan reading whose window is current at the given time.
func b11QuotaBody(at time.Time) string {
	return fmt.Sprintf(`{"success":true,"code":200,"data":{"limits":[{"type":"TOKENS_LIMIT","unit":3,"number":5,"percentage":25,"nextResetTime":%d}]}}`, at.Add(3*time.Hour).UnixMilli())
}

// zcodeLogLine is a record as ZCode's cli/log really writes it (b8-owner-28 shape).
func zcodeLogLine(event, session, turn string, at time.Time) string {
	ids := fmt.Sprintf(`,"turnId":%q`, turn)
	if session != "" {
		ids = fmt.Sprintf(`,"sessionId":%q`, session) + ids
	}
	if turn == "" {
		ids = ""
	}
	return fmt.Sprintf(`{"timestamp":%q,"level":"info","event":%q,"module":"core.runtime","message":"m","traceId":"t","spanId":"s"%s}`, at.Format(time.RFC3339Nano), event, ids) + "\n"
}

// zcodeHeartbeats is about 600 KiB of the heartbeat and memory records ZCode floods its log with.
func zcodeHeartbeats(at time.Time) string {
	var b strings.Builder
	for b.Len() < 600<<10 {
		b.WriteString(fmt.Sprintf(`{"timestamp":%q,"level":"debug","event":"process.heartbeat","module":"core.health","message":"alive","rss":123456789,"heapUsed":98765432}`, at.Format(time.RFC3339Nano)) + "\n")
	}
	return b.String()
}

// writeZCodeCLIConfigAt writes ZCode's CLI config as written at the given time (a switch of the
// main model's provider happens then).
func writeZCodeCLIConfigAt(t *testing.T, home, base string, at time.Time) {
	t.Helper()
	writeZCodeCLIConfig(t, home, base)
	b11Touch(t, at, ZCodeCLIConfig(home))
}

func writeZCodeCLIConfig(t *testing.T, home, base string) {
	t.Helper()
	dir := filepath.Join(home, ".zcode", "cli")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	body := fmt.Sprintf(`{"model":{"main":"glm/glm-5.4"},"provider":{"glm":{"options":{"baseURL":%q,"apiKey":"cli-config-canary"}},"other":{"options":{"baseURL":"https://api.example.test/v1"}}}}`, base)
	if err := os.WriteFile(filepath.Join(dir, "config.json"), []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

// zcodeActivityRow runs one observer sample the way app_activity.go does and returns the ZCode
// row's verified account reference and whether a turn of it works now.
func zcodeActivityRow(t *testing.T, o *speed.ActivityObserver, cache string, now time.Time) (root, ref string, running bool) {
	t.Helper()
	a := consent.Capture()
	root, ref, since := ZCodeActivity(cache, a, now)
	in := []rows.ActivityInput{}
	if root != "" {
		scopeAt := a.State().Scopes[consent.ScopeZaiLocalHistory].At
		for _, v := range o.Observe(context.Background(), speed.ActivityLogs("", "", root, now), nil, now) {
			// As app_activity.go: only a turn started since the binding began is the account's.
			if v.Source != "zcode" || v.RecordAt.Before(scopeAt) || v.StartedAt.IsZero() || v.StartedAt.Before(since) {
				continue
			}
			in = append(in, rows.ActivityInput{ToolID: "zai", SubscriptionRef: ref, SessionRef: v.SessionRef, BindingVerified: true,
				Phase: rows.ActivityPhase(v.Phase), RecordAt: v.RecordAt, ExpiresAt: v.ExpiresAt})
		}
	}
	if os.Getenv("B11_DEBUG") != "" {
		t.Logf("activity in: %+v", in)
	}
	account, working := d632Row(t, cache, now, in)
	if ref != "" && account != ref {
		t.Fatalf("the ZCode row names account %q, its turns bind to %q", account, ref)
	}
	return root, ref, working
}

func TestB11Owner4ZCodeActivityEndToEnd(t *testing.T) {
	for _, route := range []string{"zcode.provider_file_key", "zcode.signin"} {
		t.Run(route, func(t *testing.T) {
			t.Cleanup(lcRestart)
			r := zcodeActivityRoute(t, route)
			cache, at := r.cache, r.at
			home, _ := os.UserHomeDir()
			writeZCodeCLIConfig(t, home, "https://api.z.ai/api/coding/paas/v4")
			// The app-server's own projection runs before the observer (as every rows build does).
			_ = ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
			log := filepath.Join(home, ".zcode", "cli", "log", "2026-12-09.jsonl")
			if err := os.MkdirAll(filepath.Dir(log), 0o700); err != nil {
				t.Fatal(err)
			}
			body := ""
			o := speed.NewActivityObserver()
			step := func(name string, offset time.Duration, lines string, want bool) {
				t.Helper()
				now := at.Add(offset)
				body += lines
				if err := os.WriteFile(log, []byte(body), 0o600); err != nil {
					t.Fatal(err)
				}
				if err := os.Chtimes(log, now, now); err != nil {
					t.Fatal(err)
				}
				// Past the two-second finish flash rows show for a just-ended turn.
				root, ref, running := zcodeActivityRow(t, o, cache, now.Add(3*time.Second))
				if root == "" || ref == "" {
					t.Fatalf("%s: ZCode's log is not watched for the route's account (root %q, ref %q)", name, root, ref)
				}
				if running != want {
					t.Fatalf("%s: the ZCode row reports working=%v, want %v", name, running, want)
				}
			}
			s := func(d time.Duration) time.Time { return at.Add(d) }
			step("heartbeats only", 10*time.Second, zcodeHeartbeats(s(10*time.Second)), false)
			// A turn whose start is followed by a heartbeat flood larger than a 256 KiB tail (Pulse 2 MiB).
			step("active behind heartbeats", 20*time.Second, zcodeLogLine("turn.started", "sess_1", "turn_1", s(15*time.Second))+zcodeHeartbeats(s(20*time.Second)), true)
			step("tool wait", 30*time.Second, zcodeLogLine("tool.call.started", "sess_1", "turn_1", s(30*time.Second)), true)
			step("ended", 40*time.Second, zcodeLogLine("turn.completed", "sess_1", "turn_1", s(40*time.Second)), false)
			// ZCode Desktop and zcode-acp records may carry a turn id without a session id (Pulse needs turnId only).
			step("restart without a session id", 50*time.Second, zcodeLogLine("turn.started", "", "turn_2", s(50*time.Second)), true)
			step("idle past the model wait", 4*time.Minute, zcodeHeartbeats(s(4*time.Minute)), false)

			// Another provider's endpoint: no ZCode turn is the GLM plan's, and the log stays closed.
			writeLog := func(lines string, now time.Time) {
				t.Helper()
				body += lines
				_ = os.WriteFile(log, []byte(body), 0o600)
				b11Touch(t, now, log)
			}
			writeZCodeCLIConfigAt(t, home, "https://api.example.test/v1", s(4*time.Minute+time.Second))
			now := s(4*time.Minute + 6*time.Second)
			writeLog(zcodeLogLine("turn.started", "sess_1", "turn_3", s(4*time.Minute+5*time.Second)), now)
			if root, _, running := zcodeActivityRow(t, o, cache, now); root != "" || running {
				t.Fatalf("a non-GLM endpoint still watches ZCode (root %q, running %v)", root, running)
			}
			// ZC-5: returning to the reading's storefront leaves the other provider's turn
			// unbound. A turn started after the return can light the subscription.
			writeZCodeCLIConfigAt(t, home, "https://api.z.ai/api/coding/paas/v4", s(4*time.Minute+10*time.Second))
			now = s(4*time.Minute + 12*time.Second)
			writeLog(zcodeLogLine("model.request.started", "sess_1", "turn_3", s(4*time.Minute+11*time.Second)), now)
			if root, _, running := zcodeActivityRow(t, o, cache, now); root == "" || running {
				t.Fatalf("after returning to the verified storefront, want an open gate and no running turn (root %q, running %v)", root, running)
			}
			now = s(4*time.Minute + 16*time.Second)
			writeLog(zcodeLogLine("turn.started", "sess_1", "turn_4", s(4*time.Minute+15*time.Second)), now)
			if root, _, running := zcodeActivityRow(t, o, cache, now); root == "" || !running {
				t.Fatalf("a turn started on the verified storefront does not light (root %q, running %v)", root, running)
			}
			// Local history withdrawn: nothing of ZCode is watched, whatever the endpoint.
			b11DenyLocalHistory(t)
			if root, _, running := zcodeActivityRow(t, o, cache, now); root != "" || running {
				t.Fatalf("withdrawn local history still watches ZCode (root %q, running %v)", root, running)
			}
		})
	}
}

func b11DenyLocalHistory(t *testing.T) { b11LocalHistory(t, false) }

// b11LocalHistory records the user's answer to ZCode's local-history scope.
func b11LocalHistory(t *testing.T, allow bool) {
	t.Helper()
	s, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	request := consent.Grant{RequestID: fmt.Sprintf("b11-local-history-%v-%d", allow, time.Now().UnixNano()), ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation,
		ConsentTextVersion: consent.TextVersion}
	if allow {
		request.Allow = []string{consent.ScopeZaiLocalHistory}
	} else {
		request.Deny = []string{consent.ScopeZaiLocalHistory}
	}
	hooks := consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) {
		return consent.Record{ReaderID: "native:zai", Backend: "native"}, nil
	}}
	if _, err := consent.ApplyGrant(consent.Path(), request, hooks); err != nil {
		t.Fatal(err)
	}
}

func TestB11Owner4ZCodeStorefront(t *testing.T) {
	for base, want := range map[string]string{
		"https://api.z.ai/api/coding/paas/v4":  "global",
		"https://open.z.ai/v1":                 "global",
		"https://open.bigmodel.cn/api/paas/v4": "bigmodel-cn",
		"https://dev.bigmodel.cn/x":            "bigmodel-cn",
		"https://api.example.test/v1":          "",
		"https://z.ai.example.test/v1":         "",
		"https://notbigmodel.cn/v1":            "",
		"":                                     "",
	} {
		b := fmt.Sprintf(`{"model":{"main":"glm/glm-5.4"},"provider":{"glm":{"options":{"baseURL":%q}}}}`, base)
		if got := zcodeStorefrontOf([]byte(b)); got != want {
			t.Errorf("%q: storefront %q, want %q", base, got, want)
		}
	}
	// Only the main model's provider counts (Pulse AgentActivity.swift:907-914).
	if got := zcodeStorefrontOf([]byte(`{"model":{"main":"other/m"},"provider":{"glm":{"options":{"baseURL":"https://api.z.ai"}},"other":{"options":{"baseURL":"https://api.example.test"}}}}`)); got != "" {
		t.Errorf("another provider's endpoint was used: %q", got)
	}
	isolateHome(t)
	home, _ := os.UserHomeDir()
	if got := ZCodeStorefront(home, func() bool { return true }); got != "" {
		t.Fatalf("no config: %q", got)
	}
	writeZCodeCLIConfig(t, home, "https://api.z.ai/v4")
	if got := ZCodeStorefront(home, func() bool { return true }); got != "global" {
		t.Fatalf("config: %q", got)
	}
	// A linked config is not followed.
	link := filepath.Join(home, ".zcode", "cli", "config.json")
	target := filepath.Join(t.TempDir(), "elsewhere.json")
	b, _ := os.ReadFile(link)
	_ = os.WriteFile(target, b, 0o600)
	_ = os.Remove(link)
	if err := os.Symlink(target, link); err != nil {
		t.Skip(err)
	}
	if got := ZCodeStorefront(home, func() bool { return true }); got != "" {
		t.Fatalf("a linked config was followed: %q", got)
	}
}

// b11-owner-7 (owner, 2026-12-09; D632): the ZCode tab's 去向 said "no sessions in this period" while
// the session strip listed ZCode sessions: they were not bound to the ZCode subscription, so its view
// filtered them out. For each route: ZCode sessions observed from ZCode's database (observeAgents)
// carry the ZCode row's account and appear in that subscription's project ranking.
func TestB11Owner7ZCodeSessionsBindToTheSubscription(t *testing.T) {
	for _, route := range []string{"zcode.provider_file_key", "zcode.signin"} {
		t.Run(route, func(t *testing.T) {
			t.Cleanup(lcRestart)
			r := zcodeActivityRoute(t, route)
			cache, at := r.cache, r.at
			t.Setenv("MODELPLAN_HISTORY", "") // history recording on, as in the app
			home, _ := os.UserHomeDir()
			writeZCodeCLIConfig(t, home, "https://api.z.ai/api/coding/paas/v4")
			_ = ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
			if err := os.MkdirAll(filepath.Dir(speed.ZCodeDB(home)), 0o700); err != nil {
				t.Fatal(err)
			}
			db, err := sql.Open("sqlite", "file:"+speed.ZCodeDB(home))
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { db.Close() })
			project := filepath.Join(home, "work", "alpha")
			_ = os.MkdirAll(filepath.Join(project, ".git"), 0o700)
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
			if _, err := db.Exec(`INSERT INTO session VALUES ('z-1', ?, '', 't', 'prj-1')`, project); err != nil {
				t.Fatal(err)
			}
			now := at.Add(30 * time.Second)
			// The ledger starts first: the live reader counts requests that start after it does.
			_ = speed.ObserveZCode(cache, home, speed.Ingest{}, at)
			for i, start := range []time.Time{at.Add(5 * time.Second), at.Add(15 * time.Second)} {
				if _, err := db.Exec(`INSERT INTO model_usage (id, session_id, turn_id, model_id, started_at, completed_at, input_tokens, output_tokens, cache_read_input_tokens)
					VALUES (?, 'z-1', 't', 'glm-5.4', ?, ?, 9000, 300, 7000)`, fmt.Sprintf("r%d", i), start.UnixMilli(), start.Add(5*time.Second).UnixMilli()); err != nil {
					t.Fatal(err)
				}
			}
			// What observeAgents (cmd/modelplan/main.go) does for ZCode.
			_, ref, since := ZCodeActivity(cache, consent.Capture(), now)
			if err := speed.ObserveZCode(cache, home, speed.Ingest{Labels: true, Subscription: ref, SubscriptionSince: since}, now); err != nil {
				t.Fatal(err)
			}
			account, _ := d632Row(t, cache, now, nil)
			if account == "" || ref != account {
				t.Fatalf("ZCode sessions bind to %q, the ZCode row's account is %q", ref, account)
			}
			ledger, ok := speed.LoadPerf(cache)
			found := false
			for _, s := range ledger.Sessions {
				if s.Source == "zcode" {
					found = true
					if s.SubscriptionRef != account {
						t.Fatalf("a ZCode session is filed under %q, not the ZCode subscription %q", s.SubscriptionRef, account)
					}
				}
			}
			if !ok || !found {
				t.Fatalf("no ZCode session observed (ledger ok %v)", ok)
			}
			view := speed.PerfView{Ledger: ledger, OK: ok, Recording: true, Now: now}.Admitted(consent.Capture())
			inView := false
			for _, p := range view.Projects().Recent7d.Top {
				for _, sr := range p.SubscriptionRefs {
					inView = inView || sr == account
				}
			}
			if !inView {
				t.Fatalf("the ZCode subscription's 去向 has no project: %+v", view.Projects().Recent7d)
			}
		})
	}
}
