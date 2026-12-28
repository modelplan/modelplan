package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/advise"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/publication"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/render"
	"github.com/modelplan/modelplan/cli/internal/store"
)

type quotaHookTest struct {
	t       *testing.T
	st      *store.Store
	harness string
	style   render.Style
}

func newQuotaHookTest(t *testing.T, harness, lang string) quotaHookTest {
	t.Helper()
	isolateHome(t) // t.TempDir homes, with the shared Go caches from internal/testenv
	t.Setenv("MODELPLAN_TASK_BRIEF", "")
	t.Setenv("MODELPLAN_HISTORY", "off")
	t.Setenv("MODELPLAN_CODEX_ACCOUNT", "off")
	t.Setenv("MODELPLAN_CODEXBAR", "off")
	t.Setenv("ANTHROPIC_BASE_URL", "")
	t.Setenv("CODEX_THREAD_ID", "")
	t.Setenv("CLAUDE_CODE_SESSION_ID", "")
	original := startDetached
	startDetached = func(...string) error { t.Error("unexpected background refresh"); return nil }
	t.Cleanup(func() { startDetached = original })
	style := render.Style{T: render.ZH}
	if lang == "en" {
		style.T = render.EN
	}
	return quotaHookTest{t, &store.Store{Dir: t.TempDir()}, harness, style}
}

func (h quotaHookTest) reading(source string, observed time.Time, windows ...quota.Window) {
	h.t.Helper()
	for i := range windows {
		if windows[i].ObservedAt.IsZero() {
			windows[i].ObservedAt = observed
		}
	}
	var name string
	var data any
	if source == "claude-code" {
		name = "claude-code.json"
		data = map[string]any{"schemaVersion": 1, "observedAt": observed, "windows": windows}
	} else {
		name = "codex-account.json"
		data = map[string]any{"schemaVersion": 1, "status": "ok", "observedAt": observed, "windows": windows}
	}
	p := filepath.Join(h.st.Dir, "observed", name)
	if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
		h.t.Fatal(err)
	}
	if err := os.WriteFile(p, publicationJSON(h.t, data), 0600); err != nil {
		h.t.Fatal(err)
	}
}

// comparedReading writes a weekly reading and, for Codex, an earlier one of the same period: the
// engine says an announced reset has not reached the account only after such a comparison.
func (h quotaHookTest) comparedReading(source string, observed time.Time, w quota.Window) {
	h.t.Helper()
	w.WindowMinutes = 7 * 24 * 60
	h.reading(source, observed, w)
	if source != "codex" {
		return
	}
	p := filepath.Join(h.st.Dir, "observed", "codex-account.json")
	raw, err := os.ReadFile(p)
	if err != nil {
		h.t.Fatal(err)
	}
	var data map[string]any
	if err := json.Unmarshal(raw, &data); err != nil {
		h.t.Fatal(err)
	}
	earlier := quota.ResetReading{Kind: w.Kind, Minutes: w.WindowMinutes, At: observed.Add(-12 * time.Hour), Reset: *w.ResetsAt}
	latest := earlier
	latest.At = observed
	data["resetReadings"] = []quota.ResetReading{earlier, latest}
	if err := os.WriteFile(p, publicationJSON(h.t, data), 0600); err != nil {
		h.t.Fatal(err)
	}
}

func (h quotaHookTest) prompt(thread string, now time.Time) string {
	h.t.Helper()
	var out bytes.Buffer
	input := publicationJSON(h.t, map[string]string{"session_id": thread, "model": "native-z"})
	if code := adviseHookAt(bytes.NewReader(input), &out, h.style, h.st, nil, common{offline: true}, h.harness, "user-only", "", now); code != 0 {
		h.t.Fatalf("hook exit %d", code)
	}
	var result struct {
		System string `json:"systemMessage"`
		Hook   struct {
			Event   string `json:"hookEventName"`
			Context string `json:"additionalContext"`
		} `json:"hookSpecificOutput"`
	}
	if err := json.Unmarshal(out.Bytes(), &result); err != nil {
		h.t.Fatalf("hook output %s: %v", out.String(), err)
	}
	if !strings.HasPrefix(result.System, "user-only") || strings.Contains(result.Hook.Context, "user-only") {
		h.t.Fatalf("user/model split lost: %s", out.String())
	}
	if result.Hook.Context != "" && result.Hook.Event != "UserPromptSubmit" {
		h.t.Fatalf("wrong hook event: %s", out.String())
	}
	return result.Hook.Context
}

