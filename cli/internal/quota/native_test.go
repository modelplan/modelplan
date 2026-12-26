package quota

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

var zaiNow = time.Date(2026, 10, 22, 2, 0, 0, 0, time.UTC)

func zaiParse(t *testing.T, body string) codexbarEntry {
	t.Helper()
	var r zaiResponse
	if err := json.Unmarshal([]byte(body), &r); err != nil {
		t.Fatal(err)
	}
	return parseZai(r, zaiNow)
}

// The payload shapes of CodexBar's ZaiPlugin tests: five-hour and weekly token windows plus the
// monthly MCP marker.
func TestParseZai(t *testing.T) {
	isolateHome(t)
	five, week, mcp := zaiNow.Add(3*time.Hour).UnixMilli(), zaiNow.Add(4*24*time.Hour).UnixMilli(), zaiNow.Add(20*24*time.Hour).UnixMilli()
	e := zaiParse(t, `{"code":200,"success":true,"data":{"level":"pro","limits":[
		{"type":"TIME_LIMIT","unit":5,"number":1,"percentage":22,"nextResetTime":`+itoa64(mcp)+`},
		{"type":"TOKENS_LIMIT","unit":6,"number":1,"percentage":9,"nextResetTime":`+itoa64(week)+`},
		{"type":"TOKENS_LIMIT","unit":3,"number":5,"percentage":25,"usage":1000,"currentValue":300,"remaining":700,"nextResetTime":`+itoa64(five)+`},
		{"type":"SOMETHING_NEW","unit":1,"number":1,"percentage":1}]}}`)
	if e.Status != "ok" || e.Plan != "pro" || len(e.Windows) != 3 {
		t.Fatalf("entry = %+v", e)
	}
	got := []string{}
	for _, w := range e.Windows {
		got = append(got, w.Kind+"/"+w.Limit+"/"+itoa(w.WindowMinutes)+"/"+itoa(int(*w.UsedPercent)))
	}
	if strings.Join(got, " ") != "five_hour//300/30 weekly//10080/9 monthly/MCP/43200/22" {
		t.Errorf("windows = %v", got)
	}
	if !e.Windows[0].ResetsAt.Equal(time.UnixMilli(five)) {
		t.Errorf("reset = %v", e.Windows[0].ResetsAt)
	}

	// A five-hour reset ten hours away is a clock mix-up: no reset rather than a wrong one.
	far := zaiNow.Add(10 * time.Hour).UnixMilli()
	e = zaiParse(t, `{"code":200,"success":true,"data":{"limits":[{"type":"CREDIT_LIMIT","unit":3,"number":5,"percentage":40,"nextResetTime":`+itoa64(far)+`}]}}`)
	if e.Status != "ok" || e.Windows[0].ResetsAt != nil || *e.Windows[0].UsedPercent != 40 {
		t.Fatalf("implausible reset = %+v", e.Windows)
	}

	for body, want := range map[string]string{
		`{"code":1001,"success":false,"msg":"Invalid key"}`:                                  "http_401",
		`{"code":200,"success":true,"data":{}}`:                                              "unsupported quota format",
		`{"code":200,"success":true,"data":{"limits":[{"type":"TOKENS_LIMIT","unit":3}]}}`:   "unsupported quota entry",
		`{"code":200,"success":true,"data":{"limits":[{"type":"TOKENS_LIMIT","unit":"x"}]}}`: "unsupported quota entry",
	} {
		if e := zaiParse(t, body); e.Status != "error" || e.Error != want {
			t.Errorf("%s: %+v", body, e)
		}
	}
}

