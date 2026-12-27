// SPDX-License-Identifier: MIT
package quota

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// #2986, repair part 1. The provider answers each credential by itself: the test says which one it refuses.
type refusedKeyRig struct {
	t         *testing.T
	home      string
	cache     string
	now       time.Time
	mu        sync.Mutex
	status    map[string]int // credential text -> HTTP status; 200 with its own percentage otherwise
	sent      []string
	loginRead int
}

const (
	refusedEnvKey      = "env-key-canary"
	refusedProviderKey = "zcode-key-canary" // zcodeTemplateProvider
)

var refusedKeyPercent = map[string]int{fakeZaiKey: 25, refusedProviderKey: 30, refusedEnvKey: 35, zcodeAccountCanary: 40, "account-key-after": 45}

func newRefusedKeyRig(t *testing.T) *refusedKeyRig {
	isolateHome(t)
	t.Setenv("Z_AI_API_KEY", "")
	t.Setenv("MODELPLAN_HISTORY", "off")
	t.Cleanup(lcRestart)
	home, _ := os.UserHomeDir()
	r := &refusedKeyRig{t: t, home: home, cache: t.TempDir(), now: time.Now().UTC().Truncate(time.Second).Add(-4 * time.Hour), status: map[string]int{}}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		r.mu.Lock()
		defer r.mu.Unlock()
		credential := strings.TrimPrefix(q.Header.Get("Authorization"), "Bearer ")
		r.sent = append(r.sent, credential)
		if code := r.status[credential]; code != 0 {
			w.WriteHeader(code)
			return
		}
		fmt.Fprintf(w, `{"success":true,"code":200,"data":{"limits":[{"type":"TOKENS_LIMIT","unit":3,"number":5,"percentage":%d,"nextResetTime":%d}]}}`,
			refusedKeyPercent[credential], time.Now().Add(24*time.Hour).UnixMilli())
	}))
	t.Cleanup(server.Close)
	useClient(t, server, "api.z.ai", "open.bigmodel.cn", "zcode.z.ai")
	old := zcodeLoginRead
	zcodeLoginRead = func(path string) ([]byte, error) { r.loginRead++; return old(path) }
	t.Cleanup(func() { zcodeLoginRead = old })
	return r
}

func (r *refusedKeyRig) login(f zcodeFixture) string { return writeZCodeLogin(r.t, r.home, f) }

func (r *refusedKeyRig) paste() {
	r.t.Helper()
	if err := SetManualKey(r.cache, "zai", fakeZaiKey, "global"); err != nil {
		r.t.Fatal(err)
	}
}

// grantKey records the pasted key's scope as the app does: with the default variable's name on the record.
func (r *refusedKeyRig) grantKey() {
	r.t.Helper()
	s, err := consent.EnsureStore(consent.Path())
	if err != nil {
		r.t.Fatal(err)
	}
	_, err = consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "r2986-key-" + time.Now().Format("150405.000000000"), ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation,
		ConsentTextVersion: consent.TextVersion, Allow: []string{consent.ScopeZaiAccountUsageAPIKey}},
		consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) {
			return consent.Record{ReaderID: "native:zai", Backend: "native", KeyEnv: "Z_AI_API_KEY"}, nil
		}})
	if err != nil {
		r.t.Fatal(err)
	}
}

func (r *refusedKeyRig) paths() Paths {
	return ProductionPathsWithAdmission(r.cache, "1.0.0", consent.Capture())
}

func (r *refusedKeyRig) route() string { return zaiAdapter{}.SelectedRoute(r.paths()) }

// read runs the read the planner allows at the present time and returns the credential it sent.
func (r *refusedKeyRig) read() string {
	r.t.Helper()
	lcElapse()
	scope := SelectedZaiAccountScope(r.paths())
	plan, err := PlanScopeRefresh(r.paths(), scope, r.now)
	if err != nil || !plan.Admitted || !plan.BudgetKnown {
		r.t.Fatalf("plan %+v, %v", plan, err)
	}
	r.now = plan.At
	r.mu.Lock()
	r.sent = nil
	r.mu.Unlock()
	_ = ExecuteScopeRefresh(context.Background(), r.paths(), scope, r.now)
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, s := range r.sent {
		if s != "" {
			return s
		}
	}
	return ""
}

