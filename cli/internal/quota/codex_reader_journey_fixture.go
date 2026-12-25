// SPDX-License-Identifier: MIT
//go:build modelplan_reader_journey

package quota

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/testenv"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// Codex journeys, one per route: the saved ChatGPT sign-in (`codex-oauth`), `codex app-server`
// (`codex-app-server`) and the session logs (`codex-session-logs`). The sign-in file, the runtime
// program, the logs and every answer are invented. Route choice, consent, pacing, storage, parsing
// and projection are the production reader's.
//
// The two live routes begin with the runtime permission refused, so that the first read is the one the
// native grant starts. Codex is read by default; on a fresh profile the engine's own read at start
// is under way when the grant arrives, its reading is dropped and the next one waits five minutes.
// That is not covered here.
//
// The scripted runtime stands in for every journey, so that no installed Codex is ever found. On the
// saved sign-in route it also tells the tests when it was asked for the quota: that line goes to
// `journey-fallback.log`, which only a step that expects the hand-off may add to.

type codexJourneyReply struct {
	account string
	// status is the answer of wham/usage for the saved sign-in.
	status int
	// runtimeError is what account/rateLimits/read fails with; empty: it answers with the windows.
	runtimeError    string
	session, weekly int // used percent
}

// The app-server's wording for a failed read of the usage endpoint.
const (
	codexJourneyOutage = "failed to fetch codex rate limits: GET https://chatgpt.com/backend-api/wham/usage failed: 503 Service Unavailable"
	codexJourneyEnded  = "failed to fetch codex rate limits: GET https://chatgpt.com/backend-api/wham/usage failed: 401 Unauthorized; please sign in again"
)

// codexJourneyReplies: what is answered at each step, per route. The names are the registry's `answer`.
var codexJourneyReplies = map[string]map[string]codexJourneyReply{
	"codex-oauth": {
		"":              {account: "journey-a", status: http.StatusOK, session: 31, weekly: 16},
		"unreachable":   {account: "journey-a", status: http.StatusServiceUnavailable},
		"sign-in-ended": {account: "journey-a", status: http.StatusUnauthorized, runtimeError: codexJourneyEnded},
		"recovered":     {account: "journey-a", status: http.StatusOK, session: 22, weekly: 19},
		"other-sign-in": {account: "journey-b", status: http.StatusOK, session: 66, weekly: 48},
	},
	"codex-app-server": {
		"":              {account: "journey-a", session: 27, weekly: 8},
		"unreachable":   {account: "journey-a", runtimeError: codexJourneyOutage},
		"sign-in-ended": {account: "journey-a", runtimeError: codexJourneyEnded},
		"recovered":     {account: "journey-a", session: 36, weekly: 11},
		"other-sign-in": {account: "journey-b", session: 58, weekly: 41},
	},
	"codex-session-logs": {
		"":          {session: 43, weekly: 21},
		"next-turn": {session: 61, weekly: 30},
	},
}

func init() {
	route := os.Getenv("MODELPLAN_TEST_READER_JOURNEY")
	replies, ok := codexJourneyReplies[route]
	if !ok {
		return
	}
	answer := testenv.JourneyAnswer()
	reply, ok := replies[answer]
	if !ok {
		panic("unknown Codex journey answer")
	}
	home := filepath.Join(testenv.JourneyHome(), ".codex")
	if err := os.MkdirAll(home, 0700); err != nil {
		panic("create Codex fixture home")
	}
	// The explicit path keeps discovery away from a Codex that is installed on the machine.
	if err := os.Setenv("MODELPLAN_CODEX", filepath.Join(testenv.JourneyHome(), toolid.Codex)); err != nil {
		panic("point at the Codex fixture program")
	}
	switch route {
	case "codex-oauth":
		seedCodexJourneyRefusal()
		writeCodexJourneySignIn(home, reply.account)
		// Numbers of its own: a read that used the runtime instead would show them.
		writeCodexJourneyRuntime(reply.account, reply.runtimeError, 95, 96, "journey-fallback.log")
		nativeClient = &http.Client{Transport: journeyCodexTransport{reply}, Timeout: nativeTimeout}
	case "codex-app-server":
		seedCodexJourneyRefusal()
		writeCodexJourneyRuntime(reply.account, reply.runtimeError, reply.session, reply.weekly, "journey-requests.log")
	case "codex-session-logs":
		// No live runtime reading: the runtime is there and nobody is signed in to it.
		writeCodexJourneyRuntime("", "codex account authentication required to read rate limits", 0, 0, "")
		writeCodexJourneyLog(home, answer, reply)
	}
}

