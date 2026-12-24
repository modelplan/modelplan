// SPDX-License-Identifier: MIT

package usedprofile_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/testenv"
	"github.com/modelplan/modelplan/cli/internal/usedprofile"
)

const profiles = "../../../" + usedprofile.Dir

// network stands in for every provider: it answers what a test says and records the rest as refused.
type network struct {
	answer func(*http.Request) (int, string)
	hosts  []string
}

func (n *network) RoundTrip(request *http.Request) (*http.Response, error) {
	n.hosts = append(n.hosts, request.URL.Host)
	if n.answer != nil {
		if status, body := n.answer(request); status != 0 {
			return &http.Response{StatusCode: status, Status: http.StatusText(status), Header: http.Header{},
				Body: io.NopCloser(strings.NewReader(body)), Request: request}, nil
		}
	}
	return nil, errors.New("no network in this test")
}

// ReaderSingleAttempt: the readers accept a stand-in network only when it never retries.
func (n *network) ReaderSingleAttempt() {}

type session struct {
	t       *testing.T
	root    string
	paths   func() quota.Paths
	network *network
	now     time.Time
}

// enter writes a profile and points this test's environment and network at it.
func enter(t *testing.T, name string) (*usedprofile.Profile, *session) {
	t.Helper()
	profile, err := usedprofile.Load(profiles, name)
	if err != nil {
		t.Fatal(err)
	}
	testenv.IsolateHome(t)
	s := &session{t: t, root: t.TempDir(), network: &network{}, now: time.Now()}
	if s.root, err = filepath.EvalSymlinks(s.root); err != nil {
		t.Fatal(err)
	}
	env, err := profile.Write(s.root, s.now)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"MODELPLAN_CACHE", "MODELPLAN_HISTORY", "MODELPLAN_READERS", "MODELPLAN_NATIVE",
		"MODELPLAN_KIRO", "GROK_HOME", "GEMINI_CLI_HOME", "CLAUDE_CODE_SESSION_ID", "Z_AI_API_KEY", "ZAI_API_KEY"} {
		t.Setenv(name, "")
	}
	for name, value := range env {
		t.Setenv(name, value)
	}
	old := http.DefaultTransport
	http.DefaultTransport = s.network
	t.Cleanup(func() { http.DefaultTransport = old })
	cache := filepath.Join(env["MODELPLAN_PROFILE_ROOT"], "engine", "cache")
	s.paths = func() quota.Paths { return quota.ProductionPaths(cache, "1.0.0") }
	return profile, s
}

// read runs one automatic refresh of the providers, an hour after the one before.
func (s *session) read(providers ...string) {
	s.now = s.now.Add(time.Hour)
	// A failed reading is published as a failure, not returned as an error.
	_ = quota.RefreshNativeProviders(context.Background(), s.paths(), s.now, providers)
}

// startingReads runs n reads and counts those that started the fake tool.
func (s *session) startingReads(n int, provider string) (started int) {
	s.t.Helper()
	for range n {
		before := s.lines(provider + "-starts")
		s.read(provider)
		if s.lines(provider+"-starts") > before {
			started++
		}
	}
	return started
}

// lines counts the lines a fake tool wrote when it was started.
func (s *session) lines(name string) int {
	s.t.Helper()
	b, err := os.ReadFile(filepath.Join(s.root, name))
	if errors.Is(err, fs.ErrNotExist) {
		return 0
	}
	if err != nil {
		s.t.Fatal(err)
	}
	return strings.Count(string(b), "\n")
}