func hookWindow(kind string, remaining float64, reset time.Time) quota.Window {
	used := 100 - remaining
	return quota.Window{Kind: kind, UsedPercent: &used, ResetsAt: &reset, ResetMode: "fixed"}
}

// readingRate writes a Claude Code reading whose window rose from prevUsed to its current use over
// the last "ago", so the recent rate is known and the window's run-out is computed from it.
func (h quotaHookTest) readingRate(observed time.Time, w quota.Window, prevUsed float64, ago time.Duration, others ...quota.Window) {
	h.t.Helper()
	w.ObservedAt = observed
	for i := range others {
		others[i].ObservedAt = observed
	}
	prev := observed.Add(-ago)
	data := map[string]any{"schemaVersion": 1, "observedAt": observed, "windows": append([]quota.Window{w}, others...),
		"recent": map[string][]quota.Sample{w.Kind: {{At: prev, Used: prevUsed, ResetsAt: w.ResetsAt}}}}
	p := filepath.Join(h.st.Dir, "observed", "claude-code.json")
	if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
		h.t.Fatal(err)
	}
	if err := os.WriteFile(p, publicationJSON(h.t, data), 0600); err != nil {
		h.t.Fatal(err)
	}
}
func (h quotaHookTest) sessionStart(thread, source string, now time.Time) string {
	h.t.Helper()
	var out bytes.Buffer
	input := publicationJSON(h.t, map[string]string{"session_id": thread, "hook_event_name": "SessionStart", "source": source})
	if code := adviseHookAt(bytes.NewReader(input), &out, h.style, h.st, nil, common{offline: true}, h.harness, "user-only", "", now); code != 0 {
		h.t.Fatalf("hook exit %d", code)
	}
	if out.Len() == 0 {
		return ""
	}
	var result map[string]any
	if err := json.Unmarshal(out.Bytes(), &result); err != nil {
		h.t.Fatalf("hook output %s: %v", out.String(), err)
	}
	hook, _ := result["hookSpecificOutput"].(map[string]any)
	if len(result) != 1 || hook["hookEventName"] != "SessionStart" {
		h.t.Fatalf("session-start output: %s", out.String())
	}
	return hook["additionalContext"].(string)
}

func quotaLine(lang, en, zh string) string {
	if lang == "zh" {
		return zh
	}
	return en
}

// A window that lasts to its reset, or whose pace is unknown, says nothing at any level (D876).
func TestHookQuotaIsSilentWhileItLasts(t *testing.T) {
	for _, harness := range []string{"claude-code", "codex"} {
		for _, lang := range []string{"en", "zh"} {
			t.Run(harness+"/"+lang, func(t *testing.T) {
				h := newQuotaHookTest(t, harness, lang)
				now := time.Date(2026, 10, 24, 12, 0, 0, 0, time.UTC)
				// The week resets in under a day: little left is only "nearly out" with more than a day to go.
				reset5, resetW := now.Add(3*time.Hour), now.Add(20*time.Hour)
				for _, left := range []float64{25, 18, 8, 5, 2, 1} {
					h.reading(harness, now, hookWindow("five_hour", left, reset5), hookWindow("weekly", left, resetW))
					for _, thread := range []string{"thread", "other-thread"} {
						if got := h.prompt(thread, now); got != "" {
							t.Fatalf("%g%% left, pace unknown: %q", left, got)
						}
					}
					if got := h.sessionStart("thread", "compact", now); got != "" {
						t.Fatalf("%g%% left, compact: %q", left, got)
					}
					if got := h.sessionStart("thread", "startup", now); got != "" {
						t.Fatalf("%g%% left, startup: %q", left, got)
					}
				}
			})
		}
	}
}

