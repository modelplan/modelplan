// SPDX-License-Identifier: MIT
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/history"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// Keep release-specific state outside cli/ so refreshing the pin cannot change the released tree.
const upgradeRoot = "../../../testdata/cli-upgrade"

func upgradeFixture(t *testing.T) (string, time.Time) {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(upgradeRoot, "current.json"))
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Tag     string `json:"tag"`
		Written string `json:"written"`
	}
	if err := json.Unmarshal(b, &fixture); err != nil {
		t.Fatal(err)
	}
	if !regexp.MustCompile(`^v[0-9]+\.[0-9]+\.[0-9]+$`).MatchString(fixture.Tag) {
		t.Fatal("invalid upgrade fixture tag")
	}
	written, err := time.Parse(time.DateOnly, fixture.Written)
	if err != nil {
		t.Fatal(err)
	}
	return fixture.Tag, written
}

func TestUpgradeFixtureMatchesPinnedRelease(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "..", "..", "claude-code", "cli-pin.json"))
	if err != nil {
		t.Fatal(err)
	}
	var pin struct {
		Version string `json:"version"`
	}
	if err := json.Unmarshal(b, &pin); err != nil {
		t.Fatal(err)
	}
	lastRelease, _ := upgradeFixture(t)
	if lastRelease != "v"+pin.Version {
		t.Fatalf("upgrade fixture %s, pinned CLI v%s", lastRelease, pin.Version)
	}
	t.Logf("Upgrade fixture %s", lastRelease)
}

