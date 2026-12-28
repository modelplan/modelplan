// SPDX-License-Identifier: MIT
package quota

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// The do-not-read list, tool by tool (#2672): a read that finds a hidden account sends no usage
// request, and it stores and shows nothing but the reference the app already hides.

const someoneElse = "fedcba9876543210"

func hiding(cache string, ids ...string) context.Context {
	hidden := make(map[string]bool, len(ids))
	for _, id := range ids {
		hidden[id] = true
	}
	return WithHiddenAccounts(context.Background(), cache, func() map[string]bool { return hidden })
}

// recordRequests notes the path of every request the readers send from now on. answer nil keeps the
// client's own server.
func recordRequests(t *testing.T, answer http.RoundTripper) *[]string {
	t.Helper()
	paths := &[]string{}
	old := nativeClient
	if answer == nil {
		answer = old.Transport
	}
	client := *old
	client.Transport = readerFixtureRoundTripper(func(r *http.Request) (*http.Response, error) {
		*paths = append(*paths, r.URL.Path)
		return answer.RoundTrip(r)
	})
	nativeClient = &client
	t.Cleanup(func() { nativeClient = old })
	return paths
}

// shownInput is what the rows get to show of the tool.
func shownInput(p Paths, tool string, at time.Time) []rows.AccountInput {
	in := rows.Input{Now: at}
	AppendManagedRows(&in, p)
	AppendReportRows(&in, ReadPermitted(p, at), false)
	return slices.DeleteFunc(in.Accounts, func(a rows.AccountInput) bool { return a.ToolID != tool })
}

func onlyNamed(t *testing.T, accounts []rows.AccountInput, ref string) {
	t.Helper()
	if len(accounts) != 1 {
		t.Fatalf("the hidden account must stay in the rows once, to be shown again: %+v", accounts)
	}
	a := accounts[0]
	got := ""
	if a.SubscriptionRef != nil {
		got = *a.SubscriptionRef
	}
	if got != ref || len(a.Windows) != 0 || a.Credits != nil || a.ResetCards != nil || a.PlanID != "" {
		t.Fatalf("a hidden account shows more than its reference: %q %+v", got, a)
	}
}

func TestHiddenSavedLoginSendsNoUsageRequest(t *testing.T) {
	usage := map[string]string{"claude": "/api/oauth/usage", "cursor": "/aiserver.v1.DashboardService/GetCurrentPeriodUsage",
		"gemini": "/v1internal:retrieveUserQuota", "grok": "/v1/billing", "kimi": "/coding/v1/usages"}
	// The only requests that may name an account: neither asks for its usage.
	identity := map[string][]string{"claude": {"/api/oauth/profile"}, "gemini": {"/v1internal:loadCodeAssist"}}
	for provider, setup := range productionManagedTests {
		for _, first := range []bool{false, true} {
			name := provider + "/after a reading"
			if first {
				name = provider + "/first read"
			}
			t.Run(name, func(t *testing.T) {
				at, _ := setup(t)
				t.Setenv("MODELPLAN_READERS", "")
				productionConsent(t, provider, true)
				cache := t.TempDir()
				paths := func() Paths { return ProductionPaths(cache, "1.0.0") }
				sent := recordRequests(t, nil)
				read := func(ctx context.Context) {
					t.Helper()
					*sent = nil
					if err := RefreshNativeProviders(ctx, paths(), at, []string{provider}); err != nil {
						t.Fatal(err)
					}
				}
				entry := func() readerEntry {
					t.Helper()
					s, err := loadReaderState(cache, provider)
					if err != nil || len(s.Entries) != 1 || s.Entries[0].Account == nil || s.Entries[0].Account.Subscription == nil {
						t.Fatalf("no account: %+v %v", s, err)
					}
					return s.Entries[0]
				}
				read(hiding(cache, someoneElse))
				if !slices.Contains(*sent, usage[provider]) || len(entry().Account.Windows) == 0 {
					t.Fatalf("a shown account is not read: %v", *sent)
				}
				ref := entry().Account.Subscription.Ref
				if first {
					// The rows know no account any more; the reference table still does.
					if err := os.Remove(readerPath(cache, provider)); err != nil {
						t.Fatal(err)
					}
				}
				at = at.Add(20 * time.Minute)
				read(hiding(cache, ref))
				for _, path := range *sent {
					if !slices.Contains(identity[provider], path) {
						t.Fatalf("a hidden account was asked for more than its identity: %v", *sent)
					}
				}
				e := entry()
				if e.Account.Subscription.Ref != ref || len(e.Account.Windows) != 0 || e.Account.Plan != "" || e.Account.Credits != nil ||
					e.Account.ResetCards != nil || e.Metadata.Plan != "" || e.Metadata.PlanDetails != nil || len(e.ReportedModels) != 0 {
					t.Fatalf("stored more than the reference: %+v %+v", e, e.Account)
				}
				onlyNamed(t, shownInput(paths(), provider, at), ref)

				at = at.Add(20 * time.Minute)
				read(context.Background())
				if !slices.Contains(*sent, usage[provider]) || len(entry().Account.Windows) == 0 || entry().Account.Plan == "" {
					t.Fatalf("shown again, it is not read in full: %v %+v", *sent, entry().Account)
				}
			})
		}
	}
}

