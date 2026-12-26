// SPDX-License-Identifier: MIT

package main

// The update test (#3037). The last published release uses a used profile and saves choices and records of
// its own, the program is replaced by this build, and nothing the release reported may be gone or changed.
// CI takes the release from the release list (ci.yml, job cli) and sets previousProgramEnv.

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/usedprofile"
)

const previousProgramEnv = "MODELPLAN_PREVIOUS_BINARY"

// installation is one used profile with a program installed beside it.
type installation struct {
	t       *testing.T
	program string // the installed program: the update replaces this file
}

// update holds the two programs: the released one and this build.
type update struct{ previous, current string }

func updateUnderTest(t *testing.T) update {
	t.Helper()
	previous := os.Getenv(previousProgramEnv)
	if previous == "" {
		t.Skip("set " + previousProgramEnv + " to the program of a published release")
	}
	if runtime.GOOS != "linux" {
		t.Skip("used profiles run on Linux")
	}
	raw, err := exec.Command(previous, "version").Output()
	if err != nil {
		t.Fatalf("%s does not run: %v", previous, err)
	}
	found := regexp.MustCompile(`(\d+)\.(\d+)\.(\d+)`).FindStringSubmatch(string(raw))
	if found == nil {
		t.Fatalf("%s reports no version: %q", previous, raw)
	}
	// This build is the release after that one.
	patch, _ := strconv.Atoi(found[3])
	version := fmt.Sprintf("%s.%s.%d", found[1], found[2], patch+1)
	current := filepath.Join(t.TempDir(), "modelplan")
	if out, err := exec.Command("go", "build", "-buildvcs=false", "-ldflags", "-X main.version="+version, "-o", current, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v %s", err, out)
	}
	t.Logf("update from %s to %s", found[0], version)
	return update{previous: previous, current: current}
}

// install puts a program at the installed path, replacing what is there.
func (i *installation) install(from string) {
	i.t.Helper()
	b, err := os.ReadFile(from)
	if err != nil {
		i.t.Fatal(err)
	}
	if err := os.Remove(i.program); err != nil && !os.IsNotExist(err) {
		i.t.Fatal(err)
	}
	if err := os.WriteFile(i.program, b, 0o700); err != nil {
		i.t.Fatal(err)
	}
}

// run runs the installed program as the profile's user and returns what it printed.
func (i *installation) run(stdin string, args ...string) []byte {
	i.t.Helper()
	cmd := exec.Command(i.program, args...)
	var out, failed bytes.Buffer
	cmd.Stdin, cmd.Stdout, cmd.Stderr = strings.NewReader(stdin), &out, &failed
	if err := cmd.Run(); err != nil {
		i.t.Fatalf("%s: %v %s%s", strings.Join(args, " "), err, &failed, &out)
	}
	return out.Bytes()
}

func (i *installation) json(into any, stdin string, args ...string) {
	i.t.Helper()
	raw := i.run(stdin, args...)
	if err := json.Unmarshal(raw, into); err != nil {
		i.t.Fatalf("%s: %v %s", strings.Join(args, " "), err, raw)
	}
}

type savedConsent struct {
	StoreEpoch string `json:"storeEpoch"`
	Generation uint64 `json:"generation"`
	Mode       string `json:"mode"`
	Tools      []struct {
		ID       string `json:"id"`
		Allowed  bool   `json:"allowed"`
		Backend  string `json:"backend"`
		Keychain string `json:"keychain"`
	} `json:"tools"`
	Scopes []struct {
		Scope    string  `json:"scope"`
		State    string  `json:"state"`
		Keychain *string `json:"keychain"`
	} `json:"scopes"`
}

