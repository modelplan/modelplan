// SPDX-License-Identifier: MIT
//go:build modelplan_reader_journey

package quota

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// Antigravity journeys, one per route that shows quota: the desktop Hub, the standalone `agy` CLI and
// an IDE language server. The processes, the loopback server, the program and every answer are
// invented. Route choice, consent, pacing, storage, parsing and projection are the production reader's.
//
// The loopback routes answer with 401 before returning fresh quota after sign-in.

// antigravityJourneyShares is the share left that each answer reports.
var antigravityJourneyShares = map[string]float64{"": 0.65, "recovered": 0.51, "reopened": 0.42, "signed-in-again": 0.37}

func init() {
	switch os.Getenv("MODELPLAN_TEST_READER_JOURNEY") {
	case "antigravity-hub":
		journeyAntigravityServer(true)
	case "antigravity-language-server":
		journeyAntigravityServer(false)
	case "antigravity-agy":
		antigravityCommand = func(context.Context, string, ...string) ([]byte, error) { return nil, nil }
		antigravityOffline = func() bool { return false }
		journeyAntigravityHome()
		answer := testenv.JourneyAnswer()
		script := fmt.Sprintf(journeyAgy, antigravityGeminiGroup, antigravityJourneyShares[answer])
		if _, answers := antigravityJourneyShares[answer]; !answers {
			script = journeyAgyFailed
		}
		testenv.WriteJourneyScript("agy", script)
	}
}

func journeyAntigravityHome() string {
	dir := antigravityDaemonDir(testenv.JourneyHome())
	if err := os.MkdirAll(dir, 0700); err != nil {
		panic("create Antigravity fixture descriptor directory")
	}
	return dir
}

func journeyAntigravityServer(hub bool) {
	dir := journeyAntigravityHome()
	answer := testenv.JourneyAnswer()
	const (
		pid = 4242
		key = "0123456789abcdef0123456789abcdef"
	)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		testenv.RecordJourneyRequest()
		if r.Header.Get("X-Codeium-Csrf-Token") != key {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		switch answer {
		case "unreachable":
			panic(http.ErrAbortHandler) // the connection ends with no answer
		case "sign-in-ended":
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		share := antigravityJourneyShares[answer]
		reset := time.Now().UTC().Add(6 * time.Hour).Format(time.RFC3339)
		switch {
		case hub && strings.HasSuffix(r.URL.Path, "/RetrieveUserQuotaSummary"):
			fmt.Fprintf(w, `{"groups":[{"displayName":%q,"buckets":[{"window":"weekly","remainingFraction":%g,"resetTime":%q}]}]}`, antigravityGeminiGroup, share, reset)
		case !hub && strings.HasSuffix(r.URL.Path, "/GetUserStatus"):
			fmt.Fprintf(w, `{"userStatus":{"cascadeModelConfigData":{"clientModelConfigs":[{"modelOrAlias":{"model":"MODEL_GEMINI"},"quotaInfo":{"remainingFraction":%g,"resetTime":%q}}]}}}`, share, reset)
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
		if answer == "closed" {
			testenv.RecordJourneyRequest() // the look for the app is all this step asks
			return nil, nil                // the app is not running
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
printf 'request\n' >> "$HOME/journey-requests.log" || exit 5
printf '%%s\n' '{"status":"SUCCESS","num_turns":0,"command":{"name":"usage","data":{"groups":[{"name":%q,"buckets":[{"window":"weekly","remaining_fraction":%g,"reset_time":"FIXTURE_RESET"}]}]}}}'`

// journeyAgyFailed is a `usage` call that ends with an error, as it does with no network or sign-in.
const journeyAgyFailed = `
if [ "$1" = --version ]; then echo 1.5.22; exit; fi
printf 'request\n' >> "$HOME/journey-requests.log" || exit 5
exit 1`
