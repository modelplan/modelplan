// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"fmt"
	"math/rand"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// sharedReading drives the recorder as several open Claude Code sessions do.
type sharedReading struct {
	t        *testing.T
	cache    string
	at       time.Time
	weekly   time.Time
	five     time.Time
	endpoint string
	spend    float64 // reported as spend_limit when above 0
}

func newSharedReading(t *testing.T) *sharedReading {
	isolateHome(t)
	t.Setenv("MODELPLAN_HISTORY", "")
	return &sharedReading{t: t, cache: t.TempDir(), at: now, weekly: now.Add(33 * time.Hour), five: now.Add(2 * time.Hour)}
}

// render is one status-line render a minute after the last; a negative share is not reported.
func (s *sharedReading) render(session string, weekly, five float64) {
	s.t.Helper()
	s.at = s.at.Add(time.Minute)
	limits := map[string]any{}
	if weekly >= 0 {
		limits["seven_day"] = map[string]any{"used_percentage": weekly, "resets_at": s.weekly.Unix()}
	}
	if five >= 0 {
		limits["five_hour"] = map[string]any{"used_percentage": five, "resets_at": s.five.Unix()}
	}
	if s.spend > 0 {
		limits["spend_limit"] = map[string]any{"used_percentage": s.spend, "resets_at": s.weekly.Unix(), "period": "monthly"}
	}
	doc := map[string]any{"session_id": session, "model": map[string]string{"id": "synthetic"}}
	if len(limits) > 0 {
		doc["rate_limits"] = limits
	}
	raw, _ := json.Marshal(doc)
	var in StatuslineInput
	if err := json.Unmarshal(raw, &in); err != nil {
		s.t.Fatal(err)
	}
	in.Endpoint = s.endpoint
	if err := RecordClaudeCode(s.cache, in, s.at); err != nil {
		s.t.Fatal(err)
	}
}

func (s *sharedReading) window(kind string) *Window { return s.windowFor("", kind) }

// windowFor is the window as a named session's hook reads it; "" is the latest writer.
func (s *sharedReading) windowFor(session, kind string) *Window {
	s.t.Helper()
	as, st := readClaudeCode(s.cache, session, s.at)
	if len(as) != 1 {
		s.t.Fatal(st)
	}
	Evaluate(&as[0], s.at)
	return windowOf(as[0].Windows, kind)
}

func (s *sharedReading) want(step string, weekly, five float64) {
	s.t.Helper()
	for kind, want := range map[string]float64{"weekly": weekly, "five_hour": five} {
		w := s.window(kind)
		switch {
		case want < 0 && w != nil:
			s.t.Fatalf("%s: %s = %v, want none", step, kind, deref(w.UsedPercent))
		case want >= 0 && (w == nil || w.UsedPercent == nil || *w.UsedPercent != want):
			s.t.Fatalf("%s: %s = %+v, want %v", step, kind, w, want)
		}
	}
}

// surplusOnlyOnceOthersClose: a session that still shows other numbers withholds surplus, also when
// they are known to be older; ten minutes after its last render it counts as closed.
func (s *sharedReading) surplusOnlyOnceOthersClose(session string, weekly, five float64) {
	s.t.Helper()
	if w := s.window("weekly"); w.Pace == "surplus" {
		s.t.Fatal("surplus while an open session shows other numbers")
	}
	s.at = s.at.Add(ccSessionLive)
	s.render(session, weekly, five)
	if w := s.window("weekly"); *w.UsedPercent != weekly || w.Pace != "surplus" {
		s.t.Fatalf("after the others closed: %v, pace %s", *w.UsedPercent, w.Pace)
	}
}

func TestRepeatedSessionReadingNeverReplacesACurrentOne(t *testing.T) {
	for _, first := range []string{"current", "idle"} {
		t.Run(first+" first", func(t *testing.T) {
			s := newSharedReading(t)
			if first == "idle" {
				s.render("idle", 55, 20)
			}
			for i := 0; i < 12; i++ {
				s.render("current", 92, 75)
				s.want("current", 92, 75)
				s.render("idle", 55, 20)
				s.want("idle", 92, 75)
			}
			for _, kind := range []string{"weekly", "five_hour"} {
				w := s.window(kind)
				if w.Pace == "surplus" || w.RunsOutInMinutes != nil {
					t.Fatalf("%s pace %s, runs out %v", kind, w.Pace, deref(w.RunsOutInMinutes))
				}
				for _, x := range w.recent[min(1, len(w.recent)):] {
					if x.Used < 60 {
						t.Fatalf("%s history kept the idle value: %+v", kind, w.recent)
					}
				}
			}
			// The idle session gets a response: its own numbers are current again.
			s.render("idle", 94, 77)
			s.want("idle answered", 94, 77)
			s.render("current", 92, 75)
			s.want("now the other repeats", 94, 77)
		})
	}
}

// A reading the window keeps because no newer one came must age, not look current.
func TestRefusedReadingDoesNotRefreshTheSharedTime(t *testing.T) {
	s := newSharedReading(t)
	s.render("current", 92, 60)
	seen := s.at
	for i := 0; i < 5; i++ {
		s.render("idle", 55, 20)
	}
	if w := s.window("weekly"); !w.ObservedAt.Equal(seen) {
		t.Fatalf("observed %s, want %s", w.ObservedAt, seen)
	}
}

func TestResetsStillLowerTheSharedReadingAtOnce(t *testing.T) {
	t.Run("new reset time from an unseen session", func(t *testing.T) {
		s := newSharedReading(t)
		s.render("a", 92, 60)
		old := *s
		s.weekly, s.five = s.weekly.Add(7*24*time.Hour), s.five.Add(5*time.Hour)
		s.render("b", 1, 2)
		s.want("reset", 1, 2)
		s.weekly, s.five = old.weekly, old.five
		s.render("a", 92, 60)
		s.want("the old cycle repeated", 1, 2)
		s.render("c", 93, 61)
		s.want("the old cycle from an unseen session", 1, 2)
	})
	t.Run("early reset under the same reset time", func(t *testing.T) {
		s := newSharedReading(t)
		s.render("a", 92, 60)
		s.render("b", 91, 58)
		s.render("a", 3, 1)
		s.want("early reset", 3, 1)
		if w := s.window("weekly"); w.RecentPercentPerHour != nil {
			t.Fatalf("a rate across the reset: %v", *w.RecentPercentPerHour)
		}
		s.render("b", 91, 58)
		s.want("a repeat from before the reset", 3, 1)
		s.render("unseen", 92, 60)
		s.want("an unseen session after the reset", 3, 1)
		if w := s.window("weekly"); w.Pace == "surplus" {
			t.Fatal("surplus while an open session disputes the reading")
		}
		s.render("b", 4, 2)
		s.want("the next response", 4, 2)
		s.surplusOnlyOnceOthersClose("b", 4, 2)
	})
	t.Run("new session's first response", func(t *testing.T) {
		s := newSharedReading(t)
		s.render("a", 92, 60)
		s.render("new", -1, -1)
		s.want("before its first response", 92, 60)
		s.render("new", 2, 1)
		s.want("after it", 2, 1)
	})
}

func TestUnprovenLowerReadingWithholdsSurplus(t *testing.T) {
	s := newSharedReading(t)
	s.render("a", 40, 30)
	if w := s.window("weekly"); w.Pace != "surplus" {
		t.Fatalf("fixture pace %s", w.Pace)
	}
	s.render("unseen", 10, 5)
	s.want("unseen lower", 40, 30)
	for _, session := range []string{"a", "unseen"} {
		s.render(session, map[string]float64{"a": 40, "unseen": 10}[session], map[string]float64{"a": 30, "unseen": 5}[session])
		if as, _ := readClaudeCode(s.cache, "", s.at); len(as) == 1 {
			Evaluate(&as[0], s.at)
			if as[0].Headroom == "spend" {
				t.Fatalf("spend while readings conflict (after %s)", session)
			}
		}
	}
	// A response that leaves the weekly share as it was settles it: the unseen value is older.
	s.render("a", 40, 31)
	s.render("unseen", 10, 5)
	s.want("settled", 40, 31)
	s.surplusOnlyOnceOthersClose("a", 40, 31)
}