// useAsBefore is one earlier session of the installed release: it reads Claude Code's local logs, saves
// choices, and records a quota reading and the usage of the logs.
func useAsBefore(t *testing.T, i *installation) {
	t.Helper()
	logs := filepath.Join(os.Getenv("HOME"), ".claude", "projects", "-tmp-invented")
	if err := os.MkdirAll(logs, 0o700); err != nil {
		t.Fatal(err)
	}
	stamp := func(d time.Duration) string { return time.Now().Add(d).UTC().Format("2006-01-02T15:04:05.000Z") }
	lines := fmt.Sprintf(`{"type":"user","message":{"role":"user","content":"invented"},"timestamp":%q}
{"type":"assistant","requestId":"invented-request","effort":"high","message":{"model":"claude-sonnet-4-5","content":[{"type":"text","text":"invented"}],"stop_reason":"end_turn","usage":{"input_tokens":300,"output_tokens":200}},"timestamp":%q}
`, stamp(-48*time.Hour), stamp(-48*time.Hour+3*time.Second))
	log := filepath.Join(logs, "11111111-1111-4111-8111-111111111111.jsonl")
	if err := os.WriteFile(log, []byte(lines), 0o600); err != nil {
		t.Fatal(err)
	}

	// Choices: Claude Code's local history allowed, Gemini's refused where it is offered, project names off.
	i.run("", "consent", "init", "--json")
	var facts savedConsent
	i.json(&facts, "", "consent", "--json")
	deny := []string{}
	for _, scope := range facts.Scopes {
		if scope.Scope == consent.ScopeGeminiLocalHistory {
			deny = append(deny, scope.Scope)
		}
	}
	request, err := json.Marshal(map[string]any{"requestId": "00000000-0000-4000-8000-000000000001",
		"expectStoreEpoch": facts.StoreEpoch, "expectGeneration": facts.Generation, "consentTextVersion": consent.TextVersion,
		"allow": []string{consent.ScopeClaudeLocalHistory}, "deny": deny, "keychain": map[string]string{}})
	if err != nil {
		t.Fatal(err)
	}
	var granted struct {
		Committed bool `json:"committed"`
	}
	raw := i.run(string(request), "consent", "grant", "--json")
	if err := json.Unmarshal(raw, &granted); err != nil {
		t.Fatal(err)
	}
	if !granted.Committed {
		t.Fatalf("the release did not save the choice: %s", raw)
	}
	i.run("", "project-labels", "off")
	// A declared plan, unless the profile already has its own.
	if _, err := os.Stat(filepath.Join(os.Getenv("MODELPLAN_PROFILE_ROOT"), "engine", "config", "local.json")); os.IsNotExist(err) {
		i.run("", "declare", "claude-max-20x")
	}

	// Quota and records: what Claude Code's status line reports, and the usage in the logs.
	i.run(fmt.Sprintf(`{"session_id":"invented","model":{"id":"claude-sonnet-4-5"},"rate_limits":{"five_hour":{"used_percentage":25,"resets_at":%d},"seven_day":{"used_percentage":40,"resets_at":%d}}}`,
		time.Now().Add(2*time.Hour).Unix(), time.Now().Add(72*time.Hour).Unix()), "statusline", "--offline")
	i.run("", "history", "--import", "--json", "--offline")
	// The logs go: what is left of them is what the release recorded.
	if err := os.Remove(log); err != nil {
		t.Fatal(err)
	}
}

// saved reads what the installed program says is saved. Keys start with "choice:", "quota:" or "record:".
func saved(t *testing.T, i *installation) map[string]string {
	t.Helper()
	got := map[string]string{}

	var facts savedConsent
	i.json(&facts, "", "consent", "--json")
	got["choice: consent store"], got["choice: privacy mode"] = facts.StoreEpoch, facts.Mode
	for _, tool := range facts.Tools {
		got["choice: tool "+tool.ID] = fmt.Sprintf("allowed=%t backend=%s keychain=%s", tool.Allowed, tool.Backend, tool.Keychain)
	}
	for _, scope := range facts.Scopes {
		keychain := ""
		if scope.Keychain != nil {
			keychain = *scope.Keychain
		}
		got["choice: scope "+scope.Scope] = fmt.Sprintf("%s keychain=%s", scope.State, keychain)
	}
	var labels struct {
		On *bool `json:"projectLabels"`
	}
	i.json(&labels, "", "project-labels", "status", "--json")
	if labels.On == nil {
		t.Fatal("project-labels status carries no choice")
	}
	got["choice: project names"] = strconv.FormatBool(*labels.On)

	var read struct {
		Accounts []struct {
			Source     string `json:"source"`
			Plan       string `json:"plan"`
			ObservedAt string `json:"observedAt"`
			Windows    []struct {
				Kind        string   `json:"kind"`
				UsedPercent *float64 `json:"usedPercent"`
				ResetsAt    string   `json:"resetsAt"`
				ObservedAt  string   `json:"observedAt"`
			} `json:"windows"`
		} `json:"accounts"`
	}
	i.json(&read, "", "quota", "--json", "--offline")
	for _, account := range read.Accounts {
		name := account.Source
		// A plan the user wrote down is a choice; every other account is a reading.
		if account.Source == "user" {
			got["choice: declared plan "+account.Plan] = "declared"
			name += " " + account.Plan
		} else {
			got["quota: "+name] = fmt.Sprintf("plan=%s read=%s", account.Plan, account.ObservedAt)
		}
		for _, w := range account.Windows {
			used := "unknown"
			if w.UsedPercent != nil {
				used = strconv.FormatFloat(*w.UsedPercent, 'f', -1, 64)
			}
			got["quota: "+name+" "+w.Kind] = fmt.Sprintf("used=%s resets=%s read=%s", used, w.ResetsAt, w.ObservedAt)
		}
	}

	var history struct {
		Cycles []struct {
			Source    string  `json:"source"`
			Plan      string  `json:"plan"`
			Kind      string  `json:"kind"`
			ResetsAt  string  `json:"resetsAt"`
			FirstAt   string  `json:"firstAt"`
			FirstUsed float64 `json:"firstUsed"`
			LastUsed  float64 `json:"lastUsed"`
			LastAt    string  `json:"lastAt"`
		} `json:"cycles"`
	}
	i.json(&history, "", "history", "--json", "--offline")
	for _, c := range history.Cycles {
		// One window can hold two records, one per plan the readings named.
		got[fmt.Sprintf("record: window %s %s %s until %s from %s", c.Source, c.Plan, c.Kind, c.ResetsAt, c.FirstAt)] =
			fmt.Sprintf("used %g to %g, last %s", c.FirstUsed, c.LastUsed, c.LastAt)
	}
	// The imported usage, as Settings asks for it.
	// Offline: no provider is asked, so both programs report only what is saved.
	app := startQueryBinaryCapsArgs(t, i.program, []string{"consent", "history"}, "--offline")
	var imported wire.Envelope[wire.HistoryImportStatus]
	usedProfileResult(t, app, "history/import_status", map[string]any{}, &imported)
	app.in.Close()
	for _, c := range imported.Data.Coverage {
		if c.Rows > 0 {
			got["record: imported "+c.Source] = fmt.Sprintf("%d rows from %s", c.Rows, c.From)
		}
	}
	return got
}