func (r *refusedKeyRig) source() (SourceStatus, *Account) {
	report := ReadPermitted(r.paths(), r.now.Add(time.Second))
	for _, s := range report.Sources {
		if s.Source == "native:zai" {
			return s, zcodeAccount(report)
		}
	}
	return SourceStatus{}, zcodeAccount(report)
}

func (r *refusedKeyRig) wantPercent(step string, want float64) *Account {
	r.t.Helper()
	s, a := r.source()
	if s.Status != "ok" || a == nil || len(a.Windows) != 1 || a.Windows[0].UsedPercent == nil || *a.Windows[0].UsedPercent != want {
		r.t.Fatalf("%s: source %+v, account %+v, want %v%%", step, s, a, want)
	}
	return a
}

var refusedKeyScanLogin = zcodeFixture{family: "zai", kind: "individual-coding-plan", accountKey: true}

func (r *refusedKeyRig) row() *rows.Row {
	r.t.Helper()
	now := r.now.Add(time.Second)
	row := replayRow(r.t, ReadPermitted(r.paths(), now), "zai", now)
	if row == nil {
		r.t.Fatal("missing GLM row")
	}
	return row
}

func TestRefusedPastedKeyGivesWayToTheAllowedScanLogin(t *testing.T) {
	for _, code := range []int{401, 403} {
		for _, recorded := range []bool{false, true} {
			t.Run(fmt.Sprintf("%d recorded=%v", code, recorded), func(t *testing.T) {
				r := newRefusedKeyRig(t)
				r.login(refusedKeyScanLogin)
				r.paste()
				if recorded {
					r.grantKey()
				}
				grantZCodeKeychain(t, "allow")
				if recorded {
					r.grantKey()
				}
				if got := r.route(); got != "zai.manual_key" {
					t.Fatalf("before the refusal the entered key is first, got %s", got)
				}
				r.status[fakeZaiKey] = code
				if got := r.read(); got != fakeZaiKey {
					t.Fatalf("first read sent %q", got)
				}
				refusedAt := r.now
				if got := r.route(); got != "zcode.signin" {
					t.Fatalf("next route %s, want the allowed scan login", got)
				}
				if row := r.row(); row.Reason.Code == rows.CodeHTTP401 || row.Reason.Code == rows.CodeSavedKeyRefused {
					t.Fatalf("before the first sign-in read: %+v", row.Reason)
				}
				if got := r.read(); got != zcodeAccountCanary {
					t.Fatalf("second read sent %q", got)
				}
				if waited := r.now.Sub(refusedAt); waited != zcodeGenerationRetryFloor {
					t.Fatalf("the scan login was read after %v, want %v", waited, zcodeGenerationRetryFloor)
				}
				r.wantPercent("after the takeover", 40)
				// The refused key stays saved, is named as refused, and is not sent again, also after a restart.
				if !ManualKeyPresent(r.cache, "zai") || !ManualKeyRefusedNow(r.cache, "zai") {
					t.Fatal("the refused key must stay saved and be known as refused")
				}
				lcRestart()
				for i := 0; i < 3; i++ {
					if got := r.read(); got != zcodeAccountCanary {
						t.Fatalf("later read %d sent %q", i, got)
					}
				}
				b, err := os.ReadFile(zaiRefusedKeysPath(r.cache))
				if err != nil || bytes.Contains(b, []byte(fakeZaiKey)) || bytes.Contains(b, []byte(r.home)) {
					t.Fatalf("the verdict must hold neither key nor path: %s, %v", b, err)
				}
			})
		}
	}
}

func TestPassedSavedKeyTestSupersedesRefusalBeforeRefresh(t *testing.T) {
	r := newRefusedKeyRig(t)
	r.paste()
	r.grantKey()
	r.status[fakeZaiKey] = 401
	if got := r.read(); got != fakeZaiKey {
		t.Fatalf("first read sent %q", got)
	}
	if row := r.row(); row.Reason.Code != rows.CodeSavedKeyRefused {
		t.Fatalf("before the test: %+v", row.Reason)
	}
	before, err := readReaderAttempt(r.cache, zaiVendor)
	if err != nil || before.NextAttemptAt.IsZero() {
		t.Fatalf("before the test: budget %+v, %v", before, err)
	}
	r.status[fakeZaiKey] = 0
	if got := TestStoredManualKey(context.Background(), nil, r.cache, "zai", r.now, nil); got != ManualKeyOK {
		t.Fatalf("test of the saved key: %s", got)
	}
	if row := r.row(); row.Reason.Code == rows.CodeHTTP401 || row.Reason.Code == rows.CodeSavedKeyRefused {
		t.Fatalf("after the test, before refresh: %+v", row.Reason)
	}
	after, err := readReaderAttempt(r.cache, zaiVendor)
	if err != nil || !after.NextAttemptAt.Equal(before.NextAttemptAt) {
		t.Fatalf("the test moved the next attempt from %v to %v, %v", before.NextAttemptAt, after.NextAttemptAt, err)
	}
}

