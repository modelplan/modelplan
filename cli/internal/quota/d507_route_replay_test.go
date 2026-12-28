// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// D507 step 1: route replays. Each case under testdata/replay/<route>/ is a sanitized reproduction of an
// owner report: the capture shapes (the modelplan doctor shapes format of #914), synthetic values in exactly
// those shapes, the steps the owner went through, and the expectations at the displayed row (rows.Build over
// the same Report projection the app server uses). An expectation marked failsUntil names the open PR that
// fixes it: it must fail until then, and a pass fails the run so the marker is removed when that PR lands.
//
// Replay one route: go test ./internal/quota -run 'TestD507RouteReplays/<route>'

type replayCase struct {
	Schema  string `json:"schema"`
	ID      string `json:"id"`
	Route   string `json:"route"`
	Report  string `json:"report"`
	Clock   string `json:"clock"`
	Capture struct {
		Format   string          `json:"format"`
		Manifest json.RawMessage `json:"manifest"`
		Shapes   map[string]any  `json:"shapes"`
	} `json:"capture"`
	Synthetic struct {
		Note   string         `json:"note"`
		Files  map[string]any `json:"files"`
		Signin *struct {
			Family     string `json:"family"`
			Kind       string `json:"kind"`
			AccountKey bool   `json:"accountKey"`
		} `json:"signin"`
		Upstream *struct {
			Captured bool   `json:"captured"`
			Note     string `json:"note"`
			Body     any    `json:"body"`
		} `json:"upstream"`
		Responses map[string]any `json:"responses"`
		// Codex: the fake `codex app-server` the reader may start (codex.oauth / codex.app_server routes).
		AppServer *replayAppServer `json:"appServer"`
	} `json:"synthetic"`
	Steps  []replayStep   `json:"steps"`
	Expect []replayExpect `json:"expect"`
}

type replayStep struct {
	ID     string `json:"id"`
	Do     string `json:"do"`
	At     string `json:"at"`
	Show   string `json:"show"`
	Status int    `json:"status"`
	Note   string `json:"note"`
	// Scope: the consent scope a refresh runs under, api_key or saved_login (the default).
	Scope    string `json:"scope"`
	Response string `json:"response,omitempty"` // named synthetic upstream response
}

type replayExpect struct {
	ID         string          `json:"id"`
	Step       string          `json:"step"`
	Check      string          `json:"check"`
	Want       json.RawMessage `json:"want"`
	FailsUntil string          `json:"failsUntil"`
	Why        string          `json:"why"`
}

// replayObservation is what one step left on screen.
type replayObservation struct {
	actionErr error
	report    Report
	source    SourceStatus
	account   *Account
	row       *rows.Row
	requests  int
	cache     string
	// Codex: account/rateLimits/read calls the fake app-server answered so far, and the saved reading's route.
	runtimeReads int
	route        string
	at           time.Time
}

var replayFailsUntil = regexp.MustCompile(`^modelplan/modelplan#[0-9]+$`)

func loadReplayCases(t *testing.T) []replayCase {
	t.Helper()
	paths, err := filepath.Glob(filepath.Join("testdata", "replay", "*", "*.json"))
	if err != nil || len(paths) == 0 {
		t.Fatalf("no replay cases: %v", err)
	}
	sort.Strings(paths)
	var out []replayCase
	for _, path := range paths {
		b, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		var c replayCase
		dec := json.NewDecoder(strings.NewReader(string(b)))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&c); err != nil {
			t.Fatalf("%s: %v", path, err)
		}
		if c.Schema != "modelplan-replay-case/1" || c.Route != filepath.Base(filepath.Dir(path)) || c.ID+".json" != filepath.Base(path) {
			t.Fatalf("%s: schema %q, route %q and id %q must match the case path", path, c.Schema, c.Route, c.ID)
		}
		steps := map[string]bool{}
		for _, s := range c.Steps {
			steps[s.ID] = true
		}
		for _, e := range c.Expect {
			if !steps[e.Step] {
				t.Fatalf("%s: expectation %s names no step %q", path, e.ID, e.Step)
			}
			if e.FailsUntil != "" && (!replayFailsUntil.MatchString(e.FailsUntil) || e.Why == "") {
				t.Fatalf("%s: expectation %s: failsUntil %q needs a PR reference and a why", path, e.ID, e.FailsUntil)
			}
		}
		out = append(out, c)
	}
	return out
}

