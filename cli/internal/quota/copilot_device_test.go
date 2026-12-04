// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/readers"
)

// copilotRecorder is a socket-free single-attempt transport that keeps what a D563 test needs to
// check: method, URL, header names/values and the body. It is the test's own fixture.
type copilotRecorder struct {
	mu        sync.Mutex
	responses []copilotReply
	seen      []copilotSeen
}
type copilotReply struct {
	status int
	body   string
	header http.Header
}
type copilotSeen struct {
	method, url, body string
	header            http.Header
}

func (*copilotRecorder) ReaderSingleAttempt() {}
func (r *copilotRecorder) RoundTrip(req *http.Request) (*http.Response, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	var body []byte
	if req.Body != nil {
		body, _ = io.ReadAll(req.Body)
		req.Body.Close()
	}
	r.seen = append(r.seen, copilotSeen{req.Method, req.URL.String(), string(body), req.Header.Clone()})
	if len(r.responses) == 0 {
		return nil, errors.New("unexpected request")
	}
	x := r.responses[0]
	r.responses = r.responses[1:]
	h := x.header.Clone()
	if h == nil {
		h = http.Header{}
	}
	return &http.Response{StatusCode: x.status, Header: h, Body: io.NopCloser(strings.NewReader(x.body)), Request: req}, nil
}
func (r *copilotRecorder) requests() []copilotSeen {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]copilotSeen(nil), r.seen...)
}

const copilotTestToken = "gho_testTOKENcanary0123456789"

// Pulse@7e24822 Tests/PulseTests/Fixtures/copilot-normal.json, with a current reset date.
const copilotNormalReply = `{
  "copilot_plan": "individual",
  "quota_reset_date_utc": "2027-01-01T00:00:00.000Z",
  "quota_snapshots": {
    "premium_interactions": {"has_quota": true, "unlimited": false, "entitlement": 300, "remaining": 210, "percent_remaining": 70, "overage_permitted": false, "overage_count": 0},
    "chat": {"has_quota": true, "unlimited": false, "entitlement": 200, "remaining": 180, "percent_remaining": 90, "overage_permitted": false, "overage_count": 0},
    "completions": {"has_quota": true, "unlimited": false, "entitlement": 2000, "remaining": 1900, "percent_remaining": 95, "overage_permitted": false, "overage_count": 0}
  }
}`

func copilotDeviceReader(t *testing.T, rec *copilotRecorder, token string) (readerContext, *int) {
	t.Helper()
	calls := 0
	cache := t.TempDir()
	g := ReaderGrant{SavedLogin: true, Keychain: true, Generation: "g1", Credential: func(context.Context) ([]byte, string) {
		calls++
		if token == "" {
			return nil, "not-found"
		}
		return []byte(token), ""
	}}
	return readerContext{Paths: Paths{Cache: cache}, Grant: g, Profile: copilotDeviceProfile(cache), Now: time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)}, &calls
}

func TestCopilotDeviceReadSendsOnlyThePinnedRequest(t *testing.T) {
	rec := &copilotRecorder{responses: []copilotReply{{status: 200, body: copilotNormalReply}}}
	rc, _ := copilotDeviceReader(t, rec, copilotTestToken)
	out := collectCopilotDevice(context.Background(), &http.Client{Transport: rec}, rc)
	if out.Entry.Status != "ok" || out.Entry.Account == nil || len(out.Entry.Account.Windows) != 3 {
		t.Fatalf("outcome %+v", out.Entry)
	}
	if out.Entry.Account.Plan != "Individual" || out.Entry.Metadata.CredentialKey == "" {
		t.Fatalf("plan/binding %+v", out.Entry.Metadata)
	}
	seen := rec.requests()
	if len(seen) != 1 || seen[0].method != http.MethodGet || seen[0].url != "https://api.github.com/copilot_internal/user" || seen[0].body != "" {
		t.Fatalf("requests %+v", seen)
	}
	h := seen[0].header
	if h.Get("Authorization") != "token "+copilotTestToken || h.Get("Accept") != "application/json" || h.Get("Editor-Version") != "vscode/1.96.2" ||
		h.Get("Editor-Plugin-Version") != "copilot-chat/0.26.7" || h.Get("X-Github-Api-Version") != "2025-04-01" || h.Get("User-Agent") != "GitHubCopilotChat/0.26.7" || len(h) != 6 {
		t.Fatalf("headers %v", h)
	}
	premium := out.Entry.Account.Windows[0]
	if premium.Limit != "premium_interactions" || premium.UsedPercent == nil || *premium.UsedPercent != 30 || premium.Requests == nil || *premium.Requests.Used != 90 || *premium.Requests.Limit != 300 {
		t.Fatalf("premium window %+v", premium)
	}
	if premium.ResetsAt == nil || !premium.ResetsAt.Equal(time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("reset %v", premium.ResetsAt)
	}
	// Leak check: the token reaches only the Authorization header, never the persisted entry.
	b, _ := json.Marshal(out.Entry)
	if strings.Contains(string(b), copilotTestToken) || strings.Contains(string(b), "testTOKEN") {
		t.Fatal("token leaked into the reader entry")
	}
}