func TestSessionThatChangesItsIdCarriesNoNewEvidence(t *testing.T) {
	s := newSharedReading(t)
	s.render("idle", 55, 20)
	s.render("resumed", 91, 59)
	s.render("current", 92, 60)
	s.render("cleared", 55, 20) // /clear in the idle process
	s.want("cleared", 92, 60)
	// /resume in the idle process, to an id that reported 91 before, looks like a response of that
	// session. It is taken for one, but gives no surplus while the current session shows 92.
	s.render("resumed", 55, 20)
	s.want("resumed", 55, 20)
	if w := s.window("weekly"); w.Pace == "surplus" {
		t.Fatal("surplus from carried numbers")
	}
	s.render("current", 93, 61)
	s.want("the next response", 93, 61)
}

func TestSessionWithoutLimitsKeepsTheSharedReading(t *testing.T) {
	s := newSharedReading(t)
	s.render("a", 92, 60)
	s.render("starting", -1, -1)
	s.want("starting", 92, 60)
	s.endpoint = "https://api.z.ai/api/anthropic"
	s.render("other vendor", -1, -1)
	s.want("other vendor's session", -1, -1) // it must not be judged by Claude's windows
	s.endpoint = ""
	s.render("a", 92, 60)
	s.want("back", 92, 60)
}

func TestForgottenIdleSessionIsStillNotTrusted(t *testing.T) {
	s := newSharedReading(t)
	s.render("idle", 55, 20)
	s.render("current", 92, 60)
	for i := 0; i < ccReadingsKept+2; i++ {
		s.render(fmt.Sprint("other", i), 92, 60)
	}
	s.render("idle", 55, 20)
	s.want("after eviction", 92, 60)
}

func TestMoreOpenSessionsThanKeptStillSeeAnEarlyReset(t *testing.T) {
	s := newSharedReading(t)
	step := func(used float64) {
		for i := 0; i < ccReadingsKept+4; i++ {
			s.at = s.at.Add(-50 * time.Second) // all of them render within a few minutes
			s.render(fmt.Sprint("session", i), used, used)
		}
	}
	step(80)
	step(80)
	step(3)
	s.want("early reset", 3, 3)
}

