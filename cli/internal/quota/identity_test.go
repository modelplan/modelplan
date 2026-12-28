package quota

import (
	"context"
	"strconv"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

func TestCodexBindingRequiresVerifiedEvidence(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	t.Setenv("CODEX_HOME", t.TempDir())
	writeCodexAuth(t, CodexHome(), map[string]any{})
	generation := CodexLoginGeneration(CodexHome())
	codexGrant(t, consent.ScopeCodexRuntimeUsage)
	stamp := consent.Capture().State().CaptureStamp(consent.ScopeCodexRuntimeUsage)
	at := acctNow.Add(time.Hour)
	for _, tc := range []struct {
		name string
		change func(*accountSnap)
		want bool
	}{
		{"timeout", func(s *accountSnap) { s.ErrorCode = "timeout" }, true},
		{"transport", func(s *accountSnap) { s.ErrorCode = "network" }, true},
		{"closed", func(s *accountSnap) { s.ErrorCode = "closed" }, true},
		{"signed out", func(s *accountSnap) { s.ErrorCode = "not_signed_in" }, false},
		{"unknown generation", func(s *accountSnap) { s.LoginGeneration = "" }, false},
		{"missing original generation", func(s *accountSnap) { s.FailedReadBinding.Generation = "" }, false},
		{"different generation", func(s *accountSnap) { s.FailedReadBinding.Generation = "other" }, false},
		{"different account", func(s *accountSnap) { s.SubscriptionRef = "other" }, false},
		{"no original grant", func(s *accountSnap) { s.FailedReadBinding.Admission = nil }, false},
		{"no attempt grant", func(s *accountSnap) { s.Admission = nil }, false},
		{"missing verification time", func(s *accountSnap) { s.FailedReadBinding.Observed = time.Time{} }, false},
		{"missing cutoff", func(s *accountSnap) { s.FailedReadBinding.Since = time.Time{} }, false},
		{"withheld success", func(s *accountSnap) { s.Status, s.SubscriptionRef, s.Withheld = "ok", "account", true }, false},
		{"old snapshot", func(s *accountSnap) {
			s.FailedReadBinding = nil
			s.Good = &accountSnap{Status: "ok", SubscriptionRef: "account", LoginGeneration: generation, Admission: stamp, ObservedAt: acctNow}
		}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := &accountSnap{
				SchemaVersion: 1, Status: "error", ErrorCode: "schema_changed", ObservedAt: at,
				LoginGeneration: generation, Admission: stamp, Route: "app-server",
				FailedReadBinding: &codexSessionEvidence{
					Ref: "account", Generation: generation, Observed: acctNow, Since: acctNow, Admission: stamp,
				},
			}
			tc.change(s)
			if err := save(cache, s); err != nil {
				t.Fatal(err)
			}
			ref, since := CodexSessionBinding(cache, at)
			if tc.want && (ref != "account" || !since.Equal(acctNow)) || !tc.want && (ref != "" || !since.IsZero()) {
				t.Fatalf("binding %q since %v", ref, since)
			}
			next := &accountSnap{Status: "ok", SubscriptionRef: "account", LoginGeneration: generation, Admission: stamp, ObservedAt: at}
			next.updateSessionBinding(loadAccount(cache), consent.Capture(), at)
			if next.sessionBindingStart().Equal(acctNow) != tc.want {
				t.Fatalf("unexpected recovery cutoff %v", next.sessionBindingStart())
			}
		})
	}
}