func TestHiddenCodexAccountSendsNoUsageRequest(t *testing.T) {
	for _, route := range []string{"oauth", "app-server"} {
		t.Run(route, func(t *testing.T) {
			var home, bin, calls string
			var srv *codexOAuthServer
			if route == "oauth" {
				home, srv, bin, calls = codexOAuthFixture(t)
				writeHiddenCodexSignIn(t, home)
			} else {
				isolateHome(t)
				bin, calls = fakeCodex(t, acctResponse)
			}
			cache, at := t.TempDir(), acctNow
			// asked reports the usage requests of the last read and every method Codex was asked for.
			asked := func() (usage int, methods []string) {
				b, _ := os.ReadFile(calls)
				_ = os.Remove(calls)
				methods = strings.Fields(string(b))
				for _, m := range methods {
					if m == "account/rateLimits/read" {
						usage++
					}
				}
				if srv != nil {
					usage += srv.count()
					srv.mu.Lock()
					srv.requests = nil
					srv.mu.Unlock()
				}
				return usage, methods
			}
			read := func(ctx context.Context) {
				t.Helper()
				if err := RefreshCodexAccount(ctx, cache, bin, at); err != nil {
					t.Fatal(err)
				}
			}
			read(hiding(cache, someoneElse))
			s := loadAccount(cache)
			if n, _ := asked(); n == 0 || s.Route != route || s.SubscriptionRef == "" || len(s.Windows) == 0 {
				t.Fatalf("a shown account is not read by %s: %d %+v", route, n, s)
			}
			ref := s.SubscriptionRef
			at = at.Add(2 * time.Hour)
			read(hiding(cache, ref))
			if n, methods := asked(); n != 0 || slices.Contains(methods, "model/list") {
				t.Fatalf("a hidden account was asked for more than its identity: %d %v", n, methods)
			}
			s = loadAccount(cache)
			if !s.Withheld || s.SubscriptionRef != ref || s.Good != nil || len(s.Windows) != 0 || s.Plan != "" || s.Usage != nil || s.UsageRead || s.Credits != nil || len(s.ReportedModels) != 0 {
				t.Fatalf("stored more than the reference: %+v", s)
			}
			onlyNamed(t, shownInput(ProductionPaths(cache, "1.0.0"), "codex", at), ref)

			at = at.Add(2 * time.Hour)
			read(context.Background())
			if s = loadAccount(cache); s.Withheld || len(s.Windows) == 0 {
				t.Fatalf("shown again, it is not read: %+v", s)
			}
		})
	}
}