func TestSubscriptionChangeLowersAtOnceAndIsNotUndone(t *testing.T) {
	s := newSharedReading(t)
	home, _ := os.UserHomeDir()
	login := func(id string) {
		t.Helper()
		if err := os.WriteFile(ClaudeConfigFile(home), []byte(`{"oauthAccount":{"accountUuid":"`+id+`"}}`), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	login("synthetic-one")
	s.render("a", 92, 60)
	s.render("b", 91, 58)
	if as, _ := readClaudeCode(s.cache, "", s.at); as[0].Subscription == nil {
		t.Fatal("fixture has no subscription")
	}
	login("synthetic-number-two")
	s.render("a", 92, 60)
	s.want("the first subscription's numbers after the change", -1, -1)
	s.weekly = s.weekly.Add(-time.Hour) // the second one resets earlier
	s.render("a", 7, 3)
	s.want("the second subscription", 7, 3)
	s.weekly = s.weekly.Add(time.Hour)
	s.render("b", 91, 58)
	s.want("the first repeated", 7, 3)
}

// A snapshot written before this rule holds the alternation of issue 2542.
func TestRecordedAlternationDoesNotAffectPace(t *testing.T) {
	for _, tc := range []struct {
		name string
		used []float64
	}{
		{"alternating", []float64{92, 55, 55, 92, 92, 55, 92, 93}},
		{"starts on the old value", []float64{55, 55, 92, 92, 55, 92, 93}},
		{"old value only first", []float64{55, 55, 92, 92, 93}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := newSharedReading(t)
			var samples []Sample
			for i, used := range tc.used {
				samples = append(samples, Sample{At: s.at.Add(time.Duration(i-len(tc.used)) * 5 * time.Minute), Used: used, ResetsAt: &s.weekly})
			}
			old := ccSnapshot{SchemaVersion: 1, Source: "claude-code-statusline", ObservedAt: s.at, SessionKey: SessionKey("current"),
				Windows: []Window{{Kind: "weekly", UsedPercent: ptr(93.0), WindowMinutes: 10080, ResetsAt: &s.weekly, ResetMode: "fixed", ObservedAt: s.at}},
				Recent:  map[string][]Sample{"weekly": samples}}
			if err := os.MkdirAll(filepath.Dir(snapshotPath(s.cache)), 0o700); err != nil {
				t.Fatal(err)
			}
			// Keep the capture's consent stamp: record once, then replace the reading.
			s.render("current", 93, -1)
			var stamped ccSnapshot
			raw, _ := os.ReadFile(snapshotPath(s.cache))
			if err := json.Unmarshal(raw, &stamped); err != nil {
				t.Fatal(err)
			}
			old.Admission = stamped.Admission
			if err := os.WriteFile(snapshotPath(s.cache), marshal(old), 0o600); err != nil {
				t.Fatal(err)
			}
			s.render("idle", 55, -1)
			s.render("current", 93, -1)
			s.want("after the update", 93, -1)
			w := s.window("weekly")
			if w.RunsOutInMinutes != nil || w.RecentPercentPerHour != nil && *w.RecentPercentPerHour > 4 { // 92 to 93 is real
				t.Fatalf("rate %v, runs out %v from %+v", deref(w.RecentPercentPerHour), deref(w.RunsOutInMinutes), w.recent)
			}
			for _, x := range w.recent {
				if x.Used == 55 {
					t.Fatalf("kept %+v", w.recent)
				}
			}
		})
	}
}

// The skills read the snapshot without the CLI; they must withhold surplus as the CLI does.
func TestSkillReadersWithholdSurplusWhileReadingsConflict(t *testing.T) {
	python, err := exec.LookPath("python3")
	if err != nil {
		t.Skip("Python reader parity requires python3")
	}
	s := newSharedReading(t)
	s.render("a", 40, 30)
	s.render("unseen", 10, 5)
	conflict := s.at
	root, _ := filepath.Abs("../../..")
	script := `import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("quota", sys.argv[1])
q = importlib.util.module_from_spec(spec)
spec.loader.exec_module(q)
accounts, status = q.read_claude_code(sys.argv[2])
ws = accounts[0]["windows"]
for w in ws: q.eval_window(w, q.parse_time(sys.argv[3]))
assert not any(k.startswith("_") for w in ws for k in w), ws
print(json.dumps({w["kind"]: [w["usedPercent"], w["pace"]] for w in ws}))
`
	read := func(path string, at time.Time) map[string][]any {
		t.Helper()
		raw, err := exec.Command(python, "-B", "-c", script, filepath.Join(root, path), s.cache, at.Format(time.RFC3339)).CombinedOutput()
		if err != nil {
			t.Fatalf("%v: %s", err, raw)
		}
		out := map[string][]any{}
		if err := json.Unmarshal(raw, &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	paths := []string{"skills/model-plan/scripts/quota.py", "claude-code/skills/model-plan/scripts/quota.py", "codex/skills/model-plan/scripts/quota.py"}
	for _, path := range paths {
		if got := read(path, conflict)["weekly"]; got[0] != 40.0 || got[1] == "surplus" {
			t.Fatalf("%s: %v", path, got)
		}
	}
	s.render("a", 41, 31)
	for _, path := range paths {
		if got := read(path, s.at)["weekly"]; got[0] != 41.0 || got[1] == "surplus" {
			t.Fatalf("%s with the other session still open: %v", path, got)
		}
	}
	s.surplusOnlyOnceOthersClose("a", 41, 31)
	for _, path := range paths {
		if got := read(path, s.at)["weekly"]; got[0] != 41.0 || got[1] != "surplus" {
			t.Fatalf("%s after a response: %v", path, got)
		}
	}
}

// A snapshot over the readers' 64 KB bound would read as no quota at all.
func TestManySessionsAndAFullDayFitTheSnapshotBudget(t *testing.T) {
	s := newSharedReading(t)
	s.weekly, s.five = now.Add(4*24*time.Hour), now.Add(30*time.Hour)
	for i := 0; i < 25*60; i += 2 {
		s.at = s.at.Add(time.Minute)
		used := 20 + 40*float64(i)/(25*60)
		s.render(fmt.Sprint("session", i%(2*ccReadingsKept)), used, used)
	}
	b, err := os.ReadFile(snapshotPath(s.cache))
	var snap ccSnapshot
	if err != nil || json.Unmarshal(b, &snap) != nil || len(snap.Readings) != ccReadingsKept || len(snap.Recent["weekly"]) < 150 {
		t.Fatal("fixture must fill the readings and the day", err, len(snap.Readings), len(snap.Recent["weekly"]))
	}
	t.Logf("%d bytes", len(b))
	// The two full days here stand for the weekly and spend windows; the five-hour one adds 8 KB.
	if len(b) > 56<<10 {
		t.Fatalf("%d bytes leave no room under 64 KB", len(b))
	}
}

// Claude's shared windows stay in the snapshot while a session on another vendor's endpoint renders
// without limits; neither reader may present them as that session's quota.
func TestSkillReadersKeepClaudeWindowsFromAnotherVendorsSession(t *testing.T) {
	python, err := exec.LookPath("python3")
	if err != nil {
		t.Skip("Python reader parity requires python3")
	}
	s := newSharedReading(t)
	s.render("claude", 92, 75)
	s.endpoint = "https://api.z.ai/api/anthropic"
	s.render("vendor", -1, -1)
	root, _ := filepath.Abs("../../..")
	script := `import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("quota", sys.argv[1])
q = importlib.util.module_from_spec(spec)
spec.loader.exec_module(q)
accounts, status = q.read_claude_code(sys.argv[2], sys.argv[3], q.parse_time(sys.argv[4]))
print(len(accounts[0]["windows"]))
`
	check := func(step string, want map[string]int) {
		t.Helper()
		for session, n := range want {
			as, _ := readClaudeCode(s.cache, session, s.at)
			if len(as) != 1 || len(as[0].Windows) != n {
				t.Fatalf("%s: Go gives session %q %+v, want %d windows", step, session, as, n)
			}
			for _, path := range []string{"skills/model-plan/scripts/quota.py", "claude-code/skills/model-plan/scripts/quota.py", "codex/skills/model-plan/scripts/quota.py"} {
				raw, err := exec.Command(python, "-B", "-c", script, filepath.Join(root, path), s.cache, session, s.at.Format(time.RFC3339)).CombinedOutput()
				if err != nil || strings.TrimSpace(string(raw)) != fmt.Sprint(n) {
					t.Fatalf("%s: %s gives session %q %s windows, want %d (%v)", step, path, session, raw, n, err)
				}
			}
		}
	}
	// "" and an unknown session read the latest writer.
	check("vendor rendered last", map[string]int{"claude": 2, "vendor": 0, "": 0, "unknown": 0})
	s.endpoint = ""
	s.render("claude", 92, 75)
	check("Claude rendered last", map[string]int{"claude": 2, "vendor": 0, "": 2, "unknown": 2})
	s.endpoint = "https://gateway.example/anthropic" // a gateway that passes Claude's limits on
	s.render("gateway", 92, 75)
	check("gateway with limits", map[string]int{"gateway": 2, "claude": 2, "vendor": 0})
	s.endpoint = "https://api.z.ai/api/anthropic" // the Claude session resumed under its own id
	s.render("claude", -1, -1)
	check("same id, another vendor", map[string]int{"claude": 0, "gateway": 2, "": 0})
	s.render("claude", -1, -1)
	check("and again", map[string]int{"claude": 0})
	s.endpoint = ""
	s.render("claude", -1, -1)
	check("resumed on Claude", map[string]int{"claude": 2, "": 2})
}

// Claude Code reports each window apart. A response that omits one says it is not running.
func TestOmittedWindowIsRemovedWithoutTrustingAnIdleSession(t *testing.T) {
	t.Run("only the omission changed", func(t *testing.T) {
		s := newSharedReading(t)
		s.render("a", 92, 100)
		s.render("b", 92, 100)
		s.render("a", 92, -1)
		s.want("omitted", 92, -1)
		s.render("b", 92, 100)
		s.want("another session repeats the removed window", 92, -1)
		s.render("unseen", 92, 100)
		s.want("an unseen session repeats it", 92, -1)
		s.render("a", 92, -1)
		s.want("still omitted", 92, -1)
		s.five = s.five.Add(5 * time.Hour)
		s.render("a", 93, 1)
		s.want("the next window", 93, 1)
	})
	t.Run("a new window from an unseen session", func(t *testing.T) {
		s := newSharedReading(t)
		s.render("a", 92, 100)
		s.render("a", 92, -1)
		s.five = s.five.Add(5 * time.Hour)
		s.render("unseen", 92, 2)
		s.want("later reset", 92, 2)
	})
	t.Run("an idle session loses its expired window", func(t *testing.T) {
		s := newSharedReading(t)
		s.render("idle", 55, 20)
		s.render("current", 92, 75)
		s.at = s.five
		s.five = s.five.Add(5 * time.Hour)
		s.render("current", 93, 4)
		s.render("idle", 55, -1)
		s.want("expired", 93, 4)
	})
	t.Run("an idle session loses a running window", func(t *testing.T) {
		s := newSharedReading(t)
		s.render("idle", 55, 20)
		s.render("current", 92, 75)
		s.render("idle", 55, -1)
		s.want("its other numbers are old", 92, 75)
	})
	t.Run("an idle session omits a newer shared window with the same weekly usage", func(t *testing.T) {
		s := newSharedReading(t)
		s.render("idle", 55, 20)
		s.render("current", 55, 75)
		s.render("idle", 55, -1)
		s.want("the newer five-hour reading survives", 55, 75)
	})
	t.Run("no windows at all", func(t *testing.T) {
		s := newSharedReading(t)
		s.render("a", 92, 75)
		s.render("a", -1, -1)
		s.want("restarted", 92, 75)
	})
}

func TestNewcomerAmongMoreOpenSessionsThanKeptIsTrustedAtItsNextResponse(t *testing.T) {
	for _, distinct := range []bool{false, true} {
		t.Run(fmt.Sprint("distinct ", distinct), func(t *testing.T) {
			s := newSharedReading(t)
			idle := func() {
				open := ccReadingsKept + 2
				if distinct {
					open = 40
				}
				for i := 0; i < open; i++ {
					used := 92.0
					if distinct {
						used -= float64(i)
					}
					s.at = s.at.Add(-50 * time.Second)
					s.render(fmt.Sprint("idle", i), used, used-20)
				}
			}
			idle()
			idle()
			s.render("newcomer", 3, 2)
			s.want("first seen", 92, 72)
			idle()
			s.want("idle sessions", 92, 72)
			s.render("newcomer", 4, 3)
			s.want("next response", 4, 3)
			idle()
			idle()
			s.want("idle sessions repeat", 4, 3)
		})
	}
}

// The meter moves, resets early, starts new windows; sessions respond, idle, restart and change
// id in random order. After every render the shared reading is the last response's.
func TestSharedReadingFollowsTheLastResponseInRandomOrder(t *testing.T) {
	t.Setenv("MODELPLAN_HISTORY", "")
	for seed := int64(1); seed <= 15; seed++ {
		s := newSharedReading(t)
		r := rand.New(rand.NewSource(seed))
		type numbers struct {
			week, five           float64
			weekReset, fiveReset time.Time
		}
		meter := numbers{40, 30, s.weekly, s.five}
		held := map[int]*numbers{} // what each open session last received
		ids := map[int]string{}
		var last *numbers
		names := 0
		for step := 0; step < 250; step++ {
			if other := r.Intn(12); other < 2 {
				// A gateway with its own numbers, or a vendor without any, renders in between; it may
				// reuse a Claude session's id. It sees its own windows and leaves Claude's alone.
				id := []string{"gateway", "vendor"}[other]
				if ids[0] != "" && r.Intn(3) == 0 {
					id = ids[0]
				}
				s.endpoint = "https://" + []string{"gateway", "vendor"}[other] + ".example/v1"
				week := -1.0
				if other == 0 {
					week = 12.5
				}
				s.weekly = now.Add(60 * 24 * time.Hour)
				s.render(id, week, -1)
				s.want(fmt.Sprintf("seed %d step %d: other endpoint", seed, step), week, -1)
				s.endpoint = ""
				continue
			}
			i := r.Intn(10)
			if ids[i] == "" {
				names++
				ids[i] = fmt.Sprint("s", names)
			}
			what := "idle"
			switch k := r.Intn(20); {
			case k < 7 && held[i] != nil || held[i] == nil && k < 14:
				if held[i] == nil { // a new process renders before its first response
					s.render(ids[i], -1, -1)
				}
				what = "response"
				if !meter.fiveReset.After(s.at.Add(2 * time.Minute)) {
					meter.five, meter.fiveReset = 0, s.at.Add(5*time.Hour).Truncate(time.Second)
				}
				if !meter.weekReset.After(s.at.Add(2 * time.Minute)) {
					meter.week, meter.weekReset = 0, meter.weekReset.Add(7*24*time.Hour)
				}
				if r.Intn(25) == 0 {
					what = "early reset"
					meter.week, meter.five = 0, 0
				}
				meter.week = min(99, meter.week+r.Float64()*3)
				meter.five = min(99, meter.five+r.Float64()*5)
				got := meter
				held[i], last = &got, &got
			case k == 18:
				what, held[i] = "restart", nil
			case k == 19 && held[i] != nil:
				what = "new id"
				names++
				ids[i] = fmt.Sprint("s", names)
			}
			s.at = s.at.Add(time.Duration(r.Intn(4)) * time.Minute)
			week, five := -1.0, -1.0
			if h := held[i]; h != nil {
				week, five = h.week, h.five
				s.weekly, s.five = h.weekReset, h.fiveReset
				if !h.fiveReset.After(s.at.Add(time.Minute)) && r.Intn(2) == 0 {
					five = -1 // Claude Code may leave out an expired window
				}
			}
			s.render(ids[i], week, five)
			if last == nil {
				continue
			}
			for kind, x := range map[string]struct {
				used  float64
				reset time.Time
			}{"weekly": {last.week, last.weekReset}, "five_hour": {last.five, last.fiveReset}} {
				w := s.window(kind)
				if !x.reset.After(s.at) {
					if w != nil && w.UsedPercent != nil {
						t.Fatalf("seed %d step %d (%s): %s shows %v after its reset", seed, step, what, kind, *w.UsedPercent)
					}
				} else if w == nil || w.UsedPercent == nil || *w.UsedPercent != x.used {
					t.Fatalf("seed %d step %d (%s by %s): %s = %+v, want %v", seed, step, what, ids[i], kind, w, x.used)
				}
			}
		}
	}
}

// Sessions on different endpoints draw on different allowances: neither sees the other's windows.
func TestEachEndpointKeepsItsOwnSharedReading(t *testing.T) {
	python, _ := exec.LookPath("python3")
	root, _ := filepath.Abs("../../..")
	s := newSharedReading(t)
	for i, used := range []float64{70, 72, 75, 78, 80, 100} {
		s.at = now.Add(time.Duration(i*5) * time.Minute)
		s.render("claude", used, used-40)
	}
	before := *s.window("weekly")
	s.endpoint, s.spend = "https://gateway.example/v1", 5
	s.render("gateway", -1, -1)
	check := func(step string) {
		t.Helper()
		if w := s.windowFor("gateway", "spend"); w == nil || *w.UsedPercent != 5 {
			t.Fatalf("%s: gateway spend %+v", step, w)
		}
		for _, kind := range []string{"weekly", "five_hour"} {
			if w := s.windowFor("gateway", kind); w != nil {
				t.Fatalf("%s: the gateway got Claude's %s", step, kind)
			}
		}
		if w := s.windowFor("claude", "weekly"); w == nil || *w.UsedPercent != 100 || w.Pace != "exhausted" || len(w.recent) < len(before.recent) {
			t.Fatalf("%s: Claude weekly %+v, want 100 with at least %d samples", step, w, len(before.recent))
		}
		if w := s.windowFor("claude", "spend"); w != nil {
			t.Fatalf("%s: Claude got the gateway's spend", step)
		}
		if python == "" {
			return
		}
		script := `import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("quota", sys.argv[1])
q = importlib.util.module_from_spec(spec)
spec.loader.exec_module(q)
now = q.parse_time(sys.argv[4])
accounts, status = q.read_claude_code(sys.argv[2], sys.argv[3], now)
ws = accounts[0]["windows"]
for w in ws: q.eval_window(w, now)
print(json.dumps({w["kind"]: [w["usedPercent"], w["recentPercentPerHour"], w["pace"]] for w in ws}))
`
		for _, path := range []string{"skills/model-plan/scripts/quota.py", "claude-code/skills/model-plan/scripts/quota.py", "codex/skills/model-plan/scripts/quota.py"} {
			for _, session := range []string{"claude", "gateway"} {
				raw, err := exec.Command(python, "-B", "-c", script, filepath.Join(root, path), s.cache, session, s.at.Format(time.RFC3339)).CombinedOutput()
				if err != nil {
					t.Fatalf("%v: %s", err, raw)
				}
				want := map[string][]any{}
				for _, kind := range []string{"five_hour", "weekly", "spend"} {
					if w := s.windowFor(session, kind); w != nil {
						var rate any
						if w.RecentPercentPerHour != nil {
							rate = *w.RecentPercentPerHour
						}
						want[kind] = []any{*w.UsedPercent, rate, w.Pace}
					}
				}
				expected, _ := json.Marshal(want)
				var got map[string][]any
				if err := json.Unmarshal(raw, &got); err != nil {
					t.Fatal(err)
				}
				if actual, _ := json.Marshal(got); string(actual) != string(expected) {
					t.Fatalf("%s: %s, session %s: Python %s, Go %s", step, path, session, actual, expected)
				}
			}
		}
	}
	check("gateway rendered last")
	s.endpoint, s.spend = "", 0
	s.render("claude", 100, 60)
	check("Claude rendered last")
}

// Histories of several endpoints must not push the snapshot over the readers' bound.
func TestOtherEndpointsNeverPushTheSnapshotOverItsBudget(t *testing.T) {
	s := newSharedReading(t)
	s.weekly, s.five = now.Add(4*24*time.Hour), now.Add(30*time.Hour)
	for i := 0; i < 24*60; i += 3 {
		s.at = now.Add(time.Duration(i) * time.Minute)
		used := 20 + 40*float64(i)/(25*60)
		s.spend = used
		s.endpoint = fmt.Sprintf("https://gateway%d.example/v1", i/3%5)
		if i/3%5 == 0 {
			s.endpoint = ""
		}
		s.render(fmt.Sprint("session", i%60), used, used)
		if fi, err := os.Stat(snapshotPath(s.cache)); err != nil || fi.Size() > 64<<10 {
			t.Fatalf("step %d: %v, %d bytes", i, err, fi.Size())
		}
	}
	s.want("the latest writer", 20+40*float64(24*60-3)/(25*60), 20+40*float64(24*60-3)/(25*60))
}

// All three windows with a full day each, 48 sessions, long fractions and subsecond times.
func TestThreeFullWindowsStayWithinTheSnapshotBudget(t *testing.T) {
	python, _ := exec.LookPath("python3")
	s := newSharedReading(t)
	s.weekly, s.five = now.Add(4*24*time.Hour), now.Add(30*time.Hour)
	largest := int64(0)
	for i := 0; i <= 25*60; i += 2 {
		s.at = now.Add(time.Duration(i)*time.Minute + 123456789*time.Nanosecond)
		used := 20 + 40*float64(i)/(25*60) + 1.0/3
		s.spend = used
		s.render(fmt.Sprint("session", i%(2*ccReadingsKept)), used, used)
		fi, err := os.Stat(snapshotPath(s.cache))
		if err != nil {
			t.Fatal(err)
		}
		largest = max(largest, fi.Size())
	}
	t.Logf("largest %d bytes", largest)
	if largest > snapshotBudget {
		t.Fatalf("%d bytes, over the budget of %d", largest, snapshotBudget)
	}
	for _, kind := range []string{"five_hour", "weekly", "spend"} {
		if w := s.window(kind); w == nil || w.UsedPercent == nil || w.LastDayRunout(s.at) == nil && kind == "weekly" {
			t.Fatalf("%s lost its reading or its day of history: %+v", kind, w)
		}
	}
	if python != "" {
		root, _ := filepath.Abs("../../../skills/model-plan/scripts/quota.py")
		raw, err := exec.Command(python, "-B", "-c", `import importlib.util, sys
spec = importlib.util.spec_from_file_location("quota", sys.argv[1])
q = importlib.util.module_from_spec(spec)
spec.loader.exec_module(q)
accounts, status = q.read_claude_code(sys.argv[2])
print(status["status"], len(accounts[0]["windows"]))`, root, s.cache).CombinedOutput()
		if err != nil || strings.TrimSpace(string(raw)) != "ok 3" {
			t.Fatalf("Python reader: %v %s", err, raw)
		}
	}
}

func TestSnapshotTrimsHistoryOnlyAsALastResort(t *testing.T) {
	reset := now.Add(24 * time.Hour)
	snap := ccSnapshot{SchemaVersion: 1, Recent: map[string][]Sample{}, Windows: []Window{{Kind: "weekly", UsedPercent: ptr(50.0), ResetsAt: &reset, ObservedAt: now}}}
	for i := 0; i < 5000; i++ {
		snap.Recent["weekly"] = append(snap.Recent["weekly"], Sample{At: now.Add(time.Duration(i-5000) * time.Second), Used: 40, ResetsAt: &reset})
	}
	snap.Pools = []ccPool{{Endpoint: "https://gateway.example", History: map[string]string{"weekly": strings.Repeat("1791971880=1,", 1000)}}}
	newest := snap.Recent["weekly"][4999]
	b := snap.bounded()
	var got ccSnapshot
	if err := json.Unmarshal(b, &got); err != nil || len(b) > snapshotBudget {
		t.Fatal(err, len(b))
	}
	if n := len(got.Recent["weekly"]); n < 100 || !got.Recent["weekly"][n-1].At.Equal(newest.At) || len(got.Windows) != 1 {
		t.Fatalf("kept %d samples, %d windows", n, len(got.Windows))
	}
}

// On every path that hands out Claude windows a session is given its endpoint's full shared set once
// it has reported any window there itself, and none before.
func TestEverySurfaceGivesASessionTheSameWindows(t *testing.T) {
	python, _ := exec.LookPath("python3")
	root, _ := filepath.Abs("../../..")
	script := `import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("quota", sys.argv[1])
q = importlib.util.module_from_spec(spec)
spec.loader.exec_module(q)
accounts, status = q.read_claude_code(sys.argv[2], sys.argv[3], q.parse_time(sys.argv[4]))
print(json.dumps({w["kind"]: w["usedPercent"] for w in accounts[0]["windows"]}))
`
	// surfaces: the reader of hooks, quota, advise and the app, and the three skill readers.
	surfaces := func(s *sharedReading, session string) map[string]string {
		t.Helper()
		as, _ := readClaudeCode(s.cache, session, s.at)
		used := map[string]float64{}
		for _, w := range as[0].Windows {
			used[w.Kind] = *w.UsedPercent
		}
		b, _ := json.Marshal(used)
		out := map[string]string{"Go reader": string(b)}
		for _, path := range []string{"skills/model-plan/scripts/quota.py", "claude-code/skills/model-plan/scripts/quota.py", "codex/skills/model-plan/scripts/quota.py"} {
			if python == "" {
				continue
			}
			raw, err := exec.Command(python, "-B", "-c", script, filepath.Join(root, path), s.cache, session, s.at.Format(time.RFC3339)).CombinedOutput()
			if err != nil {
				t.Fatalf("%s: %v %s", path, err, raw)
			}
			got := map[string]float64{}
			if err := json.Unmarshal(raw, &got); err != nil {
				t.Fatal(err)
			}
			b, _ := json.Marshal(got)
			out[path] = string(b)
		}
		return out
	}
	// line is what the status line of the session that rendered last is given.
	line := func(s *sharedReading, weekly, five float64) string {
		t.Helper()
		a := Account{Source: "claude-code", Harness: &Harness{Endpoint: s.endpoint}, Windows: []Window{}}
		for kind, used := range map[string]float64{"weekly": weekly, "five_hour": five} {
			if used >= 0 {
				a.Windows = append(a.Windows, Window{Kind: kind, UsedPercent: &used})
			}
		}
		AttachRecent(s.cache, &a)
		used := map[string]float64{}
		for _, w := range a.Windows {
			used[w.Kind] = *w.UsedPercent
		}
		b, _ := json.Marshal(used)
		return string(b)
	}
	s := newSharedReading(t)
	for _, step := range []struct {
		session, endpoint  string
		weekly, five       float64
		want, claude, name string
	}{
		{"claude", "", 40, 100, `{"five_hour":100,"weekly":40}`, `{"five_hour":100,"weekly":40}`, "reports both"},
		{"idle", "", 10, -1, `{"five_hour":100,"weekly":40}`, `{"five_hour":100,"weekly":40}`, "reports one, an old one"},
		{"api key or starting", "", -1, -1, `{}`, `{"five_hour":100,"weekly":40}`, "has reported none"},
		{"claude", "", -1, -1, `{"five_hour":100,"weekly":40}`, `{"five_hour":100,"weekly":40}`, "restarted"},
		{"claude", "https://vendor.example/v1", -1, -1, `{}`, `{}`, "same id, vendor without limits"},
		{"gateway", "https://gateway.example/v1", 7, -1, `{"weekly":7}`, `{}`, "gateway"},
		{"claude", "", 41, 100, `{"five_hour":100,"weekly":41}`, `{"five_hour":100,"weekly":41}`, "back on Claude"},
	} {
		s.endpoint = step.endpoint
		s.render(step.session, step.weekly, step.five)
		if got := line(s, step.weekly, step.five); got != step.want {
			t.Fatalf("%s: status line %s, want %s", step.name, got, step.want)
		}
		for surface, got := range surfaces(s, step.session) {
			if got != step.want {
				t.Fatalf("%s: %s gives %s, want %s", step.name, surface, got, step.want)
			}
		}
		for surface, got := range surfaces(s, "claude") {
			if got != step.claude {
				t.Fatalf("%s: %s gives the Claude session %s, want %s", step.name, surface, got, step.claude)
			}
		}
	}
}

// Formal review round 1, (1): the age of a reading is the age of the last response, not of a render.
func TestRepeatedReadingAgesAndLosesItsSurplus(t *testing.T) {
	python, _ := exec.LookPath("python3")
	root, _ := filepath.Abs("../../../skills/model-plan/scripts/quota.py")
	s := newSharedReading(t)
	s.weekly, s.five = now.Add(33*time.Hour), now.Add(40*time.Hour)
	s.render("only", 39, -1)
	s.render("only", 40, -1)
	answered := s.at
	if w := s.window("weekly"); w.Pace != "surplus" {
		t.Fatalf("fixture pace %s", w.Pace)
	}
	for i := 0; i < 70; i++ {
		s.render("only", 40, -1)
	}
	as, _ := readClaudeCode(s.cache, "only", s.at)
	Evaluate(&as[0], s.at)
	w := as[0].Windows[0]
	if !w.ObservedAt.Equal(answered) || !as[0].ObservedAt.Equal(answered) || !w.Stale || !as[0].Stale {
		t.Fatalf("70 repeats: window %s stale %v, account %s stale %v; the last response was at %s", w.ObservedAt, w.Stale, as[0].ObservedAt, as[0].Stale, answered)
	}
	if w.Pace == "surplus" || as[0].Headroom == "spend" {
		t.Fatalf("an old reading still gives surplus: %s, %s", w.Pace, as[0].Headroom)
	}
	line := Account{Source: "claude-code", Harness: &Harness{}, ObservedAt: s.at, Windows: []Window{{Kind: "weekly", UsedPercent: ptr(40.0)}}}
	AttachRecent(s.cache, &line)
	Evaluate(&line, s.at)
	if !line.Stale || line.Headroom == "spend" {
		t.Fatalf("status line: stale %v, headroom %s", line.Stale, line.Headroom)
	}
	if python != "" {
		raw, err := exec.Command(python, "-B", "-c", `import importlib.util, sys
spec = importlib.util.spec_from_file_location("quota", sys.argv[1])
q = importlib.util.module_from_spec(spec)
spec.loader.exec_module(q)
now = q.parse_time(sys.argv[3])
a = q.read_claude_code(sys.argv[2], "", now)[0][0]
q.eval_window(a["windows"][0], now)
print(a["observedAt"] == a["windows"][0]["observedAt"], a["windows"][0].get("stale"), a["windows"][0]["pace"])`, root, s.cache, s.at.Format(time.RFC3339)).CombinedOutput()
		if err != nil || strings.TrimSpace(string(raw)) != "True True on_track" {
			t.Fatalf("Python reader: %s %v", raw, err)
		}
	}
	// A response after hours of repeats: its step is not a rise since the last repeat.
	s.render("only", 60, -1)
	if w := s.window("weekly"); *w.UsedPercent != 60 || !w.ObservedAt.Equal(s.at) || w.RunsOutInMinutes != nil {
		t.Fatalf("after the response: %+v runs out %v", w, deref(w.RunsOutInMinutes))
	}
}

// Formal review round 1, (3): any unresolved disagreement withholds surplus, however small.
func TestSmallUnresolvedDisagreementWithholdsSurplus(t *testing.T) {
	s := newSharedReading(t)
	s.render("a", 40, 30)
	s.render("unseen", 39, 30)
	s.want("one point apart", 40, 30)
	if w := s.window("weekly"); w.Pace == "surplus" {
		t.Fatal("surplus while two sessions disagree by a point")
	}
	s.render("a", 41, 30)
	s.surplusOnlyOnceOthersClose("a", 41, 30)
}

// One rule for every surface: a stale, disputed or other account's reading gives no surplus.
func TestAnUnsureReadingNeverGivesSurplus(t *testing.T) {
	python, _ := exec.LookPath("python3")
	root, _ := filepath.Abs("../../../skills/model-plan/scripts/quota.py")
	for _, tc := range []struct {
		name    string
		change  func(*ccSnapshot)
		age     time.Duration
		surplus bool
	}{
		{"sure", func(*ccSnapshot) {}, 0, true},
		{"stale", func(*ccSnapshot) {}, 61 * time.Minute, false},
		{"disputed", func(s *ccSnapshot) { s.Conflict = true }, 0, false},
		{"another account", func(s *ccSnapshot) {
			s.WindowsRef, s.Identity = "0123456789abcdef", &ccIdentity{Ref: "fedcba9876543210", ObservedAt: now}
		}, 0, false},
		{"same account", func(s *ccSnapshot) {
			s.WindowsRef, s.Identity = "0123456789abcdef", &ccIdentity{Ref: "0123456789abcdef", ObservedAt: now}
		}, 0, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := newSharedReading(t)
			s.render("a", 40, -1)
			raw, _ := os.ReadFile(snapshotPath(s.cache))
			var snap ccSnapshot
			if err := json.Unmarshal(raw, &snap); err != nil {
				t.Fatal(err)
			}
			tc.change(&snap)
			if err := os.WriteFile(snapshotPath(s.cache), marshal(snap), 0o600); err != nil {
				t.Fatal(err)
			}
			at := s.at.Add(tc.age)
			reader, _ := readClaudeCode(s.cache, "a", at)
			line := Account{Source: "claude-code", Harness: &Harness{}, Windows: []Window{{Kind: "weekly", UsedPercent: ptr(40.0)}}}
			AttachRecent(s.cache, &line)
			for surface, a := range map[string]*Account{"reader": &reader[0], "status line": &line} {
				Evaluate(a, at)
				if len(a.Windows) != 1 || (a.Windows[0].Pace == "surplus") != tc.surplus || (a.Headroom == "spend") != tc.surplus {
					t.Fatalf("%s: %+v, headroom %s, want surplus %v", surface, a.Windows, a.Headroom, tc.surplus)
				}
			}
			if python == "" {
				return
			}
			out, err := exec.Command(python, "-B", "-c", `import importlib.util, sys
spec = importlib.util.spec_from_file_location("quota", sys.argv[1])
q = importlib.util.module_from_spec(spec)
spec.loader.exec_module(q)
now = q.parse_time(sys.argv[3])
w = q.read_claude_code(sys.argv[2], "a", now)[0][0]["windows"][0]
q.eval_window(w, now)
print(w["pace"] == "surplus")`, root, s.cache, at.Format(time.RFC3339)).CombinedOutput()
			if err != nil || strings.TrimSpace(string(out)) != map[bool]string{true: "True", false: "False"}[tc.surplus] {
				t.Fatalf("Python: %s %v, want surplus %v", out, err, tc.surplus)
			}
		})
	}
}

// A known session's early reset may land on the number another session showed long ago.
func TestEarlyResetToAnotherSessionsOldNumberIsAdopted(t *testing.T) {
	s := newSharedReading(t)
	s.render("idle", 3, 3)
	s.render("current", 100, 100)
	s.render("current", 3, 3)
	s.want("reset", 3, 3)
	s.render("idle", 3, 3)
	s.render("current", 3, 3)
	s.want("repeats", 3, 3)
}

// skillWindows is the used share per window that each skill reader gives a session.
func (s *sharedReading) skillWindows(session string) map[string]string {
	s.t.Helper()
	python, err := exec.LookPath("python3")
	if err != nil {
		return nil
	}
	root, _ := filepath.Abs("../../..")
	out := map[string]string{}
	for _, path := range []string{"skills/model-plan/scripts/quota.py", "claude-code/skills/model-plan/scripts/quota.py", "codex/skills/model-plan/scripts/quota.py"} {
		raw, err := exec.Command(python, "-B", "-c", `import importlib.util, sys
spec = importlib.util.spec_from_file_location("quota", sys.argv[1])
q = importlib.util.module_from_spec(spec)
spec.loader.exec_module(q)
ws = q.read_claude_code(sys.argv[2], sys.argv[3], q.parse_time(sys.argv[4]))[0][0]["windows"]
print(" ".join("%s=%g/%g" % (w["kind"], w["usedPercent"] or 0, w.get("limitUsd") or 0) for w in ws))`, filepath.Join(root, path), s.cache, session, s.at.Format(time.RFC3339)).CombinedOutput()
		if err != nil {
			s.t.Fatalf("%s: %v %s", path, err, raw)
		}
		out[path] = strings.TrimSpace(string(raw))
	}
	return out
}

// goWindows is the same for the Go reader.
func (s *sharedReading) goWindows(session string) string {
	s.t.Helper()
	as, _ := readClaudeCode(s.cache, session, s.at)
	var out []string
	for _, w := range as[0].Windows {
		used, limit := 0.0, 0.0
		if w.UsedPercent != nil {
			used = *w.UsedPercent
		}
		if w.LimitUSD != nil {
			limit = *w.LimitUSD
		}
		out = append(out, fmt.Sprintf("%s=%g/%g", w.Kind, used, limit))
	}
	return strings.Join(out, " ")
}

func (s *sharedReading) wantEverywhere(step, session, want string) {
	s.t.Helper()
	if got := s.goWindows(session); got != want {
		s.t.Fatalf("%s: Go gives %q %q, want %q", step, session, got, want)
	}
	for path, got := range s.skillWindows(session) {
		if got != want {
			s.t.Fatalf("%s: %s gives %q %q, want %q", step, path, session, got, want)
		}
	}
}

// The harness entry of a session goes after eight others; its reading, which names the endpoint, stays.
// The session keeps its own endpoint's windows, and none when that endpoint has none.
func TestSessionKeepsItsEndpointAfterItsHarnessEntryIsGone(t *testing.T) {
	claude := "five_hour=75/0 weekly=92/0"
	for _, tc := range []struct {
		claudes     int
		lastWithout bool
	}{{ccSessionsKept + 1, false}, {1, false}, {ccSessionsKept + 1, true}} {
		s := newSharedReading(t)
		s.render("claude first", 92, 75)
		s.endpoint = "https://gateway.example/v1"
		s.render("gateway", 7, -1)
		s.endpoint = "https://vendor.example/v1"
		s.render("vendor", -1, -1)
		s.endpoint = ""
		for i := 0; i < tc.claudes; i++ {
			s.render(fmt.Sprint("claude", i), 92, 75)
		}
		if tc.lastWithout {
			s.render("starting", -1, -1)
		}
		step := fmt.Sprintf("%d Claude sessions, then one without limits: %v", tc.claudes, tc.lastWithout)
		s.wantEverywhere(step, "vendor", "")
		s.wantEverywhere(step, "gateway", "weekly=7/0")
		s.wantEverywhere(step, "claude first", claude)
		s.wantEverywhere(step, "never seen", claude)
	}
	// The other way round: a Claude session read after many on a vendor's endpoint.
	s := newSharedReading(t)
	s.render("claude", 92, 75)
	s.endpoint = "https://vendor.example/v1"
	for i := 0; i <= ccSessionsKept; i++ {
		s.render(fmt.Sprint("vendor", i), -1, -1)
	}
	s.wantEverywhere("many vendor sessions", "claude", claude)
}

// Issue 2567: a response can change the limit, or the amount below a rounded share, and nothing else.
func TestChangedSpendLimitIsANewResponse(t *testing.T) {
	s := newSharedReading(t)
	s.endpoint = "https://gateway.example/v1"
	reset := s.weekly.Unix()
	render := func(session string, percent any, used, limit float64) {
		t.Helper()
		s.at = s.at.Add(time.Minute)
		raw, _ := json.Marshal(map[string]any{"session_id": session, "model": map[string]string{"id": "synthetic"}, "rate_limits": map[string]any{
			"spend_limit": map[string]any{"used_percentage": percent, "used_usd": used, "limit_usd": limit, "resets_at": reset, "period": "monthly"}}})
		var in StatuslineInput
		if err := json.Unmarshal(raw, &in); err != nil {
			t.Fatal(err)
		}
		in.Endpoint = s.endpoint
		if err := RecordClaudeCode(s.cache, in, s.at); err != nil {
			t.Fatal(err)
		}
	}
	want := func(step string, used, limit float64) {
		t.Helper()
		if w := s.window("spend"); w == nil || *w.UsedUSD != used || *w.LimitUSD != limit {
			t.Fatalf("%s: %+v, want %v of %v", step, w, used, limit)
		}
	}
	render("a", nil, 90, 100)
	render("idle", nil, 90, 100)
	render("a", nil, 90, 200)
	want("raised", 90, 200)
	s.wantEverywhere("raised", "a", "spend=0/200")
	render("idle", nil, 90, 100)
	want("an idle session repeats the old limit", 90, 200)
	render("a", nil, 90, 50)
	want("lowered", 90, 50)
	render("b", 45, 90, 200)
	render("b", 45, 90.4, 200)
	want("the amount moved within one percent", 90.4, 200)
}

// Issue 2649: the limit moves the used share too, so a higher share alone does not make the numbers of
// a session never seen before newer than the shared ones.
func TestUnseenSessionNeverRestoresAnEarlierSpendLimit(t *testing.T) {
	type report struct {
		session     string
		used, limit float64
		cycle       int // months after the first reset
	}
	for _, c := range []struct {
		name       string
		reports    []report
		used, of   float64
		noPercents bool
	}{
		{"small raise", []report{{"a", 90, 100, 0}, {"a", 90, 101, 0}, {"unseen", 90, 100, 0}}, 90, 101, false},
		{"small raise, unseen session repeats", []report{{"a", 90, 100, 0}, {"a", 90, 101, 0}, {"unseen", 90, 100, 0}, {"unseen", 90, 100, 0}}, 90, 101, false},
		{"small raise, less used under the old limit", []report{{"a", 90, 100, 0}, {"a", 90, 101, 0}, {"unseen", 89.5, 100, 0}}, 90, 101, false},
		{"small raise, dollars only", []report{{"a", 90, 100, 0}, {"a", 90, 101, 0}, {"unseen", 90, 100, 0}}, 90, 101, true},
		{"large raise", []report{{"a", 90, 100, 0}, {"a", 90, 200, 0}, {"unseen", 90, 100, 0}}, 90, 200, false},
		{"small lowering", []report{{"a", 90, 100, 0}, {"a", 90, 99, 0}, {"unseen", 90, 100, 0}}, 90, 99, false},
		{"large lowering", []report{{"a", 45, 100, 0}, {"a", 45, 50, 0}, {"unseen", 45, 100, 0}}, 45, 50, false},
		{"known session repeats the old limit", []report{{"idle", 90, 100, 0}, {"a", 90, 100, 0}, {"a", 90, 101, 0}, {"idle", 90, 100, 0}}, 90, 101, false},
		{"known session's next response", []report{{"a", 90, 100, 0}, {"a", 90, 101, 0}, {"unseen", 90, 100, 0}, {"unseen", 90, 102, 0}}, 90, 102, false},
		{"unseen session, more used under another limit", []report{{"a", 90, 100, 0}, {"unseen", 95, 101, 0}}, 95, 101, false},
		{"unseen session, more used under the same limit", []report{{"a", 90, 100, 0}, {"unseen", 90.5, 100, 0}}, 90.5, 100, false},
		{"unseen session after the reset", []report{{"a", 90, 100, 0}, {"unseen", 1, 101, 1}}, 1, 101, false},
		{"old limit from before the reset", []report{{"a", 90, 100, 0}, {"a", 1, 101, 1}, {"unseen", 90, 100, 0}}, 1, 101, false},
	} {
		t.Run(c.name, func(t *testing.T) {
			s := newSharedReading(t)
			s.endpoint = "https://gateway.example/v1"
			for _, r := range c.reports {
				s.at = s.at.Add(time.Minute)
				limit := map[string]any{"used_usd": r.used, "limit_usd": r.limit, "resets_at": s.weekly.AddDate(0, r.cycle, 0).Unix(), "period": "monthly"}
				if !c.noPercents {
					limit["used_percentage"] = r.used / r.limit * 100
				}
				raw, _ := json.Marshal(map[string]any{"session_id": r.session, "model": map[string]string{"id": "synthetic"}, "rate_limits": map[string]any{"spend_limit": limit}})
				var in StatuslineInput
				if err := json.Unmarshal(raw, &in); err != nil {
					t.Fatal(err)
				}
				in.Endpoint = s.endpoint
				if err := RecordClaudeCode(s.cache, in, s.at); err != nil {
					t.Fatal(err)
				}
			}
			if w := s.window("spend"); w == nil || w.UsedUSD == nil || w.LimitUSD == nil || *w.UsedUSD != c.used || *w.LimitUSD != c.of {
				t.Fatalf("shared spend window = %+v, want %v of %v", w, c.used, c.of)
			}
		})
	}
}

// Issue 2560, first item: the account changes while only another endpoint renders. On main the old
// account's windows were overwritten then, so they must not survive here.
func TestAccountSwitchSeenFromAnotherEndpointVoidsTheOldWindows(t *testing.T) {
	s := newSharedReading(t)
	home, _ := os.UserHomeDir()
	login := func(id string) {
		t.Helper()
		if err := os.WriteFile(ClaudeConfigFile(home), []byte(`{"oauthAccount":{"accountUuid":"`+id+`"}}`), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	login("synthetic-one")
	s.render("claude", 92, 75)
	s.endpoint = "https://gateway.example/v1"
	s.render("gateway", 7, -1)
	s.wantEverywhere("same account", "claude", "five_hour=75/0 weekly=92/0")
	login("synthetic-number-two")
	s.render("gateway", 7, -1)
	s.wantEverywhere("after the switch", "claude", "")
	s.wantEverywhere("after the switch", "gateway", "weekly=7/0")
	s.endpoint = ""
	s.render("claude", 92, 75)
	s.want("the first account's numbers repeated", -1, -1)
	s.render("claude", 4, 2)
	s.want("the second account", 4, 2)
}

// Issue 2825: a session on another vendor's endpoint is not given Claude's windows after its own
// reading was dropped, by newer sessions or by age; a session never seen still gets the shared ones.
func TestVendorSessionIsNotGivenClaudeWindowsAfterItsReadingIsDropped(t *testing.T) {
	claude := "five_hour=75/0 weekly=92/0"
	// A day later the old windows are withdrawn; Claude's endpoint reports the next cycle's.
	dayLater := func(s *sharedReading) {
		s.at = s.at.Add(ccSessionAge)
		s.weekly, s.five = s.at.Add(33*time.Hour), s.at.Add(2*time.Hour)
		s.render("claude", 92, 75)
	}
	for _, tc := range []struct {
		name string
		drop func(s *sharedReading)
	}{
		{"48 other sessions", func(s *sharedReading) {
			for i := 0; i < ccReadingsKept; i++ {
				s.render(fmt.Sprint("claude", i), 92, 75)
			}
		}},
		{"idle for more than a day", dayLater},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := newSharedReading(t)
			s.render("moved to Claude", 92, 75)
			s.endpoint = "https://gateway.example/v1"
			s.render("gateway", 7, -1)
			s.endpoint = "https://vendor.example/v1"
			s.render("vendor", -1, -1)
			s.render("moved to Claude", -1, -1)
			s.endpoint = ""
			s.render("moved to Claude", 92, 75)
			s.at = s.at.Add(ccSessionLive)
			tc.drop(s)
			snap := s.snapshot()
			for _, session := range []string{"vendor", "gateway"} {
				for _, r := range snap.Readings {
					if r.Key == SessionKey(session) {
						t.Fatalf("fixture must drop the reading of %q", session)
					}
				}
				s.wantEverywhere("dropped", session, "")
			}
			for _, session := range []string{"", "never seen", "moved to Claude"} {
				s.wantEverywhere("dropped", session, claude)
			}
			dayLater(s)
			s.wantEverywhere("a day later", "vendor", "")
			s.wantEverywhere("a day later", "never seen", claude)

			// The next render says where the session is now.
			s.render("vendor", 92, 75)
			s.wantEverywhere("back on Claude's endpoint", "vendor", claude)
		})
	}
}

func (s *sharedReading) snapshot() ccSnapshot {
	s.t.Helper()
	var snap ccSnapshot
	b, err := os.ReadFile(snapshotPath(s.cache))
	if err != nil || json.Unmarshal(b, &snap) != nil {
		s.t.Fatal("no snapshot", err)
	}
	return snap
}

// Issue 2560: a reading is bound to its endpoint and to the account it was recorded under.

// bindings is the subscription reference each reader returns a session's windows with, "" for none.
func (s *sharedReading) bindings(session string) map[string]string {
	s.t.Helper()
	as, _ := readClaudeCode(s.cache, session, s.at)
	out := map[string]string{"Go": ""}
	if b := as[0].Subscription; b != nil {
		out["Go"] = b.Ref
	}
	python, err := exec.LookPath("python3")
	if err != nil {
		return out
	}
	root, _ := filepath.Abs("../../..")
	for _, path := range []string{"skills/model-plan/scripts/quota.py", "claude-code/skills/model-plan/scripts/quota.py", "codex/skills/model-plan/scripts/quota.py"} {
		raw, err := exec.Command(python, "-B", "-c", `import importlib.util, sys
spec = importlib.util.spec_from_file_location("quota", sys.argv[1])
q = importlib.util.module_from_spec(spec)
spec.loader.exec_module(q)
a = q.read_claude_code(sys.argv[2], sys.argv[3], q.parse_time(sys.argv[4]))[0][0]
print((a.get("subscription") or {}).get("subscriptionRef", ""))`, filepath.Join(root, path), s.cache, session, s.at.Format(time.RFC3339)).CombinedOutput()
		if err != nil {
			s.t.Fatalf("%s: %v %s", path, err, raw)
		}
		out[path] = strings.TrimSpace(string(raw))
	}
	return out
}

func (s *sharedReading) wantBinding(step, session, want string) {
	s.t.Helper()
	for reader, got := range s.bindings(session) {
		if got != want {
			s.t.Fatalf("%s: %s binds %q to %q, want %q", step, reader, session, got, want)
		}
	}
}

// login signs Claude Code in to a synthetic account; "" leaves a file that names none. Each id needs
// its own length, since the file is read again only when its size or time changes.
func (s *sharedReading) login(id string) {
	s.t.Helper()
	home, _ := os.UserHomeDir()
	body := `{}`
	if id != "" {
		body = `{"oauthAccount":{"accountUuid":"` + id + `"}}`
	}
	if err := os.WriteFile(ClaudeConfigFile(home), []byte(body), 0o600); err != nil {
		s.t.Fatal(err)
	}
}

// signedIn is the reference of the account the snapshot saw last.
func (s *sharedReading) signedIn() string {
	s.t.Helper()
	ref := ClaudeSubscription(s.cache)
	if ref == "" {
		s.t.Fatal("fixture has no signed-in account")
	}
	return ref
}

func TestGatewayWindowsNeverInheritTheSignedInAccount(t *testing.T) {
	const gateway = "https://gateway.example/v1"
	s := newSharedReading(t)
	s.login("synthetic-one")
	s.render("claude", 92, 75)
	one := s.signedIn()
	s.endpoint, s.spend = gateway, 5
	s.render("gateway", -1, -1)
	s.wantEverywhere("gateway last", "gateway", "spend=5/0")
	s.wantBinding("gateway last", "gateway", "")
	s.wantBinding("gateway last, no session named", "", "")
	s.wantBinding("gateway last", "claude", one)

	// The account changes while the gateway is the active endpoint.
	s.login("synthetic-number-two")
	s.render("gateway", -1, -1)
	two := s.signedIn()
	if two == one {
		t.Fatal("fixture did not switch accounts")
	}
	s.wantEverywhere("switched on the gateway", "claude", "")
	s.wantEverywhere("switched on the gateway", "gateway", "spend=5/0")
	s.wantBinding("switched on the gateway", "gateway", "")

	// Claude's own endpoint renders again: its windows are the new account's, the gateway's still nobody's.
	s.endpoint, s.spend = "", 0
	s.render("claude", 4, 2)
	s.wantEverywhere("Claude last", "claude", "five_hour=2/0 weekly=4/0")
	s.wantBinding("Claude last", "claude", two)
	s.wantEverywhere("Claude last", "gateway", "spend=5/0")
	s.wantBinding("Claude last", "gateway", "")
}

// The sign-in file can be unreadable for a moment. What a session reports then is not the next
// account's after a switch that a gateway session is the first to see.
func TestNumbersReportedWhileTheAccountIsUnreadableStayWithIt(t *testing.T) {
	s := newSharedReading(t)
	s.login("synthetic-one")
	s.render("claude", 90, 70)
	s.login("")
	s.render("claude", 92, 75)
	s.wantEverywhere("unreadable", "claude", "five_hour=75/0 weekly=92/0")
	s.wantBinding("unreadable", "claude", "")
	s.login("synthetic-number-two")
	s.endpoint = "https://gateway.example/v1"
	s.render("gateway", 7, -1)
	s.endpoint = ""
	s.render("claude", 92, 75)
	s.wantEverywhere("the first account's numbers repeated", "claude", "")
	s.render("claude", 4, 2)
	s.wantEverywhere("the second account", "claude", "five_hour=2/0 weekly=4/0")
	s.wantBinding("the second account", "claude", s.signedIn())
}

// Windows recorded before any account was known are bound by a response, not by the sign-in alone.
func TestWindowsWithoutAnAccountAreBoundOnlyByAResponse(t *testing.T) {
	s := newSharedReading(t)
	s.render("claude", 40, 20)
	s.login("synthetic-one")
	s.endpoint = "https://gateway.example/v1"
	s.render("gateway", 7, -1)
	s.signedIn()
	s.wantBinding("seen from the gateway", "claude", "")
	s.endpoint = ""
	s.render("claude", 40, 20)
	s.wantEverywhere("repeated", "claude", "five_hour=20/0 weekly=40/0")
	s.wantBinding("repeated", "claude", "")
	s.render("claude", 41, 21)
	s.wantBinding("a response", "claude", s.signedIn())
}

// A snapshot saved before windows named their account holds Claude's windows under the identity beside them.
func TestSnapshotWithoutAWindowsReferenceKeepsItsBinding(t *testing.T) {
	older := []string{"windowsRef", "evidence", "readings", "pools"}
	for _, tc := range []struct {
		endpoint string
		without  []string
		bound    bool
	}{{"", older, true}, {"", older[:1], true}, {"https://gateway.example/v1", older, false}} {
		s := newSharedReading(t)
		s.login("synthetic-one")
		s.endpoint = tc.endpoint
		s.render("a", 40, 20)
		raw, _ := os.ReadFile(snapshotPath(s.cache))
		var old map[string]any
		if err := json.Unmarshal(raw, &old); err != nil {
			t.Fatal(err)
		}
		for _, k := range tc.without {
			delete(old, k)
		}
		if err := os.WriteFile(snapshotPath(s.cache), marshal(old), 0o600); err != nil {
			t.Fatal(err)
		}
		want := ""
		if tc.bound {
			want = s.signedIn()
		}
		s.wantBinding("saved by an older version on "+tc.endpoint, "a", want)
	}
}

// Claude's own address set explicitly is still Claude's: the same shared reading and the same account.
func TestExplicitClaudeAddressIsNoCustomEndpoint(t *testing.T) {
	s := newSharedReading(t)
	s.login("synthetic-one")
	s.render("default", 92, 75)
	s.endpoint = "https://api.anthropic.com"
	s.render("explicit", 93, 76)
	for _, session := range []string{"default", "explicit"} {
		s.wantEverywhere("explicit last", session, "five_hour=76/0 weekly=93/0")
		s.wantBinding("explicit last", session, s.signedIn())
	}
}