func TestPassedSavedKeyTestKeepsEarlierWindows(t *testing.T) {
	r := newRefusedKeyRig(t)
	r.paste()
	r.grantKey()
	r.read()
	r.wantPercent("before refusal", 25)
	r.status[fakeZaiKey] = 401
	r.read()
	r.status[fakeZaiKey] = 0
	if got := TestStoredManualKey(context.Background(), nil, r.cache, "zai", r.now, nil); got != ManualKeyOK {
		t.Fatalf("test of the saved key: %s", got)
	}
	row := r.row()
	if len(row.Accounts) != 1 || row.Accounts[0].LastFailure != nil {
		t.Fatalf("after the test: %+v", row)
	}
	if _, a := r.source(); a == nil || !a.Stale || len(a.Windows) != 1 || a.Windows[0].UsedPercent == nil || *a.Windows[0].UsedPercent != 25 {
		t.Fatalf("expected the stale reading: %+v", a)
	}
}

// Without an allowed sign-in the refused key stays the route and its refusal the reason; no sign-in file is opened.
func TestRefusedPastedKeyStaysWithoutAnAllowedLogin(t *testing.T) {
	for _, choice := range []string{"undecided", "keychain denied", "scope denied"} {
		t.Run(choice, func(t *testing.T) {
			r := newRefusedKeyRig(t)
			r.login(refusedKeyScanLogin)
			r.paste()
			r.grantKey()
			switch choice {
			case "keychain denied":
				grantZCodeKeychain(t, "deny")
				r.grantKey()
			case "scope denied":
				refusedKeyDeny(t, consent.ScopeZaiAccountUsageSavedLogin)
			}
			r.status[fakeZaiKey] = 401
			for i := 0; i < 2; i++ {
				if got := r.read(); got != fakeZaiKey {
					t.Fatalf("read %d sent %q", i, got)
				}
				if got := r.route(); got != "zai.manual_key" {
					t.Fatalf("route %s", got)
				}
			}
			if s, a := r.source(); s.Status != "unavailable" || a != nil || s.ErrorCode != savedKeyRefusedCode {
				t.Fatalf("source %+v, account %+v", s, a)
			}
			if r.loginRead != 0 {
				t.Fatal("a sign-in file was opened without its consent")
			}
		})
	}
}

// The vendor replaced the key when the sign-in changed: ZCode's own current key is read with no user action.
func TestRefusedPastedKeyGivesWayToZCodesCurrentKey(t *testing.T) {
	for _, recorded := range []bool{false, true} {
		r := newRefusedKeyRig(t)
		writeZCodeProviders(t, r.home, zcodeTemplateProvider)
		r.paste()
		if recorded {
			r.grantKey()
		}
		if got := r.read(); got != fakeZaiKey {
			t.Fatalf("first read sent %q", got)
		}
		before := r.wantPercent("entered key", 25)
		r.status[fakeZaiKey] = 401
		if got := r.read(); got != fakeZaiKey {
			t.Fatalf("second read sent %q", got)
		}
		if got := r.route(); got != "zcode.provider_file_key" {
			t.Fatalf("recorded=%v: next route %s", recorded, got)
		}
		// Another key proves no account: nothing of the entered key's reading is shown as this one's.
		if _, a := r.source(); a != nil {
			t.Fatalf("the earlier key's reading was carried over: %+v", a)
		}
		if got := r.read(); got != refusedProviderKey {
			t.Fatalf("third read sent %q", got)
		}
		after := r.wantPercent("ZCode's key", 30)
		if before.Subscription == nil || after.Subscription == nil || before.Subscription.Ref == after.Subscription.Ref {
			t.Fatalf("two keys were merged into one subscription: %+v %+v", before.Subscription, after.Subscription)
		}
		// Both refused: the entered key is the route and reports it; nothing alternates.
		r.status[refusedProviderKey] = 401
		r.read()
		if got := r.route(); got != "zai.manual_key" {
			t.Fatalf("with both keys refused the route is %s", got)
		}
	}
}

