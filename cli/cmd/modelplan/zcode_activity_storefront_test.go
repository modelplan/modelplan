// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/logindex"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/store"
)

func TestZCodeActivityUsesTheSelectedInstallation(t *testing.T) {
	for _, route := range []string{"zcode.signin", "zcode.provider_file_key"} {
		for _, tc := range []struct{ redirected, linked bool }{
			{false, false}, {true, false}, {false, true}, {true, true},
		} {
			redirected := tc.redirected
			t.Run(fmt.Sprintf("%s/redirected=%t/linked=%t", route, redirected, tc.linked), func(t *testing.T) {
				now := time.Now().UTC().Add(time.Minute)
				other := t.TempDir()
				var base string
				if redirected {
					base = other
				}
				home, cache, put := b11RouteBase(t, route, "global", now, base)
				t.Setenv("MODELPLAN_ZCODE_DB", "")
				selected, inactive := home, other
				if redirected {
					selected, inactive = other, home
				}
				cli := func(root string) string { return filepath.Join(root, ".zcode", "cli") }
				if got := speed.ZCodeDB(home); got != filepath.Join(cli(selected), "db", "db.sqlite") {
					t.Errorf("usage database from another installation: %s", got)
				}
				config, err := os.ReadFile(filepath.Join(cli(selected), "config.json"))
				if err != nil {
					t.Fatal(err)
				}
				put(filepath.Join(cli(inactive), "config.json"), string(config))
				put(filepath.Join(inactive, ".zcode", "v2", "provider_config.json"), `{"account":"other"}`)
				writeTurn := func(root, id string) {
					path := filepath.Join(cli(root), "log", "synthetic.jsonl")
					put(path, fmt.Sprintf(`{"timestamp":%q,"event":"turn.started","sessionId":%q,"turnId":%q}`+"\n",
						now.Format(time.RFC3339Nano), id, id))
					if err := os.Chtimes(path, now, now); err != nil {
						t.Fatal(err)
					}
				}
				writeTurn(inactive, "other-account")
				observe := appActivityClock(cache, func() time.Time { return now }, nil)
				sample := func() []rows.ActivityInput {
					return observe(context.Background(), consent.Capture(), logindex.Ticket{}, now.Add(time.Second))
				}
				if got := sample(); len(got) != 0 {
					t.Fatalf("other installation attributed: %+v", got)
				}
				writeTurn(selected, "selected-account")
				observe = appActivity(cache)
				if got := sample(); len(got) != 1 || !got[0].BindingVerified || got[0].SubscriptionRef != b11Ref {
					t.Fatalf("selected installation: %+v", got)
				}
				// A foreign database can supply usage only, whether reached by override or link.
				path := filepath.Join(cli(inactive), "db", "db.sqlite")
				if tc.linked {
					link := speed.ZCodeDB(home)
					if err := os.MkdirAll(filepath.Dir(link), 0o700); err != nil {
						t.Fatal(err)
					}
					if err := os.Symlink(path, link); err != nil {
						t.Fatal(err)
					}
				} else {
					t.Setenv("MODELPLAN_ZCODE_DB", path)
				}
				if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
					t.Fatal(err)
				}
				db, err := sql.Open("sqlite", path)
				if err != nil {
					t.Fatal(err)
				}
				defer db.Close()
				_, err = db.Exec(`CREATE TABLE model_usage (id TEXT, session_id TEXT, turn_id TEXT, model_id TEXT,
					started_at INTEGER, completed_at INTEGER, output_tokens INTEGER);
					INSERT INTO model_usage VALUES ('1', 'other', '1', 'glm-5.4', ?, ?, 100)`, now.UnixMilli(), now.Add(time.Second).UnixMilli())
				if err != nil {
					t.Fatal(err)
				}
				observeAgents(&store.Store{Dir: cache}, now.Add(2*time.Second))
				ledger, ok := speed.LoadPerf(cache)
				if !ok || len(ledger.Sessions) != 1 {
					t.Fatal("expected one recorded session")
				}
				for _, session := range ledger.Sessions {
					if !session.Unbound || session.SubscriptionRef != "" {
						t.Errorf("foreign database attributed: %+v", session)
					}
				}
				if err := os.Remove(filepath.Join(cli(selected), "config.json")); err != nil {
					t.Fatal(err)
				}
				if got := sample(); len(got) != 0 {
					t.Fatalf("missing endpoint established an account: %+v", got)
				}
			})
		}
	}
}

