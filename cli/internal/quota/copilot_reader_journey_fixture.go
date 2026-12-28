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

// Copilot journey: an invented Copilot program answers the runtime's JSON-RPC calls. The program and
// every answer are invented. Consent, pacing, storage, parsing and projection are the production reader's.

// The runtime names the sign-in, but the row has no subscription reference. The switch is visible
// through the loss of A's quota on B's failed read and the distinct figures on B's next read.

// copilotJourneyShares is the share of premium requests left in each answer that carries a quota.
var copilotJourneyShares = map[string]int{"": 75, "recovered": 61, "other-account-recovered": 38, "signed-in-again": 29}

func init() {
	if os.Getenv("MODELPLAN_TEST_READER_JOURNEY") != "copilot-sdk" {
		return
	}
	answer := testenv.JourneyAnswer()
	signedIn, quota := "true", `"result":{"quotaSnapshots":{}}` // "unreadable": a reply that holds no quota
	if share, ok := copilotJourneyShares[answer]; ok {
		quota = strings.NewReplacer("USED", strconv.Itoa(100-share), "SHARE", strconv.Itoa(share)).Replace(journeyCopilotQuota)
	}
	login := "journey-a"
	switch answer {
	case "other-account-failed":
		login = "journey-b"
		quota = `"error":{"code":401,"message":"Sign in again"}`
	case "other-account-recovered", "signed-in-again":
		login = "journey-b"
	case "signed-out":
		signedIn = "false"
		login = ""
	}
	testenv.WriteJourneyScript(toolid.Copilot, strings.NewReplacer("SIGNED_IN", signedIn, "LOGIN", login, "QUOTA", quota).Replace(journeyCopilot))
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
    *'"method":"auth.getStatus"'*) body='{"id":3,"result":{"isAuthenticated":SIGNED_IN,"authType":"user","host":"github.com","login":"LOGIN"}}' ;;
    *'"method":"account.getQuota"'*) body='{"id":4,QUOTA}' ;;
    *'"method":"models.list"'*) body='{"id":5,"result":{"models":[]}}' ;;
    *) exit 4 ;;
  esac
  printf 'Content-Length: %s\r\n\r\n%s' "${#body}" "$body"
done`
