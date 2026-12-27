// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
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
	// Selections (D507 amendment, owner 2026-12-04, row D563): one per shipped provider; see registrySelection.
	Selections []registrySelection `json:"selections"`
	// Rhythm (#3166): when the saved-login readers read again; see registryRhythm.
	Rhythm                *registryRhythm `json:"rhythm"`
	SupplementaryJourneys []struct {
		Reader string
		Scope  string
		registryJourneyCase
	} `json:"supplementaryJourneys"`
}

// registrySelection pins a provider's SOURCE SELECTION: which routes are tried in what order, which failure classes move
// to the next route and which stop the read, the reference apps' selection functions (body hash at the pinned commit,
// compared with upstream by scripts/route-selectors.mjs), our function that implements it, the tests that guard the order,
// and every way ours is narrower than the reference, each with the decision row that allows it.
type registrySelection struct {
	Provider string `json:"provider"`
	// Choice: which reading is shown when the provider has two (#3166).
	Choice     string   `json:"choice"`
	Order      []string `json:"order"`
	FallbackOn []string `json:"fallbackOn"`
	StopOn     []string `json:"stopOn"`
	Ours       struct {
		Path   string `json:"path"`
		Symbol string `json:"symbol"`
		Covers string `json:"covers"`
	} `json:"ours"`
	Guards      []string             `json:"guards"`
	Authority   *selectionReference  `json:"authority"`
	AlsoCovered []selectionReference `json:"alsoCovered"`
	NoAuthority string               `json:"noAuthority,omitempty"`
	MapTool     string               `json:"mapTool,omitempty"`
	Deviations  []struct {
		Behaviour string `json:"behaviour"`
		Reason    string `json:"reason"`
		Decision  string `json:"decision"`
	} `json:"deviations"`
}

// registryRhythm pins the one read rhythm: the reference function, ours, the tests that show we comply
// and each difference. scripts/route-selectors.mjs compares the pinned bodies with upstream weekly.
type registryRhythm struct {
	Providers []string `json:"providers"`
	Ours      struct {
		Path   string `json:"path"`
		Symbol string `json:"symbol"`
		Covers string `json:"covers"`
	} `json:"ours"`
	Guards      []string             `json:"guards"`
	Authority   *selectionReference  `json:"authority"`
	AlsoCovered []selectionReference `json:"alsoCovered"`
	Deviations  []struct {
		Behaviour string `json:"behaviour"`
		Reason    string `json:"reason"`
		Decision  string `json:"decision"`
	} `json:"deviations"`
}

type selectionReference struct {
	App       string `json:"app"`
	Repo      string `json:"repo"`
	Commit    string `json:"commit"`
	Licence   string `json:"licence"`
	Functions []struct {
		Path     string `json:"path"`
		Symbol   string `json:"symbol"`
		Lines    string `json:"lines"`
		BodyHash string `json:"bodyHash"`
	} `json:"functions"`
}

type registryJourneyCase struct {
	Fixture          string
	RemainingPercent *float64
	Remaining        map[string]float64
	Steps            []struct {
		Answer           string
		State            string
		RemainingPercent *float64
		Remaining        map[string]float64
		LastFailure      string
		NewSignIn        bool
		WithheldOnStart  bool
		Fallback         bool
		Keychain         string
		SettingsReason   string
	}
	// #3099: a reading from local files, and the steps a route does not have, each with why.
	Local        bool
	NoAccount    bool
	RefusedFirst bool
	Omitted      map[string]string
	// #3422: where the journey of an optional route is checked. A required one needs every surface and names none.
	Surfaces []string
}