// Keep the documented business-code table separate from unknown monitor codes.
func TestParseZaiBodyCodes(t *testing.T) {
	for want, codes := range map[string][]int{
		"http_401": {401, 1000, 1001, 1003, 1005},
		"http_403": {403, 1220},
		"http_429": {429, 1113, 1302, 1305, 1308, 1309, 1310, 1311, 1313, 1314, 1315, 1316, 1317, 1318, 1319, 1320, 1321},
		"http_5xx": {1200, 1230, 1234}, // the monitor envelope's 500 is no_plan (zai_noplan_test.go)
		"other":    {0, 200, 1002, 1210, 1303, 1312, 987654},
	} {
		for _, code := range codes {
			for _, body := range []string{
				`{"code":` + itoa(code) + `,"success":false,"msg":"Authentication failed HTTP 429 synthetic-secret"}`,
				`{"error":{"code":"` + itoa(code) + `","message":"synthetic-secret"}}`,
				`{"error":{"code":` + itoa(code) + `,"message":"synthetic-secret"}}`,
			} {
				e := zaiParse(t, body)
				if e.Status != "error" || e.ErrorCode != want || e.Error != want || len(e.Windows) != 0 {
					t.Fatalf("body code %d: reason = %q, code = %q; want %q", code, e.Error, e.ErrorCode, want)
				}
			}
		}
	}
	// A claimed success must not hide a body error.
	for _, body := range []string{
		`{"code":401,"success":true}`,
		`{"code":200,"success":true,"error":{"code":"1001"},"data":{"limits":[]}}`,
	} {
		if e := zaiParse(t, body); e.Status != "error" || e.ErrorCode != "http_401" {
			t.Fatal("body rejection accepted as success")
		}
	}
}

func itoa64(v int64) string { b, _ := json.Marshal(v); return string(b) }

// zaiServer answers like the quota endpoint for the key "test-key" and records what it was sent.
func zaiServer(t *testing.T) (*[]string, func()) {
	var seen []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.Method+" "+r.URL.Path+" "+r.Header.Get("Authorization"))
		if r.Header.Get("Authorization") != "Bearer test-key" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Write([]byte(`{"code":200,"success":true,"data":{"planName":"GLM Coding Pro","limits":[{"type":"TOKENS_LIMIT","unit":3,"number":5,"percentage":61,"nextResetTime":` + itoa64(time.Now().Add(time.Hour).UnixMilli()) + `}]}}`))
	}))
	oldHosts, oldClient := zaiHosts, nativeClient
	nativeClient = readerFixtureClient(t, srv, "api.z.ai", "open.bigmodel.cn")
	return &seen, func() { srv.Close(); zaiHosts, nativeClient = oldHosts, oldClient }
}

func nativePaths(t *testing.T) Paths {
	dir := t.TempDir()
	p := Paths{Cache: filepath.Join(dir, "cache"), CodexBarFile: filepath.Join(dir, "codexbar.json"), ConnectionsFile: filepath.Join(dir, "connections.json")}
	auditFixtureHelpers(t, &p)
	return p
}

func TestGLMRemovedKeyHidesCachedReading(t *testing.T) {
	for _, source := range []string{"environment", "store"} {
		t.Run(source, func(t *testing.T) {
			isolateHome(t)
			_, done := zaiServer(t)
			defer done()
			p := nativePaths(t)
			if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "zai", Backend: BackendNative, Enabled: true}); err != nil {
				t.Fatal(err)
			}
			t.Setenv("Z_AI_API_KEY", "")
			if source == "environment" {
				t.Setenv("Z_AI_API_KEY", "test-key")
			} else if err := SetManualKey(p.Cache, "zai", "test-key", "global"); err != nil {
				t.Fatal(err)
			}
			now := time.Now()
			if err := RefreshNative(context.Background(), p, now); err != nil {
				t.Fatal(err)
			}
			if a := zcodeAccount(Read(p, now)); a == nil || len(a.Windows) == 0 {
				t.Fatal("missing initial reading")
			}

			// Remove the credential alone, leaving the successful probe in the cache.
			if source == "environment" {
				if err := os.Unsetenv("Z_AI_API_KEY"); err != nil {
					t.Fatal(err)
				}
			} else if err := writeManualKeys(p.Cache, nil); err != nil {
				t.Fatal(err)
			}
			r := Read(p, now.Add(time.Minute))
			status, found := zaiSource(r)
			if !found || status.Status != "missing" || status.ErrorCode != "no_key" || zcodeAccount(r) != nil {
				t.Fatalf("after removal: account=%t source=%+v", zcodeAccount(r) != nil, status)
			}
		})
	}
}

