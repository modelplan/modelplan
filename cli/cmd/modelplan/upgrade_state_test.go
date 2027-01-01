// SPDX-License-Identifier: MIT
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/history"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

func pinnedUpgradeFixture(t *testing.T) string {
	t.Helper()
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
	if !regexp.MustCompile(`^\d+\.\d+\.\d+$`).MatchString(pin.Version) {
		t.Fatalf("invalid pinned CLI version %q", pin.Version)
	}
	return filepath.Join("testdata", "upgrade", "v"+pin.Version)
}

func TestUpgradeFixtureMatchesPinnedRelease(t *testing.T) {
	from := pinnedUpgradeFixture(t)
	for _, folder := range []string{"config", "cache"} {
		files, err := os.ReadDir(filepath.Join(from, folder))
		if err != nil || len(files) == 0 {
			t.Fatalf("missing upgrade fixture %s/%s: %v", from, folder, err)
		}
	}
	t.Logf("Upgrade fixture %s", filepath.Base(from))
}

// Each capture has its own store epoch and grant date.
func releasedConsent(t *testing.T) consent.State {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(pinnedUpgradeFixture(t), "config", "consent.json"))
	if err != nil {
		t.Fatal(err)
	}
	var state consent.State
	if err := json.Unmarshal(b, &state); err != nil {
		t.Fatal(err)
	}
	if state.StoreEpoch == "" || state.Scopes[consent.ScopeClaudeLocalHistory].At.IsZero() {
		t.Fatal("missing release store epoch or grant date")
	}
	return state
}