type registryRoute struct {
	Journey struct {
		Cases  []registryJourneyCase
		Reason string
		// Cases that only the Go journey runs; Reason names the issue that adds them to the native one.
		GoCases []registryJourneyCase
	} `json:"journey"`
	// #3147: whether a release candidate needs this route's journey case, or why it does not.
	Candidate *struct {
		Required bool   `json:"required"`
		Reason   string `json:"reason"`
	} `json:"candidate"`

	Contract struct {
		Symbol             string
		Inputs             []string
		AllowedDifferences []string
		Paths              []string
		Test               struct {
			Package string
			Name    string
			Subtest string
		}
	} `json:"contract"`

	ID                    string              `json:"id"`
	Reader                string              `json:"reader"`
	Adapter               string              `json:"adapter,omitempty"`
	Scope                 string              `json:"scope"`
	AdditionalPermissions []string            `json:"additionalPermissions,omitempty"`
	ConfigSource          string              `json:"configSource,omitempty"`
	Status                string              `json:"status"`
	Summary               string              `json:"summary,omitempty"`
	Note                  string              `json:"note,omitempty"`
	Upstream              []string            `json:"upstream,omitempty"`
	Ours                  []registryFile      `json:"ours,omitempty"`
	Authority             *registryReference  `json:"authority,omitempty"`
	AlsoCovered           []registryReference `json:"alsoCovered,omitempty"`
	Custom                []registryCustom    `json:"custom,omitempty"`
	OpenDeviations        []registryDeviation `json:"openDeviations,omitempty"`
	Replay                *struct {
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
	r, err := decodeRouteRegistry(string(b))
	if err != nil {
		t.Fatalf("routes.registry.json: %v", err)
	}
	if r.Schema != "modelplan-route-registry/1" || r.Decision != "D507" || len(r.Routes) == 0 {
		t.Fatalf("schema %q decision %q routes %d", r.Schema, r.Decision, len(r.Routes))
	}
	fillPrimaries(t, &r)
	return r
}

// decodeRouteRegistry refuses an unknown field, and surfaces that a journey may not name (#3422).
func decodeRouteRegistry(data string) (routeRegistry, error) {
	var r routeRegistry
	dec := json.NewDecoder(strings.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&r); err != nil {
		return r, err
	}
	check := func(id string, optional bool, c registryJourneyCase) error {
		if c.Surfaces != nil && !optional {
			return fmt.Errorf("%s: the journey %s needs every surface and names none", id, c.Fixture)
		}
		for _, s := range c.Surfaces {
			if s != "deck" && s != "glance" && s != "widget" {
				return fmt.Errorf("%s: the journey %s names the unknown surface %q", id, c.Fixture, s)
			}
		}
		return nil
	}
	for _, route := range r.Routes {
		optional := route.Candidate != nil && !route.Candidate.Required && strings.TrimSpace(route.Candidate.Reason) != ""
		for _, c := range route.Journey.Cases {
			if err := check(route.ID, optional, c); err != nil {
				return r, err
			}
		}
	}
	for _, j := range r.SupplementaryJourneys {
		if err := check(j.Scope, false, j.registryJourneyCase); err != nil {
			return r, err
		}
	}
	return r, nil
}

// te-audit-fast.spec.mjs reads the same example.
func TestIssue3422OnlyAnOptionalJourneyNamesItsSurfaces(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("testdata", "optional-journey.registry.json"))
	if err != nil {
		t.Fatal(err)
	}
	example := string(b)
	r, err := decodeRouteRegistry(example)
	if err != nil {
		t.Fatal(err)
	}
	var named []string
	for _, c := range r.Routes[0].Journey.Cases {
		named = append(named, strings.Join(c.Surfaces, "+"))
	}
	if got := strings.Join(named, ","); got != "deck+glance,glance+widget," {
		t.Errorf("the journeys name %q", got)
	}
	for change, want := range map[[2]string]string{
		{`"deck"`, `"dekc"`}:                      `names the unknown surface "dekc"`,
		{`"widget"`, `"Widget"`}:                  `names the unknown surface "Widget"`,
		{`"required": false`, `"required": true`}: "needs every surface and names none",
		{`"surfaces"`, `"surface"`}:               `unknown field "surface"`,
	} {
		changed := strings.Replace(example, change[0], change[1], 1)
		if _, err := decodeRouteRegistry(changed); changed == example || err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s for %s: error %v, want %q", change[1], change[0], err, want)
		}
	}
}

