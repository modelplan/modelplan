// SPDX-License-Identifier: MIT
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/advise"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/contracttest"
	"github.com/modelplan/modelplan/cli/internal/history"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/render"
	"github.com/modelplan/modelplan/cli/internal/store"
)

func TestWeeklyPaceClaimHonorsEarlierWarningKinds(t *testing.T) {
	t.Setenv("MODELPLAN_HISTORY", "")
	now := time.Date(2026, 10, 31, 12, 0, 0, 0, time.UTC)
	reset := now.Add(100 * time.Hour)
	for _, first := range []string{advise.WindowPace, advise.WindowNear} {
		t.Run(first, func(t *testing.T) {
			cache := t.TempDir()
			key := first + "|claude-code||weekly||" + reset.Format(time.RFC3339)
			if !history.ClaimPaceWarning(cache, key, reset, now) {
				t.Fatal("could not seed the first warning")
			}
			other := advise.WindowNear
			if first == advise.WindowNear {
				other = advise.WindowPace
			}
			event := advise.Event{Type: other, Window: "weekly", Key: other + "|claude-code||weekly||" + reset.Format(time.RFC3339), At: &reset}
			if got := claimPaceWarnings(cache, []advise.Event{event}, now); len(got) != 0 {
				t.Fatalf("another warning in the same cycle: %+v", got)
			}
			later := now.Add(7 * 24 * time.Hour)
			newReset := reset.Add(7 * 24 * time.Hour)
			event.At = &newReset
			event.Key = other + "|claude-code||weekly||" + newReset.Format(time.RFC3339)
			if got := claimPaceWarnings(cache, []advise.Event{event, event}, later); len(got) != 1 {
				t.Fatalf("expected one notice in the new cycle: %+v", got)
			}
		})
	}
}

func paceWarningFixture(t *testing.T, at time.Time, source string, bothWindows bool) (*store.Store, quota.Report) {
	t.Helper()
	st := effortTestCache(t, at)
	t.Setenv("MODELPLAN_EFFORT_SUGGESTION", "off")
	t.Setenv("MODELPLAN_READERS", "passive")
	t.Setenv("MODELPLAN_TASK_BRIEF", "")
	t.Setenv("ANTHROPIC_BASE_URL", "")
	dev := "anthropic"
	if source == "codex" {
		dev = "openai"
	}
	f := newPublicationFixture(t, func(doc map[string]json.RawMessage) {
		var synthetic map[string]json.RawMessage
		if err := json.Unmarshal([]byte(strings.ReplaceAll(strings.ReplaceAll(contracttest.Client, "synthetic-dev", dev), `"status":"frontier"`, `"status":""`)), &synthetic); err != nil {
			t.Fatal(err)
		}
		doc["data"] = synthetic["data"]
	})
	if err := st.PutObject(f.objectHash, f.object); err != nil {
		t.Fatal(err)
	}
	if err := st.PutManifest(f.id, f.manifest); err != nil {
		t.Fatal(err)
	}
	if err := st.SaveState(store.State{PublicationID: f.id, ManifestHash: publicationHash(f.manifest), Component: "client", ComponentHash: f.objectHash}); err != nil {
		t.Fatal(err)
	}
	reset := at.Add(time.Duration(float64(7*24*time.Hour) * .6)).Unix()
	var lines []string
	var latest quota.StatuslineInput
	type reading struct {
		at       time.Time
		used     float64
		fiveHour int
	}
	readings := []reading{
		{at.Add(-24*time.Hour - 10*time.Minute), 39.8, 0},
		{at.Add(-24 * time.Hour), 40, 0},
		{at.Add(-24*time.Hour + 10*time.Minute), 40.2, 0},
	}
	if bothWindows {
		readings = append(readings, reading{at.Add(-20 * time.Minute), 80, 30})
	}
	readings = append(readings, reading{at, 86, 60})
	for _, reading := range readings {
		if source == "claude-code" {
			var in quota.StatuslineInput
			raw := fmt.Sprintf(`{"session_id":"pace-thread","model":{"id":"native-z"},"effort":{"level":"medium"},"rate_limits":{"seven_day":{"used_percentage":%g,"resets_at":%d}}}`, reading.used, reset)
			if err := json.Unmarshal([]byte(raw), &in); err != nil {
				t.Fatal(err)
			}
			if bothWindows && reading.fiveHour > 0 {
				input := fmt.Sprintf(`{"five_hour":{"used_percentage":%d,"resets_at":%d}}`, reading.fiveHour, at.Add(3*time.Hour).Unix())
				if err := json.Unmarshal([]byte(input), in.RateLimits); err != nil {
					t.Fatal(err)
				}
			}
			if err := quota.RecordClaudeCode(st.Dir, in, reading.at); err != nil {
				t.Fatal(err)
			}
			latest = in
		} else {
			raw := map[string]any{"timestamp": reading.at, "type": "event_msg", "payload": map[string]any{"type": "token_count", "rate_limits": map[string]any{"plan_type": "synthetic-plan", "secondary": map[string]any{"used_percent": reading.used, "window_minutes": 10080, "resets_at": reset}}}}
			lines = append(lines, string(publicationJSON(t, raw)))
		}
	}
	if source == "codex" {
		root := filepath.Join(os.Getenv("HOME"), ".codex")
		t.Setenv("CODEX_HOME", root)
		dir := filepath.Join(root, "sessions", at.Format("2006/01/02"))
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(dir, "rollout-pace-thread.jsonl")
		if err := os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, at, at); err != nil {
			t.Fatal(err)
		}
	} else {
		a := latest.Account(at)
		quota.AttachRecent(st.Dir, &a)
		quota.Evaluate(&a, at)
		return st, quota.Report{Accounts: []quota.Account{a}}
	}
	return st, quota.ReadPermitted(quotaPaths(st), at)
}

