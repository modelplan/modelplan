// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// D507 step 2: routes.registry.json is the one authority per native reader route. These tests are its
// schema: every route a native reader can take has an entry, and a pilot entry is complete (one pinned
// upstream authority with its licence, file paths and line ranges, the replay that guards it, each custom
// behaviour with its coverage or privacy gap, and whether the upstream parser can run as an oracle).

type routeRegistry struct {
	Schema   string          `json:"schema"`
	Decision string          `json:"decision"`
	Note     string          `json:"note"`
	Routes   []registryRoute `json:"routes"`
}

type registryRoute struct {
	ID             string              `json:"id"`
	Reader         string              `json:"reader"`
	Scope          string              `json:"scope"`
	ConfigSource   string              `json:"configSource,omitempty"`
	Status         string              `json:"status"`
	Summary        string              `json:"summary,omitempty"`
	Note           string              `json:"note,omitempty"`
	Upstream       []string            `json:"upstream,omitempty"`
	Ours           []registryFile      `json:"ours,omitempty"`
	Authority      *registryReference  `json:"authority,omitempty"`
	AlsoCovered    []registryReference `json:"alsoCovered,omitempty"`
	Custom         []registryCustom    `json:"custom,omitempty"`
	OpenDeviations []registryDeviation `json:"openDeviations,omitempty"`
	Replay         *struct {
		Command string   `json:"command"`
		Cases   []string `json:"cases"`
	} `json:"replay,omitempty"`
	Activity *registryActivity `json:"activity,omitempty"`
	Reuse    *struct {
		Verdict string `json:"verdict"`
		Runtime string `json:"runtime"`
		IO      string `json:"io"`
		Note    string `json:"note"`
	} `json:"reuse,omitempty"`
}

type registryFile struct {
	Path   string `json:"path"`
	Lines  string `json:"lines"`
	Covers string `json:"covers"`
}

type registryReference struct {
	App     string         `json:"app"`
	Repo    string         `json:"repo"`
	Commit  string         `json:"commit"`
	Licence string         `json:"licence"`
	Files   []registryFile `json:"files"`
}

type registryCustom struct {
	Behaviour string `json:"behaviour"`
	Gap       string `json:"gap"`
	Reason    string `json:"reason"`
	Ours      string `json:"ours"`
}

// registryActivity declares a route's live activity signal (D521): which tool's signal, its kind,
// the reference it ports, and either our gate and parser with the end-to-end replay that runs from
// the route's own reading to the row the widget and cockpit project, or why it is not read yet.
type registryActivity struct {
	Tool        string            `json:"tool"`
	Signal      string            `json:"signal"`
	Implemented bool              `json:"implemented"`
	Authority   registryReference `json:"authority"`
	Ours        []registryFile    `json:"ours,omitempty"`
	Replay      string            `json:"replay,omitempty"`
	Missing     string            `json:"missing,omitempty"`
}

type registryDeviation struct {
	Behaviour string `json:"behaviour"`
	Where     string `json:"where"`
	Decide    string `json:"decide"`
}

// The reference panel (owner D239, reference-watch.conf) and the licences an authority may carry.
var registryPanel = map[string]string{"CodexBar": "steipete/CodexBar", "Pulse": "qunqin24/Pulse", "Token Monitor": "Javis603/token-monitor", "ccusage": "ccusage/ccusage", "Tokei": "cclank/tokei"}
var registryLicences = map[string]bool{"MIT": true, "Apache-2.0": true}

var (
	registryID    = regexp.MustCompile(`^[a-z0-9]+\.[a-z0-9_]+$`)
	registrySHA   = regexp.MustCompile(`^[0-9a-f]{40}$`)
	registryLines = regexp.MustCompile(`^([1-9][0-9]*)(-([1-9][0-9]*))?$`)
	registryOurs  = regexp.MustCompile(`^cli/internal/[a-z0-9_/]+\.go:[1-9][0-9]*$`)
)