func TestCopilotDeviceStopsOn401And403UntilANewSignIn(t *testing.T) {
	for _, status := range []int{401, 403} {
		rec := &copilotRecorder{responses: []copilotReply{{status: status, body: `{"message":"Bad credentials"}`}}}
		rc, calls := copilotDeviceReader(t, rec, copilotTestToken)
		out := collectCopilotDevice(context.Background(), &http.Client{Transport: rec}, rc)
		if out.Entry.Status != "expired" || !out.Invalidate || out.Entry.NextStep != copilotSignInNextStep || out.Entry.Metadata.CredentialKey == "" {
			t.Fatalf("%d: %+v", status, out)
		}
		// The next due read with the same token sends nothing (D563: stop on 401/403).
		rc.Previous = out.Entry
		rc.Previous.ErrorCode = ReaderErrorCode(out.Entry.ErrorCode)
		again := collectCopilotDevice(context.Background(), &http.Client{Transport: rec}, rc)
		if again.Entry.Status != "expired" || len(rec.requests()) != 1 || *calls != 2 {
			t.Fatalf("%d: a refused sign-in was retried: %+v %d", status, again.Entry, len(rec.requests()))
		}
		// A new sign-in (another token) reads again.
		rec.responses = []copilotReply{{status: 200, body: copilotNormalReply}}
		fresh, _ := copilotDeviceReader(t, rec, "gho_another_sign_in_token_1")
		fresh.Paths = rc.Paths
		fresh.Previous = rc.Previous
		next := collectCopilotDevice(context.Background(), &http.Client{Transport: rec}, fresh)
		if next.Entry.Status != "ok" || len(rec.requests()) != 2 {
			t.Fatalf("%d: new sign-in not read: %+v", status, next.Entry)
		}
	}
}

func TestCopilotDeviceRefusesRedirectsAndOffListRequests(t *testing.T) {
	rec := &copilotRecorder{responses: []copilotReply{{status: 302, header: http.Header{"Location": {"https://evil.example/copilot_internal/user"}}}}}
	rc, _ := copilotDeviceReader(t, rec, copilotTestToken)
	out := collectCopilotDevice(context.Background(), &http.Client{Transport: rec}, rc)
	if out.Entry.Status == "ok" || len(rec.requests()) != 1 {
		t.Fatalf("redirect followed: %+v %+v", out.Entry, rec.requests())
	}
	// The pinned transport refuses anything else under this scope: Bearer, another path, another host.
	c := readers.NewReadClient(consent.ScopeCopilotAccountUsageDeviceLogin, &http.Client{Transport: &copilotRecorder{responses: []copilotReply{{status: 200}}}})
	for _, try := range []struct{ url, auth string }{
		{"https://api.github.com/copilot_internal/user", "Bearer " + copilotTestToken},
		{"https://api.github.com/user", "token " + copilotTestToken},
		{"https://github.com/copilot_internal/user", "token " + copilotTestToken},
		{"https://api.github.com/copilot_internal/user?x=1", "token " + copilotTestToken},
	} {
		req, _ := http.NewRequest(http.MethodGet, try.url, nil)
		req.Header.Set("Authorization", try.auth)
		req.Header.Set("Accept", "application/json")
		if _, err := c.Do(req); !errors.Is(err, readers.ErrRequestNotAllowed) {
			t.Fatalf("%s %s: %v", try.url, strings.Fields(try.auth)[0], err)
		}
	}
}

