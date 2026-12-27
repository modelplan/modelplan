package history

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

var now = time.Date(2026, 10, 14, 10, 0, 0, 0, time.UTC)

func reading(source, model, effort, tier string, used float64, at, reset time.Time) quota.Report {
	return quota.Report{Accounts: []quota.Account{{Source: source, Harness: &quota.Harness{Model: model, Effort: effort, ServiceTier: tier},
		Windows: []quota.Window{{Kind: "weekly", UsedPercent: &used, WindowMinutes: 10080, ResetsAt: &reset, ObservedAt: at}}}}}
}

func TestRisesGoToTheConfigurationThatSawThem(t *testing.T) {
	cache, reset := t.TempDir(), now.Add(72*time.Hour)
	steps := []struct {
		effort, tier string
		used         float64
		at           time.Duration
	}{
		{"medium", "", 12, 0},                     // first reading: 12 points before we watched
		{"medium", "", 20, time.Hour},             // +8 Med
		{"xhigh", "", 35, 2 * time.Hour},          // +15 XHigh
		{"xhigh", "", 35, 3 * time.Hour},          // no move
		{"medium", "", 30, 4 * time.Hour},         // the meter never goes down: ignored
		{"medium", "fast", 38, 5 * time.Hour},     // +3 Med Fast
		{"medium", "priority", 41, 6 * time.Hour}, // +3 in the same Fast share
		{"medium", "", 44, 90 * time.Minute},      // older than the last reading: ignored
	}
	for _, s := range steps {
		if err := Observe(cache, reading("codex", "gpt-6-sol", s.effort, s.tier, s.used, now.Add(s.at), reset), now.Add(s.at)); err != nil {
			t.Fatal(err)
		}
	}
	l := Load(cache)
	if len(l.Cycles) != 1 {
		t.Fatalf("cycles = %+v", l.Cycles)
	}
	c := l.Cycles[0]
	if c.FirstUsed != 12 || c.LastUsed != 41 || c.HitLimit || len(c.Spent) != 3 ||
		c.Spent[0] != (Share{Model: "gpt-6-sol", Effort: "medium", Points: 8}) || c.Spent[1].Points != 15 || !c.Spent[2].Fast || c.Spent[2].Points != 6 {
		t.Fatalf("cycle = %+v", c)
	}

	// The next cycle is its own entry; a reading of the old one after the reset adds nothing.
	next := reset.Add(7 * 24 * time.Hour)
	Observe(cache, reading("codex", "gpt-6-sol", "medium", "", 100, reset.Add(time.Hour), next), reset.Add(time.Hour))
	l = Load(cache)
	if len(l.Cycles) != 2 || !l.Cycles[0].Done(reset.Add(time.Hour)) || !l.Cycles[1].HitLimit {
		t.Fatalf("after reset = %+v", l.Cycles)
	}
}

func TestHistoryAccountContinuity(t *testing.T) {
	for _, scenario := range []string{"restart", "old file"} {
		t.Run(scenario, func(t *testing.T) {
			cache, reset := t.TempDir(), now.Add(time.Hour)
			if scenario == "old file" {
				if err := os.MkdirAll(filepath.Dir(Path(cache)), 0700); err != nil {
					t.Fatal(err)
				}
				legacy := `{"schemaVersion":1,"cycles":[{"source":"codex","plan":"pro","kind":"five_hour","windowMinutes":300,
					"resetsAt":"2026-10-14T11:00:00Z","firstAt":"2026-10-14T09:00:00Z","firstUsed":5,"lastAt":"2026-10-14T09:00:00Z","lastUsed":5}]}`
				if err := write(Path(cache), []byte(legacy)); err != nil {
					t.Fatal(err)
				}
			}
			for i, used := range []float64{10, 15} {
				at := now.Add(time.Duration(i) * time.Minute)
				report := fiveHour("codex", "high", used, at, reset)
				report.Accounts[0].Subscription = &quota.Binding{Ref: "account-a", Status: "verified"}
				if err := Observe(cache, report, at); err != nil {
					t.Fatal(err)
				}
				if cycles := Load(cache).Cycles; i == 0 && len(cycles) != 1 {
					t.Fatalf("first verified reading split the cycle: %+v", cycles)
				}
			}
			firstUsed := 10.0
			if scenario == "old file" {
				firstUsed = 5
			}
			cycles := Load(cache).Cycles
			if len(cycles) != 1 || cycles[0].FirstUsed != firstUsed || cycles[0].LastUsed != 15 ||
				len(cycles[0].Spent) != 1 || cycles[0].Spent[0].Points != 15-firstUsed {
				t.Fatalf("account cycles: %+v", cycles)
			}
			b, err := json.Marshal(cycles)
			if err != nil || strings.Contains(string(b), "account-a") || strings.Contains(string(b), "subscriptionRef") {
				t.Fatalf("history JSON = %s, error = %v", b, err)
			}
		})
	}
}