// fillPrimaries fills in the app and repository of each authority that names none: the primary is declared once, in
// scripts/merge-gates/reference-map.json (the tool's quota primary; its local primary for a local-history route).
// scripts/route-selectors.mjs withPrimaries does the same.
func fillPrimaries(t *testing.T, r *routeRegistry) {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("..", "..", "..", "scripts", "merge-gates", "reference-map.json"))
	if err != nil {
		t.Fatal(err)
	}
	var m struct {
		Repos map[string]string `json:"repos"`
		Tools []struct {
			Tool    string `json:"tool"`
			Aspects map[string]struct {
				Primary struct {
					App string `json:"app"`
				} `json:"primary"`
			} `json:"aspects"`
		} `json:"tools"`
	}
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatalf("reference-map.json: %v", err)
	}
	primary := func(tool, aspect string) (string, string) {
		for _, tl := range m.Tools {
			if tl.Tool == tool {
				app := tl.Aspects[aspect].Primary.App
				repo := strings.TrimPrefix(m.Repos[app], "https://github.com/")
				if app == "TokenMonitor" { // the registry spells it with a space
					app = "Token Monitor"
				}
				return app, repo
			}
		}
		return "", ""
	}
	tools := map[string]string{}
	for i := range r.Selections {
		s := &r.Selections[i]
		tool := s.Provider
		if s.MapTool != "" {
			tool = s.MapTool
		}
		tools[s.Provider] = tool
		if a := s.Authority; a != nil && a.App == "" {
			a.App, a.Repo = primary(tool, "quota")
		}
	}
	for i := range r.Routes {
		route := &r.Routes[i]
		aspect := "quota"
		if route.Status == "local" {
			aspect = "local"
		}
		if a := route.Authority; a != nil && a.App == "" {
			a.App, a.Repo = primary(tools[route.Reader], aspect)
		}
	}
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
		if c := r.Candidate; c == nil || c.Required == (strings.TrimSpace(c.Reason) != "") {
			t.Errorf("%s: candidate %+v must be required, or say why it is not", where, c)
		}
		if nativeReaders[r.Reader] == nil && r.Reader != "codex" {
			t.Errorf("%s: reader %q is not a native reader or Codex", where, r.Reader)
		}
		if r.Adapter != "" {
			adapter := readerAdapters[r.Adapter]
			if owner, owned := providers.Owner(r.ID); r.Adapter != r.Reader || adapter == nil || !providerDeclaresPermission(r.ID, r.Scope) || !owned || owner != r.Adapter {
				t.Errorf("%s: adapter %q does not implement scope %q", where, r.Adapter, r.Scope)
			}
		}
		d, ok := consent.Definition(r.Scope)
		// A local-history route (status "local", D542) is the one place a Local scope is registered; Codex's session logs
		// are its local layer (D35) and may be registered the same way.
		localRoute := r.Status == "local" || (r.ID == "codex.session_logs" && ok && d.Class == consent.Local)
		if !ok || d.Tool != r.Reader || (d.Class == consent.Local) != localRoute || d.Requires != "" {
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
				if registryPanel[a.App] == "" || registryPanel[a.App] != a.Repo || !registrySHA.MatchString(a.Commit) || (!registryLicences[a.Licence] && !(a.App == "Tokei" && a.Licence == "behavior-only")) || len(a.Files) == 0 {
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

// D521: the Codex rollout verdict (task start, tool call, tool output, completion) the codex.oauth route's
// activity entry points at, driven through the production observer.
func TestD521CodexActivityReplay(t *testing.T) {
	t.Run("codex.oauth", func(t *testing.T) {
		now := time.Date(2026, 12, 9, 10, 0, 0, 0, time.UTC)
		path := filepath.Join(t.TempDir(), "rollout.jsonl")
		o := speed.NewActivityObserver()
		for i, step := range []struct{ payload, phase string }{
			{"task_started", "model"}, {"function_call", "tool"}, {"function_call_output", "model"}, {"task_complete", ""},
		} {
			at := now.Add(time.Duration(i) * time.Second)
			line := fmt.Sprintf("{\"timestamp\":%q,\"type\":\"response_item\",\"payload\":{\"type\":%q}}\n", at.Format(time.RFC3339Nano), step.payload)
			f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
			if err != nil {
				t.Fatal(err)
			}
			f.WriteString(line)
			f.Close()
			os.Chtimes(path, at, at)
			got := o.Observe(context.Background(), []speed.LiveLog{{Path: path, Source: "codex"}}, nil, at)
			if step.phase == "" {
				if len(got) != 0 && got[0].Phase != "" && got[0].Phase != "finished" {
					t.Fatalf("%s: still working: %+v", step.payload, got)
				}
				continue
			}
			if len(got) != 1 || got[0].Phase != step.phase {
				t.Fatalf("%s: %+v, want %s", step.payload, got, step.phase)
			}
		}
	})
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

// D507 amendment (owner 2026-12-04, row D563): every shipped provider, Codex included, has a pinned selection.
var (
	selectionFailureClasses = map[string]bool{"missing_credential": true, "needs_refresh": true, "unauthorized": true, "forbidden": true, "not_found": true,
		"rate_limited": true, "server_error": true, "network": true, "timeout": true, "invalid_response": true, "unsupported": true, "no_figures": true,
		"runtime_missing": true, "runtime_error": true, "any": true}
	selectionHash     = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)
	selectionDecision = regexp.MustCompile(`^(D[0-9]+|b[0-9]+-owner-[0-9]+|#[0-9]+)`)
	selectionTestFunc = regexp.MustCompile(`(?m)^func (Test[A-Za-z0-9_]+)\(t \*testing\.T\)`)
)

func TestD507EveryShippedProviderHasAPinnedSelection(t *testing.T) {
	reg := loadRouteRegistry(t)
	routes := map[string]registryRoute{}
	for _, r := range reg.Routes {
		routes[r.ID] = r
	}
	tests := map[string]bool{}
	files, _ := filepath.Glob("*_test.go")
	for _, f := range files {
		b, _ := os.ReadFile(f)
		for _, m := range selectionTestFunc.FindAllStringSubmatch(string(b), -1) {
			tests[m[1]] = true
		}
	}
	want := map[string]bool{"codex": true}
	for p := range nativeReaders {
		want[p] = true
	}
	seen := map[string]bool{}
	for _, s := range reg.Selections {
		where := "selection " + s.Provider
		if !want[s.Provider] || seen[s.Provider] {
			t.Errorf("%s: not a shipped provider, or listed twice", where)
		}
		seen[s.Provider] = true
		if len(s.Order) == 0 {
			t.Errorf("%s: no order", where)
		}
		for _, id := range s.Order {
			r, ok := routes[id]
			// Each provider's order lists its own routes (ZCode's routes belong to the zai reader).
			if !ok || r.Reader != s.Provider {
				t.Errorf("%s: order names %s, which is not one of its routes in the registry", where, id)
			}
		}
		for _, r := range reg.Routes {
			if r.Reader == s.Provider && !slicesContain(s.Order, r.ID) {
				t.Errorf("%s: route %s is not placed in the order", where, r.ID)
			}
		}
		for _, c := range append(append([]string{}, s.FallbackOn...), s.StopOn...) {
			if !selectionFailureClasses[c] {
				t.Errorf("%s: unknown failure class %q", where, c)
			}
		}
		for _, c := range s.FallbackOn {
			if slicesContain(s.StopOn, c) {
				t.Errorf("%s: %s both falls back and stops", where, c)
			}
		}
		if len(s.Order) == 1 && len(s.FallbackOn) > 0 {
			t.Errorf("%s: one route cannot fall back", where)
		}
		// Our selector exists where the entry says.
		b, err := os.ReadFile(filepath.Join("..", "..", "..", s.Ours.Path))
		if err != nil || s.Ours.Covers == "" || !regexp.MustCompile(`(?m)^func (\([^)]*\) )?`+regexp.QuoteMeta(s.Ours.Symbol)+`\(`).Match(b) {
			t.Errorf("%s: ours %s %s is not a function in this repository (or covers is empty)", where, s.Ours.Path, s.Ours.Symbol)
		}
		if len(s.Guards) == 0 {
			t.Errorf("%s: no guard tests", where)
		}
		for _, g := range s.Guards {
			if !tests[g] {
				t.Errorf("%s: guard %s is not a test in this package", where, g)
			}
		}
		if s.Authority == nil && len(s.NoAuthority) < 20 {
			t.Errorf("%s: no authority and no searched-apps reason", where)
		}
		refs := append([]selectionReference{}, s.AlsoCovered...)
		if s.Authority != nil {
			refs = append(refs, *s.Authority)
		}
		for _, a := range refs {
			if registryPanel[a.App] == "" || registryPanel[a.App] != a.Repo || !registrySHA.MatchString(a.Commit) || !registryLicences[a.Licence] || len(a.Functions) == 0 {
				t.Errorf("%s: %s needs a panel app and repo, a full commit, a licence we can port from and pinned functions", where, a.App)
			}
			for _, f := range a.Functions {
				m := registryLines.FindStringSubmatch(f.Lines)
				if f.Path == "" || strings.HasPrefix(f.Path, "/") || strings.Contains(f.Path, "..") || f.Symbol == "" || m == nil || !selectionHash.MatchString(f.BodyHash) {
					t.Errorf("%s: %s function %+v needs a path, symbol, lines and sha256 body hash", where, a.App, f)
				}
			}
		}
		for _, d := range s.Deviations {
			if d.Behaviour == "" || d.Reason == "" || !selectionDecision.MatchString(d.Decision) {
				t.Errorf("%s: deviation %+v needs behaviour, reason and the decision row that allows it", where, d)
			}
		}
	}
	for p := range want {
		if !seen[p] {
			t.Errorf("shipped provider %s has no pinned selection (D507 amendment)", p)
		}
	}
}

// #3166: the rhythm is pinned once, for exactly the readers that run on it, and every shipped provider
// states which of two readings it shows.
func TestIssue3166RhythmAndChoiceArePinned(t *testing.T) {
	reg := loadRouteRegistry(t)
	for _, s := range reg.Selections {
		if len(s.Choice) < 20 {
			t.Errorf("selection %s: no choice between two readings", s.Provider)
		}
	}
	r := reg.Rhythm
	if r == nil || r.Authority == nil {
		t.Fatal("no pinned rhythm")
	}
	var managed []string
	for p, n := range nativeReaders {
		if n.Managed != nil {
			managed = append(managed, p)
		}
	}
	listed := slices.Clone(r.Providers)
	slices.Sort(managed)
	slices.Sort(listed)
	if !slices.Equal(listed, managed) {
		t.Errorf("rhythm providers %v, the saved-login readers are %v", listed, managed)
	}
	b, err := os.ReadFile(filepath.Join("..", "..", "..", r.Ours.Path))
	if err != nil || r.Ours.Covers == "" || !regexp.MustCompile(`(?m)^func `+regexp.QuoteMeta(r.Ours.Symbol)+`\(`).Match(b) {
		t.Errorf("rhythm: ours %s %s is not a function in this repository (or covers is empty)", r.Ours.Path, r.Ours.Symbol)
	}
	tests := map[string]bool{}
	files, _ := filepath.Glob("*_test.go")
	for _, f := range files {
		b, _ := os.ReadFile(f)
		for _, m := range selectionTestFunc.FindAllStringSubmatch(string(b), -1) {
			tests[m[1]] = true
		}
	}
	if len(r.Guards) == 0 {
		t.Error("rhythm: no guard tests")
	}
	for _, g := range r.Guards {
		if !tests[g] {
			t.Errorf("rhythm: guard %s is not a test in this package", g)
		}
	}
	for _, a := range append(append([]selectionReference{}, r.AlsoCovered...), *r.Authority) {
		if registryPanel[a.App] == "" || registryPanel[a.App] != a.Repo || !registrySHA.MatchString(a.Commit) || !registryLicences[a.Licence] || len(a.Functions) == 0 {
			t.Errorf("rhythm: %s needs a panel app and repo, a full commit, a licence and pinned functions", a.App)
		}
		for _, f := range a.Functions {
			if f.Path == "" || f.Symbol == "" || !registryLines.MatchString(f.Lines) || !selectionHash.MatchString(f.BodyHash) {
				t.Errorf("rhythm: %s function %+v needs a path, symbol, lines and sha256 body hash", a.App, f)
			}
		}
	}
	for _, d := range r.Deviations {
		if d.Behaviour == "" || d.Reason == "" || !selectionDecision.MatchString(d.Decision) {
			t.Errorf("rhythm: deviation %+v needs behaviour, reason and the decision that allows it", d)
		}
	}
}

func slicesContain(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}