// lost lists what was there before the update and is gone or different after it. More is allowed.
func lost(before, after map[string]string) (lines []string) {
	for _, key := range slices.Sorted(maps.Keys(before)) {
		switch now, ok := after[key]; {
		case !ok:
			lines = append(lines, fmt.Sprintf("%s: was %q, gone after the update", key, before[key]))
		case now != before[key]:
			lines = append(lines, fmt.Sprintf("%s: was %q, is %q after the update", key, before[key], now))
		}
	}
	return lines
}

// usedByTheRelease writes a profile, installs the release over it, uses it and reports what it saved.
func usedByTheRelease(t *testing.T, u update, name string) (*installation, map[string]string) {
	t.Helper()
	enterUsedProfile(t, name)
	i := &installation{t: t, program: filepath.Join(t.TempDir(), "modelplan")}
	i.install(u.previous)
	useAsBefore(t, i)
	before := saved(t, i)
	// A release that saved nothing would let any update pass.
	for _, prefix := range []string{"choice: scope " + consent.ScopeClaudeLocalHistory, "choice: project names",
		"quota: claude-code", "record: window claude-code", "record: imported claude-code"} {
		if !slices.ContainsFunc(slices.Collect(maps.Keys(before)), func(key string) bool { return strings.HasPrefix(key, prefix) }) {
			t.Fatalf("the release left no %q: %v", prefix, before)
		}
	}
	return i, before
}

func TestUpdateFromTheLastRelease(t *testing.T) {
	u := updateUnderTest(t)
	names, err := usedprofile.Names(filepath.Join("../../..", usedprofile.Dir))
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range names {
		t.Run(name, func(t *testing.T) {
			i, before := usedByTheRelease(t, u, name)
			i.install(u.current)
			for _, line := range lost(before, saved(t, i)) {
				t.Error(line)
			}
		})
	}
}

// dropSaved removes one entry from a saved file, as an update that forgot it would.
func dropSaved(t *testing.T, path string, drop func(map[string]any) bool) {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var stored map[string]any
	if err := json.Unmarshal(b, &stored); err != nil {
		t.Fatal(err)
	}
	if !drop(stored) {
		t.Fatalf("%s holds no such choice: %s", path, b)
	}
	if b, err = json.Marshal(stored); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, b, 0o600); err != nil {
		t.Fatal(err)
	}
}

// The comparison above must notice a saved choice that is dropped: each kind is removed on purpose after the
// update, and the update test's own comparison has to name it.
func TestUpdateNoticesADroppedChoice(t *testing.T) {
	u := updateUnderTest(t)
	for _, c := range []struct {
		choice, file string
		drop         func(map[string]any) bool
	}{
		{"choice: scope " + consent.ScopeGeminiAccountUsageSavedLogin, "consent.json", func(stored map[string]any) bool {
			scopes, _ := stored["scopes"].(map[string]any)
			_, ok := scopes[consent.ScopeGeminiAccountUsageSavedLogin]
			delete(scopes, consent.ScopeGeminiAccountUsageSavedLogin)
			return ok
		}},
		{"choice: project names", "project-labels.json", func(stored map[string]any) bool {
			ok := len(stored) > 0
			clear(stored)
			stored["schemaVersion"], stored["projectLabels"] = 1, true
			return ok
		}},
		{"choice: declared plan claude-max-20x", "local.json", func(stored map[string]any) bool {
			plans, _ := stored["plans"].([]any)
			stored["plans"] = []any{}
			return len(plans) > 0
		}},
	} {
		t.Run(c.file, func(t *testing.T) {
			i, before := usedByTheRelease(t, u, "older-version-settings")
			i.install(u.current)
			dropSaved(t, filepath.Join(os.Getenv("MODELPLAN_PROFILE_ROOT"), "engine", "config", c.file), c.drop)
			noticed := lost(before, saved(t, i))
			if !slices.ContainsFunc(noticed, func(line string) bool { return strings.HasPrefix(line, c.choice+":") }) {
				t.Fatalf("dropping it went unnoticed (%s): %v", c.choice, noticed)
			}
		})
	}
}
