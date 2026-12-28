package advise

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

// after: Derive at t with a reading taken then, on a restarted five-hour window.
func after(s *State, d *digest.Digest, t time.Time, as ...quota.Account) []Event {
	return Derive(Input{Report: quota.Report{Accounts: as}, Digest: d, State: s, Now: t})
}

func TestExhaustedSwitchBackAfterAccountChange(t *testing.T) {
	cache := t.TempDir()
	s := Load(cache)
	a := codexAt("medium", "", 100, now.Add(time.Hour), now)
	a.Plan = "pro"
	if es := derive(t, s, codexFixture(), a); len(es) != 1 || es[0].Type != WindowExhausted {
		t.Fatalf("initial hint: %+v", es)
	}
	if err := s.Save(cache, now); err != nil {
		t.Fatal(err)
	}
	later := now.Add(2 * time.Hour)
	b := codexAt("medium", "", 2, later.Add(280*time.Minute), later)
	b.Plan = a.Plan
	b.Subscription = &quota.Binding{Status: "verified", Ref: "account-b"}
	if es := after(Load(cache), codexFixture(), later, b); len(es) != 0 {
		t.Errorf("other account: %+v", es)
	}
	b.Subscription = a.Subscription
	if es := after(Load(cache), codexFixture(), later, b); len(es) != 1 || es[0].Type != SwitchBack {
		t.Errorf("original account: %+v", es)
	}
}

func TestLegacyAdviceIsCleanedOnce(t *testing.T) {
	cache := t.TempDir()
	if err := os.MkdirAll(filepath.Dir(path(cache)), 0700); err != nil {
		t.Fatal(err)
	}
	legacy := `{"schemaVersion":1,"seen":{},"armed":[
		{"type":"window_exhausted","source":"codex","key":"old","resetAt":"2026-10-14T11:00:00Z"},
		{"type":"announced_reset_with_surplus","source":"codex","key":"known","subscriptionRef":"account-a","remaining":52,"resetAt":"2026-10-14T16:00:00Z"}
	]}`
	if err := os.WriteFile(path(cache), []byte(legacy), 0600); err != nil {
		t.Fatal(err)
	}
	s := Load(cache)
	if len(s.Armed) != 1 || s.Armed[0].Key != "known" {
		t.Fatalf("loaded hints: %+v", s.Armed)
	}
	if err := s.Save(cache, now); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path(cache))
	if err != nil || strings.Contains(string(data), "remaining") || strings.Contains(string(data), "old") || Load(cache).changed {
		t.Fatalf("migration: %s, %v", data, err)
	}
}

func TestOrdinaryHintsNeedVerifiedAccount(t *testing.T) {
	s := Load(t.TempDir())
	a := codexAt("medium", "", 100, now.Add(time.Hour), now)
	a.Subscription.Status = "unverified"
	if es := derive(t, s, codexFixture(), a); len(es) != 1 || es[0].Type != WindowExhausted || len(s.Armed) != 0 {
		t.Fatalf("unverified reading: %v, armed: %+v", types(es), s.Armed)
	}
	a.Subscription.Status = "verified"
	b := a
	b.Subscription = &quota.Binding{Status: "verified", Ref: "account-b"}
	es := derive(t, s, codexFixture(), a, b)
	if len(s.Armed) != 2 || len(es) != 2 || es[0].Key == es[1].Key {
		t.Fatalf("same reset: %v, armed: %+v", types(es), s.Armed)
	}
}

func TestForgetAnnouncedHintAndMarks(t *testing.T) {
	cache := t.TempDir()
	in := announcedReport("account-a", "medium", false)
	in.State = Load(cache)
	es := withoutPace(Derive(in))
	if len(es) != 1 || es[0].Type != AnnouncedSurplus {
		t.Fatalf("initial hint: %+v", es)
	}
	es[0].Key = ConfigKey(es[0])
	in.State.MarkSeen(es, now)
	in.State.Once("better|claude-code|model", now)
	in.State.Once("shown|better|codex|model", now)
	in.State.claimSurplus("thread", "codex|pro|weekly||announced_reset_with_surplus|reset", AgentSurplus{At: *es[0].At}, now, false)
	if err := in.State.Save(cache, now); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path(cache))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), "\"remaining\"") {
		t.Error("saved a quota percentage")
	}
	writer := Load(cache)
	writer.Once("other", now)
	if err := quota.ForgetTool(quota.Paths{Cache: cache}, "codex"); err != nil {
		t.Fatal(err)
	}
	for _, stage := range []string{"after forget", "after earlier writer"} {
		data, err := os.ReadFile(path(cache))
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(data), "codex") || strings.Contains(string(data), "account-a") || !strings.Contains(string(data), "claude-code") {
			t.Errorf("%s: %s", stage, data)
		}
		if err := writer.Save(cache, now); err != nil {
			t.Fatal(err)
		}
	}
}

