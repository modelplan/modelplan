// SPDX-License-Identifier: MIT
package quota

import (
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
}

func (f ReadAgainTool) Paths(a consent.Admission) Paths {
	return ProductionPathsWithAdmission(f.Cache, "1.0.0", a)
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
      if [ -s "`+mode+`" ]; then echo '{"id":'"$id"',"error":{"code":-32600,"message":"codex account authentication required to read rate limits"}}'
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
			Answer: func(a string) { readAgainWrite(t, mode, a, 0o600) }, SignIn: func() { signIn(2) }}
	},
	"antigravity": func(t *testing.T, _ func() time.Time) ReadAgainTool {
		isolateHome(t)
		h := newHubFixture(t, true)
		productionConsent(t, "antigravity", true)
		return ReadAgainTool{Scope: consent.ScopeAntigravityRuntimeUsage, Start: now, Cache: t.TempDir(),
			Calls:  func() int { return int(h.requests.Load()) },
			Answer: func(a string) { h.refuse.Store(a == "expired") }}
	},
	"kiro": func(t *testing.T, _ func() time.Time) ReadAgainTool {
		isolateHome(t)
		dir := t.TempDir()
		answer, log, bin := filepath.Join(dir, "answer"), filepath.Join(dir, "calls"), filepath.Join(dir, "kiro-cli")
		set := func(a string) {
			body := strings.ReplaceAll(kiroUsage, "\n", "")
			if a == "signed-out" {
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
		return ReadAgainTool{Scope: consent.ScopeKiroRuntimeUsage, Start: now, Cache: t.TempDir(), Calls: readAgainLines(log), Answer: set}
	},
	"copilot": func(t *testing.T, _ func() time.Time) ReadAgainTool {
		isolateHome(t)
		bin, log := fakeCopilot(t)
		t.Setenv("MODELPLAN_COPILOT", bin)
		program, _ := os.ReadFile(bin)
		productionConsent(t, "copilot", true)
		return ReadAgainTool{Scope: consent.ScopeCopilotRuntimeUsage, Start: now, Cache: t.TempDir(),
			Calls: func() int { b, _ := os.ReadFile(log); return strings.Count(string(b), `"method":"connect"`) },
			Answer: func(a string) {
				code, message := "", ""
				if a == "expired" {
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
	"zcode key": func(t *testing.T, _ func() time.Time) ReadAgainTool {
		isolateHome(t)
		home, _ := os.UserHomeDir()
		writeZCodeProviders(t, home, zcodeTemplateProvider)
		f := readAgainZCode(t, consent.ScopeZaiAccountUsageAPIKey)
		f.SignIn = func() {
			writeZCodeProviders(t, home, strings.ReplaceAll(zcodeTemplateProvider, "zcode-key-canary", "zcode-key-canary-b"))
		}
		return f
	},
	"zcode sign-in": func(t *testing.T, _ func() time.Time) ReadAgainTool {
		isolateHome(t)
		home, _ := os.UserHomeDir()
		login := zcodeFixture{family: "zai", kind: "individual-coding-plan", accountKey: true}
		dir := writeZCodeLogin(t, home, login)
		f := readAgainZCode(t, consent.ScopeZaiAccountUsageSavedLogin)
		grantZCodeKeychain(t, "allow") // the sign-in's own choice; this store never asks the Keychain
		f.SignIn = func() {
			// The same account again: ZCode seals its store anew, and the account does not move.
			path := filepath.Join(dir, "credentials.json")
			store := map[string]string{}
			b, _ := os.ReadFile(path)
			_ = json.Unmarshal(b, &store)
			for name, v := range store {
				store[name] = zcodeTestEncrypt(t, zcodeDecrypt(v, zcodeTestSecret), zcodeTestSecret)
			}
			b, _ = json.Marshal(store)
			readAgainWrite(t, path, string(b), 0o600)
		}
		return f
	},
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
