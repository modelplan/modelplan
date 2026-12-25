// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

// Issue 3166: the saved-login reading and the status line of Claude Code sessions meter one
// subscription. For each window the newest proven answer counts, up or down, on every surface.
// All answers here are invented.

var (
	newestWeekly = claudeTestNow.Add(72 * time.Hour)
	newestFive   = claudeTestNow.Add(3 * time.Hour)
)

// twoReadings drives both routes of one subscription.
type twoReadings struct {
	t     *testing.T
	p     Paths
	usage string // the body the usage route answers with
}

func newTwoReadings(t *testing.T) *twoReadings {
	d := &twoReadings{t: t, p: claudeTestPaths(t)}
	t.Setenv("MODELPLAN_HISTORY", "")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/oauth/profile":
			_, _ = w.Write([]byte(`{"account":{"uuid":"synthetic-account-001"},"organization":{"uuid":"synthetic-org-001"}}`))
		case "/api/oauth/usage":
			_, _ = w.Write([]byte(d.usage))
		default:
			t.Error("unexpected endpoint")
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	old := nativeClient
	nativeClient = readerFixtureClient(t, srv, "api.anthropic.com")
	t.Cleanup(func() { srv.Close(); nativeClient = old })
	return d
}

// login reads the usage route at claudeTestNow+at. A negative share is not reported.
func (d *twoReadings) login(at time.Duration, weekly, five float64) {
	d.t.Helper()
	body := map[string]any{"seven_day_opus": map[string]any{"utilization": 12, "resets_at": newestWeekly.Format(time.RFC3339)}}
	for key, x := range map[string]struct {
		used  float64
		reset time.Time
	}{"seven_day": {weekly, newestWeekly}, "five_hour": {five, newestFive}} {
		if x.used >= 0 {
			body[key] = map[string]any{"utilization": x.used, "resets_at": x.reset.Format(time.RFC3339)}
		}
	}
	b, _ := json.Marshal(body)
	d.usage = string(b)
	if err := refreshManaged(context.Background(), d.p, "claude", claudeTestNow.Add(at)); err != nil {
		d.t.Fatal(err)
	}
}

// render is one status-line render at claudeTestNow+at. A negative share is not reported.
func (d *twoReadings) render(session, endpoint string, at time.Duration, weekly, five float64) {
	d.t.Helper()
	limits := map[string]any{}
	if weekly >= 0 {
		limits["seven_day"] = map[string]any{"used_percentage": weekly, "resets_at": newestWeekly.Unix()}
	}
	if five >= 0 {
		limits["five_hour"] = map[string]any{"used_percentage": five, "resets_at": newestFive.Unix()}
	}
	raw, _ := json.Marshal(map[string]any{"session_id": session, "model": map[string]string{"id": "synthetic"}, "rate_limits": limits})
	var in StatuslineInput
	if err := json.Unmarshal(raw, &in); err != nil {
		d.t.Fatal(err)
	}
	in.Endpoint = endpoint
	if err := RecordClaudeCode(d.p.Cache, in, claudeTestNow.Add(at)); err != nil {
		d.t.Fatal(err)
	}
}

// answered is a session's response at claudeTestNow+at: it rendered other numbers a minute before,
// so the change proves that these are a new answer.
func (d *twoReadings) answered(session string, at time.Duration, weekly, five float64) {
	d.t.Helper()
	d.render(session, "", at-time.Minute, weekly+1, five+1)
	d.render(session, "", at, weekly, five)
}

// signIn makes account the one Claude Code is signed in to for the sessions that render next.
func (d *twoReadings) signIn(account string) {
	d.t.Helper()
	file := filepath.Join(os.Getenv("CLAUDE_CONFIG_DIR"), ".claude.json")
	b := fmt.Sprintf(`{"oauthAccount":{"accountUuid":%q,"organizationUuid":"synthetic-org-001"}}`, account)
	if err := os.WriteFile(file, []byte(b), 0o600); err != nil {
		d.t.Fatal(err)
	}
}