// seedCodexJourneyRefusal records an earlier "no" for the runtime, once.
func seedCodexJourneyRefusal() {
	file := consent.Path()
	rel, err := filepath.Rel(testenv.JourneyHome(), file)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
		panic("journey consent file is outside the fixture home")
	}
	state, err := consent.EnsureStore(file)
	if err != nil {
		panic("open journey consent store")
	}
	scope := consent.ScopeCodexRuntimeUsage
	if _, decided := state.Scopes[scope]; decided {
		return
	}
	receipt, err := consent.ApplyGrant(file, consent.Grant{
		RequestID: "d726-codex-prior-refusal", ExpectStoreEpoch: state.StoreEpoch,
		ExpectGeneration: state.Generation, ConsentTextVersion: consent.TextVersion,
		Deny: []string{scope},
	}, consent.GrantHooks{Cleanup: func(string, bool) error { return nil }}) // The fresh profile has no readings.
	if err != nil || !receipt.Committed || len(receipt.CleanupPending) > 0 {
		panic("seed journey consent refusal")
	}
}

func codexJourneyEmail(account string) string { return account + "@example.invalid" }

func codexJourneyToken(account string) string { return "synthetic-" + account }

// writeCodexJourneySignIn writes auth.json as `codex login` leaves it. The same sign-in is not
// written again: the reader takes a rewritten file for a new login.
func writeCodexJourneySignIn(home, account string) {
	marker := filepath.Join(home, "journey-account")
	if now, err := os.ReadFile(marker); err == nil && string(now) == account {
		return
	}
	claims, err := json.Marshal(map[string]string{"email": codexJourneyEmail(account)})
	if err != nil {
		panic("encode Codex fixture claims")
	}
	part := base64.RawURLEncoding.EncodeToString
	auth, err := json.Marshal(map[string]any{
		"tokens": map[string]string{
			"access_token":  codexJourneyToken(account),
			"refresh_token": "synthetic-journey-refresh",
			"id_token":      part([]byte(`{"alg":"none"}`)) + "." + part(claims) + ".synthetic",
			"account_id":    account,
		},
		"last_refresh": time.Now().UTC().Format(time.RFC3339),
	})
	if err != nil {
		panic("encode Codex fixture sign-in")
	}
	for name, body := range map[string][]byte{"auth.json": auth, "journey-account": []byte(account)} {
		if err := os.WriteFile(filepath.Join(home, name), body, 0600); err != nil {
			panic("write Codex fixture sign-in")
		}
	}
}

// writeCodexJourneyRuntime writes the scripted Codex program. It speaks the four app-server methods the
// reader uses. log names the file that records each quota question; empty records none.
func writeCodexJourneyRuntime(account, failure string, session, weekly int, log string) {
	record := ":"
	if log != "" {
		record = `printf 'request\n' >> "$HOME/` + log + `" || exit 5`
	}
	now := time.Now()
	limits := fmt.Sprintf(`"result":{"rateLimitsByLimitId":{%[1]q:{"limitId":%[1]q,"planType":"plus",`+
		`"primary":{"usedPercent":%[2]d,"windowDurationMins":300,"resetsAt":%[3]d},`+
		`"secondary":{"usedPercent":%[4]d,"windowDurationMins":10080,"resetsAt":%[5]d}}}}`,
		toolid.Codex, session, now.Add(4*time.Hour).Unix(), weekly, now.Add(96*time.Hour).Unix())
	if failure != "" {
		limits = fmt.Sprintf(`"error":{"code":-32603,"message":%q}`, failure)
	}
	testenv.WriteJourneyScript(toolid.Codex, fmt.Sprintf(`
if [ "$1" = "--version" ]; then echo 'codex-cli 0.171.0'; exit 0; fi
while IFS= read -r request; do
  case "$request" in
    *'"method":"initialize"'*) echo '{"id":1,"result":{}}' ;;
    *'"method":"initialized"'*) ;;
    *'"method":"account/rateLimits/read"'*) %s; echo '{"id":2,%s}' ;;
    *'"method":"account/read"'*) echo '{"id":3,"result":{"account":{"type":"chatgpt","email":"%s"}}}' ;;
    *'"method":"model/list"'*) echo '{"id":4,"result":{"data":[{"model":"journey-model"}]}}' ;;
    *) exit 4 ;;
  esac
done`, record, limits, codexJourneyEmail(account)))
}