func TestHookQuotaUsedUpStatesTheFactAndTheReset(t *testing.T) {
	for _, harness := range []string{"claude-code", "codex"} {
		for _, lang := range []string{"en", "zh"} {
			t.Run(harness+"/"+lang, func(t *testing.T) {
				h := newQuotaHookTest(t, harness, lang)
				now := time.Date(2026, 10, 24, 12, 0, 0, 0, time.UTC)
				reset5, resetW := now.Add(3*time.Hour), now.Add(72*time.Hour)
				// The week is used up, the 5-hour window has plenty: only the week is named.
				h.reading(harness, now, hookWindow("five_hour", 70, reset5), hookWindow("weekly", 0, resetW))
				want := quotaLine(lang, "Weekly quota is used up; it resets in 3 days.", "每周额度已用完，3 天后重置。")
				if got := h.prompt("thread", now); got != want {
					t.Fatalf("used up:\ngot  %q\nwant %q", got, want)
				}
				if got := h.prompt("thread", now); got != "" {
					t.Fatalf("repeat: %q", got)
				}
				if got := h.prompt("other-thread", now); got != want {
					t.Fatalf("another thread: %q", got)
				}
				// Both windows used up: both named.
				h.reading(harness, now, hookWindow("five_hour", 0, reset5), hookWindow("weekly", 0, resetW))
				want = quotaLine(lang, "5-hour quota is used up; it resets in 3 hours.", "5小时额度已用完，3 小时后重置。")
				if got := h.prompt("thread", now); got != want {
					t.Fatalf("5-hour used up too: %q", got)
				}
				// After the reset the window lasts again and nothing is said, not even a recovery line.
				later := now.Add(4 * time.Hour)
				h.reading(harness, later, hookWindow("five_hour", 96, later.Add(5*time.Hour)), hookWindow("weekly", 0, resetW))
				if got := h.prompt("thread", later); got != "" {
					t.Fatalf("after the reset: %q", got)
				}
			})
		}
	}
}

func TestHookQuotaRunsOutFirstNamesOnlyThatWindow(t *testing.T) {
	for _, lang := range []string{"en", "zh"} {
		t.Run(lang, func(t *testing.T) {
			h := newQuotaHookTest(t, "claude-code", lang)
			now := time.Date(2026, 10, 24, 12, 0, 0, 0, time.UTC)
			reset5, resetW := now.Add(3*time.Hour), now.Add(72*time.Hour)
			used := func(v float64) quota.Window { w := hookWindow("five_hour", 100-v, reset5); return w }
			// 20 points in 30 minutes leaves 40%: gone in an hour, two hours before the reset. The
			// week at 90% left, with no history, is silent.
			h.readingRate(now, used(60), 40, 30*time.Minute, hookWindow("weekly", 90, resetW))
			want := quotaLine(lang,
				"5-hour quota: at the current pace it runs out in about 1 hour, 2 hours before the reset (resets in 3 hours).",
				"5小时额度：按现在的速度，约 1 小时后用完，比重置早 2 小时（3 小时后重置）。")
			if got := h.prompt("thread", now); got != want {
				t.Fatalf("run-out:\ngot  %q\nwant %q", got, want)
			}
			if got := h.prompt("thread", now); got != "" {
				t.Fatalf("repeat: %q", got)
			}
			// The same pace but only a little used: it lasts, so nothing is said, at any level left.
			h2 := newQuotaHookTest(t, "claude-code", lang)
			h2.readingRate(now, used(10), 8, 30*time.Minute, hookWindow("weekly", 2, now.Add(20*time.Hour)))
			if got := h2.prompt("thread", now); got != "" {
				t.Fatalf("lasts, and the week at 2%% left with an unknown pace: %q", got)
			}
		})
	}
}

func TestHookResendsTheFactAfterCompaction(t *testing.T) {
	h := newQuotaHookTest(t, "claude-code", "en")
	now := time.Date(2026, 10, 24, 12, 0, 0, 0, time.UTC)
	reset5, resetW := now.Add(3*time.Hour), now.Add(72*time.Hour)
	w := hookWindow("five_hour", 40, reset5)
	h.readingRate(now, w, 40, 30*time.Minute, hookWindow("weekly", 90, resetW))
	// Nothing was sent yet, so nothing is resent, and a session start says nothing.
	for _, source := range []string{"compact", "resume", "startup", "clear", ""} {
		if got := h.sessionStart("thread", source, now); got != "" {
			t.Fatalf("%s before any notice: %q", source, got)
		}
	}
	first := "5-hour quota: at the current pace it runs out in about 1 hour, 2 hours before the reset (resets in 3 hours)."
	if got := h.prompt("thread", now); got != first {
		t.Fatalf("run-out: %q", got)
	}
	later := now.Add(10 * time.Minute)
	h.readingRate(later, hookWindow("five_hour", 20, reset5), 60, 10*time.Minute, hookWindow("weekly", 90, resetW))
	for _, source := range []string{"compact", "resume"} {
		got := h.sessionStart("thread", source, later)
		if !strings.HasPrefix(got, "5-hour quota: at the current pace it runs out in about") || strings.Contains(got, "%") {
			t.Fatalf("%s resend: %q", source, got)
		}
	}
	for _, source := range []string{"startup", "clear", ""} {
		if got := h.sessionStart("thread", source, later); got != "" {
			t.Fatalf("%s: %q", source, got)
		}
	}
	if got := h.sessionStart("other-thread", "compact", later); got != "" {
		t.Fatalf("another thread: %q", got)
	}
	// A pace that lasts again no longer holds the notice.
	h.reading("claude-code", later, hookWindow("five_hour", 40, reset5), hookWindow("weekly", 90, resetW))
	if got := h.sessionStart("thread", "compact", later); got != "" {
		t.Fatalf("stale notice resent: %q", got)
	}
	t.Setenv("MODELPLAN_TASK_BRIEF", "off")
	h.readingRate(later, hookWindow("five_hour", 20, reset5), 60, 10*time.Minute)
	if got := h.sessionStart("thread", "compact", later); got != "" {
		t.Fatalf("brief off: %q", got)
	}
}

