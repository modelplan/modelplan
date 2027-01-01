// SPDX-License-Identifier: MIT
package wire

import (
	"testing"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

// #4254: an account's live speed is sent only to a client that negotiated liveSpeedV1.
func TestLiveSpeedRequiresNegotiatedCapability(t *testing.T) {
	value := 41.0
	original := rows.Projection{Rows: []rows.Row{{Accounts: []rows.Account{{LiveSpeed: rows.NewLiveSpeed(true, &value, nil, nil)}}}}}
	// Every earlier opt-in without the sixteenth, then the sixteenth alone.
	all, only := make([]bool, 15), make([]bool, 16)
	for i := range all {
		all[i] = i != 4 // forecasts are read from the clock
	}
	only[15] = true
	older := ProjectWithEvents(original, nil, false, all...)
	if older.Rows[0].Accounts[0].LiveSpeed != nil || Project(original).Rows[0].Accounts[0].LiveSpeed != nil {
		t.Fatal("unnegotiated client received a live speed")
	}
	negotiated := ProjectWithEvents(original, nil, false, only...)
	if negotiated.Rows[0].Accounts[0].LiveSpeed == nil || original.Rows[0].Accounts[0].LiveSpeed == nil {
		t.Fatal("projection lost or mutated the live speed")
	}
}