func TestRefusedZCodeAndEnvironmentKeysGiveWayToTheAllowedScanLogin(t *testing.T) {
	t.Run("provider file", func(t *testing.T) {
		r := newRefusedKeyRig(t)
		r.login(refusedKeyScanLogin)
		writeZCodeProviders(t, r.home, zcodeTemplateProvider)
		grantZCodeKeychain(t, "allow")
		r.status[refusedProviderKey] = 401
		if got := r.read(); got != refusedProviderKey {
			t.Fatalf("first read sent %q", got)
		}
		if got := r.read(); got != zcodeAccountCanary {
			t.Fatalf("second read sent %q", got)
		}
		r.wantPercent("scan login", 40)
		// A rewritten file is another revision: its key is asked again.
		file := ZCodeProviderConfig(r.home)
		later := time.Now().Add(2 * time.Second)
		if err := os.Chtimes(file, later, later); err != nil {
			t.Fatal(err)
		}
		if got := r.route(); got != "zcode.provider_file_key" {
			t.Fatalf("after the rewrite the route is %s", got)
		}
	})
	t.Run("environment", func(t *testing.T) {
		r := newRefusedKeyRig(t)
		t.Setenv("Z_AI_API_KEY", refusedEnvKey)
		r.login(refusedKeyScanLogin)
		grantZCodeKeychain(t, "allow")
		r.grantKey()
		r.status[refusedEnvKey] = 401
		if got := r.read(); got != refusedEnvKey {
			t.Fatalf("first read sent %q", got)
		}
		if got := r.read(); got != zcodeAccountCanary {
			t.Fatalf("second read sent %q", got)
		}
		t.Setenv("Z_AI_API_KEY", "another-env-key")
		if got := r.route(); got != "zai.env_key" {
			t.Fatalf("another environment key is asked, got %s", got)
		}
	})
}

func TestOnlyARefusalPassesOverAKey(t *testing.T) {
	r := newRefusedKeyRig(t)
	r.login(refusedKeyScanLogin)
	r.paste()
	grantZCodeKeychain(t, "allow")
	for _, code := range []int{429, 503} {
		r.status[fakeZaiKey] = code
		if got := r.read(); got != fakeZaiKey {
			t.Fatalf("%d: sent %q", code, got)
		}
		if got := r.route(); got != "zai.manual_key" {
			t.Fatalf("%d moved the route to %s", code, got)
		}
	}
	if _, err := os.Stat(zaiRefusedKeysPath(r.cache)); !os.IsNotExist(err) {
		t.Fatalf("a transient failure left a verdict: %v", err)
	}
}

// A replaced key is asked first again; a removed one leaves the sign-in; a withdrawn sign-in returns the route to
// the key; Forget erases the verdict.
func TestRefusalFollowsTheKeyAndTheConsent(t *testing.T) {
	r := newRefusedKeyRig(t)
	r.login(refusedKeyScanLogin)
	r.paste()
	grantZCodeKeychain(t, "allow")
	r.grantKey()
	r.status[fakeZaiKey] = 401
	r.read()
	r.read()
	r.wantPercent("scan login", 40)

	r.paste() // the same text saved again is the user's new decision
	if got := r.route(); got != "zai.manual_key" || ManualKeyRefusedNow(r.cache, "zai") {
		t.Fatalf("a saved key must be asked first, got %s", got)
	}
	r.read()
	if got := r.route(); got != "zcode.signin" {
		t.Fatalf("refused again, got %s", got)
	}
	r.status[fakeZaiKey] = 0
	if got := TestStoredManualKey(context.Background(), nil, r.cache, "zai", r.now, nil); got != ManualKeyOK {
		t.Fatalf("test of the saved key: %s", got)
	}
	if got := r.route(); got != "zai.manual_key" {
		t.Fatalf("a key that passed its test is the source again, got %s", got)
	}
	r.status[fakeZaiKey] = 401
	r.read()

	refusedKeyDeny(t, consent.ScopeZaiAccountUsageSavedLogin)
	if got := r.route(); got != "zai.manual_key" {
		t.Fatalf("without the sign-in's consent the route is %s", got)
	}
	if _, a := r.source(); a != nil {
		t.Fatalf("the withdrawn sign-in's reading is still shown: %+v", a)
	}
	grantZCodeKeychain(t, "allow")
	r.grantKey()
	if err := RemoveManualKey(r.cache, "zai"); err != nil {
		t.Fatal(err)
	}
	if got := r.route(); got != "zcode.signin" {
		t.Fatalf("after Remove the route is %s (%s)", got, r.paths().ZCodeLoginRoute)
	}
	if err := forgetProductionReaderState(r.cache, "zai", consent.ScopeZaiAccountUsageAPIKey); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(zaiRefusedKeysPath(r.cache)); !os.IsNotExist(err) {
		t.Fatalf("Forget left the verdict: %v", err)
	}
}

