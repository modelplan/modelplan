// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// Test-only seams for the journeys of #3219 (read_again_journey_test.go), which drive the app's own
// scheduler; it imports this package, so those tests cannot live in package quota itself.

// ReadAgainTool is one tool's real reader over a synthetic provider.
type ReadAgainTool struct {
	Scope string
	Start time.Time
	Cache string
	// Calls counts what reached the provider or the tool's runtime.
	Calls func() int
	// Answer sets what the provider says next; "" is a good answer.
	Answer func(string)
	// SignIn is the user signing in again, or saving a new key.
	SignIn func()
	// OtherAccount is the user signing in to another account; nil when nothing outside an answer shows it.
	OtherAccount func()
	// TimedOut turns the last failure into a timeout, for a runtime with no quick network failure.
	TimedOut func()
	// Asked: the app reads this route only when the user asks (liveRefreshScopes does not list it).
	Asked bool
	// InUse is the tool writing its files without a sign-in.
	InUse func()
	// Quiet makes the last number that moved an old one, so that the read rhythm is at its slowest.
	Quiet func()
}

func (f ReadAgainTool) Paths(a consent.Admission) Paths {
	return ProductionPathsWithAdmission(f.Cache, "1.0.0", a)
}

// CodexTimeoutTool uses the saved sign-in so a transport timeout takes no wall-clock time.
func CodexTimeoutTool(t *testing.T, _ func() time.Time) ReadAgainTool {
	home, srv, _, _ := codexOAuthFixtureWithout(t, true)
	codexGrant(t, consent.ScopeCodexAccountUsageSavedLogin)
	writeCodexAuth(t, home, codexSignedIn(t, acctNow.Add(240*time.Hour)))
	online := nativeClient
	var timeouts atomic.Int32
	return ReadAgainTool{
		Scope: consent.ScopeCodexRuntimeUsage, Start: acctNow, Cache: t.TempDir(),
		Calls: func() int { return int(timeouts.Load()) + len(srv.usage()) },
		Answer: func(answer string) {
			if answer == "" {
				nativeClient = online
				return
			}
			nativeClient = &http.Client{Transport: readerFixtureRoundTripper(func(*http.Request) (*http.Response, error) {
				timeouts.Add(1)
				return nil, context.DeadlineExceeded
			})}
		},
	}
}

