// SPDX-License-Identifier: MIT
//go:build modelplan_reader_journey

package quota

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// The journey executable uses the production app server, admission, parsers
// and caches. Its test-only build replaces only upstreams and runtime discovery.
func init() {
	route := os.Getenv("MODELPLAN_TEST_READER_JOURNEY")
	switch route {
	case "claude-file", "claude-keychain", "claude-statusline":
		root := filepath.Join(journeyHome(), ".claude")
		if err := os.MkdirAll(root, 0700); err != nil {
			panic("create Claude fixture profile")
		}
		journeyScript("claude", "echo 2.1.0")
		if route == "claude-file" {
			credential := fmt.Sprintf(`{"claudeAiOauth":{"accessToken":"synthetic-d726-claude","scopes":["user:profile"],"subscriptionType":"max","expiresAt":%d}}`, time.Now().Add(time.Hour).UnixMilli())
			if err := os.WriteFile(filepath.Join(root, ".credentials.json"), []byte(credential), 0600); err != nil {
				panic("write Claude fixture credential")
			}
		}
		nativeClient = &http.Client{Transport: journeyClaudeTransport{}, Timeout: nativeTimeout}
	case "antigravity-hub":
		journeyAntigravityServer(true)
	case "antigravity-language-server":
		journeyAntigravityServer(false)
	case "antigravity-agy":
		antigravityCommand = func(context.Context, string, ...string) ([]byte, error) { return nil, nil }
		antigravityOffline = func() bool { return false }
		journeyAntigravityHome()
		journeyScript("agy", journeyAgy)
	case "copilot-sdk":
		journeyScript("copilot", journeyCopilot)
	case "kiro-acp":
		journeyScript("kiro-cli", journeyKiro)
	}
}

type journeyClaudeTransport struct{}

func (journeyClaudeTransport) ReaderSingleAttempt() {}

func (journeyClaudeTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.URL.Host != "api.anthropic.com" || r.Method != http.MethodGet ||
		r.Header.Get("Authorization") != "Bearer synthetic-d726-claude" {
		return nil, errors.New("unexpected fixture request")
	}
	var body string
	switch r.URL.Path {
	case "/api/oauth/profile":
		body = `{"account":{"uuid":"journey-account"},"organization":{"uuid":"journey-org"}}`
	case "/api/oauth/usage":
		reset := time.Now().UTC().Add(6 * time.Hour).Format(time.RFC3339)
		body = fmt.Sprintf(`{"five_hour":{"utilization":25},"seven_day":{"utilization":40,"resets_at":%q}}`, reset)
	default:
		return nil, errors.New("unexpected fixture request")
	}
	return &http.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(body))}, nil
}

func journeyHome() string {
	home, err := os.UserHomeDir()
	if err != nil {
		panic("journey fixture has no isolated home")
	}
	return home
}

func journeyScript(name, script string) {
	reset := time.Now().UTC().Add(6 * time.Hour).Format(time.RFC3339)
	data := "#!/bin/sh\n" + strings.ReplaceAll(script, "FIXTURE_RESET", reset) + "\n"
	if err := os.WriteFile(filepath.Join(journeyHome(), name), []byte(data), 0700); err != nil {
		panic("write journey fixture program")
	}
}

func journeyAntigravityHome() string {
	dir := filepath.Join(journeyHome(), ".gemini", "antigravity", "daemon")
	if err := os.MkdirAll(dir, 0700); err != nil {
		panic("create Antigravity fixture descriptor directory")
	}
	return dir
}

