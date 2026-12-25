// SPDX-License-Identifier: MIT
//go:build modelplan_reader_journey

package quota

import (
	"os"
	"strconv"
	"strings"

	"github.com/modelplan/modelplan/cli/internal/testenv"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// Copilot journey: an invented `copilot` program answers the runtime's JSON-RPC calls. The program and
// every answer are invented. Consent, pacing, storage, parsing and projection are the production reader's.
//
// An answer names no account, so the journey has no second sign-in.

// copilotJourneyShares is the share of premium requests left in each answer that carries a quota.
var copilotJourneyShares = map[string]int{"": 75, "recovered": 61}

func init() {
	if os.Getenv("MODELPLAN_TEST_READER_JOURNEY") != "copilot-sdk" {
		return
	}
	answer := testenv.JourneyAnswer()
	signedIn, quota := "true", `"result":{"quotaSnapshots":{}}` // "unreadable": a reply that holds no quota
	if share, ok := copilotJourneyShares[answer]; ok {
		quota = strings.NewReplacer("USED", strconv.Itoa(100-share), "SHARE", strconv.Itoa(share)).Replace(journeyCopilotQuota)
	}
	if answer == "signed-out" {
		signedIn = "false"
	}
	testenv.WriteJourneyScript(toolid.Copilot, strings.NewReplacer("SIGNED_IN", signedIn, "QUOTA", quota).Replace(journeyCopilot))
}

const journeyCopilotQuota = `"result":{"quotaSnapshots":{"premium_interactions":{"usedRequests":USED,"entitlementRequests":100,"remainingPercentage":SHARE,"resetDate":"FIXTURE_RESET"}}}`

const journeyCopilot = `
while IFS= read -r header; do
  case "$header" in 'Content-Length: '*) n=${header#Content-Length: } ;; *) exit 2 ;; esac
  n=$(printf '%s' "$n" | tr -d '\r')
  IFS= read -r blank || exit 3
  request=$(/bin/dd bs=1 count="$n" 2>/dev/null)
  printf 'request\n' >> "$HOME/journey-requests.log" || exit 5
  case "$request" in
    *'"method":"connect"'*) body='{"id":1,"result":{"protocolVersion":3}}' ;;
    *'"method":"auth.getStatus"'*) body='{"id":3,"result":{"isAuthenticated":SIGNED_IN,"authType":"user"}}' ;;
    *'"method":"account.getQuota"'*) body='{"id":4,QUOTA}' ;;
    *'"method":"models.list"'*) body='{"id":5,"result":{"models":[]}}' ;;
    *) exit 4 ;;
  esac
  printf 'Content-Length: %s\r\n\r\n%s' "${#body}" "$body"
done`