func TestUnchangedReadingClaimsWeeklyCycle(t *testing.T) {
	cache, reset := t.TempDir(), now.Add(24*time.Hour)
	observe := func(ref string, used float64, minute int) {
		t.Helper()
		at := now.Add(time.Duration(minute) * time.Minute)
		report := reading("codex", "m", "high", "", used, at, reset)
		if ref != "" {
			report.Accounts[0].Subscription = &quota.Binding{Ref: ref, Status: "verified"}
		}
		if err := Observe(cache, report, at); err != nil {
			t.Fatal(err)
		}
	}
	observe("", 10, 0)
	observe("account-a", 10, 1)
	if cycles := Load(cache).Cycles; len(cycles) != 1 || cycles[0].subscriptionRef != "account-a" || len(cycles[0].Spent) != 0 {
		t.Fatalf("unchanged reading: %+v", cycles)
	}
	observe("account-b", 90, 2)
	observe("account-a", 15, 3)
	cycles := Load(cache).Cycles
	if len(cycles) != 2 || cycles[0].subscriptionRef != "account-a" || cycles[0].FirstUsed != 10 ||
		cycles[0].LastUsed != 15 || len(cycles[0].Spent) != 1 || cycles[0].Spent[0].Points != 5 ||
		cycles[1].subscriptionRef != "account-b" || cycles[1].FirstUsed != 90 || cycles[1].LastUsed != 90 || len(cycles[1].Spent) != 0 {
		t.Fatalf("account cycles: %+v", cycles)
	}
}

func TestUnchangedSavedLoginSwitchKeepsHistoryProvenance(t *testing.T) {
	for _, tc := range []struct {
		name    string
		delayed bool
		saved   bool
	}{
		{"switch back through saved login", false, true},
		{"delayed competing reading after saved login", true, true},
		{"delayed competing reading after runtime", true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			checkUnchangedObservation(t, tc.delayed, tc.saved)
		})
	}
}