func TestNativeZaiRefresh(t *testing.T) {
	isolateHome(t)
	seen, done := zaiServer(t)
	defer done()
	p := nativePaths(t)
	t.Setenv("Z_AI_API_KEY", "test-key")
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "zai", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	if !NativeDue(p, now) {
		t.Fatal("nothing read yet: due")
	}
	if err := RefreshNative(context.Background(), p, now); err != nil {
		t.Fatal(err)
	}
	if strings.Join(*seen, ",") != "GET /api/monitor/usage/quota/limit Bearer test-key" {
		t.Fatalf("requests = %v", *seen)
	}
	b, _ := os.ReadFile(nativePath(p.Cache))
	if strings.Contains(string(b), "test-key") {
		t.Fatal("the key reached the cache")
	}
	if NativeDue(p, now.Add(5*time.Minute)) || !NativeDue(p, now.Add(10*time.Minute)) {
		t.Fatal("at most every 10 minutes")
	}
	r := Read(p, now)
	var a *Account
	for i := range r.Accounts {
		if r.Accounts[i].Source == "native:zai" {
			a = &r.Accounts[i]
		}
	}
	if a == nil || a.Via != "native" || a.Plan != "GLM Coding Pro" || len(a.Windows) != 1 || *a.Windows[0].UsedPercent != 61 {
		t.Fatalf("report = %+v", r)
	}

	// A key change cannot bypass the shared interval. At the next admitted
	// attempt a rejection is reported and the longer backoff starts there.
	t.Setenv("Z_AI_API_KEY", "other-key")
	_ = RefreshNative(context.Background(), p, now.Add(time.Minute))
	if len(*seen) != 1 || NativeDue(p, now.Add(time.Minute)) {
		t.Fatal("key change bypassed interval")
	}
	failedAt := now.Add(NativeEvery)
	_ = RefreshNative(context.Background(), p, failedAt)
	r = Read(p, failedAt)
	for _, s := range r.Sources {
		if s.Source == "native:zai" && (s.Status != "unavailable" || s.Reason != "http_401") {
			t.Fatalf("status = %+v", s)
		}
	}
	if NativeDue(p, failedAt.Add(29*time.Minute)) || !NativeDue(p, failedAt.Add(30*time.Minute)) {
		t.Fatal("a failure waits half an hour")
	}
}