func writeHiddenCodexSignIn(t *testing.T, home string) {
	t.Helper()
	claims := map[string]any{"email": "synthetic@example.invalid", "exp": acctNow.Add(240 * time.Hour).Unix()}
	token := codexTestJWT(t, claims)
	body := `{"auth_mode":"chatgpt","tokens":{"id_token":"` + token + `","access_token":"` + token + `","refresh_token":"r","account_id":"synthetic-account"},"last_refresh":"` + acctNow.Format(time.RFC3339) + `"}`
	if err := os.WriteFile(home+"/auth.json", []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

// Codex does not say whose account it is, with an error or with an answer that names none: with a
// hidden Codex account the usage is not asked for.
func TestCodexThatNamesNoAccountIsNotAskedWhileOneIsHidden(t *testing.T) {
	const named = `printf '{"id":3,"result":{"account":{"type":"chatgpt","email":"%s","planType":"pro"},"requiresOpenaiAuth":true}}\n' "$email"`
	for name, reply := range map[string]string{
		"rpc error":  `echo '{"id":3,"error":{"code":-32000,"message":"synthetic"}}'`,
		"no account": `echo '{"id":3,"result":{"account":null,"requiresOpenaiAuth":true}}'`,
		"no email":   `echo '{"id":3,"result":{"account":{"type":"chatgpt","planType":"pro"}}}'`,
	} {
		t.Run(name, func(t *testing.T) {
			isolateHome(t)
			bin, calls := fakeCodex(t, acctResponse)
			cache := t.TempDir()
			if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
				t.Fatal(err)
			}
			ref := loadAccount(cache).SubscriptionRef
			script, _ := os.ReadFile(bin)
			unnamed := bytes.Replace(script, []byte(named), []byte(reply), 1)
			if bytes.Equal(script, unnamed) || os.WriteFile(bin, unnamed, 0o755) != nil {
				t.Fatal("the fixture did not change")
			}
			for i, c := range []struct {
				hidden string
				asked  bool
			}{{ref, false}, {someoneElse, true}} {
				_ = os.Remove(calls)
				_ = RefreshCodexAccount(hiding(cache, c.hidden), cache, bin, acctNow.Add(time.Duration(i+1)*3*time.Hour))
				b, _ := os.ReadFile(calls)
				if got := strings.Contains(string(b), "account/rateLimits/read"); got != c.asked {
					t.Fatalf("hidden %s: usage asked %v, methods %s", c.hidden, got, b)
				}
			}
		})
	}
}

// A saved sign-in without an email is not sent to the usage endpoint while a Codex account is hidden.
func TestCodexSignInWithoutAnEmailIsNotReadWhileOneIsHidden(t *testing.T) {
	home, srv, bin, _ := codexOAuthFixture(t)
	writeHiddenCodexSignIn(t, home)
	cache := t.TempDir()
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
		t.Fatal(err)
	}
	s := loadAccount(cache)
	if s.Route != "oauth" || s.SubscriptionRef == "" {
		t.Fatalf("the sign-in route did not name the account: %+v", s)
	}
	ref := s.SubscriptionRef
	token := codexTestJWT(t, map[string]any{"exp": acctNow.Add(240 * time.Hour).Unix()})
	body := `{"auth_mode":"chatgpt","tokens":{"id_token":"` + token + `","access_token":"` + token + `","refresh_token":"r","account_id":"synthetic-account"},"last_refresh":"` + acctNow.Format(time.RFC3339) + `"}`
	if err := os.WriteFile(home+"/auth.json", []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	for i, c := range []struct {
		hidden string
		asked  bool
	}{{ref, false}, {someoneElse, true}} {
		before := srv.count()
		_ = RefreshCodexAccount(hiding(cache, c.hidden), cache, bin, acctNow.Add(time.Duration(i+1)*3*time.Hour))
		if got := srv.count() > before; got != c.asked {
			t.Fatalf("hidden %s: the usage endpoint asked %v", c.hidden, got)
		}
	}
}

func TestHiddenNativeIdentityOffSkipsKeyFile(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_IDENTITY", "off")
	decideZaiKeyScope(t, true)
	p := nativePaths(t)
	// A read of this file fails closed. The fixed member id needs no key.
	if err := os.MkdirAll(ManualKeyPath(p.Cache), 0o700); err != nil {
		t.Fatal(err)
	}
	x := Selection{Provider: "zai"}
	ctx := hiding(p.Cache, x.Provider+"#"+string(rows.RouteAPIKeyAPI))
	e, _, hidden, _ := hiddenNative(ctx, p, x, consent.Capture().Fence())
	if !hidden || !e.Withheld || e.SubscriptionRef != "" {
		t.Fatal("the hidden member id must suffice even when the key file is unreadable")
	}
}

func TestHiddenNativeDeniedKeySkipsReferenceLookup(t *testing.T) {
	for _, provider := range []string{"zai", "opencodego", "deepseek"} {
		t.Run(provider, func(t *testing.T) {
			isolateHome(t)
			t.Setenv("MODELPLAN_IDENTITY", "on")
			p := nativePaths(t)
			x := Selection{Provider: provider}
			if err := SetManualKey(p.Cache, provider, "synthetic-key", ""); err != nil {
				t.Fatal(err)
			}
			ref := assignSubscription(p.Cache, nativeIdentityBasis(x), "synthetic-key", time.Now())
			if ref == "" {
				t.Fatal("missing fixture reference")
			}
			switch provider {
			case "zai":
				decideZaiKeyScope(t, false)
			case "opencodego":
				d529Set(t, []string{consent.ScopeOpenCodeGoAccountUsageOpenCodeStore}, []string{consent.ScopeOpenCodeGoAccountUsageAPIKey})
			case "deepseek":
				productionConsent(t, provider, false)
			}
			e, _, hidden, _ := hiddenNative(hiding(p.Cache, ref), p, x, consent.Capture().Fence())
			if hidden || e.SubscriptionRef != "" {
				t.Fatal("the denied file key was matched to its reference")
			}
		})
	}
}

func TestHiddenKeyAccountSendsNothing(t *testing.T) {
	refuse := readerFixtureRoundTripper(func(*http.Request) (*http.Response, error) { return nil, errors.New("synthetic") })
	for provider, basis := range map[string]string{"zai": "api-key:zai", "minimax": "api-key:minimax:international",
		"deepseek": "api-key:deepseek", "opencodego": "api-key:opencodego"} {
		t.Run(provider, func(t *testing.T) {
			isolateHome(t)
			t.Setenv("MODELPLAN_READERS", "")
			t.Setenv(nativeReaders[provider].KeyEnv, "synthetic-key")
			p := nativePaths(t)
			source := QuotaSource{Provider: provider, Backend: BackendNative, Enabled: true, Region: nativeReaders[provider].Regions[0]}
			if err := SetConnection(p.ConnectionsFile, source); err != nil {
				t.Fatal(err)
			}
			productionConsent(t, provider, true)
			at := time.Now().UTC()
			ref := assignSubscription(p.Cache, basis, "synthetic-key", at)
			sent := recordRequests(t, refuse)
			if err := RefreshNativeProviders(hiding(p.Cache, ref), p, at, []string{provider}); err != nil {
				t.Fatal(err)
			}
			if len(*sent) != 0 {
				t.Fatalf("a hidden key was sent: %v", *sent)
			}
			onlyNamed(t, shownInput(p, provider, at), ref)
			// The scheduler's plan agrees with the reader.
			if snap := loadNative(p.Cache); snap == nil || len(snap.Providers) != 1 || !snap.Providers[0].Withheld || snap.Providers[0].NativeNextAttemptAt != nil {
				t.Fatalf("the placeholder took a turn: %+v", snap)
			}
			// Nothing was attempted, so showing it again waits for no floor.
			_ = RefreshNativeProviders(hiding(p.Cache, someoneElse), p, at.Add(time.Second), []string{provider})
			if len(*sent) == 0 {
				t.Fatal("a shown key is not read at once")
			}
		})
	}
}

// A pasted key that the app keeps in the Keychain (#1997) names its account only once the app has handed it over. A
// hidden one is then not sent, and the reading it had before does not stay.
func TestHiddenKeychainKeySendsNothing(t *testing.T) {
	for _, c := range []struct{ provider, region, basis, host, body string }{
		{"zai", "china", "api-key:zai", "open.bigmodel.cn", zaiOKBody},
		{"opencodego", "", "api-key:opencodego", "opencode.ai", goOKBody},
	} {
		t.Run(c.provider, func(t *testing.T) {
			isolateHome(t)
			t.Setenv("MODELPLAN_READERS", "")
			t.Setenv(nativeReaders[c.provider].KeyEnv, "")
			ks := &keyServer{body: c.body}
			useClient(t, ks.serve(t), c.host)
			p := nativePaths(t)
			if err := KeepManualKeyInKeychain(p.Cache, c.provider, c.region); err != nil {
				t.Fatal(err)
			}
			if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: c.provider, Backend: BackendNative, Enabled: true, Region: nativeReaders[c.provider].Regions[0]}); err != nil {
				t.Fatal(err)
			}
			productionConsent(t, c.provider, true)
			app := &appKeychain{key: "synthetic-key", status: "ok"}
			p.ManualKeychain = app.read
			at := time.Now().UTC()
			ref := assignSubscription(p.Cache, c.basis, "synthetic-key", at)
			read := func(hidden string, at time.Time) {
				t.Helper()
				if err := RefreshNativeProviders(hiding(p.Cache, hidden), p, at, []string{c.provider}); err != nil {
					t.Fatal(err)
				}
			}
			// The first read has no earlier reading that could name the account.
			read(ref, at)
			if a := ks.seen(); len(a) != 0 || app.asked != 1 {
				t.Fatalf("a hidden key was sent: %d requests, %d reads", len(a), app.asked)
			}
			onlyNamed(t, shownInput(p, c.provider, at), ref)
			// Shown: it is read. Hidden again: nothing more is sent, and its windows are gone.
			at = at.Add(time.Hour)
			read(someoneElse, at)
			if a := ks.seen(); len(a) != 1 || len(nativeEntry(t, p.Cache, c.provider).Windows) == 0 {
				t.Fatalf("a shown key was not read: %d requests", len(a))
			}
			at = at.Add(time.Hour)
			read(ref, at)
			if a := ks.seen(); len(a) != 1 {
				t.Fatalf("a key hidden later was sent: %d requests", len(a))
			}
			onlyNamed(t, shownInput(p, c.provider, at), ref)
		})
	}
}