func TestD507RouteReplays(t *testing.T) {
	for _, c := range loadReplayCases(t) {
		c := c
		t.Run(c.Route+"/"+c.ID, func(t *testing.T) {
			clock, err := time.Parse(time.RFC3339, c.Clock)
			if err != nil {
				t.Fatal(err)
			}
			var seen map[string]replayObservation
			switch c.Route {
			case "zcode.signin", "zcode.provider_file_key":
				seen = replayZCode(t, c, clock)
			case "antigravity.hub", "antigravity.language_server":
				seen = replayAntigravity(t, c, clock)
			case "codex.oauth", "codex.app_server":
				seen = replayCodex(t, c, clock)
			default:
				t.Fatalf("no replay runner for route %q", c.Route)
			}
			for _, e := range c.Expect {
				err := replayCheck(seen[e.Step], e)
				switch {
				case e.FailsUntil != "" && err != nil:
					t.Logf("%s: fails until %s, as on build 7: %v", e.ID, e.FailsUntil, err)
				case e.FailsUntil != "":
					t.Errorf("%s now passes: %s has landed, remove its failsUntil marker", e.ID, e.FailsUntil)
				case err != nil:
					t.Errorf("%s: %v", e.ID, err)
				}
			}
		})
	}
}

func replayAt(t *testing.T, clock time.Time, offset string) time.Time {
	t.Helper()
	if offset == "" {
		return clock
	}
	d, err := time.ParseDuration(offset)
	if err != nil {
		t.Fatalf("offset %q: %v", offset, err)
	}
	return clock.Add(d)
}

// replayZCodeShapeFiles: the #914 source label of each file in ZCode's v2 folder.
var replayZCodeShapeFiles = map[string]string{"provider-config": "provider_config.json", "setting": "setting.json", "registry": "config.json", "credential-store": "credentials.json"}