// writeCodexJourneyLog adds one turn to today's session log, two minutes old for the first reading
// and dated now for a later turn. A step that was already written adds nothing.
func writeCodexJourneyLog(home, answer string, reply codexJourneyReply) {
	marker := filepath.Join(home, "journey-turn")
	if done, err := os.ReadFile(marker); err == nil && string(done) == "turn:"+answer {
		return
	}
	at := time.Now().UTC()
	if answer == "" {
		at = at.Add(-2 * time.Minute)
	}
	stamp := at.Format(time.RFC3339Nano)
	line := fmt.Sprintf(`{"timestamp":%q,"type":"event_msg","payload":{"type":"token_count","rate_limits":{`+
		`"limit_id":%q,"plan_type":"plus",`+
		`"primary":{"used_percent":%d,"window_minutes":300,"resets_at":%d},`+
		`"secondary":{"used_percent":%d,"window_minutes":10080,"resets_at":%d}}}}`+"\n",
		stamp, toolid.Codex, reply.session, at.Add(4*time.Hour).Unix(), reply.weekly, at.Add(96*time.Hour).Unix())
	path := codexJourneyLogPath(home)
	if path == "" {
		path = filepath.Join(home, "sessions", at.Format("2006"), at.Format("01"), at.Format("02"),
			"rollout-"+at.Format("2006-01-02T15-04-05")+"-00000000-0000-4000-8000-000000000001.jsonl")
		line = fmt.Sprintf(`{"timestamp":%q,"type":"session_meta","payload":{"source":"cli"}}`+"\n", stamp) + line
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		panic("create Codex fixture log folder")
	}
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0600)
	if err != nil {
		panic("open Codex fixture log")
	}
	_, writeErr := file.WriteString(line)
	if closeErr := file.Close(); writeErr != nil || closeErr != nil {
		panic("write Codex fixture log")
	}
	if err := os.WriteFile(marker, []byte("turn:"+answer), 0600); err != nil {
		panic("mark Codex fixture turn")
	}
}

// codexJourneyLogPath is the session log written before, "" when there is none yet.
func codexJourneyLogPath(home string) string {
	var found string
	err := filepath.WalkDir(filepath.Join(home, "sessions"), func(path string, entry fs.DirEntry, err error) error {
		if err == nil && !entry.IsDir() && strings.HasSuffix(path, ".jsonl") {
			found = path
		}
		return nil
	})
	if err != nil {
		panic("find Codex fixture log")
	}
	return found
}

type journeyCodexTransport struct{ reply codexJourneyReply }

func (journeyCodexTransport) ReaderSingleAttempt() {}

func (t journeyCodexTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	testenv.RecordJourneyRequest()
	if r.Method != http.MethodGet || r.URL.Scheme != "https" || r.URL.Host != "chatgpt.com" ||
		r.Header.Get("Authorization") != "Bearer "+codexJourneyToken(t.reply.account) ||
		r.Header.Get("ChatGPT-Account-Id") != t.reply.account {
		return nil, errors.New("unexpected fixture request")
	}
	status, body := t.reply.status, `{}`
	switch r.URL.Path {
	case "/backend-api/wham/usage":
		if status == http.StatusOK {
			now := time.Now()
			body = fmt.Sprintf(`{"plan_type":"plus","rate_limit":{`+
				`"primary_window":{"used_percent":%d,"limit_window_seconds":18000,"reset_at":%d},`+
				`"secondary_window":{"used_percent":%d,"limit_window_seconds":604800,"reset_at":%d}}}`,
				t.reply.session, now.Add(4*time.Hour).Unix(), t.reply.weekly, now.Add(96*time.Hour).Unix())
		}
	case "/backend-api/wham/rate-limit-reset-credits":
		if status == http.StatusOK {
			body = `{"available_count":0,"credits":[]}`
		}
	default:
		return nil, errors.New("unexpected fixture request")
	}
	return &http.Response{StatusCode: status, Header: http.Header{"Content-Type": {"application/json"}},
		Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
}
