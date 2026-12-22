// SPDX-License-Identifier: MIT
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/quota"
)

func TestStatuslineForecastUsesOnlyOwnHistory(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_READERS", "passive")
	t.Setenv("MODELPLAN_CODEX_ACCOUNT", "off")
	t.Setenv("MODELPLAN_HISTORY", "")
	t.Setenv("ANTHROPIC_BASE_URL", "")
	t.Setenv("NO_COLOR", "")
	t.Setenv("COLUMNS", "120")
	cache := t.TempDir()
	t.Setenv("MODELPLAN_CACHE", cache)

	at := time.Now().UTC().Truncate(time.Second)
	reset := at.Add(100 * time.Hour).Unix()
	dir := filepath.Join(os.Getenv("CODEX_HOME"), "sessions", at.Format("2006/01/02"))
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	// A single token_count event supplies the current quota without any prior Codex samples.
	reading := fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":"token_count","rate_limits":{"secondary":{"used_percent":40,"window_minutes":10080,"resets_at":%d}}}}`, at.Format(time.RFC3339), reset)
	if err := os.WriteFile(filepath.Join(dir, "rollout-forecast.jsonl"), []byte(reading+"\n"), 0600); err != nil {
		t.Fatal(err)
	}

	status := func(harness, input string) string {
		t.Helper()
		var out, stderr bytes.Buffer
		if code := run([]string{"statusline", "--offline", "--lang", "en", "--harness", harness}, strings.NewReader(input), &out, &stderr); code != 0 {
			t.Fatalf("%s statusline exited %d: %s", harness, code, &stderr)
		}
		return out.String()
	}
	codexWindow := func() quota.Window {
		t.Helper()
		a := quota.CodexStatusAccount(cache, at)
		if a == nil || len(a.Windows) != 1 {
			t.Fatalf("expected one Codex quota window, got %+v", a)
		}
		w := a.Windows[0]
		if w.Kind != "weekly" || w.UsedPercent == nil || *w.UsedPercent != 40 {
			t.Fatalf("unexpected Codex quota reading: %+v", w)
		}
		return w
	}
	// Check the colour of the percentage itself, so equality cannot pass with colour disabled.
	const greenQuota = "\x1b[38;5;120m60% left\x1b[0m"
	baseline := status("codex", "")
	if !strings.Contains(baseline, greenQuota) {
		t.Fatalf("expected green Codex quota: %q", baseline)
	}
	if f := codexWindow().RunOutForecast(); f == nil || f.Pace != "on_track" || f.Basis != "none" || f.RunsOutAt != nil {
		t.Fatalf("unexpected baseline Codex forecast: forecast=%+v", f)
	}

	claudeInput := func(used int) string {
		return fmt.Sprintf(`{"model":{"id":"synthetic-model"},"rate_limits":{"seven_day":{"used_percentage":%d,"resets_at":%d}}}`, used, reset)
	}
	// The first snapshot reading is kept as a sample by the second. Its 20-point gap
	// from the current reading over 30 minutes would forecast a run-out before reset.
	for i, used := range []int{20, 30} {
		var in quota.StatuslineInput
		if err := json.Unmarshal([]byte(claudeInput(used)), &in); err != nil {
			t.Fatal(err)
		}
		if err := quota.RecordClaudeCode(cache, in, at.Add(time.Duration(i-2)*15*time.Minute)); err != nil {
			t.Fatal(err)
		}
	}

	if f := codexWindow().RunOutForecast(); f == nil || f.Pace != "on_track" || f.Basis != "none" || f.RunsOutAt != nil {
		t.Errorf("Claude snapshot changed the Codex forecast: forecast=%+v", f)
	}
	if got := status("codex", ""); got != baseline {
		t.Errorf("Claude snapshot changed the Codex status line\nbefore: %q\n after: %q", baseline, got)
	}
	if got := status("claude-code", claudeInput(40)); !strings.Contains(got, "out ~") || !strings.Contains(got, "\x1b[38;5;221m60% left\x1b[0m") {
		t.Errorf("expected Claude Code's own history to show a run-out and change quota colour: %q", got)
	}
}