func replayZCode(t *testing.T, c replayCase, clock time.Time) map[string]replayObservation {
	isolateHome(t)
	t.Setenv("Z_AI_API_KEY", "")
	forget := func() {
		zcodeKeylessMu.Lock()
		zcodeKeylessMemo = map[string]zcodeKeylessEntry{}
		zcodeKeylessMu.Unlock()
	}
	t.Cleanup(forget)
	home, _ := os.UserHomeDir()
	in := c.Synthetic
	if in.Upstream == nil || in.Files["provider-config"] == nil || (in.Signin == nil) != (c.Route == "zcode.provider_file_key") {
		t.Fatal("a ZCode case needs upstream and the provider-config file, and a sign-in exactly on the sign-in route")
	}
	if in.Signin != nil {
		writeZCodeLogin(t, home, zcodeFixture{family: in.Signin.Family, kind: in.Signin.Kind, accountKey: in.Signin.AccountKey})
	}
	providerFile, _ := json.Marshal(in.Files["provider-config"])
	writeZCodeProviders(t, home, string(providerFile))
	for label, name := range replayZCodeShapeFiles {
		shape, ok := c.Capture.Shapes[label]
		if !ok && (in.Signin != nil || label == "provider-config") {
			t.Fatalf("capture has no %s shape", label)
		}
		if !ok {
			continue
		}
		b, err := os.ReadFile(filepath.Join(home, ".zcode", "v2", name))
		if err != nil {
			t.Fatal(err)
		}
		replayMustMatchShape(t, label, shape, b, clock)
	}
	var body atomic.Value
	initial, _ := json.Marshal(in.Upstream.Body)
	body.Store(initial)
	var calls, status atomic.Int32
	var requestRoute atomic.Pointer[string]
	_, key, _, _ := zcodeProviderKey(providerFile)
	status.Store(200)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		route := "unexpected"
		switch r.Header.Get("Authorization") {
		case "Bearer " + zcodeAccountCanary:
			route = "zcode.signin"
		case key:
			if key != "" {
				route = "zcode.provider_file_key"
			}
		}
		requestRoute.Store(&route)
		code := int(status.Load())
		w.WriteHeader(code)
		if code == 200 {
			_, _ = w.Write(body.Load().([]byte))
		}
	}))
	t.Cleanup(srv.Close)
	old := nativeClient
	t.Cleanup(func() { nativeClient = old })
	nativeClient = readerFixtureClient(t, srv, "api.z.ai")
	if in.Signin != nil {
		grantZCodeLogin(t)
		grantZCodeKeychain(t, "allow")
	}
	cache := t.TempDir()
	ctx := context.Background()
	paths := func() Paths { return ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture()) }
	seen := map[string]replayObservation{}
	for _, s := range c.Steps {
		at := replayAt(t, clock, s.At)
		if s.Response != "" {
			v, ok := in.Responses[s.Response]
			if !ok {
				t.Fatalf("step %s: missing synthetic response %q", s.ID, s.Response)
			}
			raw, err := json.Marshal(v)
			if err != nil {
				t.Fatal(err)
			}
			body.Store(raw)
		}
		var actionErr error
		switch s.Do {
		case "observe": // rebuild the card without an upstream read
		case "first-start":
			// The engine's first start: the key-scope refresh classifies the provider file (it may defer), then the
			// saved-login refresh reads.
			_ = ExecuteScopeRefresh(ctx, paths(), consent.ScopeZaiAccountUsageAPIKey, at)
			actionErr = ExecuteScopeRefresh(ctx, paths(), consent.ScopeZaiAccountUsageSavedLogin, at)
		case "rewrite-provider-file":
			time.Sleep(10 * time.Millisecond) // a new metadata revision
			writeZCodeProviders(t, home, string(providerFile))
		case "restart-engine":
			forget()
		case "refresh":
			status.Store(int32(s.Status))
			scope := consent.ScopeZaiAccountUsageSavedLogin
			if s.Scope == "api_key" {
				scope = consent.ScopeZaiAccountUsageAPIKey
			}
			actionErr = ExecuteScopeRefresh(ctx, paths(), scope, at)
		default:
			t.Fatalf("step %s: unknown action %q", s.ID, s.Do)
		}
		show := at
		if s.Show != "" {
			show = replayAt(t, clock, s.Show)
		}
		r := ReadPermitted(paths(), show)
		src, _ := zaiSource(r)
		route := ""
		if latest := requestRoute.Load(); latest != nil {
			route = *latest
		}
		seen[s.ID] = replayObservation{actionErr: actionErr, report: r, source: src, account: replayAccount(r, "native:zai"), route: route,
			row: replayRow(t, r, "zai", show), requests: int(calls.Load()), cache: cache}
	}
	return seen
}

// replayAntigravityMethods: the #914 live source label of each loopback RPC.
var replayAntigravityMethods = map[string]string{"quota-summary": "RetrieveUserQuotaSummary", "user-status": "GetUserStatus"}

func replayAntigravity(t *testing.T, c replayCase, clock time.Time) map[string]replayObservation {
	isolateHome(t)
	bodies := map[string][]byte{}
	for method, v := range c.Synthetic.Responses {
		bodies[method], _ = json.Marshal(v)
	}
	for label, shape := range c.Capture.Shapes {
		method := replayAntigravityMethods[label]
		if bodies[method] == nil {
			t.Fatalf("capture shape %s has no synthetic %s response", label, method)
		}
		replayMustMatchShape(t, label, shape, bodies[method], clock)
	}
	replayGrant(t, consent.ScopeAntigravityRuntimeUsage, "native:antigravity")
	p := nativePaths(t)
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "antigravity", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	var requests func() int
	switch c.Route {
	case "antigravity.hub":
		// Antigravity 2.34: discovered through ps, lsof and the hub descriptor; the summary RPC first.
		h := newHubFixture(t, true)
		h.summary = string(bodies["RetrieveUserQuotaSummary"])
		requests = func() int { return int(h.requests.Load()) }
	default:
		// A language server with its own port and token. Older fixtures answer only GetUserStatus.
		var n atomic.Int32
		desc, _ := antigravityTestServer(t, func(w http.ResponseWriter, r *http.Request) {
			n.Add(1)
			b := bodies[r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]]
			if b == nil {
				w.WriteHeader(404)
				return
			}
			_, _ = w.Write(b)
		})
		ctx = WithAntigravityServer(ctx, desc)
		requests = func() int { return int(n.Load()) }
	}
	seen := map[string]replayObservation{}
	for _, s := range c.Steps {
		at := replayAt(t, clock, s.At)
		var actionErr error
		switch s.Do {
		case "refresh":
			actionErr = RefreshNative(ctx, p, at)
		default:
			t.Fatalf("step %s: unknown action %q", s.ID, s.Do)
		}
		show := at
		if s.Show != "" {
			show = replayAt(t, clock, s.Show)
		}
		r := Read(p, show)
		seen[s.ID] = replayObservation{actionErr: actionErr, report: r, account: replayAccount(r, "native:antigravity"),
			row: replayRow(t, r, "antigravity", show), requests: requests(), cache: p.Cache}
	}
	return seen
}