// want asserts what the CLI report and the app's row show at claudeTestNow+at: one account, and
// each window's used share.
func (d *twoReadings) want(at time.Duration, weekly, five float64) {
	d.t.Helper()
	now := claudeTestNow.Add(at)
	report := ReadPermitted(d.p, now)
	var accounts []Account
	for _, a := range report.Accounts {
		if a.Source == "claude-code" {
			accounts = append(accounts, a)
		}
	}
	if len(accounts) != 1 || accounts[0].Via != "native" {
		d.t.Fatalf("CLI report: %+v, want the one saved-login account", accounts)
	}
	cli := map[string]float64{}
	for _, w := range accounts[0].Windows {
		if w.UsedPercent != nil {
			cli[w.Kind+"/"+w.Limit] = *w.UsedPercent
		}
	}
	_, account := katAccount(d.t, d.p, "claude", now)
	if account == nil {
		d.t.Fatal("app: no account")
	}
	app := map[rows.Role]float64{}
	scoped := 0
	for _, w := range account.Windows {
		switch {
		case w.RemainingPercent == nil:
		case w.ModelScope != nil:
			scoped++
		default:
			app[w.Role] = 100 - *w.RemainingPercent
		}
	}
	if cli["weekly/"] != weekly || cli["five_hour/"] != five {
		d.t.Errorf("CLI report: weekly %v, five hour %v; want %v, %v", cli["weekly/"], cli["five_hour/"], weekly, five)
	}
	if app[rows.RoleWeekly] != weekly || app[rows.RoleSession] != five {
		d.t.Errorf("app row: weekly %v, five hour %v; want %v, %v", app[rows.RoleWeekly], app[rows.RoleSession], weekly, five)
	}
	// Windows that only one route has stay.
	if cli["weekly/Opus"] != 12 || scoped != 1 {
		d.t.Errorf("scoped weekly: CLI %v, app %d windows", cli["weekly/Opus"], scoped)
	}
}

func TestClaudeNewestProvenAnswerCounts(t *testing.T) {
	const m = time.Minute
	for _, c := range []struct {
		name         string
		run          func(*twoReadings)
		weekly, five float64
	}{
		{"session newer, lower after a reset (the issue)", func(d *twoReadings) {
			d.render("a", "", -15*m, 99, 40)
			d.login(0, 99, 40)
			d.render("a", "", 15*m, 0, 0)
		}, 0, 0},
		{"session newer, higher", func(d *twoReadings) {
			d.login(0, 40, 20)
			d.answered("a", 10*m, 65, 30)
		}, 65, 30},
		{"login newer, lower", func(d *twoReadings) {
			d.answered("a", -10*m, 99, 40)
			d.login(0, 0, 0)
		}, 0, 0},
		{"login newer, higher", func(d *twoReadings) {
			d.answered("a", -10*m, 40, 20)
			d.login(0, 65, 30)
		}, 65, 30},
		{"an idle session repeats old numbers after the login read", func(d *twoReadings) {
			d.answered("a", -5*m, 99, 40)
			d.login(0, 0, 0)
			d.render("a", "", 10*m, 99, 40)
			d.render("a", "", 12*m, 99, 40)
		}, 0, 0},
		{"a session first seen after the login read proves no time", func(d *twoReadings) {
			d.login(0, 0, 0)
			d.render("idle", "", 10*m, 99, 40)
			d.render("idle", "", 11*m, 99, 40)
		}, 0, 0},
		{"another account", func(d *twoReadings) {
			d.login(0, 40, 20)
			d.signIn("synthetic-account-002")
			d.answered("a", 10*m, 65, 30)
		}, 40, 20},
		{"a custom endpoint", func(d *twoReadings) {
			d.login(0, 40, 20)
			d.render("vendor", "https://vendor.example/v1", 9*m, 66, 31)
			d.render("vendor", "https://vendor.example/v1", 10*m, 65, 30)
		}, 40, 20},
		{"disputed by another open session", func(d *twoReadings) {
			d.render("idle", "", -2*m, 99, 40)
			d.login(0, 99, 40)
			d.answered("a", 3*m, 70, 30)
			d.render("idle", "", 4*m, 99, 40)
		}, 99, 40},
	} {
		t.Run(c.name, func(t *testing.T) {
			d := newTwoReadings(t)
			c.run(d)
			d.want(16*m, c.weekly, c.five)
		})
	}
}

