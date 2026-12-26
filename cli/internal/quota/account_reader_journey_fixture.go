// SPDX-License-Identifier: MIT
//go:build modelplan_reader_journey

package quota

import (
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/profile"
	"github.com/modelplan/modelplan/cli/internal/testenv"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// Each route gets a fresh home. Only the invented credentials and vendor replies
// vary. The production transport still checks the scope, endpoint and request.
type accountJourney struct {
	route, account, key string
	used                int
	failed              bool
}

func init() {
	route := os.Getenv("MODELPLAN_TEST_READER_JOURNEY")
	switch route {
	case "zcode-provider-file-key", "zai-env-key", "zai-claude-code-settings-key", "zai-manual-key",
		"gemini-saved-login", "grok-saved-login", "kimi-saved-login", "kimi-api-key",
		"cursor-saved-login", "minimax-api-key", "opencodego-api-key", "opencodego-opencode-store":
	default:
		return
	}
	answer := testenv.JourneyAnswer()
	reply, ok := zcodeJourneyReplies[answer]
	if !ok || answer == "sign-in-ended" {
		panic("unknown account journey answer")
	}
	j := accountJourney{route: route, account: reply.account, key: zcodeJourneyToken(reply.account),
		used: reply.session, failed: reply.status != http.StatusOK}
	home := testenv.JourneyHome()
	if route == "zcode-provider-file-key" || strings.HasPrefix(route, "zai-") {
		nativeClient = &http.Client{Transport: j.zai(home, answer, reply), Timeout: nativeTimeout}
		return
	}
	switch route {
	case "gemini-saved-login":
		os.Setenv("GEMINI_CLI_HOME", home)
		os.Unsetenv("GOOGLE_CLOUD_PROJECT")
		os.Unsetenv("GOOGLE_CLOUD_PROJECT_ID")
		writeAccountJourneyFile(filepath.Join(home, ".gemini", "oauth_creds.json"),
			fmt.Sprintf(`{"access_token":%q,"expiry_date":%d,"id_token":%q}`, j.key, journeyExpiry*1000, j.token()))
	case "grok-saved-login":
		os.Setenv("GROK_HOME", filepath.Join(home, ".grok"))
		os.Unsetenv("GROK_AUTH_PATH")
		writeAccountJourneyFile(filepath.Join(home, ".grok", "auth.json"),
			fmt.Sprintf(`{"https://auth.x.ai::%s":{"auth_mode":"oidc","oidc_issuer":"https://auth.x.ai","user_id":%q,"key":%q,"expires_at":"2099-01-01T00:00:00Z"}}`, grokDefaultClient, j.account, j.key))
	case "kimi-saved-login":
		os.Unsetenv("KIMI_CODE_API_KEY")
		root := filepath.Join(home, ".kimi-code")
		os.Setenv("KIMI_CODE_HOME", root)
		writeAccountJourneyFile(filepath.Join(root, "device_id"), "journey-device")
		j.key = j.token()
		writeAccountJourneyFile(filepath.Join(root, "credentials", "kimi-code.json"),
			fmt.Sprintf(`{"access_token":%q,"expires_at":%d}`, j.key, journeyExpiry))
	case "kimi-api-key":
		testenv.WriteJourneyScript(toolid.Kimi, "exit 0")
		os.Setenv("KIMI_CODE_API_KEY", j.key)
	case "cursor-saved-login":
		testenv.WriteJourneyScript(toolid.Cursor, "exit 0")
		j.key = j.token()
		writeJourneyCursorSession(CursorReadPath(home), j.key)
	case "minimax-api-key":
		testenv.WriteJourneyScript(strings.TrimSuffix(route, "-api-key"), "exit 0")
		os.Setenv("MINIMAX_CODING_API_KEY", j.key)
	case "opencodego-api-key", "opencodego-opencode-store":
		testenv.WriteJourneyScript(toolid.OpenCodeSource, "exit 0")
		os.Unsetenv("OPENCODE_DB")
		os.Setenv("OPENCODE_API_KEY", j.key)
		stored := "synthetic-other-store"
		if route == "opencodego-opencode-store" {
			stored = j.key
			os.Unsetenv("OPENCODE_API_KEY")
		}
		writeAccountJourneyFile(filepath.Join(openCodeGoDataDir(), "auth.json"),
			fmt.Sprintf(`{"opencode-go":{"type":"api","key":%q}}`, stored))
	}
	nativeClient = &http.Client{Transport: j, Timeout: nativeTimeout}
}

const journeyExpiry = 4070908800 // 2099-01-01 UTC

func (j accountJourney) token() string {
	claims := fmt.Sprintf(`{"sub":%q,"iss":"accounts.google.com","exp":%d}`, j.account, journeyExpiry)
	return "e30." + base64.RawURLEncoding.EncodeToString([]byte(claims)) + ".synthetic"
}

func writeAccountJourneyFile(path, body string) {
	if old, err := os.ReadFile(path); err == nil && string(old) == body {
		return
	}
	if os.MkdirAll(filepath.Dir(path), 0700) != nil || os.WriteFile(path, []byte(body), 0600) != nil {
		panic("write account journey file")
	}
}

func writeJourneyCursorSession(path, token string) {
	if os.MkdirAll(filepath.Dir(path), 0700) != nil {
		panic("create Cursor journey directory")
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		panic("open Cursor journey database")
	}
	defer db.Close()
	if _, err := db.Exec(`CREATE TABLE IF NOT EXISTS ItemTable (key TEXT PRIMARY KEY, value)`); err != nil {
		panic("create Cursor journey table")
	}
	if _, err := db.Exec(`INSERT OR REPLACE INTO ItemTable VALUES ('cursorAuth/accessToken', ?)`, token); err != nil {
		panic("write Cursor journey session")
	}
}

// Competing sources carry distinct keys. The provider file needs a bare key,
// while the environment, chosen settings and entered key use a bearer.
func (j accountJourney) zai(home, answer string, reply zcodeJourneyReply) journeyZCodeTransport {
	authorization := "Bearer " + j.key
	os.Unsetenv("Z_AI_API_KEY")
	// Introduce the competing provider file after the environment choice,
	// so a later installation must not displace the explicit grant.
	if j.route != "zai-claude-code-settings-key" && (j.route != "zai-env-key" || answer != "") {
		selected := "synthetic-other-provider"
		if j.route == "zcode-provider-file-key" {
			selected, authorization = j.key, j.key
		}
		writeAccountJourneyFile(ZCodeProviderConfig(home), fmt.Sprintf(`{"schemaVersion":1,"config":{
			"providerConfigRules":{"providerRules":[
				{"providerId":"other","templateId":"zai-api","config":{"access":{"type":"zhipu-coding-plan-api-key","apiKey":"synthetic-unselected"}}},
				{"providerId":"chosen","templateId":"zai-api","config":{"access":{"type":"zhipu-coding-plan-api-key","apiKey":%q}}}]},
			"defaultModelSelection":{"providerId":"chosen"}}}`, selected))
	}
	switch j.route {
	case "zai-env-key":
		testenv.WriteJourneyScript(toolid.ZCodeSource, "exit 0")
		os.Setenv("Z_AI_API_KEY", j.key)
	case "zai-claude-code-settings-key":
		testenv.WriteJourneyScript(toolid.ZCodeSource, "exit 0")
		writeAccountJourneyFile(filepath.Join(home, ".claude", "settings.json"),
			fmt.Sprintf(`{"env":{"ANTHROPIC_BASE_URL":"https://api.z.ai/api/anthropic","ANTHROPIC_AUTH_TOKEN":%q,"ANTHROPIC_API_KEY":"synthetic-other-setting"}}`, j.key))
	case "zai-manual-key":
		os.Setenv("Z_AI_API_KEY", "synthetic-other-env")
		cache, err := profile.CacheDir()
		if err != nil {
			panic("missing journey cache")
		}
		if held, ok := loadManualKey(cache, toolid.Zai); !ok || held.Key != j.key {
			if err := SetManualKey(cache, toolid.Zai, j.key, "global"); err != nil {
				panic("write journey manual key")
			}
		}
	}
	return journeyZCodeTransport{reply, authorization}
}

func (accountJourney) ReaderSingleAttempt() {}

func (j accountJourney) RoundTrip(r *http.Request) (*http.Response, error) {
	testenv.RecordJourneyRequest()
	now := time.Now().UTC()
	reset := now.Add(4 * time.Hour).Format(time.RFC3339)
	auth := r.Header.Get("Authorization") == "Bearer "+j.key
	var body string
	switch j.route {
	case "gemini-saved-login":
		if r.URL.Path == "/v1internal:loadCodeAssist" {
			body = `{"cloudaicompanionProject":"journey-project","currentTier":{"id":"standard-tier"}}`
		} else {
			body = fmt.Sprintf(`{"buckets":[{"modelId":"gemini-pro","remainingFraction":%.2f,"resetTime":%q}]}`, float64(100-j.used)/100, reset)
		}
	case "grok-saved-login":
		auth = auth && r.Header.Get("x-userid") == j.account
		body = fmt.Sprintf(`{"config":{"creditUsagePercent":%d,"currentPeriod":{"type":"USAGE_PERIOD_TYPE_WEEKLY","start":%q,"end":%q}}}`, j.used, now.Add(-6*24*time.Hour).Format(time.RFC3339), now.Add(24*time.Hour).Format(time.RFC3339))
	case "kimi-saved-login", "kimi-api-key":
		if j.route == "kimi-saved-login" {
			auth = auth && r.Header.Get("X-Msh-Device-Id") == "journey-device"
		}
		body = fmt.Sprintf(`{"limits":[{"window":{"duration":5,"timeUnit":"TIME_UNIT_HOUR"},"detail":{"used":%d,"limit":100,"resetTime":%q}}]}`, j.used, reset)
	case "cursor-saved-login":
		if r.URL.Path == "/api/dashboard/get-plan-info" {
			auth = r.Header.Get("Cookie") == "WorkosCursorSessionToken="+j.account+"%3A%3A"+j.key
			body = fmt.Sprintf(`{"isMerged":false,"planInfo":{"planName":"pro","includedUsagePeriod":"INCLUDED_USAGE_PERIOD_WEEKLY","includedUsageResetsAt":%d}}`, now.Add(96*time.Hour).UnixMilli())
		} else {
			body = fmt.Sprintf(`{"planUsage":{"totalPercentUsed":%d}}`, j.used)
		}
	case "minimax-api-key":
		body = fmt.Sprintf(`{"base_resp":{"status_code":0},"data":{"model_remains":[{"model_name":"general","current_interval_status":1,"current_interval_remaining_percent":%d,"start_time":%d,"end_time":%d}]}}`, 100-j.used, now.Add(-time.Hour).UnixMilli(), now.Add(4*time.Hour).UnixMilli())
	case "opencodego-api-key", "opencodego-opencode-store":
		body = fmt.Sprintf(`{"usage":{"rolling":{"usagePercent":%d,"resetInSec":14400}}}`, j.used)
	}
	if !auth || body == "" {
		return nil, errors.New("unexpected account journey request")
	}
	status := http.StatusOK
	if j.failed {
		status, body = http.StatusServiceUnavailable, "{}"
	}
	return &http.Response{StatusCode: status, Header: http.Header{"Content-Type": {"application/json"}},
		Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
}