func TestSelections(t *testing.T) {
	isolateHome(t)
	p := nativePaths(t)
	t.Setenv("Z_AI_API_KEY", "")
	if err := SetCodexBarEnabled(p.CodexBarFile, []string{"cursor", "zai", "kiro"}); err != nil {
		t.Fatal(err)
	}
	sel := func() map[string]Selection {
		ss, err := Selections(p)
		if err != nil {
			t.Fatal(err)
		}
		m := map[string]Selection{}
		for _, s := range ss {
			m[s.Provider] = s
		}
		return m
	}
	if m := sel(); m["zai"].Backend != BackendCodexBar || m["zai"].Origin != "codexbar.json" || strings.Join(CodexBarActive(p), ",") != "cursor,kiro,zai" {
		t.Fatalf("legacy = %+v", m)
	}
	// An explicit entry decides: native for zai (blocked until its key is set), off for kiro.
	SetConnection(p.ConnectionsFile, QuotaSource{Provider: "zai", Backend: BackendNative, Enabled: true, Region: "bigmodel-cn"})
	SetConnection(p.ConnectionsFile, QuotaSource{Provider: "kiro", Backend: BackendNative, Enabled: false})
	m := sel()
	if z := m["zai"]; z.Backend != BackendNative || z.Region != "bigmodel-cn" || z.KeyEnv != "Z_AI_API_KEY" || z.KeySet || z.Blocked != "no-key" {
		t.Fatalf("zai = %+v", z)
	}
	if m["kiro"].Backend != BackendOff || strings.Join(CodexBarActive(p), ",") != "cursor" {
		t.Fatalf("kiro = %+v, codexbar = %v", m["kiro"], CodexBarActive(p))
	}
	t.Setenv("Z_AI_API_KEY", "test-key")
	if z := sel()["zai"]; !z.KeySet || z.Blocked != "" {
		t.Fatalf("with the key: %+v", z)
	}
	// The off-switches stop their own backend only; nothing falls back to the other one.
	t.Setenv("MODELPLAN_NATIVE", "off")
	if z := sel()["zai"]; z.Blocked != "native-off" || len(active(p, BackendNative)) != 0 || strings.Join(CodexBarActive(p), ",") != "cursor" {
		t.Fatalf("native off: %+v", z)
	}
	t.Setenv("MODELPLAN_NATIVE", "")
	t.Setenv("MODELPLAN_CODEXBAR", "off")
	if c := sel()["cursor"]; c.Blocked != "codexbar-off" || len(CodexBarActive(p)) != 0 || len(active(p, BackendNative)) != 1 {
		t.Fatalf("codexbar off: %+v", c)
	}
	t.Setenv("MODELPLAN_CODEXBAR", "")

	// Selecting Cursor native explicitly supersedes the legacy bridge.
	os.WriteFile(p.ConnectionsFile, []byte(`{"schemaVersion":1,"quotaSources":[{"provider":"cursor","backend":"native","enabled":true}]}`), 0o600)
	if c := sel()["cursor"]; c.Blocked != "" || strings.Join(CodexBarActive(p), ",") != "kiro,zai" {
		t.Fatalf("cursor = %+v, codexbar = %v", c, CodexBarActive(p))
	}
	// An unusable file stops every provider it might decide, legacy ones included.
	for _, bad := range []string{`{"schemaVersion":2}`, `{"schemaVersion":1,"quotaSources":[{"provider":"nope","backend":"native"}]}`,
		`{"schemaVersion":1,"quotaSources":[{"provider":"zai","backend":"native","keyEnv":"A B"}]}`,
		`{"schemaVersion":1,"quotaSources":[{"provider":"zai","backend":"native","region":"mars"}]}`,
		`{"schemaVersion":1,"quotaSources":[{"provider":"zai","backend":"native"},{"provider":"zai","backend":"codexbar-compat"}]}`} {
		os.WriteFile(p.ConnectionsFile, []byte(bad), 0o600)
		if _, err := Selections(p); err == nil || len(CodexBarActive(p)) != 0 {
			t.Errorf("%s: accepted", bad)
		}
	}
	r := Read(p, time.Now())
	if s := r.Sources[len(r.Sources)-1]; s.Source != "connections" || s.Status != "invalid" {
		t.Fatalf("sources = %+v", r.Sources)
	}
}

func TestParseOpenCodeGo(t *testing.T) {
	isolateHome(t)
	parse := func(body string) codexbarEntry {
		t.Helper()
		var r map[string]any
		if err := json.Unmarshal([]byte(body), &r); err != nil {
			t.Fatal(err)
		}
		return parseOpenCodeGo(r, zaiNow)
	}
	weekReset := zaiNow.Add(3 * 24 * time.Hour)
	e := parse(`{"usage":{"rolling":{"usagePercent":42.5,"resetInSec":3600},"weekly":{"used":30,"limit":120,"resetAt":"` + weekReset.Format(time.RFC3339) + `"},"monthly":{"percent":"7","resetsAt":` + itoa64(zaiNow.Add(20*24*time.Hour).UnixMilli()) + `}}}`)
	if e.Status != "ok" || len(e.Windows) != 3 {
		t.Fatalf("entry = %+v", e)
	}
	got := []string{}
	for _, w := range e.Windows {
		got = append(got, w.Kind+"/"+strconv.FormatFloat(*w.UsedPercent, 'f', -1, 64)+"/"+w.ResetsAt.Sub(zaiNow).String())
	}
	if strings.Join(got, " ") != "five_hour/42.5/1h0m0s weekly/25/72h0m0s monthly/7/480h0m0s" {
		t.Errorf("windows = %v", got)
	}
	// Weekly present but unreadable fails the reading, as upstream; a bad monthly is left out.
	if e := parse(`{"usage":{"rolling":{"usagePercent":10},"weekly":{"note":"x"}}}`); e.Status != "error" {
		t.Errorf("bad weekly = %+v", e)
	}
	if e := parse(`{"usage":{"rolling":{"usagePercent":150},"monthly":{"note":"x"}}}`); e.Status != "ok" || len(e.Windows) != 1 || *e.Windows[0].UsedPercent != 100 || e.Windows[0].ResetsAt != nil {
		t.Errorf("rolling only = %+v", e)
	}
	if e := parse(`{"usage":{}}`); e.Status != "error" || e.Error != "missing usage fields" {
		t.Errorf("empty = %+v", e)
	}
}

