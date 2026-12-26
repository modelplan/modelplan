// SPDX-License-Identifier: MIT
//go:build modelplan_reader_journey

package quota

import (
	"os"
	"strconv"
	"strings"

	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// Kiro journey: an invented `kiro-cli` program answers the ACP calls. The program and every answer are
// invented. Consent, pacing, storage, parsing and projection are the production reader's.
//
// The usage reply names no account. The journey checks that credits return after signing in again.

// kiroJourneyShares is the share of the plan's credits left in each answer that carries usage.
var kiroJourneyShares = map[string]int{"": 70, "recovered": 55, "signed-in-again": 43}

func init() {
	if os.Getenv("MODELPLAN_TEST_READER_JOURNEY") != "kiro-acp" {
		return
	}
	answer := testenv.JourneyAnswer()
	reply := `"result":"no usage data"` // "unreadable": a reply in another shape
	if share, ok := kiroJourneyShares[answer]; ok {
		reply = strings.Replace(journeyKiroUsage, "USED", strconv.Itoa(100-share), 1)
	}
	if answer == "signed-out" {
		reply = `"error":{"code":-32000,"message":"Please sign in to continue"}`
	}
	testenv.WriteJourneyScript("kiro-cli", strings.Replace(journeyKiro, "USAGE", reply, 1))
}

const journeyKiroUsage = `"result":{"success":true,"data":{"planName":"KIRO PRO","billingCycleReset":"FIXTURE_RESET","usageBreakdowns":[{"resourceType":"CREDIT","used":USED,"limit":100}]}}`

const journeyKiro = `
while IFS= read -r request; do
  printf 'request\n' >> "$HOME/journey-requests.log" || exit 5
  case "$request" in
    *'"method":"initialize"'*) echo '{"id":1,"result":{"protocolVersion":1}}' ;;
    *'"method":"_kiro/account/getUsage"'*) echo '{"id":2,USAGE}' ;;
    *) exit 4 ;;
  esac
done`