// The two ZCode routes: the provider file's key and the sign-in.
func TestHiddenZCodeAccountSendsNothing(t *testing.T) {
	for _, route := range []string{"zcode.provider_file_key", "zcode.signin"} {
		t.Run(route, func(t *testing.T) {
			t.Cleanup(lcRestart)
			r := zcodeActivityRoute(t, route)
			scope := consent.ScopeZaiAccountUsageAPIKey
			if route == "zcode.signin" {
				scope = consent.ScopeZaiAccountUsageSavedLogin
			}
			paths := func() Paths { return ProductionPathsWithAdmission(r.cache, "1.0.0", consent.Capture()) }
			good := loadZaiConfigState(r.cache).Good
			if good == nil || good.SubscriptionRef == "" || len(good.Windows) == 0 {
				t.Fatalf("the fixture has no reading: %+v", good)
			}
			ref, at := good.SubscriptionRef, r.at.Add(time.Hour)
			sent := recordRequests(t, nil)
			lcElapse()
			if err := ExecuteScopeRefresh(hiding(r.cache, ref), paths(), scope, at); err != nil {
				t.Fatal(err)
			}
			if len(*sent) != 0 {
				t.Fatalf("a hidden account was read: %v", *sent)
			}
			if good = loadZaiConfigState(r.cache).Good; good == nil || !good.Withheld || len(good.Windows) != 0 || good.Plan != "" || len(good.Cards) != 0 {
				t.Fatalf("stored more than the reference: %+v", good)
			}
			onlyNamed(t, shownInput(paths(), "zai", at), ref)
			lcElapse()
			if err := ExecuteScopeRefresh(hiding(r.cache, someoneElse), paths(), scope, at.Add(time.Hour)); err != nil {
				t.Fatal(err)
			}
			if len(*sent) == 0 {
				t.Fatal("shown again, it is not read")
			}
		})
	}
}