// ReadAgainTools builds each one on an isolated home. now is the scheduler's clock.
var ReadAgainTools = map[string]func(*testing.T, func() time.Time) ReadAgainTool{
	"claude": func(t *testing.T, now func() time.Time) ReadAgainTool {
		_ = claudeTestPaths(t)
		claudeClock = now
		status, requests := 200, []string{}
		claudeTestServer(t, &status, &requests)
		f := readAgainHTTP(t, consent.ScopeClaudeAccountUsageSavedLogin, "claude")
		f.Start = claudeTestNow
		root := os.Getenv("CLAUDE_CONFIG_DIR")
		f.SignIn = func() { writeClaudeCredential(t, root, "synthetic-access-token", claudeTestNow.Add(72*time.Hour)) }
		f.OtherAccount = func() {
			readAgainWrite(t, filepath.Join(root, ".claude.json"), `{"oauthAccount":{"accountUuid":"synthetic-account-002","organizationUuid":"synthetic-org-002"}}`, 0o600)
			f.SignIn()
		}
		f.InUse = func() { readAgainTouch(t, filepath.Join(root, ".claude.json"), now()) }
		f.Quiet = readAgainQuiet(t, f, "claude")
		return f
	},
	"codex": func(t *testing.T, _ func() time.Time) ReadAgainTool {
		isolateHome(t)
		home := t.TempDir()
		t.Setenv("CODEX_HOME", home)
		signIn := func(n int) {
			readAgainWrite(t, filepath.Join(home, "auth.json"), `{"synthetic":"`+strings.Repeat("x", n)+`"}`, 0o600)
		}
		signIn(1)
		dir := t.TempDir()
		mode, log, bin := filepath.Join(dir, "mode"), filepath.Join(dir, "calls"), filepath.Join(dir, "codex")
		readAgainWrite(t, mode, "", 0o600)
		readAgainWrite(t, bin, `#!/bin/sh
[ "$1" = app-server ] || exit 2
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
  case "$line" in
    *'"method":"initialize"'*) echo '{"id":'"$id"',"result":{"userAgent":"x"}}' ;;
    *'"method":"account/read"'*) echo '{"id":'"$id"',"result":{"account":{"type":"chatgpt","email":"someone@example.com","planType":"pro"},"requiresOpenaiAuth":true}}' ;;
    *'"method":"model/list"'*) echo '{"id":'"$id"',"result":{"data":[],"nextCursor":null}}' ;;
    *'"method":"account/rateLimits/read"'*) echo read >> "`+log+`"
      if [ "$(cat "`+mode+`")" = network ]; then echo '{"id":'"$id"',"error":{"code":-32600,"message":"synthetic: no network"}}'
      elif [ -s "`+mode+`" ]; then echo '{"id":'"$id"',"error":{"code":-32600,"message":"codex account authentication required to read rate limits"}}'
      else printf '{"id":%s,"result":%s}\n' "$id" '`+strings.ReplaceAll(acctResponse, "\n", "")+`'; fi ;;
  esac
done
`, 0o755)
		t.Setenv("MODELPLAN_CODEX", bin)
		productionConsent(t, "codex", true)
		// Only the runtime: the saved sign-in would be asked first.
		if err := consent.Change(consent.Path(), func(s *consent.State) error {
			delete(s.Scopes, consent.ScopeCodexAccountUsageSavedLogin)
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		return ReadAgainTool{Scope: consent.ScopeCodexRuntimeUsage, Start: acctNow, Cache: t.TempDir(), Calls: readAgainLines(log),
			Answer: func(a string) { readAgainWrite(t, mode, a, 0o600) }, SignIn: func() { signIn(2) }, OtherAccount: func() { signIn(3) }}
	},
	"antigravity": func(t *testing.T, _ func() time.Time) ReadAgainTool {
		isolateHome(t)
		h := newHubFixture(t, true)
		productionConsent(t, "antigravity", true)
		return ReadAgainTool{Scope: consent.ScopeAntigravityRuntimeUsage, Start: now, Cache: t.TempDir(),
			Calls:  func() int { return int(h.requests.Load()) },
			Answer: func(a string) { h.refuse.Store(a != "") }}
	},
	"kiro": func(t *testing.T, _ func() time.Time) ReadAgainTool {
		isolateHome(t)
		dir := t.TempDir()
		answer, log, bin := filepath.Join(dir, "answer"), filepath.Join(dir, "calls"), filepath.Join(dir, "kiro-cli")
		set := func(a string) {
			body := strings.ReplaceAll(kiroUsage, "\n", "")
			if a != "" {
				body = `{"success":false,"message":"Not authenticated. Please login."}`
			}
			readAgainWrite(t, answer, body, 0o600)
		}
		set("")
		readAgainWrite(t, bin, `#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*) echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}' ;;
    *'"method":"_kiro/account/getUsage"'*) echo read >> "`+log+`"; printf '{"jsonrpc":"2.0","id":2,"result":%s}\n' "$(cat "`+answer+`")" ;;
  esac
done
`, 0o755)
		t.Setenv("MODELPLAN_KIRO", bin)
		productionConsent(t, "kiro", true)
		cache := t.TempDir()
		return ReadAgainTool{Scope: consent.ScopeKiroRuntimeUsage, Start: now, Cache: cache, Calls: readAgainLines(log), Answer: set,
			TimedOut: func() { readAgainTimedOut(t, cache, "kiro") }}
	},
	"copilot": func(t *testing.T, _ func() time.Time) ReadAgainTool {
		isolateHome(t)
		bin, log := fakeCopilot(t)
		t.Setenv("MODELPLAN_COPILOT", bin)
		program, _ := os.ReadFile(bin)
		cache := t.TempDir()
		productionConsent(t, "copilot", true)
		return ReadAgainTool{Scope: consent.ScopeCopilotRuntimeUsage, Start: now, Cache: cache,
			TimedOut: func() {
				readAgainTimedOut(t, cache, "copilot")
				s := loadCopilotState(cache)
				s.ErrorCode = "timeout"
				if !saveCopilotState(cache, s) {
					t.Fatal("Copilot state not written")
				}
			},
			Calls: func() int { b, _ := os.ReadFile(log); return strings.Count(string(b), `"method":"connect"`) },
			Answer: func(a string) {
				code, message := "", ""
				if a != "" {
					code, message = "401", "synthetic expired sign-in"
				}
				if a == "timeout" { // the runtime never answers; only its own time limit ends the read
					readAgainWrite(t, bin, "#!/bin/sh\necho '\"method\":\"connect\"' >> '"+log+"'\nexec sleep 60\n", 0o700)
					return
				}
				readAgainWrite(t, bin, string(program), 0o700)
				testenv.SetToolFixture(t, "MODELPLAN_TEST_COPILOT_ERROR_CODE", code)
				testenv.SetToolFixture(t, "MODELPLAN_TEST_COPILOT_ERROR_MESSAGE", message)
			}}
	},
	"zcode key": func(t *testing.T, now func() time.Time) ReadAgainTool {
		isolateHome(t)
		home, _ := os.UserHomeDir()
		writeZCodeProviders(t, home, zcodeTemplateProvider)
		f := readAgainZCode(t, consent.ScopeZaiAccountUsageAPIKey)
		f.SignIn = func() {
			writeZCodeProviders(t, home, strings.ReplaceAll(zcodeTemplateProvider, "zcode-key-canary", "zcode-key-canary-b"))
		}
		f.OtherAccount = f.SignIn // the key is the account
		return f
	},
	"zcode sign-in": func(t *testing.T, now func() time.Time) ReadAgainTool {
		isolateHome(t)
		home, _ := os.UserHomeDir()
		login := zcodeFixture{family: "zai", kind: "individual-coding-plan", accountKey: true}
		dir := writeZCodeLogin(t, home, login)
		path := filepath.Join(dir, "credentials.json")
		f := readAgainZCode(t, consent.ScopeZaiAccountUsageSavedLogin)
		grantZCodeKeychain(t, "allow") // the sign-in's own choice; this store never asks the Keychain
		f.SignIn = func() {
			// The same account again: ZCode seals its store anew, and the account does not move.
			store := map[string]string{}
			b, _ := os.ReadFile(path)
			_ = json.Unmarshal(b, &store)
			for name, v := range store {
				store[name] = zcodeTestEncrypt(t, zcodeDecrypt(v, zcodeTestSecret), zcodeTestSecret)
			}
			b, _ = json.Marshal(store)
			readAgainWrite(t, path, string(b), 0o600)
			readAgainTouch(t, path, now())
		}
		f.OtherAccount = func() {
			store := map[string]string{}
			b, _ := os.ReadFile(path)
			_ = json.Unmarshal(b, &store)
			other := map[string]string{}
			for name, v := range store {
				plain := strings.ReplaceAll(zcodeDecrypt(v, zcodeTestSecret), zcodeIdentityCanary, zcodeIdentityCanary+"-b")
				other[strings.ReplaceAll(name, zcodeIdentityCanary, zcodeIdentityCanary+"-b")] = zcodeTestEncrypt(t, plain, zcodeTestSecret)
			}
			b, _ = json.Marshal(other)
			readAgainWrite(t, path, string(b), 0o600)
			readAgainTouch(t, path, now())
		}
		readAgainTouch(t, path, f.Start.Add(-time.Hour)) // the reader compares this time with its attempts
		return f
	},
	"cursor": readAgainManaged("cursor", consent.ScopeCursorAccountUsageSavedLogin),
	"gemini": readAgainManaged("gemini", consent.ScopeGeminiAccountUsageSavedLogin),
	"grok":   readAgainManaged("grok", consent.ScopeGrokAccountUsageSavedLogin),
	"kimi":   readAgainManaged("kimi", consent.ScopeKimiAccountUsageSavedLogin),
	"glm key": func(t *testing.T, _ func() time.Time) ReadAgainTool {
		isolateHome(t)
		return readAgainPasted(t, readAgainZCode(t, consent.ScopeZaiAccountUsageAPIKey), "zai")
	},
	"minimax key": func(t *testing.T, _ func() time.Time) ReadAgainTool {
		return readAgainEnvironment(t, consent.ScopeMiniMaxAccountUsageAPIKey, "minimax", minimaxModern, minimaxNow)
	},
	"opencode go key": func(t *testing.T, _ func() time.Time) ReadAgainTool {
		isolateHome(t)
		return readAgainPasted(t, readAgainBody(t, consent.ScopeOpenCodeGoAccountUsageAPIKey, "opencodego",
			`{"usage":{"rolling":{"usagePercent":12,"resetInSec":600},"weekly":{"usagePercent":40,"resetInSec":86400}}}`, now), "opencodego")
	},
	"opencode go environment key": func(t *testing.T, _ func() time.Time) ReadAgainTool {
		return readAgainEnvironment(t, consent.ScopeOpenCodeGoAccountUsageAPIKey, "opencodego",
			`{"usage":{"rolling":{"usagePercent":12,"resetInSec":600},"weekly":{"usagePercent":40,"resetInSec":86400}}}`, minimaxNow)
	},
	"kimi key": func(t *testing.T, _ func() time.Time) ReadAgainTool {
		f := readAgainEnvironment(t, consent.ScopeKimiAccountUsageAPIKey, "kimi", string(kimiFixture(t, "counts")), kimiNow)
		f.Asked = true
		return f
	},
}

func init() { // a tool built on another one cannot stand in the literal
	ReadAgainTools["zcode sign-in beside a pasted key"] = func(t *testing.T, now func() time.Time) ReadAgainTool {
		f := ReadAgainTools["zcode sign-in"](t, now)
		readAgainPasted(t, f, "zai")
		d529Set(t, []string{f.Scope}, []string{consent.ScopeZaiAccountUsageAPIKey}) // the pasted key may not be sent
		return f
	}
}

// readAgainEnvironment reads with a key from the environment, which a running app never sees change.
func readAgainEnvironment(t *testing.T, scope, provider, body string, start time.Time) ReadAgainTool {
	isolateHome(t)
	t.Setenv(nativeReaders[provider].KeyEnv, "synthetic-key-a")
	f := readAgainBody(t, scope, provider, body, start)
	d529Set(t, []string{scope}, nil) // the key alone: a saved login would be read first
	if err := SetConnection(f.Paths(consent.Capture()).ConnectionsFile, QuotaSource{Provider: provider, Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	return f
}

// readAgainTimedOut records the last failure as a timeout. The reader's own limit is 20 seconds of real
// time; TestReadAgainCopilot waits for it once.
func readAgainTimedOut(t *testing.T, cache, provider string) {
	s := loadNative(cache)
	for i := range s.Providers {
		if s.Providers[i].Provider == provider {
			s.Providers[i].ErrorCode = "timeout"
		}
	}
	b, _ := json.Marshal(s)
	readAgainWrite(t, nativePath(cache), string(b), 0o600)
}

func readAgainTouch(t *testing.T, path string, at time.Time) {
	t.Helper()
	if err := os.Chtimes(path, at, at); err != nil {
		t.Fatal(err)
	}
}

func readAgainQuiet(t *testing.T, f ReadAgainTool, provider string) func() {
	return func() {
		s, err := loadReaderState(f.Cache, provider)
		if err != nil {
			t.Fatal(err)
		}
		s.ChangedAt = f.Start.Add(-5 * time.Hour)
		if err := saveReaderState(f.Cache, s); err != nil {
			t.Fatal(err)
		}
	}
}

// readAgainManaged is a saved-login reader over its production fixture. A sign-in, to the same account
// or another, is the tool writing its sign-in file again: that is all the reader sees before it reads.
func readAgainManaged(provider, scope string) func(*testing.T, func() time.Time) ReadAgainTool {
	return func(t *testing.T, now func() time.Time) ReadAgainTool {
		start, _ := productionManagedTests[provider](t)
		t.Setenv("MODELPLAN_HISTORY", "off")
		f := readAgainHTTP(t, scope, provider)
		f.Start = start
		profile := nativeReaders[provider].Profiles()[0]
		path := profile.AccountFile
		if files := nativeReaders[provider].LoginFiles; files != nil {
			path = files(profile)[0]
		}
		f.SignIn = func() { readAgainTouch(t, path, now()) }
		f.OtherAccount = f.SignIn
		f.Quiet = readAgainQuiet(t, f, provider)
		return f
	}
}

func readAgainBody(t *testing.T, scope, provider, body string, start time.Time) ReadAgainTool {
	base := nativeClient
	t.Cleanup(func() { nativeClient = base })
	nativeClient = &http.Client{Transport: readerFixtureRoundTripper(func(r *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
	})}
	f := readAgainHTTP(t, scope, provider)
	f.Start = start
	return f
}

// readAgainPasted reads with a key the user pasted in ModelPlan; another key is another account.
func readAgainPasted(t *testing.T, f ReadAgainTool, provider string) ReadAgainTool {
	save := func(key string) {
		if err := SetManualKey(f.Cache, provider, key, ""); err != nil {
			t.Fatal(err)
		}
	}
	save("synthetic-key-a")
	f.SignIn = func() { save("synthetic-key-b") }
	f.OtherAccount = f.SignIn
	return f
}

func readAgainZCode(t *testing.T, scope string) ReadAgainTool {
	t.Setenv("Z_AI_API_KEY", "")
	t.Setenv("MODELPLAN_HISTORY", "off")
	t.Cleanup(lcRestart)
	start := time.Now().UTC().Truncate(time.Second).Add(-6 * time.Hour)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(b861Quota(start))) }))
	t.Cleanup(server.Close)
	useClient(t, server, "api.z.ai")
	f := readAgainHTTP(t, scope, "zai")
	f.Start = start
	return f
}