func TestPaceWarningHookIsUserOnlyAndOncePerWindow(t *testing.T) {
	for _, source := range []string{"claude-code", "codex"} {
		for _, lang := range []string{"en", "zh"} {
			t.Run(source+"/"+lang, func(t *testing.T) {
				at := time.Now().UTC().Truncate(time.Second)
				st, _ := paceWarningFixture(t, at, source, false)
				// The user line names the tool; the model's line does not (and says "Weekly", capitalised).
				style, marker := render.Style{T: render.EN}, "weekly quota: 86% used, day 3 of 7 begun"
				if lang == "zh" {
					style.T = render.ZH
					marker = map[string]string{"claude-code": "Claude Code", "codex": "Codex"}[source] + "每周额度：已用 86%"
				}
				for attempt := 0; attempt < 2; attempt++ {
					var out bytes.Buffer
					input := `{"session_id":"pace-thread","model":"native-z"}`
					if code := adviseHookAt(strings.NewReader(input), &out, style, st, nil, common{offline: true}, source, "", "", at); code != 0 {
						t.Fatal(code)
					}
					var got struct {
						System string `json:"systemMessage"`
						Hook   struct {
							Context string `json:"additionalContext"`
						} `json:"hookSpecificOutput"`
					}
					if out.Len() > 0 {
						if err := json.Unmarshal(out.Bytes(), &got); err != nil {
							t.Fatal(err, out.String())
						}
					}
					if strings.Contains(got.System, marker) != (attempt == 0) {
						t.Fatal("wrong user warning", out.String())
					}
					if strings.Contains(got.Hook.Context, marker) || strings.Contains(got.Hook.Context, "window_pace_warning") || strings.Contains(got.Hook.Context, "last-24h") {
						t.Fatal("pace warning leaked to model", out.String())
					}
					if attempt == 0 && !strings.Contains(got.Hook.Context, "ModelPlan task-start brief") {
						t.Fatal("must exercise a real model brief", out.String())
					}
				}
			})
		}
	}
}