// replayGrant records the route's consent, so the displayed row may show its values.
func replayGrant(t *testing.T, scope, reader string) {
	t.Helper()
	s, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	hooks := consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) {
		return consent.Record{ReaderID: reader, Backend: "native"}, nil
	}}
	request := consent.Grant{RequestID: "d507-replay", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation, ConsentTextVersion: consent.TextVersion, Allow: []string{scope}}
	if _, err := consent.ApplyGrant(consent.Path(), request, hooks); err != nil {
		t.Fatal(err)
	}
}

func replayAccount(r Report, source string) *Account {
	for i := range r.Accounts {
		if r.Accounts[i].Source == source {
			return &r.Accounts[i]
		}
	}
	return nil
}

// replayRow is the displayed row: the report goes through AppendReportRows and rows.Build, as in the app server.
func replayRow(t *testing.T, r Report, tool string, now time.Time) *rows.Row {
	t.Helper()
	in := consent.Capture().RowsInput(now)
	in.Catalogue = []rows.CatalogueEntry{{ToolID: tool, Detected: true, ReaderExists: true, Status: "detected"}}
	AppendReportRows(&in, r, false)
	projection := rows.Build(in)
	if err := rows.Validate(in, projection); err != nil {
		t.Fatalf("projection invalid: %v", err)
	}
	for i := range projection.Rows {
		if projection.Rows[i].ID == tool {
			return &projection.Rows[i]
		}
	}
	return nil
}