// Kiro, Copilot and Antigravity name no account. Their one member id is known without a read, so the
// tool is not even started.
func TestHiddenToolWithoutAnAccountNameIsNotRead(t *testing.T) {
	for _, provider := range []string{"kiro", "copilot", "antigravity"} {
		t.Run(provider, func(t *testing.T) {
			isolateHome(t)
			t.Setenv("MODELPLAN_READERS", "")
			p := nativePaths(t)
			if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: provider, Backend: BackendNative, Enabled: true}); err != nil {
				t.Fatal(err)
			}
			productionConsent(t, provider, true)
			at := time.Now().UTC()
			reader := *nativeReaders[provider]
			old, reads := nativeReaders[provider], 0
			answer := codexbarEntry{Status: "error", ErrorCode: "network", ObservedAt: at}
			reader.Collect = func(context.Context, *http.Client, string, time.Time) codexbarEntry { reads++; return answer }
			nativeReaders[provider] = &reader
			t.Cleanup(func() { nativeReaders[provider] = old })
			if err := RefreshNativeProviders(hiding(p.Cache, provider+"#runtime_rpc"), p, at, []string{provider}); err != nil {
				t.Fatal(err)
			}
			if reads != 0 {
				t.Fatal("a hidden tool was read")
			}
			onlyNamed(t, shownInput(p, provider, at), "")
			_ = RefreshNativeProviders(hiding(p.Cache, someoneElse), p, at.Add(time.Second), []string{provider})
			if reads != 1 {
				t.Fatal("a shown tool is not read at once")
			}
		})
	}
}