func TestHookQuotaUnknownStaleOffAndOwnHarness(t *testing.T) {
	for _, harness := range []string{"claude-code", "codex"} {
		t.Run(harness, func(t *testing.T) {
			h := newQuotaHookTest(t, harness, "en")
			now := time.Date(2026, 10, 24, 12, 0, 0, 0, time.UTC)
			reset := now.Add(3*24*time.Hour + 4*time.Hour)
			for _, tc := range []struct {
				name   string
				age    time.Duration
				change func(*quota.Window)
			}{
				{"unknown", 0, func(w *quota.Window) { w.UsedPercent = nil }},
				{"missing reset", 0, func(w *quota.Window) { w.ResetsAt = nil }},
				{"stale account", 61 * time.Minute, func(w *quota.Window) {}},
				{"stale window", 0, func(w *quota.Window) { w.ObservedAt = now.Add(-61 * time.Minute) }},
				{"future", 0, func(w *quota.Window) { w.ObservedAt = now.Add(time.Minute) }},
				{"other kind", 0, func(w *quota.Window) { w.Kind = "monthly" }},
			} {
				w := hookWindow("weekly", 0, reset) // used up, so only the reading's trust is in question
				tc.change(&w)
				h.reading(harness, now.Add(-tc.age), w)
				if got := h.prompt("thread", now); got != "" {
					t.Fatalf("%s: %s", tc.name, got)
				}
			}
			h.reading(harness, now) // no own windows
			other := "codex"
			if harness == other {
				other = "claude-code"
			}
			h.reading(other, now, hookWindow("weekly", 0, reset))
			if got := h.prompt("thread", now); got != "" {
				t.Fatalf("another harness's quota: %s", got)
			}
			h.reading(harness, now, hookWindow("weekly", 0, reset))
			if got := h.prompt("", now); got != "" {
				t.Fatalf("missing thread: %s", got)
			}
			t.Setenv("MODELPLAN_TASK_BRIEF", "off")
			if got := h.prompt("thread", now); got != "" {
				t.Fatalf("brief off: %s", got)
			}
			t.Setenv("MODELPLAN_TASK_BRIEF", "")
			if got := h.prompt("thread", now); got != "Weekly quota is used up; it resets in 3 days 4 hours." {
				t.Fatalf("unknown/stale/off consumed the notice: %s", got)
			}
		})
	}
}

func TestHookQuotaDoesNotConsumeMissingBrief(t *testing.T) {
	h := newQuotaHookTest(t, "codex", "en")
	now := time.Date(2026, 10, 24, 12, 0, 0, 0, time.UTC)
	line := "Weekly quota is used up; it resets in 3 days."
	h.reading("codex", now, hookWindow("weekly", 0, now.Add(3*24*time.Hour)))
	if got := h.prompt("thread", now); got != line {
		t.Fatal(got)
	}
	// Supply a synthetic verified publication later, without a network request.
	h.publish()
	if got := h.prompt("thread", now); !strings.HasPrefix(got, "ModelPlan task-start brief") || strings.Contains(got, "used up") {
		t.Fatalf("late brief: %s", got)
	}
	if got := h.prompt("thread", now); got != "" {
		t.Fatalf("repeated brief: %s", got)
	}
	// With a publication already cached, the factual line appends to the first brief.
	t.Setenv("MODELPLAN_TASK_BRIEF", "off")
	if got := h.prompt("cached-thread", now); got != "" {
		t.Fatalf("cached brief off: %s", got)
	}
	t.Setenv("MODELPLAN_TASK_BRIEF", "")
	if got := h.prompt("cached-thread", now); !strings.HasPrefix(got, "ModelPlan task-start brief") || !strings.HasSuffix(got, "\n\n"+line) {
		t.Fatalf("brief plus factual line: %s", got)
	}
	if got := h.prompt("cached-thread", now); got != "" {
		t.Fatalf("repeated brief/line: %s", got)
	}
	// The brief itself carries no quota instruction.
	if got := h.prompt("fresh-thread", now); strings.Contains(got, "do not hold back") || strings.Contains(got, "low-quota notice") {
		t.Fatalf("brief advice: %s", got)
	}
	// Notices and briefs remain separate state, with the same expiry.
	s := advise.Load(h.st.Dir)
	if len(s.Briefs) != 3 || len(s.Quotas) != 3 {
		t.Fatalf("state = %+v", s)
	}
}