func loadRouteRegistry(t *testing.T) routeRegistry {
	t.Helper()
	b, err := os.ReadFile("routes.registry.json")
	if err != nil {
		t.Fatal(err)
	}
	var r routeRegistry
	dec := json.NewDecoder(strings.NewReader(string(b)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&r); err != nil {
		t.Fatalf("routes.registry.json: %v", err)
	}
	if r.Schema != "modelplan-route-registry/1" || r.Decision != "D507" || len(r.Routes) == 0 {
		t.Fatalf("schema %q decision %q routes %d", r.Schema, r.Decision, len(r.Routes))
	}
	return r
}

func checkRegistryFiles(t *testing.T, where string, files []registryFile, repoRelative bool) {
	t.Helper()
	if len(files) == 0 {
		t.Errorf("%s: no files", where)
	}
	for _, f := range files {
		m := registryLines.FindStringSubmatch(f.Lines)
		if f.Path == "" || strings.HasPrefix(f.Path, "/") || strings.Contains(f.Path, "..") || m == nil || f.Covers == "" {
			t.Errorf("%s: file %+v needs a relative path, a line or line range and what it covers", where, f)
			continue
		}
		if from, _ := strconv.Atoi(m[1]); m[3] != "" && atoiOr(m[3]) < from {
			t.Errorf("%s: %s lines %s run backwards", where, f.Path, f.Lines)
		}
		if repoRelative {
			if _, err := os.Stat(filepath.Join("..", "..", "..", f.Path)); err != nil {
				t.Errorf("%s: %s is not in this repository", where, f.Path)
			}
		}
	}
}

func atoiOr(s string) int { n, _ := strconv.Atoi(s); return n }

func checkRegistryReference(t *testing.T, where string, a registryReference) {
	t.Helper()
	if registryPanel[a.App] == "" || registryPanel[a.App] != a.Repo {
		t.Errorf("%s: %s (%s) is not a reference-panel app and repo", where, a.App, a.Repo)
	}
	if !registrySHA.MatchString(a.Commit) {
		t.Errorf("%s: %s pin %q is not a full commit", where, a.App, a.Commit)
	}
	if !registryLicences[a.Licence] {
		t.Errorf("%s: %s licence %q at the pin is not one we can port from", where, a.App, a.Licence)
	}
	checkRegistryFiles(t, where+" "+a.App, a.Files, false)
}

func TestD507RouteRegistrySchema(t *testing.T) {
	reg := loadRouteRegistry(t)
	seen := map[string]bool{}
	cases := map[string][]string{}
	for _, c := range loadReplayCases(t) {
		cases[c.Route] = append(cases[c.Route], filepath.ToSlash(filepath.Join("testdata", "replay", c.Route, c.ID+".json")))
	}
	for _, r := range reg.Routes {
		where := r.ID
		if !registryID.MatchString(r.ID) || seen[r.ID] {
			t.Errorf("%s: route id must be unique <tool>.<route>", where)
		}
		seen[r.ID] = true
		if nativeReaders[r.Reader] == nil {
			t.Errorf("%s: reader %q is not a native reader", where, r.Reader)
		}
		d, ok := consent.Definition(r.Scope)
		// A local-history route (status "local", D542) is the one place a Local scope is registered.
		if !ok || d.Tool != r.Reader || (d.Class == consent.Local) != (r.Status == "local") || d.Requires != "" {
			t.Errorf("%s: scope %q is not an account-usage or runtime scope of %s", where, r.Scope, r.Reader)
		}
		switch r.Status {
		case "unmigrated":
			if r.Note == "" || r.Replay != nil {
				t.Errorf("%s: an unmigrated route carries a note and no replay yet", where)
			}
			// The per-tool table (2026-12-02) may name the primary before the route migrates: the pin, licence and file are
			// checked like a pilot's, but line ranges wait for the migration.
			if a := r.Authority; a != nil {
				if registryPanel[a.App] == "" || registryPanel[a.App] != a.Repo || !registrySHA.MatchString(a.Commit) || !registryLicences[a.Licence] || len(a.Files) == 0 {
					t.Errorf("%s: unmigrated authority %s needs a panel app and repo, a full commit, a licence we can port from and files", where, a.App)
				}
				for _, f := range a.Files {
					if f.Path == "" || strings.HasPrefix(f.Path, "/") || strings.Contains(f.Path, "..") || f.Covers == "" {
						t.Errorf("%s: authority file %+v needs a relative path and what it covers", where, f)
					}
				}
			}
			for _, app := range r.Upstream {
				if registryPanel[app] == "" {
					t.Errorf("%s: upstream %q is not a reference-panel app", where, app)
				}
			}
			continue
		case "local":
			checkLocalRoute(t, r, where)
			continue
		case "pilot":
		default:
			t.Errorf("%s: status %q", where, r.Status)
			continue
		}
		if r.Summary == "" || len(r.Ours) == 0 || r.Authority == nil || r.Replay == nil || r.Reuse == nil {
			t.Errorf("%s: a pilot route needs summary, ours, authority, replay and reuse", where)
			continue
		}
		checkRegistryFiles(t, where+" ours", r.Ours, true)
		checkRegistryReference(t, where+" authority", *r.Authority)
		for _, a := range r.AlsoCovered {
			checkRegistryReference(t, where+" alsoCovered", a)
		}
		for _, c := range r.Custom {
			// D507: custom behaviour must name the coverage or privacy gap that justifies it.
			if (c.Gap != "no_coverage" && c.Gap != "privacy") || c.Behaviour == "" || c.Reason == "" || !registryOurs.MatchString(c.Ours) {
				t.Errorf("%s: custom %+v needs behaviour, gap no_coverage|privacy, reason and ours <file>:<line>", where, c)
			}
		}
		for _, d := range r.OpenDeviations {
			if d.Behaviour == "" || d.Decide == "" || !registryOurs.MatchString(d.Where) {
				t.Errorf("%s: open deviation %+v needs behaviour, where <file>:<line> and what decides it", where, d)
			}
		}
		if !strings.Contains(r.Replay.Command, "-run 'TestD507RouteReplays/"+r.ID+"/'") {
			t.Errorf("%s: replay command %q does not run this route's replays", where, r.Replay.Command)
		}
		if len(r.Replay.Cases) == 0 || strings.Join(r.Replay.Cases, ",") != strings.Join(cases[r.ID], ",") {
			t.Errorf("%s: replay cases %v, on disk %v", where, r.Replay.Cases, cases[r.ID])
		}
		if (r.Reuse.Verdict != "reuse_as_oracle" && r.Reuse.Verdict != "port") || r.Reuse.Runtime == "" || r.Reuse.IO == "" {
			t.Errorf("%s: reuse %+v needs verdict reuse_as_oracle|port, runtime and io", where, *r.Reuse)
		}
	}
	for route := range cases {
		if !seen[route] {
			t.Errorf("replay route %s has no registry entry", route)
		}
	}
}

// A local-history route is a pilot without the quota replay harness: its authority is pinned like a
// pilot's and its replay is the named Go tests, which must exist in the localusage package.
func checkLocalRoute(t *testing.T, r registryRoute, where string) {
	t.Helper()
	if r.Summary == "" || len(r.Ours) == 0 || r.Authority == nil || r.Replay == nil || r.Reuse == nil || len(r.Custom) == 0 {
		t.Errorf("%s: a local route needs summary, ours, authority, custom, replay and reuse", where)
		return
	}
	checkRegistryFiles(t, where+" ours", r.Ours, true)
	checkRegistryReference(t, where+" authority", *r.Authority)
	for _, c := range r.Custom {
		if (c.Gap != "no_coverage" && c.Gap != "privacy") || c.Behaviour == "" || c.Reason == "" || !registryOurs.MatchString(c.Ours) {
			t.Errorf("%s: custom %+v needs behaviour, gap, reason and ours <file>:<line>", where, c)
		}
	}
	if !strings.HasPrefix(r.Replay.Command, "cd cli && go test ./internal/localusage -run '") || len(r.Replay.Cases) == 0 {
		t.Errorf("%s: replay command %q or cases %v", where, r.Replay.Command, r.Replay.Cases)
	}
	var source strings.Builder
	tests, _ := filepath.Glob(filepath.Join("..", "localusage", "*_test.go"))
	for _, f := range tests {
		b, _ := os.ReadFile(f)
		source.Write(b)
	}
	for _, name := range r.Replay.Cases {
		if !strings.Contains(source.String(), "func "+name+"(t *testing.T)") || !strings.HasPrefix(name, "TestAntigravity") || !strings.Contains(r.Replay.Command, "-run 'TestAntigravity'") {
			t.Errorf("%s: replay case %s is not a test in the localusage package under the replay command", where, name)
		}
	}
	if r.Reuse.Verdict != "port" || r.Reuse.Runtime == "" || r.Reuse.IO == "" {
		t.Errorf("%s: reuse %+v", where, *r.Reuse)
	}
}

// Every route a native reader can take has a registry entry: each of its account-usage and runtime scopes,
// and for the pilot (D507) each ZCode config source and both Antigravity discovery routes.
func TestD507EveryNativeReaderRouteHasARegistryEntry(t *testing.T) {
	reg := loadRouteRegistry(t)
	byScope := map[string]bool{}
	pilot := map[string]bool{}
	sources := map[string]string{}
	for _, r := range reg.Routes {
		byScope[r.Reader+" "+r.Scope] = true
		if r.Status == "pilot" {
			pilot[r.ID] = true
		}
		if r.Reader == "zai" && r.ConfigSource != "" {
			sources[r.ConfigSource] = r.Status
		}
	}
	for provider := range nativeReaders {
		scopes := 0
		for _, d := range consent.Definitions() {
			if d.Tool != provider || d.Class == consent.Local || d.Requires != "" {
				continue
			}
			scopes++
			if !byScope[provider+" "+d.ID] {
				t.Errorf("native reader %s route %s has no registry entry", provider, d.ID)
			}
		}
		if scopes == 0 {
			t.Errorf("native reader %s has no account-usage or runtime scope", provider)
		}
	}
	for _, id := range []string{"antigravity.local_history"} {
		found := false
		for _, r := range reg.Routes {
			found = found || (r.ID == id && r.Status == "local" && r.Scope == id)
		}
		if !found {
			t.Errorf("local-history route %s has no registry entry", id)
		}
	}
	for _, s := range []string{"zcode", zcodeLoginTool, "claude-code", "env", "manual"} {
		if sources[s] == "" {
			t.Errorf("zai config source %s has no registry entry", s)
		}
	}
	if sources["zcode"] != "pilot" || sources[zcodeLoginTool] != "pilot" || !pilot["antigravity.hub"] || !pilot["antigravity.language_server"] {
		t.Error("the D507 pilot routes (ZCode provider-file key and sign-in, Antigravity hub and language server) must be pinned")
	}
}

// The shape check rejects synthetic values that drift from the capture.
func TestD507ReplayShapeMatcherRejectsDrift(t *testing.T) {
	clock := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
	shape := map[string]any{"g": []any{map[string]any{"displayName": "Gemini Models", "f": 0.5, "n": 1.0, "resetTime": "3600s"}},
		"store": []any{map[string]any{"$key": "account:<id>:api-key", "$value": "enc:v1"}}}
	good := `{"g":[{"displayName":"Gemini Models","f":0.25,"n":3,"resetTime":"2026-11-30T13:00:00Z","dropped":"x"}],"store":{"account:u1:api-key":"enc:v1:abc"}}`
	var errs []string
	var v any
	_ = json.Unmarshal([]byte(good), &v)
	replayShapeMatch("doc", shape, v, clock, &errs)
	if len(errs) != 0 {
		t.Fatalf("a faithful fill was rejected: %v", errs)
	}
	for _, bad := range []string{
		`{"g":[{"displayName":"Gemini","f":0.25,"n":3,"resetTime":"2026-11-30T13:00:00Z"}],"store":{"account:u1:api-key":"enc:v1:abc"}}`,
		`{"g":[{"displayName":"Gemini Models","f":1,"n":3,"resetTime":"2026-11-30T13:00:00Z"}],"store":{"account:u1:api-key":"enc:v1:abc"}}`,
		`{"g":[{"displayName":"Gemini Models","f":0.25,"n":3,"resetTime":"2026-11-30T14:00:00Z"}],"store":{"account:u1:api-key":"enc:v1:abc"}}`,
		`{"g":[{"displayName":"Gemini Models","f":0.25,"n":3}],"store":{"account:u1:api-key":"enc:v1:abc"}}`,
		`{"g":[{"displayName":"Gemini Models","f":0.25,"n":3,"resetTime":"2026-11-30T13:00:00Z"}],"store":{"account:u1:x:api-key":"enc:v1:abc"}}`,
		`{"g":[{"displayName":"Gemini Models","f":0.25,"n":3,"resetTime":"2026-11-30T13:00:00Z"}],"store":{"account:u1:api-key":"plain"}}`,
	} {
		errs = nil
		_ = json.Unmarshal([]byte(bad), &v)
		replayShapeMatch("doc", shape, v, clock, &errs)
		if len(errs) == 0 {
			t.Errorf("drift accepted: %s", bad)
		}
	}
}

// D521 / b11-owner-4: every migrated route (pilot or local) declares its activity signal here, the
// one registry, so a route with no activity path fails this check. An implemented signal names the
// same tool, kind and reference file as speed.ActivitySignals, our gate and parser, and a replay
// subtest for exactly this route; one not read yet says why.
func TestD507EveryRouteDeclaresItsActivity(t *testing.T) {
	reg := loadRouteRegistry(t)
	var source strings.Builder
	tests, _ := filepath.Glob("*_test.go")
	for _, f := range tests {
		b, _ := os.ReadFile(f)
		source.Write(b)
	}
	for _, r := range reg.Routes {
		if r.Status != "pilot" && r.Status != "local" {
			continue
		}
		where := r.ID + " activity"
		a := r.Activity
		if a == nil {
			t.Errorf("%s: route declares no activity signal (D521)", r.ID)
			continue
		}
		var signal *speed.ActivitySignal
		for i := range speed.ActivitySignals {
			if speed.ActivitySignals[i].Tool == a.Tool {
				signal = &speed.ActivitySignals[i]
			}
		}
		if signal == nil || signal.Kind != a.Signal || signal.Implemented != a.Implemented {
			t.Errorf("%s: %s/%s implemented=%v does not match speed.ActivitySignals %+v", where, a.Tool, a.Signal, a.Implemented, signal)
			continue
		}
		checkRegistryReference(t, where+" authority", a.Authority)
		cited := false
		for _, f := range a.Authority.Files {
			m := registryLines.FindStringSubmatch(f.Lines)
			if m == nil {
				continue // reported by checkRegistryReference
			}
			from, to := atoiOr(m[1]), atoiOr(m[1])
			if m[3] != "" {
				to = atoiOr(m[3])
			}
			for line := from; line <= to; line++ {
				cited = cited || len(a.Authority.Commit) >= 7 && signal.Reference == fmt.Sprintf("%s@%s %s:%d", a.Authority.App, a.Authority.Commit[:7], f.Path, line)
			}
		}
		if !cited {
			t.Errorf("%s: authority does not cover the declared reference %q", where, signal.Reference)
		}
		if !a.Implemented {
			if a.Missing == "" || a.Replay != "" || len(a.Ours) != 0 {
				t.Errorf("%s: a signal not read yet says why and names no code or replay", where)
			}
			continue
		}
		checkRegistryFiles(t, where+" ours", a.Ours, true)
		test, sub, _ := strings.Cut(a.Replay, "/")
		if sub != r.ID || !strings.Contains(source.String(), "func "+test+"(t *testing.T)") || !strings.Contains(source.String(), strconv.Quote(r.ID)) {
			t.Errorf("%s: replay %q is not a subtest of this package for this route", where, a.Replay)
		}
	}
}