// The sign-in's subscription keeps its reference when the vendor replaces the account's key; another account, or a
// key whose account nothing proves, gets its own and shows nothing of the first.
func TestSubscriptionContinuesOnlyForTheProvenAccount(t *testing.T) {
	r := newRefusedKeyRig(t)
	dir := r.login(refusedKeyScanLogin)
	grantZCodeKeychain(t, "allow")
	r.read()
	first := r.wantPercent("scan login", 40)
	r.paste()
	r.read()
	pasted := r.wantPercent("entered key", 25)
	r.status[fakeZaiKey] = 401
	r.read()
	replaceZCodeAccountKey(t, dir, "account-key-after")
	if got := r.read(); got != "account-key-after" {
		t.Fatalf("the replaced key was not used, sent %q", got)
	}
	again := r.wantPercent("the same account with its new key", 45)
	if first.Subscription == nil || again.Subscription == nil || pasted.Subscription == nil {
		t.Fatal("a reading has no subscription")
	}
	if first.Subscription.Ref != again.Subscription.Ref {
		t.Fatal("the same account lost its subscription")
	}
	if pasted.Subscription.Ref == again.Subscription.Ref {
		t.Fatal("the entered key's subscription was merged with the sign-in's")
	}
	switchZCodeAccount(t, dir, "account-key-after")
	if _, a := r.source(); a != nil && a.Subscription != nil && a.Subscription.Ref == again.Subscription.Ref {
		t.Fatalf("another account shows the earlier subscription's reading: %+v", a)
	}
}

func replaceZCodeAccountKey(t *testing.T, dir, key string) {
	t.Helper()
	review1284Edit(t, dir, "credentials.json", func(m map[string]any) {
		for name := range m {
			if strings.HasSuffix(name, ":api-key") {
				m[name] = zcodeTestEncrypt(t, key, zcodeTestSecret)
			}
		}
	})
}

func switchZCodeAccount(t *testing.T, dir, key string) {
	t.Helper()
	review1284Edit(t, dir, "credentials.json", func(m map[string]any) {
		for name := range m {
			if strings.HasSuffix(name, ":api-key") {
				delete(m, name)
			}
		}
		m["oauth:zai:user_info"] = zcodeTestEncrypt(t, `{"user_id":"another-identity"}`, zcodeTestSecret)
		m["account-provider:coding-plan:account:zai-individual-coding-plan:account:another-identity:api-key"] = zcodeTestEncrypt(t, key, zcodeTestSecret)
	})
}

func refusedKeyDeny(t *testing.T, scope string) {
	t.Helper()
	s, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "r2986-deny-" + time.Now().Format("150405.000000000"), ExpectStoreEpoch: s.StoreEpoch,
		ExpectGeneration: s.Generation, ConsentTextVersion: consent.TextVersion, Deny: []string{scope}}, consent.GrantHooks{Cleanup: func(string, bool) error { return nil }}); err != nil {
		t.Fatal(err)
	}
}