// publish installs a synthetic verified publication, without a network request.
func (h quotaHookTest) publish(edits ...string) {
	t := h.t
	t.Helper()
	f := newPublicationFixture(t, func(doc map[string]json.RawMessage) {
		data := strings.ReplaceAll(string(doc["data"]), "z-dev", "openai")
		for i := 0; i+1 < len(edits); i += 2 {
			data = strings.ReplaceAll(data, edits[i], edits[i+1])
		}
		data = strings.ReplaceAll(data, `"status":"incomplete"`, `"status":""`)
		doc["data"] = json.RawMessage(data)
	})
	if err := os.MkdirAll(filepath.Join(h.st.Dir, "objects"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := h.st.PutObject(f.objectHash, f.object); err != nil {
		t.Fatal(err)
	}
	p := h.st.ManifestPath(f.id)
	if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, f.manifest, 0600); err != nil {
		t.Fatal(err)
	}
	if err := h.st.SaveState(store.State{PublicationID: f.id, ManifestHash: publicationHash(f.manifest), Component: "client", ComponentHash: f.objectHash}); err != nil {
		t.Fatal(err)
	}
}

func TestHookWeeklyPaceNoticeOncePerThreadAndCycle(t *testing.T) {
	for _, lang := range []string{"en", "zh"} {
		t.Run(lang, func(t *testing.T) {
			h := newQuotaHookTest(t, "claude-code", lang)
			now := time.Date(2026, 10, 24, 12, 0, 0, 0, time.UTC)
			reset := now.Add(7*24*time.Hour - 6*time.Hour) // 6 hours into the week: day 1
			h.reading("claude-code", now, hookWindow("weekly", 75, reset))
			if got := h.prompt("thread", now); got != "" {
				t.Fatalf("25%% on day 1 is under twice the even share: %q", got)
			}
			h.reading("claude-code", now, hookWindow("weekly", 65, reset))
			want := quotaLine(lang,
				"Weekly quota: 35% used, day 1 of 7 begun (even share 14%); at the average pace so far it runs out in about 11 hours 9 minutes (resets in 6 days 18 hours).",
				"每周额度：已用 35%，已进入第 1 天（共 7 天，均匀份额 14%）；按目前的平均速度，约 11 小时 9 分后用完（6 天 18 小时后重置）。")
			if got := h.prompt("thread", now); got != want {
				t.Fatalf("too fast:\ngot  %q\nwant %q", got, want)
			}
			if got := h.prompt("thread", now); got != "" {
				t.Fatalf("repeat: %q", got)
			}
			if got := h.prompt("other-thread", now); got != want {
				t.Fatalf("another session is told once too: %q", got)
			}
			later := now.Add(4*24*time.Hour + 20*time.Hour)
			reset2 := reset
			h.reading("claude-code", later, hookWindow("weekly", 10, reset2))
			want2 := quotaLine(lang,
				"Weekly quota: 90% used, day 6 of 7 begun (even share 86%); at the average pace so far it runs out in about 13 hours 34 minutes (resets in 46 hours).",
				"每周额度：已用 90%，已进入第 6 天（共 7 天，均匀份额 86%）；按目前的平均速度，约 13 小时 34 分后用完（46 小时后重置）。")
			if got := h.prompt("thread", later); got != "" {
				t.Fatalf("nearly out after a pace notice: %q", got)
			}
			if got := h.prompt("new-thread", later); got != want2 {
				t.Fatalf("first notice for the new thread:\ngot  %q\nwant %q", got, want2)
			}
		})
	}
}

func TestHookWeeklyRecentPaceReadsTheQuotaForecast(t *testing.T) {
	for _, lang := range []string{"en", "zh"} {
		t.Run(lang, func(t *testing.T) {
			h := newQuotaHookTest(t, "claude-code", lang)
			t.Setenv("MODELPLAN_HISTORY", "")
			now := time.Now().UTC().Truncate(time.Second)
			reset := now.Add(100 * time.Hour)
			w := hookWindow("weekly", 86, reset)
			w.ObservedAt = now
			data := map[string]any{"schemaVersion": 1, "observedAt": now, "windows": []quota.Window{w},
				"recent": map[string][]quota.Sample{"weekly": {
					{At: now.Add(-3 * time.Hour), Used: 5, ResetsAt: &reset},
					{At: now.Add(-20 * time.Minute), Used: 12, ResetsAt: &reset},
				}}}
			p := filepath.Join(h.st.Dir, "observed", "claude-code.json")
			if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(p, publicationJSON(t, data), 0600); err != nil {
				t.Fatal(err)
			}
			var quotaJSON, stderr bytes.Buffer
			t.Setenv("MODELPLAN_CACHE", h.st.Dir)
			args := []string{"quota", "--json", "--offline", "--quiet"}
			if code := run(args, strings.NewReader(""), &quotaJSON, &stderr); code != 0 {
				t.Fatalf("quota exit %d: %s", code, stderr.String())
			}
			var report quota.Report
			if err := json.Unmarshal(quotaJSON.Bytes(), &report); err != nil {
				t.Fatal(err)
			}
			a := threadAccount(report, "claude-code", "")
			if len(a.Windows) != 1 || a.Windows[0].RecentPercentPerHour == nil ||
				*a.Windows[0].RecentPercentPerHour != 6 || a.Windows[0].RunsOutInMinutes == nil {
				t.Fatalf("quota forecast: %s", quotaJSON.String())
			}
			want := quotaLine(lang,
				"Weekly quota: 14% used, day 3 of 7 begun (even share 43%); at the recent pace it runs out in about 14 hours 20 minutes (resets in 4 days 4 hours).",
				"每周额度：已用 14%，已进入第 3 天（共 7 天，均匀份额 43%）；按近期速度，约 14 小时 20 分后用完（4 天 4 小时后重置）。")
			evaluated := quota.ReadPermitted(quotaPaths(h.st), now)
			wantPace := quotaLine(lang, "at the recent pace it runs out in ~14h20m", "按近期速度约 14时20分 后用完")
			if got := statuslineHint(h.style, h.st, nil, evaluated, now, true); !strings.Contains(got, wantPace) {
				t.Fatalf("user notice: %q, want %q", got, wantPace)
			}
			if got := h.prompt("thread", now); got != want {
				t.Fatalf("model notice:\ngot  %q\nwant %q", got, want)
			}
			if got := h.sessionStart("thread", "compact", now); got != want {
				t.Fatalf("resend: %q", got)
			}
			h.reading("claude-code", now.Add(time.Hour), hookWindow("weekly", 86, reset))
			if got := h.sessionStart("thread", "compact", now.Add(time.Hour)); got != "" {
				t.Fatalf("quiet reading resent: %q", got)
			}
		})
	}
}

func TestHookAgentSurplusBeforeWeeklyReset(t *testing.T) {
	for _, harness := range []string{"claude-code", "codex"} {
		for _, lang := range []string{"en", "zh"} {
			t.Run(harness+"/"+lang, func(t *testing.T) {
				h := newQuotaHookTest(t, harness, lang)
				now := time.Date(2026, 10, 24, 12, 0, 0, 0, time.UTC)
				reset5, resetW := now.Add(3*time.Hour), now.Add(20*time.Hour)
				week := hookWindow("weekly", 90, resetW)
				// With both windows the engine names the one that resets first.
				for _, tc := range []struct {
					thread  string
					windows []quota.Window
					at      time.Time
					label   string
				}{
					{"thread", []quota.Window{hookWindow("five_hour", 90, reset5), week}, reset5, quotaLine(lang, "5-hour", "5小时")},
					{"weekly", []quota.Window{week}, resetW, quotaLine(lang, "Weekly", "每周")},
				} {
					h.reading(harness, now, tc.windows...)
					at := tc.at.Local().Format("2006-01-02 15:04 MST")
					want := tc.label + quotaLine(lang,
						" quota has room to spare and resets at "+at+". You may suggest a stronger model or higher effort (the user switches) and send independent work to more subagents.",
						"额度有余量，将于 "+at+" 重置。可以建议使用更强的模型或更高的档位（由用户切换），也可以把独立任务分给更多子代理。")
					if got := h.prompt(tc.thread, now); got != want {
						t.Fatalf("first prompt: %q", got)
					}
					if got := h.prompt(tc.thread, now); got != "" {
						t.Fatalf("repeated line: %q", got)
					}
					if got := h.sessionStart(tc.thread, "compact", now); got != want {
						t.Fatalf("compact: %q", got)
					}
				}
			})
		}
	}
}

func TestCodexHookSkipsOldAndRetainedSurplus(t *testing.T) {
	for _, tc := range []struct {
		name   string
		age    time.Duration
		failed bool
	}{
		{"old", 90 * time.Minute, false},
		{"old after failure", 90 * time.Minute, true},
		{"recent after failure", time.Minute, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := newQuotaHookTest(t, "codex", "en")
			t.Setenv("MODELPLAN_CODEX_ACCOUNT", "")
			t.Setenv("MODELPLAN_READERS", "")
			grantHistoryScopes(t, h.st.Dir, []string{consent.ScopeCodexRuntimeUsage}, nil)
			stamp := consent.Capture().State().CaptureStamp(consent.ScopeCodexRuntimeUsage)
			now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
			observed := now.Add(-tc.age)
			w := hookWindow("five_hour", 80, now.Add(time.Hour))
			w.WindowMinutes, w.ObservedAt = 300, observed
			snap := map[string]any{"schemaVersion": 1, "status": "ok", "observedAt": observed,
				"admission": stamp, "subscriptionRef": "account-a", "windows": []quota.Window{w}}
			if tc.failed {
				snap = map[string]any{"schemaVersion": 1, "status": "error", "observedAt": now, "admission": stamp, "good": snap}
			}
			p := filepath.Join(h.st.Dir, "observed", "codex-account.json")
			if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(p, publicationJSON(t, snap), 0600); err != nil {
				t.Fatal(err)
			}
			report := quota.ReadPermitted(quota.ProductionPaths(h.st.Dir, version), now)
			if len(report.Accounts) != 1 || !report.Accounts[0].Stale || !report.Accounts[0].ObservedAt.Equal(observed) {
				t.Fatalf("expected dated stale reading: %+v", report.Accounts)
			}
			var out bytes.Buffer
			if code := adviseHookAt(strings.NewReader(`{"session_id":"thread"}`), &out, h.style, h.st, nil, common{offline: true}, "codex", "user-only", "", now); code != 0 {
				t.Fatalf("hook exit %d", code)
			}
			var result struct {
				System string `json:"systemMessage"`
			}
			if err := json.Unmarshal(out.Bytes(), &result); err != nil || result.System != "user-only" {
				t.Fatalf("hook output: %s", out.String())
			}
			s := advise.Load(h.st.Dir)
			if len(s.Armed) != 0 || len(s.Seen) != 0 || len(s.Quotas["thread"].Surpluses) != 0 {
				t.Fatalf("remembered surplus: %+v", s)
			}
		})
	}
}