// releasedState puts the state the last release wrote into a fresh home and returns its config and
// cache folders. edit, when set, changes each JSON file's text first.
func releasedState(t *testing.T, edit func(string) string) (config, cache string) {
	t.Helper()
	home := consentFixtureHome(t)
	t.Setenv("MODELPLAN_HISTORY", "")
	t.Setenv("MODELPLAN_CODEXBAR", "off")
	config, cache = filepath.Join(home, ".config", "modelplan"), os.Getenv("MODELPLAN_CACHE")
	from := pinnedUpgradeFixture(t)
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

// #4449: exercise both directions with the previous standalone executable and
// the candidate engine. The release harness supplies the two binaries.
func TestSharedStoreAcrossAppUpdate(t *testing.T) {
	old, app := os.Getenv("MODELPLAN_PREVIOUS_CLI"), os.Getenv("MODELPLAN_APP_ENGINE")
	if old == "" && app == "" {
		t.Skip("requires both standalone and app engine binaries")
	}
	if !filepath.IsAbs(old) || !filepath.IsAbs(app) {
		t.Fatal("expected two absolute executable paths")
	}
	_, cache := releasedState(t, nil)
	t.Setenv("MODELPLAN_BASE", "http://127.0.0.1:1")
	command := func(binary string, args ...string) []byte {
		t.Helper()
		out, err := exec.Command(binary, args...).Output()
		if err != nil {
			t.Fatal(args, err)
		}
		return out
	}
	if got := strings.TrimSpace(string(command(old, "version"))); got != "modelplan "+strings.TrimPrefix(filepath.Base(pinnedUpgradeFixture(t)), "v") {
		t.Fatal(got)
	}
	if got := string(command(app, "version")); !regexp.MustCompile(`^modelplan [0-9]+\.[0-9]+\.[0-9]+\+app\.[0-9a-f]{12}\n$`).MatchString(got) {
		t.Fatal(got)
	}
	read := func() consentView {
		t.Helper()
		var view consentView
		if err := json.Unmarshal(command(old, "consent", "--json"), &view); err != nil {
			t.Fatal(err)
		}
		return view
	}
	before := read()
	assertReleasedHistory(t, cache)
	var ledger history.Ledger
	if err := json.Unmarshal(command(old, "history", "--json", "--offline"), &ledger); err != nil || len(ledger.Cycles) == 0 {
		t.Fatal("standalone history missing", err)
	}
	p := startQueryBinary(t, app)
	var facts wire.Envelope[wire.ConsentFacts]
	if err := json.Unmarshal(p.call("consent/get", map[string]any{})["result"], &facts); err != nil ||
		facts.StoreEpoch != before.StoreEpoch || facts.ConsentGeneration != before.Generation {
		t.Fatal("engine did not read the standalone store", err)
	}
	scope := []string{consent.ScopeClaudeLocalHistory}
	grant := func(id string, params wire.ConsentGrantParams) {
		t.Helper()
		current := read()
		params.RequestID, params.ExpectStoreEpoch = id, current.StoreEpoch
		params.ExpectGeneration, params.TextVersion = current.Generation, current.ConsentTextVersion
		params.Allow, params.Deny = []string{}, []string{}
		response := p.call("consent/grant", params)
		var result wire.Envelope[wire.ConsentReceipt]
		if err := json.Unmarshal(response["result"], &result); err != nil || !result.Data.Committed || len(result.Data.CleanupPending) != 0 {
			t.Fatal(id, err, string(response["error"]))
		}
		after := read()
		if after.StoreEpoch != before.StoreEpoch || after.Generation != result.ConsentGeneration || after.Generation <= current.Generation {
			t.Fatal("standalone command lost the committed generation")
		}
		if consent.Capture().State().AllowsScope(scope[0], consent.Automatic) {
			t.Fatal("withdrawn scope still allowed")
		}
	}
	grant("withdraw", wire.ConsentGrantParams{StopHistory: scope})
	// StopHistory clears quota readings and preserves imported usage until Forget.
	if !consent.Capture().State().HistoryStopped(scope[0]) {
		t.Fatal("withdrawal lost the history retention marker")
	}
	if rows, ok := speed.LoadImported(cache); !ok || len(rows.Rows) != 1 {
		t.Fatal("withdrawal lost imported history")
	}
	if err := json.Unmarshal(command(old, "history", "--json", "--offline"), &ledger); err != nil || len(ledger.Cycles) != 0 {
		t.Fatal("standalone command exposed withdrawn history", err)
	}
	unlock, err := consent.ReaderLock()
	if err != nil {
		t.Fatal(err)
	}
	if second, err := consent.ReaderLock(); err == nil {
		second()
		unlock()
		t.Fatal("reader lock admitted a second writer")
	}
	unlock()
	grant("forget", wire.ConsentGrantParams{Forget: scope})
	if consent.Capture().State().HistoryStopped(scope[0]) {
		t.Fatal("Forget retained the history marker")
	}
	if raw, err := os.ReadFile(history.Path(cache)); err == nil {
		var saved history.Ledger
		if json.Unmarshal(raw, &saved) != nil || len(saved.Cycles) != 0 {
			t.Fatal("quota history survived Forget")
		}
	} else if !os.IsNotExist(err) {
		t.Fatal(err)
	}
	if rows, _ := speed.LoadImported(cache); len(rows.Rows) != 0 {
		t.Fatal("imported history survived Forget")
	}
	if err := json.Unmarshal(command(old, "history", "--json", "--offline"), &ledger); err != nil || len(ledger.Cycles) != 0 {
		t.Fatal("standalone command exposed forgotten history", err)
	}
}

// #2846: settings and history written by the last release stay readable, byte for byte as it wrote them.
func TestUpgradeReadsStateOfTheLastRelease(t *testing.T) {
	config, cache := releasedState(t, nil)
	assertReleasedSettings(t, config, cache)
	assertReleasedHistory(t, cache)
	code, out, errOut := consentRun([]string{"consent", "--json"}, "")
	if code != 0 || !strings.Contains(out, releasedConsent(t).StoreEpoch) {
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
	const state = `{"day":"2026-12-25","resetAt":"2026-12-31T21:34:35Z","key":"window_tight|claude-code||weekly||2026-12-31T21:34:35Z","next":"2027-01-04T22:54:59Z"}`
	const want = `{"day":"2027-02-23","resetAt":"2027-03-01T21:34:35Z","key":"window_tight|claude-code||weekly||2027-03-01T21:34:35Z","next":"2027-03-05T22:54:59Z"}`
	if got := shiftReleaseDates(t, 60)(state); got != want {
		t.Fatalf("shifted state: %s, want %s", got, want)
	}
}

// The first readings recorded after the upgrade add to the release's history and change no setting.
func TestUpgradeKeepsStateOfTheLastReleaseWhenWriting(t *testing.T) {
	// History has a retention period, so the fixture's dates move to today as a whole.
	written := releasedConsent(t).Scopes[consent.ScopeClaudeLocalHistory].At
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
