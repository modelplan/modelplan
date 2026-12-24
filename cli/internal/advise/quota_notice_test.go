package advise

import (
	"errors"
	"fmt"
	"os"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/quota"
)

func TestQuotaNoticeStateMergeAndExpiry(t *testing.T) {
	cache := t.TempDir()
	account := claude("medium", 60, 3*time.Hour, 300)
	account.Windows[0].RunsOutInMinutes = n(50) // the recent rate uses the window up first
	a, b := Load(cache), Load(cache)
	a.BriefDue("thread", "opus", now)
	if got := a.QuotaNotices("thread", &account, now); len(got) != 1 {
		t.Fatalf("low notices: %v", got)
	}
	if err := a.Save(cache, now); err != nil {
		t.Fatal(err)
	}
	// A status-line writer loaded before the hook cannot discard its state.
	b.Once("status-line", now)
	if err := b.Save(cache, now); err != nil {
		t.Fatal(err)
	}
	s := Load(cache)
	if len(s.Briefs) != 1 || len(s.Quotas) != 1 || len(s.QuotaNotices("thread", &account, now)) != 0 {
		t.Fatalf("merged state: %+v", s)
	}
	// Independent hooks adding different windows merge within the same thread too.
	a, b = Load(cache), Load(cache)
	account.Windows[0].Kind, account.Windows[0].UsedPercent = "weekly", f(100) // used up
	quota.Evaluate(&account, now)
	a.QuotaNotices("thread", &account, now)
	if err := a.Save(cache, now); err != nil {
		t.Fatal(err)
	}
	account.Source = "codex"
	b.QuotaNotices("thread", &account, now)
	if err := b.Save(cache, now); err != nil {
		t.Fatal(err)
	}
	s = Load(cache)
	if len(s.Quotas["thread"].Windows) != 3 {
		t.Fatalf("lost window marks: %+v", s.Quotas)
	}
	data, err := os.ReadFile(path(cache))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), "remaining") || strings.Contains(string(data), "usedPercent") {
		t.Fatalf("quota value persisted: %s", data)
	}
	// The same cleanup pass removes both brief and quota session marks after eight days.
	later := now.Add(seenFor + time.Minute)
	s.Once("cleanup", later)
	if err := s.Save(cache, later); err != nil {
		t.Fatal(err)
	}
	s = Load(cache)
	if len(s.Briefs) != 0 || len(s.Quotas) != 0 {
		t.Fatalf("expired state: %+v", s)
	}
}

func kinds(ns []QuotaNotice) string {
	var out []string
	for _, n := range ns {
		x := n.Kind + ":" + n.Window
		if n.RunsOutIn != nil {
			x += "+runout"
		}
		out = append(out, x)
	}
	return strings.Join(out, ",")
}

func ptr(a quota.Account) *quota.Account { return &a }

func TestQuotaMarksMergeAcrossWritersAndSchemas(t *testing.T) {
	r := now.Add(2 * time.Hour).UTC()
	later := r.Add(5 * time.Hour)
	for _, c := range []struct {
		name         string
		memory, disk QuotaMark
		want         QuotaMark
	}{
		{"same cycle: lowest level, every flag", QuotaMark{ResetAt: r, Level: 20, Surplus: true}, QuotaMark{ResetAt: r.Add(time.Minute), Level: 10, Pace: true},
			QuotaMark{ResetAt: r, Level: 10, Pace: true, Surplus: true}},
		{"disk holds the later cycle", QuotaMark{ResetAt: r, Level: 5}, QuotaMark{ResetAt: later, WasLow: true}, QuotaMark{ResetAt: later, WasLow: true}},
		{"memory holds the later cycle", QuotaMark{ResetAt: later, Level: 20}, QuotaMark{ResetAt: r, Level: 5}, QuotaMark{ResetAt: later, Level: 20}},
		{"old schema on disk", QuotaMark{}, QuotaMark{LowResetAt: r}, QuotaMark{ResetAt: r, Level: 20, Tier: "tight"}},
		{"old schema, recovered", QuotaMark{ResetAt: r, Pace: true}, QuotaMark{LowResetAt: r, Recovered: true}, QuotaMark{ResetAt: r, Pace: true}},
	} {
		cache := t.TempDir()
		disk := Load(cache)
		disk.Quotas = map[string]QuotaSession{"thread": {At: now, Windows: map[string]QuotaMark{"k": c.disk}}}
		disk.changed = true
		if err := disk.Save(cache, now); err != nil {
			t.Fatal(err)
		}
		memory := &State{SchemaVersion: 1, Seen: map[string]time.Time{}, Quotas: map[string]QuotaSession{"thread": {At: now, Windows: map[string]QuotaMark{"k": c.memory}}}, changed: true}
		if err := memory.Save(cache, now); err != nil {
			t.Fatal(err)
		}
		if got := Load(cache).Quotas["thread"].Windows["k"]; got != c.want {
			t.Errorf("%s: got %+v, want %+v", c.name, got, c.want)
		}
	}
}

