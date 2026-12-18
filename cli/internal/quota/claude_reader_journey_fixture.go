// SPDX-License-Identifier: MIT
//go:build modelplan_reader_journey

package quota

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// Only a fixture-enabled binary substitutes vendor responses. The app server, admission and parser stay live.
func init() {
	route := os.Getenv("MODELPLAN_TEST_READER_JOURNEY")
	switch route {
	case "claude-file", "claude-keychain", "claude-statusline":
		root := filepath.Join(testenv.JourneyHome(), ".claude")
		if err := os.MkdirAll(root, 0700); err != nil {
			panic("create Claude fixture profile")
		}
		testenv.WriteJourneyScript("claude", "echo 2.1.0")
		if route == "claude-file" {
			credential := fmt.Sprintf(`{"claudeAiOauth":{"accessToken":"synthetic-d726-claude","scopes":["user:profile"],"subscriptionType":"max","expiresAt":%d}}`, time.Now().Add(time.Hour).UnixMilli())
			if err := os.WriteFile(filepath.Join(root, ".credentials.json"), []byte(credential), 0600); err != nil {
				panic("write Claude fixture credential")
			}
		}
		nativeClient = &http.Client{Transport: journeyClaudeTransport{}, Timeout: nativeTimeout}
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