func journeyAntigravityServer(hub bool) {
	dir := journeyAntigravityHome()
	const (
		pid = 4242
		key = "0123456789abcdef0123456789abcdef"
	)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Codeium-Csrf-Token") != key {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		reset := time.Now().UTC().Add(6 * time.Hour).Format(time.RFC3339)
		switch {
		case hub && strings.HasSuffix(r.URL.Path, "/RetrieveUserQuotaSummary"):
			fmt.Fprintf(w, `{"groups":[{"displayName":"Gemini","buckets":[{"window":"weekly","remainingFraction":0.65,"resetTime":%q}]}]}`, reset)
		case !hub && strings.HasSuffix(r.URL.Path, "/GetUserStatus"):
			fmt.Fprintf(w, `{"userStatus":{"cascadeModelConfigData":{"clientModelConfigs":[{"modelOrAlias":{"model":"MODEL_GEMINI"},"quotaInfo":{"remainingFraction":0.65,"resetTime":%q}}]}}}`, reset)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	port, err := strconv.Atoi(server.URL[strings.LastIndexByte(server.URL, ':')+1:])
	if err != nil {
		panic("invalid Antigravity fixture address")
	}
	process := fmt.Sprintf("%d %d language_server", pid, os.Getuid())
	args := fmt.Sprintf("%s /fixture/language_server --app_data_dir antigravity --extension_server_port %d --csrf_token %s\n", process, port, key)
	if hub {
		args = process + " /fixture/language_server --app_data_dir antigravity --read_host_bridge_token_from_stdin\n"
		desc := fmt.Sprintf(`{"pid":%d,"httpPort":%d,"csrfToken":%q}`, pid, port, key)
		if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("hub_%d.json", port)), []byte(desc), 0600); err != nil {
			panic("write Antigravity fixture descriptor")
		}
	}
	antigravityCommand = func(_ context.Context, bin string, options ...string) ([]byte, error) {
		if bin != "/bin/ps" {
			return nil, errors.New("unexpected fixture program")
		}
		if options[len(options)-1] == "pid=,uid=,comm=" {
			return []byte(process + "\n"), nil
		}
		return []byte(args), nil
	}
	antigravityVerify = func(_ context.Context, s AntigravityServer) error {
		if s.PID != pid || s.Port != port {
			return errors.New("unexpected fixture listener")
		}
		return nil
	}
	antigravitySocketOwner = func(_ context.Context, s AntigravityServer, _ int) bool {
		return s.PID == pid && s.Port == port
	}
}

const journeyAgy = `
if [ "$1" = --version ]; then echo 1.5.22; exit; fi
printf '%s\n' '{"status":"SUCCESS","num_turns":0,"command":{"name":"usage","data":{"groups":[{"name":"Gemini","buckets":[{"window":"weekly","remaining_fraction":0.65,"reset_time":"FIXTURE_RESET"}]}]}}}'`

const journeyKiro = `
while IFS= read -r request; do
  case "$request" in
    *'"method":"initialize"'*) echo '{"id":1,"result":{"protocolVersion":1}}' ;;
    *'"method":"_kiro/account/getUsage"'*) echo '{"id":2,"result":{"success":true,"data":{"planName":"KIRO PRO","billingCycleReset":"FIXTURE_RESET","usageBreakdowns":[{"resourceType":"CREDIT","used":3,"limit":10}]}}}' ;;
    *) exit 4 ;;
  esac
done`

const journeyCopilot = `
while IFS= read -r header; do
  case "$header" in 'Content-Length: '*) n=${header#Content-Length: } ;; *) exit 2 ;; esac
  n=$(printf '%s' "$n" | tr -d '\r')
  IFS= read -r blank || exit 3
  request=$(/bin/dd bs=1 count="$n" 2>/dev/null)
  case "$request" in
    *'"method":"connect"'*) body='{"id":1,"result":{"protocolVersion":3}}' ;;
    *'"method":"auth.getStatus"'*) body='{"id":3,"result":{"isAuthenticated":true,"authType":"user"}}' ;;
    *'"method":"account.getQuota"'*) body='{"id":4,"result":{"quotaSnapshots":{"premium_interactions":{"usedRequests":25,"entitlementRequests":100,"remainingPercentage":75,"resetDate":"FIXTURE_RESET"}}}}' ;;
    *'"method":"models.list"'*) body='{"id":5,"result":{"models":[]}}' ;;
    *) exit 4 ;;
  esac
  printf 'Content-Length: %s\r\n\r\n%s' "${#body}" "$body"
done`