func replayCheck(o replayObservation, e replayExpect) error {
	var want struct {
		ValueState []string `json:"valueState"`
		Total      *int     `json:"total"`
		Count      *int     `json:"count"`
		Kinds      []string `json:"kinds"`
		Role       string   `json:"role"`
		Keys       []string `json:"keys"`
		Includes   []string `json:"includes"`
		Texts      []string `json:"texts"`
		Route      string   `json:"route"`
	}
	if len(e.Want) > 0 {
		dec := json.NewDecoder(strings.NewReader(string(e.Want)))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&want); err != nil {
			return fmt.Errorf("want: %v", err)
		}
	}
	var windows []rows.Window
	var account *rows.Account
	if o.row != nil && len(o.row.Accounts) > 0 {
		account = &o.row.Accounts[0]
		windows = account.Windows
	}
	switch e.Check {
	case "account_shown":
		if o.source.Status == "missing" {
			return fmt.Errorf("source %s (%s): the member shows as not read yet", o.source.Status, o.source.Reason)
		}
		if o.account == nil || account == nil || len(windows) == 0 {
			return fmt.Errorf("the member disappeared from the row (source %s %s, refresh error %v)", o.source.Status, o.source.ErrorCode, o.actionErr)
		}
		for _, v := range want.ValueState {
			if string(account.ValueState) == v {
				return nil
			}
		}
		return fmt.Errorf("value state %s, want one of %v", account.ValueState, want.ValueState)
	case "requests":
		if want.Total == nil || o.requests != *want.Total {
			return fmt.Errorf("%d upstream requests so far, want %s", o.requests, replayIntOrNone(want.Total))
		}
	case "runtime_reads":
		if want.Total == nil || o.runtimeReads != *want.Total {
			return fmt.Errorf("the runtime was asked for rate limits %d times so far, want %s", o.runtimeReads, replayIntOrNone(want.Total))
		}
	case "route":
		if o.route != want.Route {
			return fmt.Errorf("the saved reading came by route %q, want %q (refresh error %v)", o.route, want.Route, o.actionErr)
		}
	case "observed_at_step":
		// Every window on the displayed row was read at this step, not carried from an older source.
		if len(windows) == 0 {
			return fmt.Errorf("no windows on the row (source %s %s, refresh error %v)", o.source.Status, o.source.ErrorCode, o.actionErr)
		}
		for _, w := range windows {
			if w.ObservedAt == nil || w.ObservedAt.Before(o.at.Add(-time.Minute)) {
				return fmt.Errorf("window %s/%s observed at %v, before this step's read at %s", w.LimitKey, w.Role, w.ObservedAt, o.at.Format(time.RFC3339))
			}
		}
	case "windows":
		if want.Count != nil && len(windows) != *want.Count {
			return fmt.Errorf("%d windows on the row, want %d (refresh error %v)", len(windows), *want.Count, o.actionErr)
		}
		if len(want.Kinds) > 0 {
			if o.account == nil {
				return fmt.Errorf("no account")
			}
			for _, w := range o.account.Windows {
				if !replayContains(want.Kinds, w.Kind) {
					return fmt.Errorf("window kind %s, want only %v", w.Kind, want.Kinds)
				}
			}
		}
	case "plan_wide_window":
		for _, w := range windows {
			if w.LimitKey == "main" && w.ModelScope == nil && string(w.Role) == want.Role {
				return nil
			}
		}
		return fmt.Errorf("no plan-wide %s window, so the ring has nothing to show: %s", want.Role, replayWindows(windows))
	case "distinct_labels":
		seen := map[string]bool{}
		for _, w := range windows {
			for _, l := range []string{"en:" + w.Label.EN, "zh:" + w.Label.ZH} {
				if seen[l] {
					return fmt.Errorf("two rows headed %q: %s", l, replayWindows(windows))
				}
				seen[l] = true
			}
		}
		if len(windows) == 0 {
			return fmt.Errorf("no windows")
		}
	case "no_label":
		// macrevb-1407-5: vendor picker text never becomes a window label.
		for _, w := range windows {
			for _, s := range want.Texts {
				if strings.Contains(strings.ToLower(w.Label.EN+" "+w.Label.ZH), strings.ToLower(s)) {
					return fmt.Errorf("label %q carries %q: %s", w.Label.EN, s, replayWindows(windows))
				}
			}
		}
		if len(windows) == 0 {
			return fmt.Errorf("no windows")
		}
	case "limit_keys":
		var got []string
		for _, w := range windows {
			got = append(got, w.LimitKey)
		}
		sort.Strings(got)
		if strings.Join(got, ",") != strings.Join(want.Keys, ",") {
			return fmt.Errorf("limit keys %v, want %v", got, want.Keys)
		}
	case "reported_models":
		if o.account == nil {
			return fmt.Errorf("no account")
		}
		for _, m := range want.Includes {
			if !replayContains(o.account.ReportedModels, m) {
				return fmt.Errorf("reported models %v lack %s", o.account.ReportedModels, m)
			}
		}
	case "no_text":
		b, _ := json.Marshal([]any{o.report, o.row})
		var all strings.Builder
		all.Write(b)
		_ = filepath.Walk(o.cache, func(path string, fi os.FileInfo, err error) error {
			if err == nil && fi.Mode().IsRegular() {
				x, _ := os.ReadFile(path)
				all.Write(x)
			}
			return nil
		})
		for _, s := range want.Texts {
			if strings.Contains(all.String(), s) {
				return fmt.Errorf("%q reached the report, the row or the cache", s)
			}
		}
	default:
		return fmt.Errorf("unknown check %q", e.Check)
	}
	return nil
}

func replayIntOrNone(n *int) string {
	if n == nil {
		return "a total"
	}
	return strconv.Itoa(*n)
}

func replayContains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

func replayWindows(ws []rows.Window) string {
	var out []string
	for _, w := range ws {
		out = append(out, fmt.Sprintf("%s/%s %q", w.LimitKey, w.Role, w.Label.EN))
	}
	return "[" + strings.Join(out, ", ") + "]"
}