// The login reading has no five-hour window: a session's is added only when it answered after it,
// for an older one is what the newer login answer no longer reports.
func TestClaudeSessionOnlyWindowNeedsTheNewerAnswer(t *testing.T) {
	for _, c := range []struct {
		name  string
		at    time.Duration
		shown bool
	}{{"session newer", 10 * time.Minute, true}, {"session older", -10 * time.Minute, false}} {
		t.Run(c.name, func(t *testing.T) {
			d := newTwoReadings(t)
			if c.at < 0 {
				d.answered("a", c.at, 30, 20)
			}
			d.login(0, 40, -1)
			if c.at > 0 {
				d.answered("a", c.at, 50, 20)
			}
			report := ReadPermitted(d.p, claudeTestNow.Add(16*time.Minute))
			_, account := katAccount(t, d.p, "claude", claudeTestNow.Add(16*time.Minute))
			cli, app := false, false
			for _, a := range report.Accounts {
				for _, w := range a.Windows {
					cli = cli || w.Kind == "five_hour"
				}
			}
			for _, w := range account.Windows {
				app = app || w.Role == rows.RoleSession
			}
			if cli != c.shown || app != c.shown {
				t.Fatalf("five-hour window: CLI %v, app %v, want %v", cli, app, c.shown)
			}
		})
	}
}

// A fall within the cycle that a session saw brings the next login read forward to the five-minute
// floor. Unchanged readings are otherwise read every 30 minutes; the floor itself does not move.
func TestClaudeSessionFallMakesTheLoginReadDueAtTheFloor(t *testing.T) {
	const m = time.Minute
	// The login read at +30m is the fourth unchanged one, so the next is planned for +60m.
	slowed := func(t *testing.T) *twoReadings {
		d := newTwoReadings(t)
		for _, at := range []time.Duration{0, 5 * m, 15 * m, 30 * m} {
			d.login(at, 99, 40)
		}
		d.render("a", "", 30*m, 99, 40)
		return d
	}
	due := func(d *twoReadings, at time.Duration) bool { return managedDue(d.p, "claude", claudeTestNow.Add(at)) }
	planned := func(d *twoReadings, now time.Duration) time.Duration {
		d.t.Helper()
		plan, err := PlanScopeRefresh(d.p, "claude.account_usage.saved_login", claudeTestNow.Add(now))
		if err != nil || !plan.Admitted || !plan.BudgetKnown {
			d.t.Fatalf("plan %+v, %v", plan, err)
		}
		return plan.At.Sub(claudeTestNow)
	}

	t.Run("fall", func(t *testing.T) {
		d := slowed(t)
		if due(d, 40*m) || planned(d, 40*m) != 60*m {
			t.Fatalf("before any fall the read waits: planned %v", planned(d, 40*m))
		}
		d.render("a", "", 32*m, 0, 0)
		if due(d, 34*m) || planned(d, 34*m) != 35*m {
			t.Fatalf("the five-minute floor holds: due %v, planned %v", due(d, 34*m), planned(d, 34*m))
		}
		if !due(d, 35*m) || planned(d, 40*m) != 40*m {
			t.Fatalf("due at the floor: due %v, planned %v", due(d, 35*m), planned(d, 40*m))
		}
		d.login(35*m, 0, 0)
		if due(d, 41*m) && planned(d, 41*m) <= 41*m {
			t.Fatalf("one fall gives one early read; the usual interval of 5 minutes ran out, planned %v", planned(d, 36*m))
		}
		d.want(36*m, 0, 0)
	})
	t.Run("disputed fall", func(t *testing.T) {
		d := slowed(t)
		d.render("idle", "", 31*m, 99, 40)
		d.render("a", "", 32*m, 0, 0)
		d.render("idle", "", 33*m, 99, 40)
		if !due(d, 35*m) {
			t.Fatal("the login read settles a disputed fall at the floor")
		}
		d.login(35*m, 0, 0)
		d.want(36*m, 0, 0)
	})
	t.Run("rise", func(t *testing.T) {
		d := slowed(t)
		d.render("a", "", 32*m, 100, 41)
		if due(d, 40*m) {
			t.Fatal("a rise waits for the usual read")
		}
	})
	t.Run("another account", func(t *testing.T) {
		d := slowed(t)
		d.signIn("synthetic-account-002")
		d.render("a", "", 32*m, 0, 0)
		if due(d, 40*m) {
			t.Fatal("another account's fall brings nothing forward")
		}
	})
}