func TestQuotaMarksSurviveConcurrentWriters(t *testing.T) {
	cache := t.TempDir()
	r := now.Add(2 * time.Hour).UTC()
	marks := []QuotaMark{{ResetAt: r, Level: 20, Pace: true}, {ResetAt: r, Level: 10, Surplus: true}}
	// Every writer loads the same old state before any of them saves.
	var states []*State
	for i := 0; i < 10; i++ {
		states = append(states, Load(cache))
	}
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i, s := range states {
		thread, mark := fmt.Sprintf("thread-%d", i), marks[0]
		if i < 2 {
			thread, mark = "shared", marks[i] // two writers, one thread and cycle, different marks
		}
		s.Quotas = map[string]QuotaSession{thread: {At: now, Windows: map[string]QuotaMark{"k": mark}}}
		s.changed = true
		wg.Add(1)
		go func(s *State) {
			defer wg.Done()
			<-start
			// The test is about merging, not lock timing: on a loaded runner a writer can
			// wait out the 1 s lock budget, so a busy writer retries until it gets its turn.
			deadline := time.Now().Add(time.Minute)
			for {
				err := s.Save(cache, now)
				if err == nil {
					return
				}
				if !errors.Is(err, ErrStateBusy) || time.Now().After(deadline) {
					t.Error(err)
					return
				}
			}
		}(s)
	}
	close(start)
	wg.Wait()
	got := Load(cache).Quotas
	if len(got) != 9 {
		t.Fatalf("threads kept: %d of 9", len(got))
	}
	if m := got["shared"].Windows["k"]; m != (QuotaMark{ResetAt: r, Level: 10, Pace: true, Surplus: true}) {
		t.Fatalf("shared thread mark: %+v", m)
	}
}

// The account's level goes out when it changes, once per window cycle and level, and never as a
// second style beside a low notice; a tight short window under a relaxed week is a wait.
func weekly(used float64) quota.Account {
	a := claude("medium", used, 3*24*time.Hour, 10080)
	a.Windows[0].Kind = "weekly"
	quota.Evaluate(&a, now)
	return a
}

// A window that lasts to its reset says nothing, however little is left (owner decision D876).
func TestQuotaNoticeIsSilentWhileTheWindowLastsToItsReset(t *testing.T) {
	for _, used := range []float64{10, 60, 85, 98, 99.5} {
		s := Load(t.TempDir())
		a := claude("medium", used, 3*time.Hour, 300) // no run-out: at the current pace it lasts
		if a.Windows[0].RunsOutInMinutes != nil {
			t.Fatalf("fixture runs out: %+v", a.Windows[0])
		}
		if got := s.QuotaNotices("thread", &a, now); len(got) != 0 {
			t.Fatalf("%g%% used, lasts: %+v", used, got)
		}
		if got := s.SpendNotices("thread", &a, now); len(got) != 0 {
			t.Fatalf("%g%% used, lasts, spawn: %+v", used, got)
		}
		if used > 60 {
			continue // a week this far used with 3 days left is "nearly out" (TestWeeklyNearlyOut)
		}
		w := weekly(used)
		if got := s.QuotaNotices("weekly-thread", &w, now); len(got) != 0 {
			t.Fatalf("%g%% used weekly, lasts: %+v", used, got)
		}
	}
}