func TestZCodeActivityMatchesVerifiedStorefront(t *testing.T) {
	const global = "https://api.z.ai/api/coding/paas/v4"
	const china = "https://open.bigmodel.cn/api/coding/paas/v4"
	for _, tc := range []struct {
		region, route, matching, other string
	}{
		{"global", "zcode.provider_file_key", global, china},
		{"bigmodel-cn", "zcode.provider_file_key", china, global},
		{"global", "zcode.signin", global, china},
		{"", "zcode.provider_file_key", global, china},
	} {
		t.Run(tc.route+"/"+tc.region, func(t *testing.T) {
			base := time.Now().UTC().Add(time.Minute).Truncate(time.Second)
			home, cache, put := b11RouteHome(t, tc.route, tc.region, base)
			at := func(seconds int) time.Time { return base.Add(time.Duration(seconds) * time.Second) }
			writeAt := func(path, body string, seconds int) {
				t.Helper()
				put(path, body)
				if err := os.Chtimes(path, at(seconds), at(seconds)); err != nil {
					t.Fatal(err)
				}
			}
			endpoint := func(url string, seconds int) {
				writeAt(quota.ZCodeCLIConfig(home), fmt.Sprintf(
					`{"model":{"main":"glm/glm-5.4"},"provider":{"glm":{"options":{"baseURL":%q}}}}`, url), seconds)
			}
			logPath := filepath.Join(home, ".zcode", "cli", "log", "synthetic.jsonl")
			var log string
			event := func(kind, turn string, seconds int) {
				log += fmt.Sprintf(`{"timestamp":%q,"event":%q,"sessionId":%q,"turnId":%q}`+"\n",
					at(seconds).Format(time.RFC3339Nano), kind, turn, turn)
				writeAt(logPath, log, seconds)
			}
			tick := base
			observe := appActivityClock(cache, func() time.Time { tick = tick.Add(time.Minute); return tick }, nil)
			check := func(seconds int, wantRunning bool) {
				t.Helper()
				a := consent.Capture()
				var running int
				for _, v := range observe(context.Background(), a, logindex.Ticket{}, at(seconds)) {
					if v.ToolID == "zai" && v.Phase != rows.ActivityPhaseFinished {
						running++
						if !v.BindingVerified || v.SubscriptionRef != b11Ref {
							t.Errorf("at +%ds: unexpected ZCode binding %+v", seconds, v)
						}
					}
				}
				if (running > 0) != wantRunning || running > 1 {
					t.Errorf("at +%ds: got %d running ZCode turns, want running=%v", seconds, running, wantRunning)
				}
			}
			checkClosed := func(seconds int) {
				t.Helper()
				check(seconds, false)
				if root, ref, since := quota.ZCodeActivity(cache, consent.Capture(), at(seconds)); root != "" || ref != "" || !since.IsZero() {
					t.Errorf("at +%ds: the closed ZCode gate returned root %q, ref %q, since %v", seconds, root, ref, since)
				}
			}
			endpoint(tc.matching, 0)
			if ref := quota.ZCodeSubscription(cache, consent.Capture(), at(1)); ref != b11Ref {
				t.Fatalf("setup: verified subscription = %q, want %q", ref, b11Ref)
			}
			event("turn.started", "before-switch", 2)
			if tc.region == "" {
				checkClosed(3)
				return
			}
			check(3, true)
			event("turn.completed", "before-switch", 4)
			endpoint(tc.other, 5)
			event("turn.started", "other-storefront", 6)
			checkClosed(7)
			endpoint(tc.matching, 8)
			check(9, false) // The turn started on the other storefront stays dark.
			event("turn.started", "after-return", 10)
			check(11, true)
			event("turn.completed", "after-return", 12)
			endpoint("https://api.example.test/v1", 13)
			event("turn.started", "unknown-storefront", 14)
			checkClosed(15)
			endpoint(tc.matching, 16)
			check(17, false)
			event("turn.started", "after-unknown", 18)
			check(19, true)
		})
	}
}