func TestNoAnnouncedSurplusFromStaleWindow(t *testing.T) {
	in := announcedReport("account-a", "medium", false)
	in.State = Load(t.TempDir())
	in.Report.Accounts[0].Windows[1].ObservedAt = now.Add(-90 * time.Minute)
	for _, e := range Derive(in) {
		if e.Type == AnnouncedSurplus {
			t.Fatal("announced surplus from stale weekly window")
		}
	}
	if len(in.State.Armed) != 0 {
		t.Fatalf("armed: %+v", in.State.Armed)
	}
}

func TestNoSurplusFromOldOrKeptReading(t *testing.T) {
	for _, tc := range []struct {
		name string
		age  time.Duration
	}{
		{"old", 90 * time.Minute},
		{"kept", time.Minute},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := codexAt("medium", "", 20, now.Add(time.Hour), now.Add(-tc.age))
			quota.Evaluate(&a, now)
			if tc.name == "kept" {
				a.Stale = true // the reader kept the last good value after a failed refresh
			}
			s := Load(t.TempDir())
			es := derive(t, s, codexFixture(), a)
			if len(es) != 0 || len(s.Armed) != 0 || s.SurplusNotice("thread", &a, es, now, false) != nil {
				t.Fatalf("events %v, remembered %+v", types(es), s.Armed)
			}
		})
	}
}

func TestSwitchBackReturnsToTheConfigurationInUseWhenAdvised(t *testing.T) {
	d := fixtureDigest()
	later := now.Add(60 * time.Minute)

	// On High (above ★) with a surplus: step up to XHigh. After the reset: High again, not ★.
	s := Load(t.TempDir())
	derive(t, s, d, claude("high", 30, 40*time.Minute, 300))
	es := after(s, d, later, claudeAt("xhigh", later))
	if len(es) != 1 || es[0].Suggest.Effort != "high" || es[0].Suggest.Recommended || *es[0].Suggest.CostRatio != 0.69 {
		t.Fatalf("back from xhigh = %+v", es)
	}

	// Tight on High and the user stayed: nothing to undo after the reset (no nag towards ★).
	s = Load(t.TempDir())
	derive(t, s, d, claude("high", 92, 40*time.Minute, 300))
	if es := after(s, d, later, claudeAt("high", later)); len(es) != 0 {
		t.Fatalf("advice not followed = %v", types(es))
	}
	// Tight on High and the user stepped down to Low: back to High.
	if es := after(s, d, later, claudeAt("low", later)); len(es) != 1 || es[0].Suggest.Effort != "high" || *es[0].Suggest.CostRatio != 2.74 {
		t.Fatalf("back from low = %+v", es)
	}

	// A second hint on the same window cycle (surplus at Med, then tight on XHigh) keeps Med.
	s = Load(t.TempDir())
	derive(t, s, d, claude("medium", 30, 40*time.Minute, 300))
	derive(t, s, d, claude("xhigh", 95, 40*time.Minute, 300))
	es = after(s, d, later, claudeAt("xhigh", later))
	if len(es) != 1 || es[0].Suggest.Effort != "medium" || !es[0].Suggest.Recommended {
		t.Fatalf("earliest configuration = %+v", es)
	}
}

func TestSwitchBackWaitsForTheNextPromptAndLeavesTheStatusLineSoon(t *testing.T) {
	d, s := fixtureDigest(), Load(t.TempDir())
	derive(t, s, d, claude("medium", 30, 40*time.Minute, 300))
	// Back the next morning, still on XHigh: the hint is still due.
	morning := now.Add(14 * time.Hour)
	es := after(s, d, morning, claudeAt("xhigh", morning))
	if len(es) != 1 || es[0].Type != SwitchBack || !es[0].InStatusLine(morning) {
		t.Fatalf("next morning = %+v", es)
	}
	// The status line drops it 90 minutes after it first showed; the hook said it once anyway.
	es = after(s, d, morning.Add(2*time.Hour), claudeAt("xhigh", morning.Add(2*time.Hour)))
	if len(es) != 1 || es[0].InStatusLine(morning.Add(2*time.Hour)) {
		t.Fatalf("two hours on = %+v", es)
	}
	if es := after(s, d, now.Add(25*time.Hour), claudeAt("xhigh", now.Add(25*time.Hour))); len(es) != 0 {
		t.Fatalf("a day on = %v", types(es))
	}
}

func codexFixture() *digest.Digest {
	d := fixtureDigest()
	astra := digest.Model{ID: "astra", Name: "GPT-6 Astra", DeveloperID: "openai", Recommended: "medium",
		HarnessIDs: map[string][]string{"codex": {"gpt-6-astra"}},
		Efforts:    []digest.Effort{eff("medium", "Med", 51, 3.4), eff("high", "High", 54, 4.1)}}
	d.Models = append(d.Models, astra)
	id := "astra"
	tier := digest.SpeedTier{ID: "codex-fast", Harness: "codex", Tier: "fast", Label: "Fast",
		Billing: []digest.SpeedBilling{{Account: "subscription", BillsTo: "plan-quota", Ratio: 2.5}}}
	m := digest.SpeedTierModel{ModelID: &id}
	m.Speed.Qualifier = "unstated"
	tier.Models = []digest.SpeedTierModel{m}
	d.Speed = []digest.SpeedTier{tier}
	d.Resets = nil // public reset news is another test's
	return d
}