func TestClaudeCodeSubscription(t *testing.T) {
	isolateHome(t)
	home, cache := t.TempDir(), t.TempDir()
	t.Setenv("HOME", home)
	cfg := filepath.Join(home, ".claude.json")
	write := func(account string) {
		t.Helper()
		body := `{"numStartups":3,"projects":{"/home/u/x":{"history":[1,2,3]}},"oauthAccount":{"accountUuid":"` + account + `","organizationUuid":"org-1","emailAddress":"person@example.com","displayName":"Person"},"tips":{}}`
		if err := os.WriteFile(cfg, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	in := StatuslineInput{SessionID: "s"}
	in.Model.ID = "claude-opus-5-5"
	five := 20.0
	in.RateLimits = &struct {
		FiveHour   *ccWindow `json:"five_hour"`
		SevenDay   *ccWindow `json:"seven_day"`
		SpendLimit *ccWindow `json:"spend_limit"`
	}{FiveHour: &ccWindow{UsedPercentage: &five}}
	ref := func(now time.Time) string {
		t.Helper()
		if err := RecordClaudeCode(cache, in, now); err != nil {
			t.Fatal(err)
		}
		as, _ := readClaudeCode(cache, "", time.Now())
		if s := as[0].Subscription; s != nil {
			if s.Status != "verified" || s.Basis != "claude-config" {
				t.Fatalf("binding = %+v", s)
			}
			return s.Ref
		}
		return ""
	}
	now := time.Now()
	write("acct-1")
	a := ref(now)
	if len(a) != 16 || ref(now.Add(2*time.Minute)) != a {
		t.Fatalf("ref = %q", a)
	}
	for _, p := range []string{snapshotPath(cache), subscriptionsPath(cache)} {
		b, _ := os.ReadFile(p)
		for _, leak := range []string{"acct-1", "org-1", "example.com", "Person", "/home/u"} {
			if strings.Contains(string(b), leak) {
				t.Fatalf("%q in %s", leak, p)
			}
		}
	}
	// Signing in to another account changes the file, and the reference with it.
	time.Sleep(10 * time.Millisecond)
	write("acct-2")
	if b := ref(now.Add(4 * time.Minute)); b == "" || b == a {
		t.Fatalf("another account: %q", b)
	}
	write("acct-1")
	os.Chtimes(cfg, now.Add(time.Hour), now.Add(time.Hour))
	if ref(now.Add(6*time.Minute)) != a {
		t.Fatal("the first account comes back with its reference")
	}
	t.Setenv("MODELPLAN_IDENTITY", "off")
	if ref(now.Add(8*time.Minute)) != "" {
		t.Fatal("off is off")
	}
	t.Setenv("MODELPLAN_IDENTITY", "")
	os.Remove(cfg)
	if ref(now.Add(10*time.Minute)) != "" {
		t.Fatal("signed out: no subscription")
	}
}

func TestSubscriptionsMap(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	now := time.Now()
	a := assignSubscription(cache, "api-key:zai", "key-one", now)
	if a == "" || assignSubscription(cache, "api-key:zai", "key-one", now.Add(2*time.Hour)) != a {
		t.Fatal("stable")
	}
	if b := assignSubscription(cache, "api-key:zai", "key-two", now); b == "" || b == a {
		t.Fatal("another key, another subscription")
	}
	if c := assignSubscription(cache, "api-key:opencodego", "key-one", now); c == a {
		t.Fatal("the same string under another basis is another identity")
	}
	b, _ := os.ReadFile(subscriptionsPath(cache))
	if strings.Contains(string(b), "key-one") {
		t.Fatal("identity stored")
	}
	// An unreadable map is left alone and yields no reference.
	os.WriteFile(subscriptionsPath(cache), []byte("{"), 0o600)
	if assignSubscription(cache, "api-key:zai", "key-one", now) != "" {
		t.Fatal("unreadable map")
	}
	if b, _ := os.ReadFile(subscriptionsPath(cache)); string(b) != "{" {
		t.Fatal("unreadable map overwritten")
	}
}

func TestNativeAndCodexBarSubscriptions(t *testing.T) {
	isolateHome(t)
	_, done := zaiServer(t)
	defer done()
	p := nativePaths(t)
	t.Setenv("Z_AI_API_KEY", "test-key")
	SetConnection(p.ConnectionsFile, QuotaSource{Provider: "zai", Backend: BackendNative, Enabled: true})
	now := time.Now()
	if err := RefreshNative(context.Background(), p, now); err != nil {
		t.Fatal(err)
	}
	var got *Binding
	for _, a := range Read(p, now).Accounts {
		if a.Source == "native:zai" {
			got = a.Subscription
		}
	}
	if got == nil || got.Basis != "api-key" || len(got.Ref) != 16 {
		t.Fatalf("native binding = %+v", got)
	}
	b, _ := os.ReadFile(filepath.Join(testdataDir(t), "codexbar", "zai.json"))
	e := parseCodexBar(b, "zai", "", now)
	if e.identity == "" || e.SubscriptionRef != "" {
		t.Fatalf("codexbar identity = %+v", e)
	}
}

func testdataDir(t *testing.T) string {
	wd, _ := os.Getwd()
	return filepath.Join(wd, "testdata")
}

func TestPublishSubscriptionKeepsKnownReferencesDuringContention(t *testing.T) {
	cache := t.TempDir()
	now := time.Now()
	grant := ReaderGrant{Publish: func(func() error) error { return consent.ErrBusy }}
	if got := grant.publishSubscription(cache, "basis", "account", now); got != "" || lookupSubscription(cache, "basis", "account") != "" {
		t.Fatal("created a reference without publication")
	}
	grant.Publish = func(write func() error) error { return write() }
	ref := grant.publishSubscription(cache, "basis", "account", now)
	if ref == "" || lookupSubscription(cache, "basis", "account") != ref {
		t.Fatal("failed to publish a new reference")
	}
	grant.Publish = func(func() error) error {
		t.Fatal("fresh reference required publication")
		return consent.ErrBusy
	}
	if got := grant.publishSubscription(cache, "basis", "account", now.Add(time.Minute)); got != ref {
		t.Fatal("lost the fresh reference")
	}
	due := now.Add(2 * time.Hour)
	grant.Publish = func(func() error) error { return consent.ErrBusy }
	if got := grant.publishSubscription(cache, "basis", "account", due); got != ref {
		t.Fatal("lost the known reference while consent was busy")
	}
	grant.Publish = func(func() error) error { return consent.ErrChanged }
	if got := grant.publishSubscription(cache, "basis", "account", due); got != "" {
		t.Fatal("returned the known reference after the consent fence changed")
	}
	grant.Publish = func(write func() error) error { return write() }
	holdCacheLock(t, filepath.Join(cache, "observed", "subscriptions.lock"))
	if got := grant.publishSubscription(cache, "basis", "account", due); got != ref {
		t.Fatal("lost the known reference while the subscription lock was busy")
	}
	grant.StillValid = func() bool { return false }
	if grant.publishSubscription(cache, "basis", "account", now) != "" {
		t.Fatal("returned a reference after withdrawal")
	}
}

func TestPublishSubscriptionRefreshProtectsActiveReferenceAtCap(t *testing.T) {
	cache := t.TempDir()
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	grant := ReaderGrant{Publish: func(write func() error) error { return write() }}
	oldest := grant.publishSubscription(cache, "basis", "active", now)
	if oldest == "" {
		t.Fatal("missing active reference")
	}
	for i := 1; i < maxSubscriptions; i++ {
		if grant.publishSubscription(cache, "basis", strconv.Itoa(i), now.Add(time.Duration(i)*time.Minute)) == "" {
			t.Fatalf("missing reference %d", i)
		}
	}
	refresh := now.Add(time.Duration(maxSubscriptions) * time.Minute)
	if got := grant.publishSubscription(cache, "basis", "active", refresh); got != oldest {
		t.Fatalf("refresh changed reference %q to %q", oldest, got)
	}
	if grant.publishSubscription(cache, "basis", "new", refresh.Add(time.Minute)) == "" {
		t.Fatal("missing new reference")
	}
	if got := lookupSubscription(cache, "basis", "active"); got != oldest {
		t.Fatalf("active reference %q lost at cap, got %q", oldest, got)
	}
	if got := lookupSubscription(cache, "basis", "1"); got != "" {
		t.Fatalf("oldest idle reference survived eviction: %q", got)
	}
}
