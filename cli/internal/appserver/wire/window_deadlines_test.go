// SPDX-License-Identifier: MIT
package wire_test

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// Q1: the display deadlines reach only a client that declared windowDeadlinesV1; an older app (whose
// decoders refuse unknown keys) gets the snapshot it read before, and the shared snapshot is not mutated.
func TestWindowDeadlinesOnlyForNegotiatedClients(t *testing.T) {
	at := time.Date(2026, 12, 14, 8, 0, 0, 0, time.UTC)
	later := at.Add(time.Hour)
	projection := rows.Projection{Rows: []rows.Row{{ID: "kimi", Accounts: []rows.Account{{NextChangeAt: &later,
		Credits: &rows.Credits{Unit: "credits", ObservedAt: &at, DisplayUntil: &later},
		Windows: []rows.Window{{ID: "weekly", DisplayUntil: &later, DisplayEnds: rows.DisplayEndRetention, NextChangeAt: &later}}}}}}}
	// Only the wallet's observedAt holds a value here; the other observedAt keys are null.
	keys := []string{`"displayUntil"`, `"displayEnds"`, `"nextChangeAt"`, `"observedAt":"`}
	for _, negotiated := range []bool{false, true} {
		b, err := json.Marshal(wire.ProjectWithEvents(projection, nil, false, true, true, false, true, false, false, true, negotiated))
		if err != nil {
			t.Fatal(err)
		}
		for _, key := range keys {
			if has := strings.Contains(string(b), key); has != negotiated {
				t.Errorf("negotiated=%v: %q present=%v in %s", negotiated, key, has, b)
			}
		}
	}
	if b, _ := json.Marshal(wire.Project(projection)); strings.Contains(string(b), "displayUntil") {
		t.Errorf("legacy projection leaked deadlines: %s", b)
	}
	a := projection.Rows[0].Accounts[0]
	if a.NextChangeAt == nil || a.Credits.DisplayUntil == nil || a.Windows[0].DisplayUntil == nil {
		t.Fatal("projection mutated the shared snapshot")
	}
}