func TestQuotaNoticeWhenThePaceRunsOutBeforeTheReset(t *testing.T) {
	s := Load(t.TempDir())
	a := claude("medium", 60, 3*time.Hour, 300)
	a.Windows[0].RunsOutInMinutes = n(50)
	got := s.QuotaNotices("thread", &a, now)
	if len(got) != 1 || got[0].Kind != "runout" || got[0].Window != "five_hour" || got[0].RunsOutIn == nil || *got[0].RunsOutIn != 50 || got[0].ResetsIn != 180 {
		t.Fatalf("run-out at 60%% left: %+v", got)
	}
	if got := s.QuotaNotices("thread", &a, now); len(got) != 0 {
		t.Fatalf("repeat in the same cycle: %+v", got)
	}
	// The next cycle tells again.
	b := claude("medium", 60, 7*time.Hour, 300)
	b.Windows[0].RunsOutInMinutes = n(90)
	if got := kinds(s.QuotaNotices("thread", &b, now)); got != "runout:five_hour+runout" {
		t.Fatalf("new cycle: %q", got)
	}
	// A weekly window ignores the hour's burst: only a full day of readings counts.
	w := weekly(40)
	w.Windows[0].RunsOutInMinutes = n(50)
	if got := s.QuotaNotices("weekly-thread", &w, now); len(got) != 0 {
		t.Fatalf("weekly burst run-out: %+v", got)
	}
}

func TestQuotaNoticeWhenTheWindowIsUsedUp(t *testing.T) {
	s := Load(t.TempDir())
	a := claude("medium", 100, 2*time.Hour, 300)
	got := s.QuotaNotices("thread", &a, now)
	if len(got) != 1 || got[0].Kind != "out" || got[0].RunsOutIn != nil || got[0].ResetsIn != 120 {
		t.Fatalf("used up: %+v", got)
	}
	if got := s.QuotaNotices("thread", &a, now); len(got) != 0 {
		t.Fatalf("repeat: %+v", got)
	}
	// A compacted thread gets it back while it still holds, and not after the window refilled.
	if r := s.QuotaResend("thread", &a, now); len(r) != 1 || r[0].Kind != "out" {
		t.Fatalf("resend: %+v", r)
	}
	if r := s.QuotaResend("thread", ptr(claude("medium", 30, 2*time.Hour, 300)), now); len(r) != 0 {
		t.Fatalf("resend after it lasts again: %+v", r)
	}
}

// 99.96% used rounds to 0.0 left for display but is not used up: no notice, and nothing marked.
func TestQuotaNoticeFractionalUseIsNotUsedUp(t *testing.T) {
	s := Load(t.TempDir())
	for _, used := range []float64{99.96, 99.99} {
		a := claude("medium", used, 2*time.Hour, 300)
		if a.Windows[0].RemainingPercent == nil || *a.Windows[0].RemainingPercent != 0 || a.Windows[0].Pace == "exhausted" {
			t.Fatalf("fixture: %+v", a.Windows[0])
		}
		if got := s.QuotaNotices("thread", &a, now); len(got) != 0 {
			t.Fatalf("%g%% used: %+v", used, got)
		}
	}
	// The real exhaustion afterwards still tells, once.
	a := claude("medium", 100, 2*time.Hour, 300)
	if got := s.QuotaNotices("thread", &a, now); len(got) != 1 || got[0].Kind != "out" {
		t.Fatalf("used up after the fraction: %+v", got)
	}
}