func historySnapshotReader(t *testing.T) (quota.Paths, func(string, string, string, string, quota.Window)) {
	t.Helper()
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_HISTORY", "")
	paths := quota.Paths{Cache: t.TempDir(), CodexHome: os.Getenv("CODEX_HOME")}
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	const saved = consent.ScopeCodexAccountUsageSavedLogin
	hooks := consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) {
		return consent.Record{ReaderID: "native:codex", Backend: "native"}, nil
	}}
	for _, scope := range []string{consent.ScopeCodexLocalHistory, consent.ScopeCodexRuntimeUsage, saved} {
		grant := consent.Grant{RequestID: scope, ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation,
			ConsentTextVersion: consent.TextVersion, Allow: []string{scope}}
		if _, err := consent.ApplyGrant(consent.Path(), grant, hooks); err != nil {
			t.Fatal(err)
		}
		state = consent.Capture().State()
	}
	// Read the cached snapshots through the quota reader so it stamps the actual feed.
	observe := func(ref, route, scope, feed string, w quota.Window) {
		t.Helper()
		at := w.ObservedAt
		snap, err := json.Marshal(map[string]any{
			"schemaVersion": 1, "status": "ok", "plan": "pro", "subscriptionRef": ref,
			"loginGeneration": quota.CodexLoginGeneration(paths.CodexHome),
			"observedAt":      at, "route": route, "admission": state.CaptureStamp(scope), "windows": []quota.Window{w},
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(paths.Cache, "observed", "codex-account.json"), snap, 0600); err != nil {
			t.Fatal(err)
		}
		report := quota.Read(paths, at)
		if len(report.Accounts) != 1 || len(report.Accounts[0].Windows) != 1 || report.Accounts[0].Windows[0].Provenance() != feed {
			t.Fatalf("expected %s reading: %+v", feed, report.Accounts)
		}
		if err := Observe(paths.Cache, report, at); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.MkdirAll(filepath.Dir(Path(paths.Cache)), 0700); err != nil {
		t.Fatal(err)
	}
	return paths, observe
}

func checkUnchangedObservation(t *testing.T, delayed, savedLogin bool) {
	t.Helper()
	paths, snapshot := historySnapshotReader(t)
	const saved = consent.ScopeCodexAccountUsageSavedLogin
	observe := func(ref, route, scope, feed string, used float64, at time.Time) {
		t.Helper()
		w := fiveHour("codex", "high", used, at, now.Add(4*time.Hour)).Accounts[0].Windows[0]
		snapshot(ref, route, scope, feed, w)
	}
	observe("account-a", "app-server", consent.ScopeCodexRuntimeUsage, quota.ProvenanceCodexRuntime, 60, now)
	other := func() {
		observe("account-b", "app-server", consent.ScopeCodexRuntimeUsage, quota.ProvenanceCodexRuntime, 40, now.Add(time.Minute))
	}
	if !delayed {
		other()
	}
	back := now.Add(2 * time.Minute)
	want := []string{quota.ProvenanceCodexRuntime}
	if savedLogin {
		observe("account-a", "oauth", saved, quota.ProvenanceSavedLogin, 60, back)
		want = append(want, quota.ProvenanceSavedLogin)
	} else {
		observe("account-a", "app-server", consent.ScopeCodexRuntimeUsage, quota.ProvenanceCodexRuntime, 60, back)
	}
	if delayed {
		other()
	}

	ledger, err := load(paths.Cache)
	if err != nil || len(ledger.Cycles) != 2 {
		t.Fatalf("history: %+v, %v", ledger, err)
	}
	a := ledger.Cycles[0]
	if !a.ObservedAt().Equal(back) || !a.ObservedAt().After(ledger.Cycles[1].ObservedAt()) ||
		!a.LastAt.Equal(now) || a.LastUsed != 60 || len(a.Spent) != 0 || !slices.Equal(a.Feeds, want) {
		t.Errorf("switch changed spending or lost provenance: %+v", a)
	}
	feeds, ok := loadFeeds(Path(paths.Cache))
	if !ok || len(feeds) != 2 || !slices.Equal(feeds[0].Feeds, want) || !feeds[0].Last.Equal(now) {
		t.Errorf("history sidecar: %+v", feeds)
	}
	if !savedLogin {
		return
	}
	withdrawSavedLogin(t)
	if cycles := Load(paths.Cache).Cycles; len(cycles) != 1 || cycles[0].LastUsed != 40 {
		t.Errorf("after withdrawal: %+v", cycles)
	}
	if err := quota.EraseScope(paths, saved, true); err != nil {
		t.Fatal(err)
	}
	ledger, err = load(paths.Cache)
	if err != nil || len(ledger.Cycles) != 1 || ledger.Cycles[0].LastUsed != 40 {
		t.Errorf("after Forget: %+v, %v", ledger, err)
	}
}

func withdrawSavedLogin(t *testing.T) {
	t.Helper()
	state := consent.Capture().State()
	deny := consent.Grant{RequestID: "withdraw", ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation,
		ConsentTextVersion: consent.TextVersion, Deny: []string{consent.ScopeCodexAccountUsageSavedLogin}}
	if _, err := consent.ApplyGrant(consent.Path(), deny, consent.GrantHooks{}); err != nil {
		t.Fatal(err)
	}
}

func TestSavedLoginClaimKeepsWeeklyProvenance(t *testing.T) {
	const saved = consent.ScopeCodexAccountUsageSavedLogin
	for _, tc := range []struct {
		name string
		at   time.Time
		used float64
	}{
		{"unchanged", now.Add(time.Minute), 60},
		{"stale", now.Add(-time.Minute), 70},
		{"decreasing", now.Add(time.Minute), 50},
	} {
		t.Run(tc.name, func(t *testing.T) {
			paths, snapshot := historySnapshotReader(t)
			reset := now.Add(24 * time.Hour)
			local := reading("codex", "m", "high", "", 60, now, reset)
			local.Accounts[0].Plan = "pro"
			local.Accounts[0].Windows[0].Origin = "local_history"
			if err := Observe(paths.Cache, local, now); err != nil {
				t.Fatal(err)
			}
			w := reading("codex", "m", "high", "", tc.used, tc.at, reset).Accounts[0].Windows[0]
			snapshot("account-a", "oauth", saved, quota.ProvenanceSavedLogin, w)

			want := []string{"local_history", quota.ProvenanceSavedLogin}
			cycles := Load(paths.Cache).Cycles
			if len(cycles) != 1 || cycles[0].subscriptionRef != "account-a" || cycles[0].LastUsed != 60 ||
				!cycles[0].LastAt.Equal(now) || len(cycles[0].Spent) != 0 || !slices.Equal(cycles[0].Feeds, want) {
				t.Errorf("claimed cycle: %+v", cycles)
			}
			feeds, ok := loadFeeds(Path(paths.Cache))
			if !ok || len(feeds) != 1 || !slices.Equal(feeds[0].Feeds, want) {
				t.Errorf("history sidecar: %+v", feeds)
			}
			withdrawSavedLogin(t)
			if cycles := Load(paths.Cache).Cycles; len(cycles) != 0 {
				t.Errorf("after withdrawal: %+v", cycles)
			}
			if err := quota.EraseScope(paths, saved, true); err != nil {
				t.Fatal(err)
			}
			ledger, err := load(paths.Cache)
			if err != nil || len(ledger.Cycles) != 0 {
				t.Errorf("after Forget: %+v, %v", ledger, err)
			}
			if feeds, ok := loadFeeds(Path(paths.Cache)); !ok || len(feeds) != 0 {
				t.Errorf("sidecar after Forget: %+v", feeds)
			}
		})
	}
}

func TestOffLockedAndPrivate(t *testing.T) {
	cache, reset := t.TempDir(), now.Add(time.Hour)
	t.Setenv("MODELPLAN_HISTORY", "off")
	Observe(cache, reading("claude-code", "claude-opus-5-5", "high", "", 20, now, reset), now)
	if _, err := os.Stat(Path(cache)); err == nil {
		t.Fatal("recorded while off")
	}
	t.Setenv("MODELPLAN_HISTORY", "")
	// Another process holds the ledger: skip, and the next reading counts the same rise.
	unlock, _ := lockNamed(cache, "cycles.lock")
	Observe(cache, reading("claude-code", "claude-opus-5-5", "high", "", 20, now, reset), now)
	unlock()
	if len(Load(cache).Cycles) != 0 {
		t.Fatal("wrote while locked")
	}
	r := reading("claude-code", "claude-opus-5-5", "high", "", 20, now, reset)
	r.Accounts = append(r.Accounts, quota.Account{Source: "codexbar:cursor", Windows: r.Accounts[0].Windows}, quota.Account{Source: "user", Plan: "zhipu", Windows: r.Accounts[0].Windows})
	Observe(cache, r, now)
	b, _ := os.ReadFile(Path(cache))
	if l := Load(cache); len(l.Cycles) != 1 || l.Cycles[0].Source != "claude-code" {
		t.Fatalf("only harness windows are kept: %s", b)
	}
	if fi, _ := os.Stat(Path(cache)); fi.Mode().Perm() != 0o600 {
		t.Fatalf("mode = %v", fi.Mode())
	}
	for _, leak := range []string{"session", "prompt", "cwd"} {
		if strings.Contains(string(b), leak) {
			t.Fatalf("%q in the ledger:\n%s", leak, b)
		}
	}
}

func TestOldCyclesArePruned(t *testing.T) {
	l := Ledger{SchemaVersion: 1, Cycles: []Cycle{
		{Kind: "five_hour", ResetsAt: now.Add(-29 * 24 * time.Hour)}, {Kind: "five_hour", ResetsAt: now.Add(-27 * 24 * time.Hour)},
		{Kind: "weekly", ResetsAt: now.Add(-85 * 24 * time.Hour)}, {Kind: "weekly", ResetsAt: now.Add(-83 * 24 * time.Hour)},
	}}
	l.prune(now)
	if len(l.Cycles) != 2 || l.Cycles[0].Kind != "weekly" || l.Cycles[1].Kind != "five_hour" {
		t.Fatalf("kept = %+v", l.Cycles)
	}
}

// AUD-01: each cycle keeps the provenance of the readings written into it, so a scoped Forget can
// find them; a cycle begun before that was kept stays marked unknown.
func TestCyclesKeepReadingProvenance(t *testing.T) {
	cache, reset := t.TempDir(), now.Add(72*time.Hour)
	r := reading("codex", "gpt-6-sol", "medium", "", 10, now, reset)
	r.Accounts[0].Windows[0].Origin = "local_history"
	if err := Observe(cache, r, now); err != nil {
		t.Fatal(err)
	}
	r = reading("codex", "gpt-6-sol", "medium", "", 20, now.Add(time.Hour), reset)
	r.Accounts[0].Windows[0].Origin = "runtime"
	if err := Observe(cache, r, now.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if c := Load(cache).Cycles; len(c) != 1 || strings.Join(c[0].Feeds, ",") != "local_history,runtime" {
		t.Fatalf("cycles = %+v", c)
	}
	if p, _ := LoadPace(cache); len(p.Cycles) != 1 || strings.Join(p.Cycles[0].Feeds, ",") != "local_history,runtime" {
		t.Fatalf("pace = %+v", p.Cycles)
	}
	if got := addFeed(nil, "runtime"); strings.Join(got, ",") != "unknown,runtime" {
		t.Fatalf("a legacy cycle continued = %v", got)
	}
}
