// SPDX-License-Identifier: MIT
//go:build modelplan_reader_journey

package quota

import (
	"os"

	"github.com/modelplan/modelplan/cli/internal/testenv"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

func init() {
	if os.Getenv("MODELPLAN_TEST_READER_JOURNEY") == "copilot-sdk" {
		testenv.WriteJourneyScript(toolid.Copilot, journeyCopilot)
	}
}

const journeyCopilot = `
while IFS= read -r header; do
  case "$header" in 'Content-Length: '*) n=${header#Content-Length: } ;; *) exit 2 ;; esac
  n=$(printf '%s' "$n" | tr -d '\r')
  IFS= read -r blank || exit 3
  request=$(/bin/dd bs=1 count="$n" 2>/dev/null)
  printf 'request\n' >> "$HOME/journey-requests.log" || exit 5
  case "$request" in
    *'"method":"connect"'*) body='{"id":1,"result":{"protocolVersion":3}}' ;;
    *'"method":"auth.getStatus"'*) body='{"id":3,"result":{"isAuthenticated":true,"authType":"user"}}' ;;
    *'"method":"account.getQuota"'*) body='{"id":4,"result":{"quotaSnapshots":{"premium_interactions":{"usedRequests":25,"entitlementRequests":100,"remainingPercentage":75,"resetDate":"FIXTURE_RESET"}}}}' ;;
    *'"method":"models.list"'*) body='{"id":5,"result":{"models":[]}}' ;;
    *) exit 4 ;;
  esac
  printf 'Content-Length: %s\r\n\r\n%s' "${#body}" "$body"
done`