func TestCopilotDeviceCredentialOutcomes(t *testing.T) {
	rec := &copilotRecorder{}
	rc, _ := copilotDeviceReader(t, rec, "")
	out := collectCopilotDevice(context.Background(), &http.Client{Transport: rec}, rc)
	if out.Entry.ErrorCode != "not_signed_in" || out.Entry.NextStep != copilotSignInNextStep || len(rec.requests()) != 0 {
		t.Fatalf("signed out: %+v", out.Entry)
	}
	rc.Grant.Keychain = false
	if out := collectCopilotDevice(context.Background(), &http.Client{Transport: rec}, rc); out.Entry.Status == "ok" || len(rec.requests()) != 0 {
		t.Fatalf("read without the Keychain choice: %+v", out.Entry)
	}
	for _, bad := range []string{"two words", "line\nbreak", strings.Repeat("a", 5000)} {
		rc, _ := copilotDeviceReader(t, rec, bad)
		if out := collectCopilotDevice(context.Background(), &http.Client{Transport: rec}, rc); out.Entry.Status == "ok" || len(rec.requests()) != 0 {
			t.Fatalf("malformed token sent: %q", bad)
		}
	}
}

func TestCopilotDeviceRateLimitAndEndedSubscription(t *testing.T) {
	rec := &copilotRecorder{responses: []copilotReply{{status: 429, header: http.Header{"Retry-After": {"120"}}}}}
	rc, _ := copilotDeviceReader(t, rec, copilotTestToken)
	out := collectCopilotDevice(context.Background(), &http.Client{Transport: rec}, rc)
	if out.Entry.ErrorCode != "http_429" || !out.RetryAfter.Equal(rc.Now.Add(2*time.Minute)) {
		t.Fatalf("429: %+v", out)
	}
	rec = &copilotRecorder{responses: []copilotReply{{status: 200, body: `{"access_type_sku":"subscription_ended","copilot_plan":"individual"}`}}}
	out = collectCopilotDevice(context.Background(), &http.Client{Transport: rec}, rc)
	if out.Entry.ErrorCode != "no_plan" || !out.Invalidate {
		t.Fatalf("ended: %+v", out)
	}
}

func TestParseCopilotUserPulseRules(t *testing.T) {
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	cases := []struct {
		name, body string
		lanes      []string
		check      func(t *testing.T, w []Window)
	}{
		{"unissued placeholder dropped", `{"quota_reset_date_utc":"2027-01-01T00:00:00Z","quota_snapshots":{
			"premium_interactions":{"has_quota":false,"entitlement":0,"remaining":0,"percent_remaining":0},
			"chat":{"has_quota":true,"entitlement":50,"remaining":40,"percent_remaining":80}}}`, []string{"chat"}, nil},
		{"spent business seat kept", `{"quota_reset_date_utc":"2027-01-01T00:00:00Z","quota_snapshots":{
			"premium_interactions":{"has_quota":false,"entitlement":300,"remaining":0,"percent_remaining":0,"credits_used":300}}}`, []string{"premium_interactions"}, nil},
		{"older reply: ran out kept, empty placeholder dropped", `{"quota_reset_date":"2027-01-01","quota_snapshots":{
			"chat":{"entitlement":0,"remaining":0,"percent_remaining":100},
			"completions":{"entitlement":2000,"remaining":0,"percent_remaining":0}}}`, []string{"completions"}, func(t *testing.T, w []Window) {
			if w[0].UsedPercent == nil || *w[0].UsedPercent != 100 || w[0].OverageAllowed != nil {
				t.Fatalf("ran out: %+v", w[0])
			}
		}},
		{"overage permitted is full, with the overrun", `{"quota_reset_date_utc":"2027-01-01T00:00:00Z","quota_snapshots":{
			"premium_interactions":{"has_quota":true,"entitlement":300,"remaining":0,"percent_remaining":0,"overage_permitted":true,"overage_count":50}}}`, []string{"premium_interactions"}, func(t *testing.T, w []Window) {
			if w[0].OverageAllowed == nil || !*w[0].OverageAllowed || w[0].Requests.Over == nil || *w[0].Requests.Over != 50 {
				t.Fatalf("overage: %+v %+v", w[0], w[0].Requests)
			}
		}},
		{"unlimited lane", `{"quota_snapshots":{"chat":{"has_quota":true,"unlimited":true,"entitlement":0,"percent_remaining":100}}}`, []string{"chat"}, func(t *testing.T, w []Window) {
			if w[0].Requests == nil || !w[0].Requests.Unlimited {
				t.Fatalf("unlimited: %+v", w[0])
			}
		}},
		{"token billing without windows", `{"copilot_plan":"business","token_based_billing":true,"quota_snapshots":{}}`, nil, nil},
	}
	for _, c := range cases {
		p := parseCopilotUser([]byte(c.body), now)
		if p.state != "" {
			t.Fatalf("%s: state %q", c.name, p.state)
		}
		var got []string
		for _, w := range p.windows {
			got = append(got, w.Limit)
		}
		if strings.Join(got, ",") != strings.Join(c.lanes, ",") {
			t.Fatalf("%s: lanes %v", c.name, got)
		}
		if c.check != nil {
			c.check(t, p.windows)
		}
	}
	if p := parseCopilotUser([]byte(`{"quota_snapshots":{}}`), now); p.state != "schema_changed" {
		t.Fatalf("empty reply: %+v", p)
	}
	if p := parseCopilotUser([]byte(`not json`), now); p.state != "parse_error" {
		t.Fatalf("garbage: %+v", p)
	}
}