func TestQuotaNoticeUnknownPaceIsSilent(t *testing.T) {
	s := Load(t.TempDir())
	// No history or rate: a window at 4% left with no run-out forecast says nothing.
	a := claude("medium", 96, 2*time.Hour, 300)
	a.Windows[0].RecentPercentPerHour, a.Windows[0].RunsOutInMinutes = nil, nil
	if got := s.QuotaNotices("thread", &a, now); len(got) != 0 {
		t.Fatalf("no rate: %+v", got)
	}
	// A stale account, an old window reading and no account at all.
	stale := claude("medium", 60, 3*time.Hour, 300)
	stale.Windows[0].RunsOutInMinutes = n(50)
	stale.Stale = true
	if got := s.QuotaNotices("stale", &stale, now); len(got) != 0 {
		t.Fatalf("stale account: %+v", got)
	}
	old := claude("medium", 60, 3*time.Hour, 300)
	old.Windows[0].RunsOutInMinutes = n(50)
	old.Windows[0].ObservedAt = now.Add(-2 * time.Hour)
	if got := s.QuotaNotices("old", &old, now); len(got) != 0 {
		t.Fatalf("old reading: %+v", got)
	}
	if got := s.QuotaNotices("none", nil, now); len(got) != 0 {
		t.Fatalf("no account: %+v", got)
	}
}

func TestQuotaNoticeNamesOnlyTheWindowThatRunsOut(t *testing.T) {
	s := Load(t.TempDir())
	a := claude("medium", 60, 2*time.Hour, 300)
	a.Windows[0].RunsOutInMinutes = n(20)
	w := a.Windows[0]
	w.Kind, w.UsedPercent, w.WindowMinutes, w.RunsOutInMinutes, w.ResetsAt = "weekly", f(97), 10080, nil, at(3*24*time.Hour)
	a.Windows = append(a.Windows, w)
	quota.Evaluate(&a, now)
	a.Windows[0].RunsOutInMinutes = n(20)
	got := s.QuotaNotices("thread", &a, now)
	if k := kinds(got); k != "runout:five_hour+runout,near:weekly+runout" {
		t.Fatalf("the 5-hour window runs out and the week at 3%% left with 3 days to go is nearly out: %q", k)
	}
	// The other way round: a recent burst in the 5-hour window does not make the week run out.
	if r := s.QuotaResend("thread", &a, now); len(r) != 2 {
		t.Fatalf("resend: %+v", r)
	}
	// A window in a different Codex pool is not the prompting model's quota.
	b := claude("medium", 60, time.Hour, 300)
	b.Source, b.Pool = "codex", "reserve"
	b.Windows[0].RunsOutInMinutes = n(20)
	b.Windows = append(b.Windows, quota.Window{Kind: "weekly", Limit: "reserve", UsedPercent: f(100), ResetsAt: at(72 * time.Hour), ObservedAt: now})
	quota.Evaluate(&b, now)
	for _, n := range s.QuotaNotices("pool-thread", &b, now) {
		if n.Window == "five_hour" {
			t.Fatalf("other pool: %+v", n)
		}
	}
}

func TestQuotaResendOnlyWhatStillHolds(t *testing.T) {
	s := Load(t.TempDir())
	a := claude("medium", 60, 3*time.Hour, 300)
	a.Windows[0].RunsOutInMinutes = n(50)
	if r := s.QuotaResend("thread", &a, now); len(r) != 0 {
		t.Fatalf("nothing sent yet: %+v", r)
	}
	s.QuotaNotices("thread", &a, now)
	b := claude("medium", 60, 3*time.Hour, 300)
	b.Windows[0].RunsOutInMinutes = n(30)
	if r := s.QuotaResend("thread", &b, now); len(r) != 1 || r[0].Kind != "runout" || *r[0].RunsOutIn != 30 {
		t.Fatalf("resend with current figures: %+v", r)
	}
	if r := s.QuotaResend("thread", ptr(claude("medium", 60, 3*time.Hour, 300)), now); len(r) != 0 {
		t.Fatalf("no longer runs out: %+v", r)
	}
	if r := s.QuotaResend("other", &a, now); len(r) != 0 {
		t.Fatalf("another thread: %+v", r)
	}
	// A later cycle is not what the thread was told.
	c := claude("medium", 60, 8*time.Hour, 300)
	c.Windows[0].RunsOutInMinutes = n(30)
	if r := s.QuotaResend("thread", &c, now); len(r) != 0 {
		t.Fatalf("later cycle: %+v", r)
	}
}

