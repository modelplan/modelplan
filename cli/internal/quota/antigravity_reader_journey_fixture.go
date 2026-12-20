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
		testenv.WriteJourneyScript("agy", fmt.Sprintf(journeyAgy, antigravityGeminiGroup))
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
		reset := time.Now().UTC().Add(6 * time.Hour).Format(time.RFC3339)
		switch {
		case hub && strings.HasSuffix(r.URL.Path, "/RetrieveUserQuotaSummary"):
			fmt.Fprintf(w, `{"groups":[{"displayName":%q,"buckets":[{"window":"weekly","remainingFraction":0.65,"resetTime":%q}]}]}`, antigravityGeminiGroup, reset)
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
printf 'request\n' >> "$HOME/journey-requests.log" || exit 5
printf '%%s\n' '{"status":"SUCCESS","num_turns":0,"command":{"name":"usage","data":{"groups":[{"name":%q,"buckets":[{"window":"weekly","remaining_fraction":0.65,"reset_time":"FIXTURE_RESET"}]}]}}}'`