func TestCopilotDeviceFlowRequestsAndStates(t *testing.T) {
	rec := &copilotRecorder{responses: []copilotReply{{status: 200, body: `{"device_code":"3584d83530557fdd1f46af8289938c8ef79f9dc5","user_code":"WDJB-MJHT","verification_uri":"https://github.com/login/device","expires_in":900,"interval":5}`}}}
	code, err := CopilotDeviceStart(context.Background(), &http.Client{Transport: rec})
	if err != nil || code.UserCode != "WDJB-MJHT" || code.VerificationURI != "https://github.com/login/device" || code.Interval != 5 || code.ExpiresIn != 900 {
		t.Fatalf("start: %+v %v", code, err)
	}
	seen := rec.requests()
	form, _ := url.ParseQuery(seen[0].body)
	if seen[0].method != http.MethodPost || seen[0].url != "https://github.com/login/device/code" || form.Get("scope") != "read:user" || form.Get("client_id") != readers.CopilotDeviceClientID || len(form) != 2 {
		t.Fatalf("device code request %+v", seen[0])
	}
	// A verification link carrying a code (the device-code phishing shape) or another host is refused.
	for _, bad := range []string{"https://github.com/login/device?user_code=WDJB-MJHT", "https://evil.example/login/device", "http://github.com/login/device"} {
		rec := &copilotRecorder{responses: []copilotReply{{status: 200, body: `{"device_code":"3584d83530557fdd","user_code":"WDJB-MJHT","verification_uri":"` + bad + `"}`}}}
		if _, err := CopilotDeviceStart(context.Background(), &http.Client{Transport: rec}); err == nil {
			t.Fatalf("accepted %s", bad)
		}
	}
	polls := []struct {
		body, state string
		interval    int
	}{
		{`{"error":"authorization_pending"}`, CopilotDevicePending, 5},
		{`{"error":"slow_down","interval":10}`, CopilotDeviceSlowDown, 10},
		{`{"error":"slow_down"}`, CopilotDeviceSlowDown, 10},
		{`{"error":"access_denied"}`, CopilotDeviceDenied, 0},
		{`{"error":"expired_token"}`, CopilotDeviceExpired, 0},
		{`{"error":"device_flow_disabled"}`, CopilotDeviceFailed, 0},
		{`{"access_token":"` + copilotTestToken + `","token_type":"bearer","scope":"read:user"}`, CopilotDeviceOK, 0},
	}
	for _, p := range polls {
		rec := &copilotRecorder{responses: []copilotReply{{status: 200, body: p.body}}}
		got := CopilotDevicePoll(context.Background(), &http.Client{Transport: rec}, "3584d83530557fdd1f46af8289938c8ef79f9dc5", 5)
		if got.State != p.state || got.Interval != p.interval || (got.State == CopilotDeviceOK) != (got.Token == copilotTestToken) {
			t.Fatalf("%s: %+v", p.body, got)
		}
		form, _ := url.ParseQuery(rec.requests()[0].body)
		if rec.requests()[0].url != "https://github.com/login/oauth/access_token" || form.Get("grant_type") != "urn:ietf:params:oauth:grant-type:device_code" || len(form) != 3 {
			t.Fatalf("poll request %+v", rec.requests()[0])
		}
	}
	// A device code outside the pinned shape never leaves the engine.
	rec = &copilotRecorder{}
	if got := CopilotDevicePoll(context.Background(), &http.Client{Transport: rec}, "bad code&scope=repo", 5); got.State != CopilotDeviceFailed || len(rec.requests()) != 0 {
		t.Fatalf("tampered poll sent: %+v", rec.requests())
	}
}