// replayMustMatchShape: the synthetic document has exactly the structure the capture recorded. Every captured
// key is there with a value of the captured kind; kept values (enums, model ids, labels, selectors) are equal,
// with <id> standing for one account segment; times sit at the captured offset from the clock; numbers keep
// their sign and whether they are whole. Keys the capture's allow-list drops may be added (a canary, say).
func replayMustMatchShape(t *testing.T, label string, shape any, doc []byte, clock time.Time) {
	t.Helper()
	var v any
	if err := json.Unmarshal(doc, &v); err != nil {
		t.Fatalf("%s: %v", label, err)
	}
	var errs []string
	replayShapeMatch(label, shape, v, clock, &errs)
	if len(errs) > 0 {
		t.Fatalf("synthetic %s does not follow the captured shape:\n%s", label, strings.Join(errs, "\n"))
	}
}

var replayOffset = regexp.MustCompile(`^(-?[0-9]+)s$`)

func replayShapeMatch(path string, shape, v any, clock time.Time, errs *[]string) {
	fail := func(format string, args ...any) { *errs = append(*errs, path+": "+fmt.Sprintf(format, args...)) }
	switch s := shape.(type) {
	case map[string]any:
		m, ok := v.(map[string]any)
		if !ok {
			fail("want an object, got %T", v)
			return
		}
		for k, sv := range s {
			mv, ok := m[k]
			if !ok {
				fail("captured key %s is missing", k)
				continue
			}
			replayShapeMatch(path+"."+k, sv, mv, clock, errs)
		}
	case []any:
		if m, ok := v.(map[string]any); ok {
			v = replayRefMapEntries(m) // an object keyed by selectors is captured as its sorted entries
		}
		a, ok := v.([]any)
		if !ok || len(a) != len(s) {
			fail("want %d entries, got %v", len(s), v)
			return
		}
		for i := range s {
			replayShapeMatch(fmt.Sprintf("%s[%d]", path, i), s[i], a[i], clock, errs)
		}
	case float64:
		f, ok := v.(float64)
		whole := func(x float64) bool { return x == math.Trunc(x) }
		if !ok || math.Signbit(f) != math.Signbit(s) || (s == 0) != (f == 0) || whole(s) != whole(f) {
			fail("captured number %v, synthetic %v", s, v)
		}
	case string:
		if !replayScalarMatches(s, v, clock) {
			fail("captured %q, synthetic %v", s, v)
		}
	default:
		if shape != v {
			fail("captured %v, synthetic %v", shape, v)
		}
	}
}

func replayRefMapEntries(m map[string]any) []any {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := make([]any, 0, len(keys))
	for _, k := range keys {
		entry := map[string]any{}
		if inner, ok := m[k].(map[string]any); ok {
			for ik, iv := range inner {
				entry[ik] = iv
			}
		} else {
			entry["$value"] = m[k]
		}
		entry["$key"] = k
		out = append(out, entry)
	}
	return out
}

func replayScalarMatches(shape string, v any, clock time.Time) bool {
	if m := replayOffset.FindStringSubmatch(shape); m != nil {
		want, _ := strconv.ParseInt(m[1], 10, 64)
		var at time.Time
		switch x := v.(type) {
		case string:
			parsed, err := time.Parse(time.RFC3339Nano, x)
			if err != nil {
				return false
			}
			at = parsed
		case float64:
			if x > 1e11 {
				at = time.UnixMilli(int64(x))
			} else {
				at = time.Unix(int64(x), 0)
			}
		default:
			return false
		}
		return int64(math.Round(at.Sub(clock).Seconds()/60))*60 == want
	}
	s, ok := v.(string)
	if !ok {
		return false
	}
	switch {
	case shape == "<string>" || strings.HasPrefix(shape, "<url"):
		return true
	case strings.HasPrefix(shape, "enc:"):
		return strings.HasPrefix(s, shape+":")
	case strings.Contains(shape, "<id>"):
		a, b := strings.Split(shape, ":"), strings.Split(s, ":")
		if len(a) != len(b) {
			return false
		}
		for i := range a {
			if a[i] != "<id>" && a[i] != b[i] {
				return false
			}
		}
		return true
	}
	return shape == s
}