func TestHookAgentSurplus(t *testing.T) {
	for _, harness := range []string{"claude-code", "codex"} {
		for _, lang := range []string{"en", "zh"} {
			t.Run(harness+"/"+lang, func(t *testing.T) {
				h := newQuotaHookTest(t, harness, lang)
				now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
				stamp := func(at time.Time) string { return at.Local().Format("2006-01-02 15:04 MST") }
				tail := quotaLine(lang, " You may suggest a stronger model or higher effort (the user switches) and send independent work to more subagents.",
					"可以建议使用更强的模型或更高的档位（由用户切换），也可以把独立任务分给更多子代理。")
				check := func(got, want string) {
					t.Helper()
					if got != want || strings.Contains(got, "%") {
						t.Fatalf("got %q, want %q", got, want)
					}
				}
				check(h.prompt("thread", now), "")
				reset := now.Add(2 * time.Hour)
				h.reading(harness, now, hookWindow("five_hour", 85, reset))
				own := quotaLine(lang, "5-hour quota has room to spare and resets at "+stamp(reset)+".",
					"5小时额度有余量，将于 "+stamp(reset)+" 重置。") + tail
				check(h.prompt("thread", now), own)
				check(h.prompt("thread", now), "")
				check(h.prompt("other", now), own)
				check(h.sessionStart("thread", "startup", now), "")
				check(h.sessionStart("thread", "compact", now), own)
				check(h.sessionStart("thread", "resume", now), own)
				check(h.sessionStart("thread", "compact", reset), "")

				// The next week is only two hours old. Its clock cannot yet
				// lead the allowance by the usual five points.
				later := reset.Add(2 * time.Hour)
				week := hookWindow("weekly", 100, reset.Add(7*24*time.Hour))
				h.reading(harness, later, week)
				check(h.sessionStart("thread", "resume", later), "")
				fresh := quotaLine(lang, "Weekly quota reset at "+stamp(reset)+" and has room to spare.",
					"每周额度已于 "+stamp(reset)+" 重置，目前有余量。") + tail
				check(h.prompt("thread", later), fresh)
				check(h.prompt("thread", later), "")
				check(h.sessionStart("thread", "compact", later), fresh)
				check(h.sessionStart("thread", "resume", later), fresh)
				h.reading(harness, later, week, hookWindow("five_hour", 0, later.Add(time.Hour)))
				short := quotaLine(lang, "5-hour quota is used up; it resets in 1 hour.", "5小时额度已用完，1 小时后重置。")
				check(h.prompt("thread", later), short)
				check(h.prompt("thread", later), "")
				check(h.sessionStart("thread", "resume", later), short)
			})
		}
	}
}