// scenarios drive the engine over a profile and count what the profile's "engine" expectations name.
var scenarios = map[string]func(*testing.T, *session) map[string]map[string]string{
	"installed-never-read": func(t *testing.T, s *session) map[string]map[string]string {
		return map[string]map[string]string{"kiro": {"readsThatStartedIt": strconv.Itoa(s.startingReads(8, "kiro"))}}
	},
	"installed-inside-another-app": func(t *testing.T, s *session) map[string]map[string]string {
		// Without this the answer "not run" would also come from a program that cannot run at all.
		_ = exec.Command(filepath.Join(s.root, "bin", "kiro-cli")).Run()
		if s.lines("kiro-starts") != 1 {
			t.Fatal("the launcher does not reach the program inside the other app")
		}
		ran := "no"
		if s.startingReads(1, "kiro") > 0 {
			ran = "yes"
		}
		return map[string]map[string]string{"kiro": {"ranProgramInsideAnotherApp": ran}}
	},
	"refused-glm-key": func(t *testing.T, s *session) map[string]map[string]string {
		var keys []string
		s.network.answer = func(r *http.Request) (int, string) {
			key := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
			switch {
			case r.URL.Host != "api.z.ai" || key == "":
				return 0, ""
			case !slices.Contains(keys, key):
				keys = append(keys, key)
			}
			if key == "invented-pasted-glm-key" {
				return http.StatusUnauthorized, "{}"
			}
			return http.StatusOK, `{"success":true,"code":200,"data":{"limits":[{"type":"TOKENS_LIMIT","unit":3,"number":5,"percentage":40}]}}`
		}
		s.read("zai")
		s.read("zai")
		used := ""
		for _, a := range quota.ReadPermitted(s.paths(), s.now.Add(time.Second)).Accounts {
			for _, w := range a.Windows {
				if w.UsedPercent != nil {
					used = strconv.FormatFloat(*w.UsedPercent, 'f', -1, 64)
				}
			}
		}
		return map[string]map[string]string{"zai": {"keysSent": strings.Join(keys, " "), "usedPercent": used}}
	},
	"older-version-settings": func(t *testing.T, s *session) map[string]map[string]string {
		old, err := os.ReadFile(consent.Path())
		if err != nil {
			t.Fatal(err)
		}
		upgraded, err := consent.EnsureStore(consent.Path())
		if err != nil {
			t.Fatal(err)
		}
		if upgraded.SchemaVersion != 2 {
			t.Fatalf("store is still schema %d", upgraded.SchemaVersion)
		}
		s.read("claude", "gemini")
		facts := map[string]map[string]string{}
		for _, tool := range []string{"claude", "gemini"} {
			allowed := "no"
			if upgraded.Tools[tool].Allowed {
				allowed = "yes"
			}
			facts[tool] = map[string]string{"allowedAfterUpgrade": allowed}
		}
		claudeRequests := 0
		for _, host := range s.network.hosts {
			if strings.HasSuffix(host, "anthropic.com") || strings.HasSuffix(host, "claude.ai") {
				claudeRequests++
			}
		}
		facts["claude"]["requests"] = strconv.Itoa(claudeRequests)
		// The allowed tool proves that reads ran at all.
		if !slices.ContainsFunc(s.network.hosts, func(host string) bool { return strings.HasSuffix(host, "googleapis.com") }) {
			t.Fatalf("the allowed Gemini read sent nothing: %v", s.network.hosts)
		}
		facts["gemini"]["oldStoreKept"] = "no"
		if kept, err := os.ReadFile(filepath.Join(filepath.Dir(consent.Path()), "consent.v1.bak")); err == nil && string(kept) == string(old) {
			facts["gemini"]["oldStoreKept"] = "yes"
		}
		return facts
	},
}

// What the engine does with a used profile over several reads: which programs it starts, which keys it sends
// and what an upgrade keeps. The expected counts are in the profiles.
func TestEngineOverUsedProfiles(t *testing.T) {
	// The expected states are those of a Linux run; on a Mac the readers would also turn to its Keychain.
	if runtime.GOOS != "linux" {
		t.Skip("used profiles run on Linux")
	}
	names, err := usedprofile.Names(profiles)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range names {
		profile, err := usedprofile.Load(profiles, name)
		if err != nil {
			t.Fatal(err)
		}
		expects := slices.ContainsFunc(profile.Expect, func(e usedprofile.Expectation) bool { return e.Surface == "engine" })
		if scenario := scenarios[name]; expects != (scenario != nil) {
			t.Errorf("%s: an engine expectation and its scenario go together", name)
		} else if scenario != nil {
			t.Run(name, func(t *testing.T) {
				profile, s := enter(t, name)
				views := usedprofile.Views{Engine: scenario(t, s)}
				for _, expectation := range profile.Expect {
					if expectation.Surface != "engine" {
						continue
					}
					got, err := views.Observe(expectation)
					if err != nil {
						t.Error(err)
						continue
					}
					wrong, waiting := expectation.Check(got)
					for _, line := range wrong {
						t.Error(line)
					}
					for _, line := range waiting {
						t.Log(line)
					}
				}
			})
		}
	}
}

type tableRow struct {
	ID string `json:"id"`
}

// The materializer itself: a profile that cannot be written as described fails, never silently writes less.
// A "quota:" table reference names a row of the shared state table; the Glance and widget tables of #3020
// are not in the repository yet.
func TestEveryUsedProfileWrites(t *testing.T) {
	names, err := usedprofile.Names(profiles)
	if err != nil {
		t.Fatal(err)
	}
	table, err := os.ReadFile("../../../desktop/tests/shared/states/quota.json")
	if err != nil {
		t.Fatal(err)
	}
	var rows []tableRow
	if err := json.Unmarshal(table, &rows); err != nil {
		t.Fatal(err)
	}
	for _, name := range names {
		profile, err := usedprofile.Load(profiles, name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := profile.Write(t.TempDir(), time.Now()); err != nil {
			t.Error(err)
		}
		for _, e := range profile.Expect {
			source, id, _ := strings.Cut(e.Table, ":")
			switch {
			case source == "quota" && slices.Contains(rows, tableRow{ID: id}):
			case (source == "glance" || source == "widget" || source == "issue") && id != "":
			default:
				t.Errorf("%s: %s %s names no table row: %q", name, e.Surface, e.Row, e.Table)
			}
		}
	}
}