func TestNativeOpenCodeGoRefresh(t *testing.T) {
	isolateHome(t)
	var seen []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.URL.Path+" "+r.Header.Get("Authorization"))
		w.Write([]byte(`{"usage":{"rolling":{"usagePercent":12,"resetInSec":600},"weekly":{"usagePercent":40,"resetInSec":86400}}}`))
	}))
	defer srv.Close()
	oldHosts, oldClient := opencodegoHosts, nativeClient
	nativeClient = readerFixtureClient(t, srv, "opencode.ai")
	defer func() { opencodegoHosts, nativeClient = oldHosts, oldClient }()
	p := nativePaths(t)
	t.Setenv("OPENCODE_API_KEY", "test-key")
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	if err := RefreshNative(context.Background(), p, now); err != nil {
		t.Fatal(err)
	}
	if strings.Join(seen, ",") != "/zen/go/v1/usage Bearer test-key" {
		t.Fatalf("requests = %v", seen)
	}
	r := Read(p, now)
	for _, a := range r.Accounts {
		if a.Source == "native:opencodego" && len(a.Windows) == 2 && *a.Windows[1].UsedPercent == 40 {
			return
		}
	}
	t.Fatalf("report = %+v", r)
}

func TestOpenCodeGoEntitlementErrorIsQuietNoPlan(t *testing.T) {
	isolateHome(t)
	for name, c := range map[string]struct{ body, code string }{
		"entitlement": {`{"error":{"type":"EntitlementError","message":"no Go plan"}}`, "no_plan"},
		"plain 403":   {`<html>blocked by proxy</html>`, "http_403"},
		"other type":  {`{"error":{"type":"Forbidden"}}`, "http_403"},
	} {
		t.Run(name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(403)
				_, _ = w.Write([]byte(c.body))
			}))
			defer srv.Close()
			oldClient := nativeClient
			nativeClient = readerFixtureClient(t, srv, "opencode.ai")
			defer func() { nativeClient = oldClient }()
			e := fetchOpenCodeGo(context.Background(), nativeClient, "global", "test-key", time.Now())
			if e.Status == "ok" || e.ErrorCode != c.code {
				t.Fatalf("entry = %+v", e)
			}
		})
	}
}

// b8-owner-26: OpenCode Go found only in OpenCode's own key store has no OPENCODE_API_KEY, so it is never
// read. Its status must carry the no_key code (not a bare "missing"), or the row says "Reading…" forever.
func TestNativeOpenCodeGoWithoutKeySettlesAsNoKey(t *testing.T) {
	isolateHome(t)
	t.Setenv("OPENCODE_API_KEY", "")
	p := nativePaths(t)
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	r := Read(p, time.Now())
	for _, s := range r.Sources {
		if s.Source == "native:opencodego" {
			if s.ErrorCode != "no_key" {
				t.Fatalf("status = %+v", s)
			}
			return
		}
	}
	t.Fatalf("no opencodego status: %+v", r.Sources)
}