func TestKiroHiddenDuringInitializeSendsNoUsageRequest(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	bin, log := fakeKiro(t, kiroUsage)
	t.Setenv("MODELPLAN_KIRO", bin)
	p := nativePaths(t)
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "kiro", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	productionConsent(t, "kiro", true)
	// The fake records initialize before answering it. From then on the app hides Kiro.
	ctx := WithHiddenAccounts(context.Background(), p.Cache, func() map[string]bool {
		calls, _ := os.ReadFile(log)
		return map[string]bool{"kiro#runtime_rpc": bytes.Contains(calls, []byte("\ninitialize\n"))}
	})
	at := time.Now().UTC()
	if err := RefreshNativeProviders(ctx, p, at, []string{"kiro"}); err != nil {
		t.Fatal(err)
	}
	if calls := kiroCalls(t, log); len(calls) != 2 || calls[1] != "initialize" {
		t.Fatalf("expected only initialize, got %v", calls)
	}
	onlyNamed(t, shownInput(p, "kiro", at), "")
	if !readerAttemptDue(p.Cache, "kiro", at) {
		t.Fatal("the handshake alone should not delay the next usage read")
	}
}

// Hiding a subscription and showing it again is no way around the wait its last real read left.
func TestAHiddenPlaceholderKeepsTheWaitOfTheReadItReplaces(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	t.Setenv("DEEPSEEK_API_KEY", "synthetic-key")
	p := nativePaths(t)
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "deepseek", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	productionConsent(t, "deepseek", true)
	at := time.Now().UTC()
	ref := assignSubscription(p.Cache, "api-key:deepseek", "synthetic-key", at)
	sent := recordRequests(t, readerFixtureRoundTripper(func(*http.Request) (*http.Response, error) { return nil, errors.New("synthetic") }))
	_ = RefreshNativeProviders(context.Background(), p, at, []string{"deepseek"})
	if len(*sent) != 1 {
		t.Fatalf("no first read: %v", *sent)
	}
	// An older cache has no attempt record: only the entry itself says when it was read.
	if err := os.Remove(readerAttemptPath(p.Cache, "deepseek")); err != nil {
		t.Fatal(err)
	}
	_ = RefreshNativeProviders(hiding(p.Cache, ref), p, at.Add(time.Second), []string{"deepseek"})
	_ = RefreshNativeProviders(context.Background(), p, at.Add(2*time.Second), []string{"deepseek"})
	if len(*sent) != 1 {
		t.Fatalf("the wait was lost: %v", *sent)
	}
}
