// SPDX-License-Identifier: MIT
package main

import (
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

func TestCockpitDisplayEventsNegotiation(t *testing.T) {
	reset, seconds, left := time.Now().Add(time.Hour), int64(7*86400), 50.0
	account := rows.Account{ValueState: rows.ValueStateCurrent,
		Windows: []rows.Window{{ID: "week", PoolKey: "main", DurationSeconds: &seconds, RemainingPercent: &left, ResetsAt: &reset}},
		QuotaDisplay: []rows.QuotaDisplay{{State: rows.QuotaStateNormal,
			Windows: []rows.QuotaWindowDisplay{{ID: "week", State: rows.QuotaStateNormal}}}}}
	projection := rows.Projection{RowsVersion: rows.Version, Rows: []rows.Row{{ID: "tool", Accounts: []rows.Account{account}}}}
	for _, test := range []struct {
		caps []string
		want bool
	}{
		{[]string{"cockpit", appserver.CapabilityQuotaDisplayV1}, false},
		{[]string{"cockpit", appserver.CapabilityQuotaDisplayV1, appserver.CapabilityDisplayEventsV1}, true},
	} {
		data := queryCockpitData(t, projection, test.caps)
		got := data.Projection.Rows[0].Accounts[0].QuotaDisplay[0].Events
		if (got != nil) != test.want || got != nil && (len(*got) != 1 || (*got)[0].Kind != rows.EventReset) {
			t.Fatalf("capabilities %v: events %+v", test.caps, got)
		}
	}
}