// The reader standard's shared test (docs/readers/integration-standard.md): a tool that keeps two
// readings of one subscription either shows the newer proven one, or declares in the route
// registry why its order is fixed. A is the account route's reading, B the local one.
func TestTwoReadingsOfOneSubscription(t *testing.T) {
	const m = time.Minute
	b, err := os.ReadFile("routes.registry.json")
	if err != nil {
		t.Fatal(err)
	}
	var registry struct {
		Selections []struct {
			Provider string
			Choice   struct{ Rule string }
		}
	}
	if err := json.Unmarshal(b, &registry); err != nil {
		t.Fatal(err)
	}
	rule := map[string]string{}
	for _, s := range registry.Selections {
		rule[s.Provider] = s.Choice.Rule
	}
	// show returns the weekly used share on screen for A and B read at the two given ages.
	show := map[string]func(t *testing.T, a, b float64, aNewer bool) float64{
		"claude": func(t *testing.T, a, b float64, aNewer bool) float64 {
			d := newTwoReadings(t)
			if aNewer {
				d.answered("s", -10*m, b, 20)
				d.login(0, a, 20)
			} else {
				d.login(0, a, 20)
				d.answered("s", 10*m, b, 20)
			}
			for _, account := range ReadPermitted(d.p, claudeTestNow.Add(16*m)).Accounts {
				if w := windowOf(account.Windows, "weekly"); account.Source == "claude-code" && w != nil {
					return *w.UsedPercent
				}
			}
			t.Fatal("no Claude reading")
			return 0
		},
		"codex": func(t *testing.T, a, b float64, aNewer bool) float64 {
			isolateHome(t)
			cache := t.TempDir()
			var resp rlResponse
			body := fmt.Sprintf(`{"rateLimitsByLimitId":{"codex":{"limitId":"codex","planType":"pro",
 "secondary":{"usedPercent":%v,"windowDurationMins":10080,"resetsAt":%d}}}}`, a, g3158Reset)
			if err := json.Unmarshal([]byte(body), &resp); err != nil {
				t.Fatal(err)
			}
			if err := save(cache, snapFrom(&resp, acctNow)); err != nil {
				t.Fatal(err)
			}
			logs := g3158OldLogs()
			logs.ObservedAt = acctNow.Add(-10 * m)
			if !aNewer {
				logs.ObservedAt = acctNow.Add(10 * m)
			}
			logs.Windows[0].ObservedAt, logs.Windows[0].UsedPercent = logs.ObservedAt, &b
			r := Report{Accounts: []Account{logs}, Sources: []SourceStatus{{Source: "codex", Status: "ok"}}}
			applyAccount(&r, cache, acctNow.Add(16*m))
			_, w := g3158Weekly(t, r)
			return *w.UsedPercent
		},
	}
	for _, tool := range []string{"claude", "codex"} {
		for _, c := range []struct {
			name   string
			a, b   float64
			aNewer bool
		}{
			{"A newer and lower", 10, 80, true},
			{"A newer and higher", 80, 10, true},
			{"B newer and lower", 80, 10, false},
			{"B newer and higher", 10, 80, false},
		} {
			t.Run(tool+"/"+c.name, func(t *testing.T) {
				want := c.a // a fixed order: the account route, while its reading is live
				switch rule[tool] {
				case "newer_proven":
					if !c.aNewer {
						want = c.b
					}
				case "fixed":
				default:
					t.Fatalf("routes.registry.json declares no choice for %s", tool)
				}
				if got := show[tool](t, c.a, c.b, c.aNewer); got != want {
					t.Fatalf("weekly used %v, want %v (%s)", got, want, rule[tool])
				}
			})
		}
	}
}