// A WeChat-bound account, in the two profile layouts ZCode is known to store (Token Monitor zcodeDiscovery.js,
// storedProfileIdentity). Neither ZCode's files nor Token Monitor name WeChat: the account is recognised by its profile
// id alone, whatever its display name. Synthetic; a third layout is not guessed and reads as signed out.
func TestWeChatBoundLoginIsRecognised(t *testing.T) {
	const id, name = "wechat-bound-identity", "\u5fae\u4fe1\u7528\u6237"
	normalized := `{"id":"` + id + `","username":"wx_synthetic","displayName":"` + name + `"}`
	for label, c := range map[string]struct {
		family, profile string
		read            bool
	}{
		"bigmodel normalized":        {"bigmodel", normalized, true},
		"zai normalized":             {"zai", normalized, true},
		"zai raw user info":          {"zai", `{"user_id":"` + id + `","name":"` + name + `"}`, true},
		"unknown layout, no user id": {"zai", `{"openid":"` + id + `","unionid":"u","nickname":"` + name + `"}`, false},
	} {
		t.Run(label, func(t *testing.T) {
			r := newRefusedKeyRig(t)
			dir := r.login(zcodeFixture{family: c.family, kind: "individual-coding-plan"})
			review1284Edit(t, dir, "credentials.json", func(m map[string]any) {
				m["oauth:"+c.family+":user_info"] = zcodeTestEncrypt(t, c.profile, zcodeTestSecret)
				m["account-provider:coding-plan:account:"+c.family+"-individual-coding-plan:account:"+id+":api-key"] = zcodeTestEncrypt(t, zcodeAccountCanary, zcodeTestSecret)
			})
			r.paste()
			grantZCodeKeychain(t, "allow")
			r.status[fakeZaiKey] = 401
			if got := r.read(); got != fakeZaiKey {
				t.Fatalf("first read sent %q", got)
			}
			got := r.read()
			if !c.read {
				if s, a := r.source(); got != "" || a != nil || s.ErrorCode != "login_expired" {
					t.Fatalf("an unknown layout must not be guessed: sent %q, source %+v", got, s)
				}
				return
			}
			if got != zcodeAccountCanary {
				t.Fatalf("the login was not used, sent %q", got)
			}
			r.wantPercent("WeChat-bound login", 40)
		})
	}
}

// #2986, repair part 2: http_401 on the pasted key gives the reason and step of the shared fixture that the cockpit and
// the native surfaces read (desktop/tests/shared/reader-causes.json). A key found on this Mac keeps its own code.
func TestRefusedSavedKeyHasOneReasonAndStep(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "..", "..", "desktop", "tests", "shared", "reader-causes.json"))
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Cases []struct {
			Tool     string `json:"tool"`
			Provider struct {
				ErrorCode  string `json:"errorCode"`
				Credential string `json:"credential"`
			} `json:"provider"`
			RowCode  string `json:"rowCode"`
			Settings struct {
				Reason rows.Text `json:"reason"`
			} `json:"settings"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(b, &f); err != nil {
		t.Fatal(err)
	}
	checked := 0
	for _, c := range f.Cases {
		status := map[string]int{"http_401": 401, "http_403": 403}[c.Provider.ErrorCode]
		if c.Provider.Credential != "pasted_key" || status == 0 {
			continue
		}
		checked++
		t.Run(c.Provider.ErrorCode, func(t *testing.T) {
			r := newRefusedKeyRig(t)
			r.paste()
			r.grantKey()
			failure := func(step string) *rows.Row {
				t.Helper()
				row := replayRow(t, ReadPermitted(r.paths(), r.now.Add(time.Second)), c.Tool, r.now.Add(time.Second))
				if row == nil {
					t.Fatalf("%s: no row", step)
				}
				return row
			}
			// With an earlier reading: the numbers stay, and the failure beside them names the key.
			r.read()
			r.status[fakeZaiKey] = status
			r.read()
			row := failure("kept reading")
			if len(row.Accounts) != 1 || row.Accounts[0].LastFailure == nil || string(row.Accounts[0].LastFailure.Code) != c.RowCode {
				t.Fatalf("kept reading: %+v", row)
			}
			// Without one: the row's own reason and step.
			r.paste()
			r.read()
			row = failure("no reading")
			if string(row.Reason.Code) != c.RowCode || row.Reason.Text != c.Settings.Reason || row.State != rows.StateNeedsAction ||
				row.NextStep == nil || row.NextStep.Action != rows.ActionOpenSettingsConsent {
				t.Fatalf("no reading: %+v", row)
			}
		})
	}
	if checked != 2 {
		t.Fatalf("%d pasted-key cases in the shared fixture", checked)
	}

	r := newRefusedKeyRig(t)
	t.Setenv("Z_AI_API_KEY", refusedEnvKey)
	r.grantKey()
	r.status[refusedEnvKey] = 401
	r.read()
	if s, _ := r.source(); s.ErrorCode != "http_401" {
		t.Fatalf("a detected key is not the saved key: %+v", s)
	}
}
