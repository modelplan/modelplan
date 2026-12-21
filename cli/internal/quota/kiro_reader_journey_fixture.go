// SPDX-License-Identifier: MIT
//go:build modelplan_reader_journey

package quota

import (
	"os"

	"github.com/modelplan/modelplan/cli/internal/testenv"
)

func init() {
	if os.Getenv("MODELPLAN_TEST_READER_JOURNEY") == "kiro-acp" {
		testenv.WriteJourneyScript("kiro-cli", journeyKiro)
	}
}

const journeyKiro = `
while IFS= read -r request; do
  printf 'request\n' >> "$HOME/journey-requests.log" || exit 5
  case "$request" in
    *'"method":"initialize"'*) echo '{"id":1,"result":{"protocolVersion":1}}' ;;
    *'"method":"_kiro/account/getUsage"'*) echo '{"id":2,"result":{"success":true,"data":{"planName":"KIRO PRO","billingCycleReset":"FIXTURE_RESET","usageBreakdowns":[{"resourceType":"CREDIT","used":3,"limit":10}]}}}' ;;
    *) exit 4 ;;
  esac
done`