func TestSpendNoticesShareTheMarksAndTheCap(t *testing.T) {
	s := Load(t.TempDir())
	a := claude("medium", 60, 3*time.Hour, 300)
	a.Windows[0].RunsOutInMinutes = n(50)
	told := s.QuotaNotices("thread", &a, now)
	// #2020: in Claude Code the start of a subagent states the notice in force once more, the same facts.
	if got := s.SpendNotices("thread", &a, now); !reflect.DeepEqual(got, told) || len(got) != 1 {
		t.Fatalf("first subagent after the prompt's notice: %+v, want %+v", got, told)
	}
	if got := s.SpendNotices("thread", &a, now); len(got) != 0 {
		t.Fatalf("second subagent in the same cycle: %+v", got)
	}
	if got := s.SpendNotices("other", &a, now); len(got) != 1 {
		t.Fatalf("spawn in a thread not yet told: %+v", got)
	}
	if got := s.SpendNotices("other", &a, now); len(got) != 0 {
		t.Fatalf("repeat: %+v", got)
	}
}

// #2020: the restatement is once per cycle and session, only while the pace notice holds, only in
// Claude Code, and never for a used-up window the prompt already named.
func TestSubagentStartRestatesAPaceNoticeOncePerCycle(t *testing.T) {
	cache := t.TempDir()
	save := func(s *State) {
		t.Helper()
		if err := s.Save(cache, now); err != nil {
			t.Fatal(err)
		}
	}
	s := Load(cache)
	a := weekAt(35, 6*time.Hour)
	if got := kinds(s.QuotaNotices("thread", &a, now)); got != "fast:weekly+runout" {
		t.Fatalf("prompt: %q", got)
	}
	save(s)
	stale := Load(cache) // a prompt running beside the hooks
	for i, want := range []string{"fast:weekly+runout", "", ""} {
		if got := kinds(ClaimSpendNotices(cache, "thread", &a, now, stateLockWait)); got != want {
			t.Fatalf("subagent %d: %q, want %q", i+1, got, want)
		}
	}
	stale.NoteShown(Event{Type: BetterModel, Key: "better|test"}, now)
	save(stale)
	if got := kinds(ClaimSpendNotices(cache, "thread", &a, now, stateLockWait)); got != "" {
		t.Fatalf("a stale save lost the subagent mark: %q", got)
	}
	// The notice no longer holds: nothing, though a prompt told it earlier in this cycle.
	s = Load(t.TempDir())
	s.QuotaNotices("thread", &a, now)
	slow := weekAt(35, 6*24*time.Hour)
	slow.Windows[0].ResetsAt = a.Windows[0].ResetsAt
	if got := kinds(s.SpendNotices("thread", &slow, now)); got != "" {
		t.Fatalf("no longer in force: %q", got)
	}
	// The next cycle states it again.
	s = Load(cache)
	next := weekAt(35, time.Hour)
	if got := kinds(s.SpendNotices("thread", &next, now)); got != "fast:weekly+runout" {
		t.Fatalf("next cycle: %q", got)
	}
	// Used up is no pace notice, and Codex keeps one line per cycle over both hooks.
	s = Load(t.TempDir())
	out := weekAt(100, 6*time.Hour)
	s.QuotaNotices("thread", &out, now)
	if got := kinds(s.SpendNotices("thread", &out, now)); got != "" {
		t.Fatalf("used up, told on the prompt: %q", got)
	}
	codex := weekAt(35, 6*time.Hour)
	codex.Source = "codex"
	if got := kinds(s.QuotaNotices("codex-thread", &codex, now)); got != "fast:weekly+runout" {
		t.Fatalf("codex prompt: %q", got)
	}
	if got := kinds(s.SpendNotices("codex-thread", &codex, now)); got != "" {
		t.Fatalf("codex spawn repeated the prompt: %q", got)
	}
}