func TestPaceWarningStatuslineSharesHookClaim(t *testing.T) {
	for _, order := range []struct {
		surfaces []string
		counts   []int
	}{
		{[]string{"statusline", "hook", "statusline", "hook"}, []int{1, 1, 0, 0}},
		{[]string{"hook", "statusline", "hook", "statusline"}, []int{2, 0, 0, 0}},
		{[]string{"statusline", "statusline", "hook", "statusline"}, []int{1, 1, 0, 0}},
	} {
		t.Run(strings.Join(order.surfaces[:2], "-then-"), func(t *testing.T) {
			at := time.Now().UTC().Truncate(time.Second)
			st, report := paceWarningFixture(t, at, "claude-code", true)
			style := render.Style{T: render.EN}
			d := mustEffortDigest(t)
			markers := []string{"5h quota runs out", "weekly quota: 86% used"}
			totals := make([]int, len(markers))
			for i, surface := range order.surfaces {
				var shown string
				switch surface {
				case "statusline":
					shown = statuslineHint(style, st, d, report, at, true)
				case "hook":
					var out bytes.Buffer
					if code := adviseHookAt(strings.NewReader(`{"session_id":"pace-thread"}`), &out, style, st, nil, common{offline: true}, "claude-code", "", "", at); code != 0 {
						t.Fatal(code)
					}
					var response struct {
						SystemMessage string `json:"systemMessage"`
					}
					if out.Len() > 0 {
						if err := json.Unmarshal(out.Bytes(), &response); err != nil {
							t.Fatal(err)
						}
					}
					shown = response.SystemMessage
				}
				count := 0
				for j, marker := range markers {
					n := strings.Count(shown, marker)
					totals[j] += n
					count += n
				}
				if want := order.counts[i]; count != want {
					t.Fatalf("call %d (%s) showed %d warnings, want %d: %q", i+1, surface, count, want, shown)
				}
			}
			for i, marker := range markers {
				if totals[i] != 1 {
					t.Errorf("%q was shown %d times, want 1", marker, totals[i])
				}
			}
		})
	}
}

func TestPaceWarningNormalTextClaimsOnce(t *testing.T) {
	at := time.Now().UTC().Truncate(time.Second)
	paceWarningFixture(t, at, "claude-code", false)
	for attempt := 0; attempt < 2; attempt++ {
		code, out, err := commandRun("advise", "--offline", "--lang", "en")
		if code != 0 || strings.Contains(out, "weekly quota: 86% used") != (attempt == 0) {
			t.Fatal(code, out, err)
		}
	}
}

func TestPaceWarningFullStatusline(t *testing.T) {
	for _, lang := range []string{"en", "zh"} {
		t.Run(lang, func(t *testing.T) {
			at := time.Now().UTC().Truncate(time.Second)
			paceWarningFixture(t, at, "claude-code", false)
			reset := at.Add(time.Duration(float64(7*24*time.Hour) * .6)).Unix()
			input := fmt.Sprintf(`{"model":{"id":"native-z"},"effort":{"level":"medium"},"rate_limits":{"seven_day":{"used_percentage":86,"resets_at":%d}}}`, reset)
			marker := "weekly quota: 86% used"
			if lang == "zh" {
				marker = "Claude Code每周额度：已用 86%"
			}
			for attempt := 0; attempt < 2; attempt++ {
				var out, stderr bytes.Buffer
				code := run([]string{"statusline", "--offline", "--lang", lang}, strings.NewReader(input), &out, &stderr)
				if code != 0 || strings.Contains(out.String(), marker) != (attempt == 0) {
					t.Fatal(code, out.String(), stderr.String())
				}
			}
		})
	}
}

func TestPaceWarningConcurrentHookStatuslineClaim(t *testing.T) {
	at := time.Now().UTC().Truncate(time.Second)
	st, report := paceWarningFixture(t, at, "claude-code", false)
	style := render.Style{T: render.EN}
	d := mustEffortDigest(t)
	lock := filepath.Join(st.Dir, "observed", "pace-warning.lock")
	unlock, ok := consent.TryCacheLock(lock)
	if !ok {
		t.Fatal("could not hold the cache lock")
	}
	release := sync.OnceFunc(unlock)
	t.Cleanup(release)
	for _, busy := range []bool{true, false} {
		if !busy {
			release()
		}
		var hook bytes.Buffer
		var hint string
		var code int
		var wg sync.WaitGroup
		start := make(chan struct{})
		wg.Add(2)
		go func() {
			defer wg.Done()
			<-start
			code = adviseHookAt(strings.NewReader(`{"session_id":"pace-thread"}`), &hook, style, st, nil, common{offline: true}, "claude-code", "", "", at)
		}()
		go func() {
			defer wg.Done()
			<-start
			hint = statuslineHint(style, st, d, report, at, true)
		}()
		close(start)
		wg.Wait()
		count := strings.Count(hook.String(), "weekly quota: 86% used") + strings.Count(hint, "weekly quota: 86% used")
		want := 1
		if busy {
			want = 0
		}
		if code != 0 || count != want {
			t.Fatalf("busy=%v notices=%d want=%d code=%d hook=%s hint=%s", busy, count, want, code, hook.String(), hint)
		}
	}
}