func codexAt(effort, tier string, used float64, resetAt time.Time, t time.Time) quota.Account {
	a := quota.Account{Source: "codex", ObservedAt: t, Harness: &quota.Harness{Model: "gpt-6-astra", Effort: effort, ServiceTier: tier},
		Subscription: &quota.Binding{Status: "verified", Ref: "account-a"},
		Windows:      []quota.Window{{Kind: "five_hour", UsedPercent: f(used), ResetsAt: &resetAt, WindowMinutes: 300, ResetMode: "fixed", ObservedAt: t}}}
	quota.Evaluate(&a, t)
	return a
}

func TestCodexFastGoesOffAfterTheResetAndFirstWhenTight(t *testing.T) {
	d, s := codexFixture(), Load(t.TempDir())
	reset := now.Add(50 * time.Minute)
	es := derive(t, s, d, codexAt("medium", "", 20, reset, now))
	if len(es) != 1 || es[0].Speed == nil || es[0].Fast != nil {
		t.Fatalf("surplus = %+v", es)
	}
	// The user turned Fast on for the surplus; with Fast on there is no "or turn on Fast".
	for _, tier := range []string{"fast", "priority"} {
		if es := derive(t, nil, d, codexAt("medium", tier, 25, reset, now)); es[0].Speed != nil || es[0].Fast == nil {
			t.Fatalf("surplus with %s = %+v", tier, es[0])
		}
	}
	later := now.Add(70 * time.Minute)
	es = after(s, d, later, codexAt("medium", "fast", 2, later.Add(280*time.Minute), later))
	if len(es) != 1 || !es[0].FastOff || es[0].Suggest.Action != "none" || es[0].Fast.QuotaRatio != 2.5 {
		t.Fatalf("fast after reset = %+v", es)
	}
	// Stepped up as well: back to Med and Fast off in one hint.
	es = after(s, d, later, codexAt("high", "fast", 2, later.Add(280*time.Minute), later))
	if len(es) != 1 || !es[0].FastOff || es[0].Suggest.Effort != "medium" {
		t.Fatalf("high and fast after reset = %+v", es)
	}
	// Fast was already on when advised: leaving it on is the user's earlier choice.
	s = Load(t.TempDir())
	derive(t, s, d, codexAt("medium", "fast", 20, reset, now))
	if es := after(s, d, later, codexAt("medium", "fast", 2, later.Add(280*time.Minute), later)); len(es) != 0 {
		t.Fatalf("fast from before = %+v", es)
	}

	// Tight with Fast on: the event carries it, so turning Fast off is said first.
	es = derive(t, nil, d, codexAt("high", "fast", 93, reset, now))
	if len(es) != 1 || es[0].Type != WindowTight || es[0].Fast == nil || es[0].Suggest.Effort != "medium" {
		t.Fatalf("tight with fast = %+v", es)
	}
}

func TestArmedConfigurationSurvivesSaveAndLoad(t *testing.T) {
	dir, d := t.TempDir(), codexFixture()
	s := Load(dir)
	derive(t, s, d, codexAt("medium", "", 20, now.Add(50*time.Minute), now))
	if err := s.Save(dir, now); err != nil {
		t.Fatal(err)
	}
	later := now.Add(70 * time.Minute)
	s = Load(dir)
	es := after(s, d, later, codexAt("high", "fast", 2, later.Add(280*time.Minute), later))
	if len(es) != 1 || !es[0].FastOff || es[0].Suggest.Effort != "medium" {
		t.Fatalf("after reload = %+v", es)
	}
	if err := s.Save(dir, later); err != nil {
		t.Fatal(err)
	}
	if a := Load(dir).Armed; len(a) != 1 || a[0].From == nil || a[0].From.Effort != "medium" || a[0].From.Fast || a[0].Noted == nil || !a[0].Noted.Equal(later) {
		t.Fatalf("armed on disk = %+v", a)
	}
}

func TestRecentBurstIsTightOnceAndCriticalWhenSoon(t *testing.T) {
	d := fixtureDigest()
	a := claude("high", 30, 200*time.Minute, 300)
	a.Windows[0].RunsOutInMinutes = n(140)
	a.Windows[0].Pace = "tight"
	a.Headroom, a.Deciding = "conserve", "five_hour"
	es := derive(t, nil, d, a)
	if len(es) != 1 || es[0].Type != WindowTight || es[0].RunsOutInMinutes == nil || *es[0].RunsOutInMinutes != 140 {
		t.Fatalf("burst = %+v", es)
	}
	soon := es[0]
	soon.RunsOutInMinutes = n(25)
	if ConfigKey(es[0]) == ConfigKey(soon) {
		t.Fatal("running out within half an hour is worth saying once more")
	}
}