// releasedState puts the state the last release wrote into a fresh home and returns its config and
// cache folders. edit, when set, changes each JSON file's text first.
func releasedState(t *testing.T, edit func(string) string) (config, cache string) {
	t.Helper()
	home := consentFixtureHome(t)
	t.Setenv("MODELPLAN_HISTORY", "")
	t.Setenv("MODELPLAN_CODEXBAR", "off")
	config, cache = filepath.Join(home, ".config", "modelplan"), os.Getenv("MODELPLAN_CACHE")
	lastRelease, _ := upgradeFixture(t)
	from := filepath.Join(upgradeRoot, lastRelease)
	for name, to := range map[string]string{"config": config, "cache": cache} {
		if err := os.CopyFS(to, os.DirFS(filepath.Join(from, name))); err != nil {
			t.Fatal(err)
		}
		err := filepath.WalkDir(to, func(path string, d os.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return err
			}
			if err := os.Chmod(path, 0o600); err != nil || edit == nil || filepath.Ext(path) != ".json" {
				return err
			}
			b, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			return os.WriteFile(path, []byte(edit(string(b))), 0o600)
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	return config, cache
}

// assertReleasedSettings: every choice the release recorded is still in force.
func assertReleasedSettings(t *testing.T, config, cache string) {
	t.Helper()
	state, err := consent.Load(consent.Path())
	if err != nil {
		t.Fatal("consent store unreadable:", err)
	}
	if !state.AllowsScope(consent.ScopeClaudeLocalHistory, consent.Automatic) {
		t.Error("the granted scope was lost")
	}
	if state.AllowsScope(consent.ScopeCodexLocalHistory, consent.Automatic) || state.Scopes[consent.ScopeCodexLocalHistory].ConsentTextVersion == 0 {
		t.Error("the recorded refusal was lost")
	}
	if plans := quota.DeclaredPlans(filepath.Join(config, "local.json"), time.Now()); len(plans) != 1 || plans[0].Plan != "zhipu-global-pro" || plans[0].Generation != "credits" {
		t.Errorf("declared plan: %+v", plans)
	}
	home, _ := os.UserHomeDir()
	if speed.ProjectLabels(speed.ProjectLabelsFile(home)) {
		t.Error("project labels are on again")
	}
	if !localusage.QwenStatus(home, time.Now()).Enabled {
		t.Error("Qwen local usage is off again")
	}
	var suggestion struct{ Enabled bool }
	if b, err := os.ReadFile(filepath.Join(cache, "observed", "effort-suggestion.json")); err != nil || json.Unmarshal(b, &suggestion) != nil || !suggestion.Enabled {
		t.Errorf("effort suggestion choice lost: %s %v", b, err)
	}
}

func assertReleasedHistory(t *testing.T, cache string) {
	t.Helper()
	windows := map[string]int{"five_hour": 300, "weekly": 10080}
	for _, c := range history.Load(cache).Cycles {
		if minutes, ok := windows[c.Kind]; ok && c.Source == "claude-code" && c.WindowMinutes == minutes &&
			c.FirstUsed == 12 && c.LastUsed == 39 && len(c.Spent) == 1 &&
			c.Spent[0].Points == 27 && c.Spent[0].Model == "claude-opus-5-5" && c.Spent[0].Effort == "high" {
			delete(windows, c.Kind)
		}
	}
	if len(windows) != 0 {
		t.Errorf("missing recorded quota windows: %v", windows)
	}
	ledger, ok := speed.LoadImported(cache)
	if !ok || len(ledger.Rows) != 1 {
		t.Fatalf("expected one imported row, got %+v", ledger.Rows)
	}
	r := ledger.Rows[0]
	if r.Origin != "import" || r.Source != "claude-code" || r.Model != "claude-opus-5-5" ||
		r.Effort != "high" || r.Turns != 1 || r.TurnMs != 3000 || r.TurnOutputTokens != 200 {
		t.Errorf("imported turn: %+v", r)
	}
}

// #2846: settings and history written by the last release stay readable, byte for byte as it wrote them.
func TestUpgradeReadsStateOfTheLastRelease(t *testing.T) {
	config, cache := releasedState(t, nil)
	assertReleasedSettings(t, config, cache)
	assertReleasedHistory(t, cache)
	// Compare the preview to the epoch in the original, unmodified store.
	tag, _ := upgradeFixture(t)
	b, err := os.ReadFile(filepath.Join(upgradeRoot, tag, "config", "consent.json"))
	if err != nil {
		t.Fatal(err)
	}
	var original struct {
		Epoch string `json:"storeEpoch"`
	}
	if err := json.Unmarshal(b, &original); err != nil || original.Epoch == "" {
		t.Fatal("missing release epoch", err)
	}
	code, out, errOut := consentRun([]string{"consent", "--json"}, "")
	if code != 0 || !strings.Contains(out, original.Epoch) {
		t.Errorf("consent --json: %d %s %s", code, out, errOut)
	}
}

func shiftReleaseDates(t *testing.T, days int) func(string) string {
	t.Helper()
	// A word boundary after the day would miss the T in timestamps and window keys.
	date := regexp.MustCompile(`\b\d{4}-\d{2}-\d{2}`)
	return func(s string) string {
		return date.ReplaceAllStringFunc(s, func(d string) string {
			v, err := time.Parse(time.DateOnly, d)
			if err != nil {
				t.Fatal(err)
			}
			return v.AddDate(0, 0, days).Format(time.DateOnly)
		})
	}
}

func TestUpgradeShiftsDatesAndWindowKeysTogether(t *testing.T) {
	const state = `{"day":"2026-12-25","resetAt":"2026-12-31T21:34:35Z","key":"window_tight|claude-code||weekly||2026-12-31T21:34:35Z"}`
	const want = `{"day":"2027-02-23","resetAt":"2027-03-01T21:34:35Z","key":"window_tight|claude-code||weekly||2027-03-01T21:34:35Z"}`
	if got := shiftReleaseDates(t, 60)(state); got != want {
		t.Fatalf("shifted state: %s, want %s", got, want)
	}
}

// The first readings recorded after the upgrade add to the release's history and change no setting.
func TestUpgradeKeepsStateOfTheLastReleaseWhenWriting(t *testing.T) {
	// History has a retention period, so the fixture's dates move to today as a whole.
	_, written := upgradeFixture(t)
	days := int(time.Since(written).Hours() / 24)
	config, cache := releasedState(t, shiftReleaseDates(t, days))
	reset := time.Now().Add(100 * time.Hour).Unix()
	reading := fmt.Sprintf(`{"session_id":"after-upgrade","model":{"id":"claude-opus-5-5"},"effort":{"level":"high"},"rate_limits":{"seven_day":{"used_percentage":5,"resets_at":%d}}}`, reset+400000)
	started := startDetached
	startDetached = func(...string) error { return nil } // a due publication check
	defer func() { startDetached = started }()
	if code, _, errOut := consentRun([]string{"statusline"}, reading); code != 0 {
		t.Fatal(code, errOut)
	}
	if code, out, errOut := consentRun([]string{"history", "--json"}, ""); code != 0 {
		t.Fatal(code, out, errOut)
	}
	assertReleasedSettings(t, config, cache)
	assertReleasedHistory(t, cache)
	if n := len(history.Load(cache).Cycles); n != 3 {
		t.Errorf("%d quota windows, want the release's 2 and the new one", n)
	}
}