func TestCopilotDeviceGrantFollowsScopeAndKeychainChoice(t *testing.T) {
	cache := t.TempDir()
	p := Paths{Cache: cache, ReaderAccess: &ReaderAccess{Grants: map[string]ReaderGrant{}}}
	var state consent.State
	applyCopilotDeviceLogin(&p, state, consent.Automatic)
	if _, ok := p.ReaderAccess.Grants["copilot"]; ok {
		t.Fatal("device grant without consent")
	}
	if _, err := os.Stat(filepath.Join(cache, "copilot-device-login")); !os.IsNotExist(err) {
		t.Fatal("profile key must never be created on disk")
	}
	if d, ok := consent.Definition(consent.ScopeCopilotAccountUsageDeviceLogin); !ok || d.DefaultCheck || !d.Keychain || d.Class != consent.Credential {
		t.Fatalf("scope definition %+v", d)
	}
}

// D563 Disconnect: revoking the device-login scope erases the sign-in's readings.
func TestCopilotDeviceDisconnectErasesReadings(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	cache := t.TempDir()
	now := time.Now().UTC()
	state := &readerState{SchemaVersion: 1, Provider: "copilot", NextAttemptAt: now.Add(time.Hour), Entries: []readerEntry{{ProfileKey: "synthetic", Status: "ok",
		Metadata: readerMetadata{CredentialKey: "keyed"}, Account: &Account{Source: "native:copilot", Windows: []Window{{Limit: "chat"}}}}}}
	if err := saveReaderState(cache, state); err != nil {
		t.Fatal(err)
	}
	if err := EraseScope(Paths{Cache: cache}, consent.ScopeCopilotAccountUsageDeviceLogin, false); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(readerPath(cache, "copilot")); !os.IsNotExist(err) {
		t.Fatal("device sign-in reading survived Disconnect", err)
	}
}

// The managed dispatcher runs the device route with the grant and never the runtime route beside it.
func TestCopilotDeviceManagedReadThroughTheDispatcher(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	cache := t.TempDir()
	rec := &copilotRecorder{responses: []copilotReply{{status: 200, body: copilotNormalReply}}}
	previous := nativeClient
	nativeClient = &http.Client{Transport: rec}
	t.Cleanup(func() { nativeClient = previous })
	g := ReaderGrant{SavedLogin: true, Keychain: true, KeychainConsent: "allowed", Generation: "epoch:0:copilot-device", Profiles: []ReaderProfile{copilotDeviceProfile(cache)},
		Credential: func(context.Context) ([]byte, string) { return []byte(copilotTestToken), "" }}
	p := Paths{Cache: cache, ReaderAccess: &ReaderAccess{Grants: map[string]ReaderGrant{"copilot": g}}}
	if legacyNativeReader(p, "copilot") {
		t.Fatal("the runtime route would run beside the device sign-in")
	}
	now := time.Now().UTC()
	if err := refreshManaged(context.Background(), p, "copilot", now); err != nil {
		t.Fatal(err)
	}
	s, err := loadReaderState(cache, "copilot")
	if err != nil || len(s.Entries) != 1 || s.Entries[0].Status != "ok" || s.Entries[0].Account == nil || len(rec.requests()) != 1 {
		t.Fatalf("state %+v %v requests %d", s, err, len(rec.requests()))
	}
	b, _ := os.ReadFile(readerPath(cache, "copilot"))
	if strings.Contains(string(b), "testTOKEN") {
		t.Fatal("token persisted in reader state")
	}
	// The five-minute floor holds: an immediate second read sends nothing.
	if err := refreshManaged(context.Background(), p, "copilot", now.Add(time.Minute)); err != nil || len(rec.requests()) != 1 {
		t.Fatalf("floor broken: %v %d", err, len(rec.requests()))
	}
	// Without the grant the runtime route is the provider's route again.
	if !legacyNativeReader(Paths{Cache: cache, ReaderAccess: &ReaderAccess{Grants: map[string]ReaderGrant{}}}, "copilot") {
		t.Fatal("runtime route not restored after Disconnect")
	}
}