// readAgainHTTP counts and changes the answers of a reader that asks over HTTP.
func readAgainHTTP(t *testing.T, scope, provider string) ReadAgainTool {
	fault := lcHTTPFaults(t)
	base, calls := nativeClient, new(atomic.Int32)
	counted, retryAfter := *base, new(atomic.Bool)
	counted.Transport = readerFixtureRoundTripper(func(r *http.Request) (*http.Response, error) {
		calls.Add(1)
		if retryAfter.Load() {
			return &http.Response{StatusCode: 429, Status: "429 Too Many Requests", Header: http.Header{"Retry-After": []string{"3600"}},
				Body: io.NopCloser(strings.NewReader("")), Request: r}, nil
		}
		return base.Transport.RoundTrip(r)
	})
	nativeClient = &counted
	t.Cleanup(func() { nativeClient = base })
	productionConsent(t, provider, true)
	return ReadAgainTool{Scope: scope, Cache: t.TempDir(), Calls: func() int { return int(calls.Load()) }, Answer: func(a string) {
		retryAfter.Store(a == "retry-after")
		fault(map[string]lcFault{"network": lcNetwork, "expired": lcHTTP401}[a])
	}}
}

func readAgainWrite(t *testing.T, path, body string, mode os.FileMode) {
	t.Helper()
	if err := os.WriteFile(path, []byte(body), mode); err != nil {
		t.Fatal(err)
	}
}

func readAgainLines(path string) func() int {
	return func() int { b, _ := os.ReadFile(path); return strings.Count(string(b), "\n") }
}
