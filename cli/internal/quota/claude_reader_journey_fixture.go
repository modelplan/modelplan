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
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/testenv"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

type claudeJourneyReply struct {
	token, account  string
	status          int
	session, weekly int // used percent
}

// claudeJourneyReplies: what the vendor says at each step. The names are the registry's `answer`. A new
// sign-in has its own token, so the reader sees a new login and asks for its profile again.
var claudeJourneyReplies = map[string]claudeJourneyReply{
	"":              {token: claudeJourneyToken, account: "journey-account", status: http.StatusOK, session: 25, weekly: 40},
	"unreachable":   {token: claudeJourneyToken, account: "journey-account", status: http.StatusServiceUnavailable},
	"sign-in-ended": {token: claudeJourneyToken, account: "journey-account", status: http.StatusUnauthorized},
	"recovered":     {token: claudeJourneyToken, account: "journey-account", status: http.StatusOK, session: 29, weekly: 13},
	// The same account signed in again: Claude Code saved a new token.
	"signed-in-again": {token: claudeJourneyToken + "-2", account: "journey-account", status: http.StatusOK, session: 33, weekly: 14},
	"other-sign-in":   {token: claudeJourneyToken + "-b", account: "journey-account-b", status: http.StatusOK, session: 72, weekly: 55},
}

// claudeJourneyToken is also what the Go and the native journey tests hand over for the Keychain route.
const claudeJourneyToken = "synthetic-d726-claude"

// Only a fixture-enabled binary substitutes vendor responses. The app server, admission and parser stay live.
func init() {
	route := os.Getenv("MODELPLAN_TEST_READER_JOURNEY")
	switch route {
	case "claude-file", "claude-keychain", "claude-statusline":
		root := filepath.Join(testenv.JourneyHome(), ".claude")
		if err := os.MkdirAll(root, 0700); err != nil {
			panic("create Claude fixture profile")
		}
		testenv.WriteJourneyScript(toolid.Claude, "echo 2.1.0")
		var reply claudeJourneyReply
		if route != "claude-statusline" {
			answer := testenv.JourneyAnswer()
			var ok bool
			if reply, ok = claudeJourneyReplies[answer]; !ok {
				panic("unknown Claude journey answer")
			}
		}
		if route == "claude-file" {
			seedJourneyClaudeRefusal()
			writeJourneyClaudeLogin(root, reply.token)
		}
		nativeClient = &http.Client{Transport: journeyClaudeTransport{reply}, Timeout: nativeTimeout}
	}
}

// writeJourneyClaudeLogin leaves the file alone while the sign-in is the same, as Claude Code does.
func writeJourneyClaudeLogin(root, token string) {
	file := filepath.Join(root, ".credentials.json")
	if now, err := os.ReadFile(file); err == nil && strings.Contains(string(now), strconv.Quote(token)) {
		return
	}
	credential := fmt.Sprintf(`{"claudeAiOauth":{"accessToken":%q,"scopes":["user:profile"],"subscriptionType":"max","expiresAt":%d}}`, token, time.Now().Add(time.Hour).UnixMilli())
	if err := os.WriteFile(file, []byte(credential), 0600); err != nil {
		panic("write Claude fixture credential")
	}
}

// The file reader can run by default. Start with a prior refusal so that
// the journey proves the native grant enables a new reading.
func seedJourneyClaudeRefusal() {
	file := consent.Path()
	rel, err := filepath.Rel(testenv.JourneyHome(), file)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
		panic("journey consent file is outside the fixture home")
	}
	state, err := consent.EnsureStore(file)
	if err != nil {
		panic("open journey consent store")
	}
	scope := consent.ScopeClaudeAccountUsageSavedLogin
	if _, decided := state.Scopes[scope]; decided {
		return
	}
	receipt, err := consent.ApplyGrant(file, consent.Grant{
		RequestID: "d726-file-prior-refusal", ExpectStoreEpoch: state.StoreEpoch,
		ExpectGeneration: state.Generation, ConsentTextVersion: consent.TextVersion,
		Deny: []string{scope},
	}, consent.GrantHooks{Cleanup: func(string, bool) error { return nil }}) // The fresh profile has no readings.
	if err != nil || !receipt.Committed || len(receipt.CleanupPending) > 0 {
		panic("seed journey consent refusal")
	}
}

type journeyClaudeTransport struct{ reply claudeJourneyReply }

func (journeyClaudeTransport) ReaderSingleAttempt() {}

func (t journeyClaudeTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	testenv.RecordJourneyRequest()
	if r.URL.Host != "api.anthropic.com" || r.Method != http.MethodGet ||
		r.Header.Get("Authorization") != "Bearer "+t.reply.token {
		return nil, errors.New("unexpected fixture request")
	}
	body := `{}`
	switch r.URL.Path {
	case "/api/oauth/profile":
		if t.reply.status == http.StatusOK {
			body = fmt.Sprintf(`{"account":{"uuid":%q},"organization":{"uuid":"journey-org"}}`, t.reply.account)
		}
	case "/api/oauth/usage":
		if t.reply.status == http.StatusOK {
			now := time.Now().UTC()
			body = fmt.Sprintf(`{"five_hour":{"utilization":%d,"resets_at":%q},"seven_day":{"utilization":%d,"resets_at":%q}}`,
				t.reply.session, now.Add(4*time.Hour).Format(time.RFC3339), t.reply.weekly, now.Add(96*time.Hour).Format(time.RFC3339))
		}
	default:
		return nil, errors.New("unexpected fixture request")
	}
	return &http.Response{StatusCode: t.reply.status, Header: http.Header{"Content-Type": {"application/json"}},
		Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
}