func TestHookAgentSurplusAnnouncement(t *testing.T) {
	for _, harness := range []string{"claude-code", "codex"} {
		for _, lang := range []string{"en", "zh"} {
			t.Run(harness+"/"+lang, func(t *testing.T) {
				now := time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)
				deadline := now.Add(30 * time.Minute)
				announcement := publicationJSON(t, []map[string]any{{
					"id": "notice", "provider": "openai", "eventType": "direct_reset_announced",
					"status": "upstream-announced", "publishedAt": now.Add(-time.Hour),
					"schedule": map[string]any{"through": deadline},
				}})
				reset := now.Add(6 * 24 * time.Hour)
				// Independent accounts keep a gain of 26 points from looking like a reset.
				t.Run("short", func(t *testing.T) {
					h := newQuotaHookTest(t, harness, lang)
					h.publish(`"resets":[]`, `"resets":`+string(announcement))
					// The announcement cannot override a real day-one pace warning.
					h.comparedReading(harness, now, hookWindow("weekly", 60, reset))
					short := quotaLine(lang,
						"Weekly quota: 40% used, day 1 of 7 begun (even share 14%); at the average pace so far it runs out in about 36 hours (resets in 6 days).",
						"每周额度：已用 40%，已进入第 1 天（共 7 天，均匀份额 14%）；按目前的平均速度，约 36 小时后用完（6 天后重置）。")
					if got := h.prompt("short", now); !strings.HasSuffix(got, short) || strings.Contains(got, "room to spare") || strings.Contains(got, "有余量") {
						t.Fatalf("short quota: %q", got)
					}
					if got := h.prompt("short", now); got != "" {
						t.Fatalf("after warning: %q", got)
					}
				})
				t.Run("one reading", func(t *testing.T) {
					h := newQuotaHookTest(t, harness, lang)
					h.publish(`"resets":[]`, `"resets":`+string(announcement))
					w := hookWindow("weekly", 86, reset)
					w.WindowMinutes = 7 * 24 * 60
					h.reading(harness, now, w)
					if got := h.prompt("one", now); strings.Contains(got, "public announcement") || strings.Contains(got, "公开公告") {
						t.Fatalf("announcement without a comparison: %q", got)
					}
				})
				h := newQuotaHookTest(t, harness, lang)
				h.publish(`"resets":[]`, `"resets":`+string(announcement))
				d, _, err := publication.Load(h.st)
				if err != nil || len(d.Resets) != 1 {
					t.Fatalf("cached announcement: %v", err)
				}
				h.comparedReading(harness, now, hookWindow("weekly", 86, reset))
				got := h.prompt("thread", now)
				if harness == "claude-code" {
					if strings.Contains(got, "public announcement") || strings.Contains(got, "公开公告") {
						t.Fatal(got)
					}
					return
				}
				at := deadline.Local().Format("2006-01-02 15:04 MST")
				want := quotaLine(lang,
					"Weekly quota has room to spare. A public announcement says it will reset by "+at+" if this account is covered. Only this account’s own reading can confirm the reset. You may suggest a stronger model or higher effort (the user switches) and send independent work to more subagents.",
					"每周额度有余量。公开公告称，若本账号在适用范围内，额度将在 "+at+" 前重置。只有本账号的读数才能确认重置。可以建议使用更强的模型或更高的档位（由用户切换），也可以把独立任务分给更多子代理。")
				if !strings.HasSuffix(got, "\n\n"+want) || h.prompt("thread", now) != "" {
					t.Fatal(got)
				}
				for _, source := range []string{"compact", "resume"} {
					if got := h.sessionStart("thread", source, now); got != want {
						t.Fatal(got)
					}
					if got := h.sessionStart("thread", source, deadline); got != "" {
						t.Fatal(got)
					}
				}
				if got := h.prompt("thread", deadline); got != "" {
					t.Fatal(got)
				}
			})
		}
	}
}