func TestZCodeUnsampledStorefrontSwitch(t *testing.T) {
	const global = "https://api.z.ai/api/coding/paas/v4"
	const china = "https://open.bigmodel.cn/api/coding/paas/v4"
	for _, tc := range []struct {
		region, matching, other, provider, otherProvider string
	}{
		{"global", global, china, "builtin:zai-coding-plan", "builtin:bigmodel-coding-plan"},
		{"bigmodel-cn", china, global, "builtin:bigmodel-coding-plan", "builtin:zai-coding-plan"},
	} {
		t.Run(tc.region, func(t *testing.T) {
			base := time.Now().UTC().Add(time.Minute).Truncate(time.Second)
			home, cache, put := b11RouteHome(t, "zcode.provider_file_key", tc.region, base)
			t.Setenv("MODELPLAN_ZCODE_DB", "")
			at := func(s int) time.Time { return base.Add(time.Duration(s) * time.Second) }
			writeAt := func(path, body string, s int) {
				t.Helper()
				put(path, body)
				if err := os.Chtimes(path, at(s), at(s)); err != nil {
					t.Fatal(err)
				}
			}
			endpoint := func(url string, s int) {
				writeAt(quota.ZCodeCLIConfig(home), fmt.Sprintf(
					`{"model":{"main":"glm/glm-5.4"},"provider":{"glm":{"options":{"baseURL":%q}}}}`, url), s)
			}
			logPath := filepath.Join(home, ".zcode", "cli", "log", "synthetic.jsonl")
			var log string
			event := func(kind, id string, s int, fields string) {
				log += fmt.Sprintf(`{"timestamp":%q,"event":%q,"sessionId":%q,"turnId":%q%s}`+"\n",
					at(s).Format(time.RFC3339Nano), kind, id, id, fields)
				writeAt(logPath, log, s)
			}
			tick := base
			observe := appActivityClock(cache, func() time.Time { tick = tick.Add(time.Minute); return tick }, nil)
			check := func(s, want int) {
				t.Helper()
				running := 0
				for _, v := range observe(context.Background(), consent.Capture(), logindex.Ticket{}, at(s)) {
					if v.ToolID != "zai" || v.Phase == rows.ActivityPhaseFinished {
						continue
					}
					running++
					if !v.BindingVerified || v.SubscriptionRef != b11Ref {
						t.Errorf("at +%ds: unexpected ZCode activity %+v", s, v)
					}
				}
				if running != want {
					t.Errorf("at +%ds: got %d running ZCode turns, want %d", s, running, want)
				}
			}
			endpoint(tc.matching, 0)
			event("turn.started", "initial", 1, "")
			check(2, 1)
			event("turn.completed", "initial", 3, "")
			endpoint(tc.other, 4)
			event("turn.started", "unsampled", 5, "")
			endpoint(tc.matching, 6)
			check(7, 0)
			event("turn.started", "after-return", 8, "")
			check(9, 1)
			event("turn.completed", "after-return", 10, "")

			// A recorded endpoint or pinned model identifies work even across a same-storefront rewrite.
			event("turn.started", "recorded-url", 11, "")
			event("model.request.completed", "recorded-url", 12, fmt.Sprintf(`,"baseURL":%q,"providerId":%q`, tc.matching, tc.otherProvider))
			event("turn.started", "recorded-model", 13, "")
			event("model.request.started", "recorded-model", 14, fmt.Sprintf(`,"modelId":%q`, tc.provider+"/glm-5.4"))
			endpoint(tc.matching, 15)
			check(16, 2)
			event("turn.completed", "recorded-url", 17, "")
			event("turn.completed", "recorded-model", 17, "")
			event("turn.started", "recorded-other", 18, "")
			event("model.request.started", "recorded-other", 18, fmt.Sprintf(`,"baseURL":%q,"providerId":%q`, tc.other, tc.provider))
			check(19, 0)
			event("turn.started", "custom-provider", 18, "")
			event("model.request.started", "custom-provider", 18, `,"providerId":"custom-host","modelId":"glm-5.4"`)
			check(19, 0)

			dbPath := speed.ZCodeDB(home)
			if err := os.MkdirAll(filepath.Dir(dbPath), 0o700); err != nil {
				t.Fatal(err)
			}
			db, err := sql.Open("sqlite", dbPath)
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			exec := func(query string, args ...any) {
				t.Helper()
				if _, err := db.Exec(query, args...); err != nil {
					t.Fatal(err)
				}
			}
			exec(`CREATE TABLE model_usage (id TEXT, session_id TEXT, turn_id TEXT, model_id TEXT, provider_id TEXT,
				started_at INTEGER, completed_at INTEGER, output_tokens INTEGER)`)
			exec(`CREATE TABLE turn_usage (session_id TEXT, turn_id TEXT, started_at INTEGER, PRIMARY KEY (session_id, turn_id))`)
			request := func(id, model, provider string, started, tokens int) {
				exec(`INSERT INTO model_usage VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, id, id, id, model, provider,
					at(started).UnixMilli(), at(started+1).UnixMilli(), tokens)
			}
			ingest := func(s int) {
				t.Helper()
				result := observeAgents(&store.Store{Dir: cache}, at(s))
				if result[0].Outcome != appserver.ObserveRan {
					t.Fatalf("at +%ds: ZCode ingest = %+v", s, result[0])
				}
			}
			// Replay the usage path with its own initial sample and no sample during the mismatch.
			endpoint(tc.matching, 20)
			ingest(21)
			endpoint(tc.other, 22)
			request("unsampled", "glm-5.4", "", 23, 101)
			endpoint(tc.matching, 24)
			request("after-return", "glm-5.4", "", 25, 102)
			request("recorded-provider", "glm-5.4", tc.provider, 23, 103)
			request("recorded-other", "glm-5.4", tc.otherProvider, 25, 104)
			request("recorded-model", tc.provider+"/glm-5.4", "", 23, 105)
			request("late-request", "glm-5.4", "", 25, 106)
			exec(`INSERT INTO turn_usage VALUES ('late-request', 'late-request', ?)`, at(23).UnixMilli())
			request("custom-provider", "glm-5.4", "custom-host", 25, 107)
			request("custom-provider-pinned-model", tc.provider+"/glm-5.4", "custom-host", 25, 108)
			request("custom-model-prefix", "custom-host/glm-5.4", "", 25, 109)
			ingest(55) // Advance past the database reader’s 30-second scan interval.
			ledger, ok := speed.LoadPerf(cache)
			if !ok {
				t.Fatal("ZCode ledger missing")
			}
			wantRefs := map[int64]string{
				101: "", 102: b11Ref, 103: b11Ref, 104: "", 105: b11Ref, 106: "",
				107: "", 108: "", 109: "",
			}
			for _, session := range ledger.Sessions {
				if session.Source != "zcode" || len(session.Days) != 1 {
					continue
				}
				tokens := session.Days[0].ObservedOutputTokens
				if want, found := wantRefs[tokens]; !found || session.SubscriptionRef != want || session.Unbound != (want == "") {
					t.Errorf("session with %d tokens: ref=%q unbound=%t, want ref=%q", tokens, session.SubscriptionRef, session.Unbound, want)
				}
				delete(wantRefs, tokens)
			}
			if len(wantRefs) != 0 {
				t.Errorf("sessions missing from the ZCode ledger: %v", wantRefs)
			}
		})
	}
}
