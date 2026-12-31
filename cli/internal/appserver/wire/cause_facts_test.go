// SPDX-License-Identifier: MIT
package wire_test

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// #3313: only a causeFactsV1 client receives the class, sentence and step of a cause; an older decoder refuses unknown keys.
func TestCauseFactsOnlyForNegotiatedClients(t *testing.T) {
	said := rows.Text{EN: "Sign-in expired", ZH: "登录过期"}
	reason := rows.Reason{Code: rows.CodeStaleReading, Class: rows.ClassReading}
	projection := rows.Projection{Rows: []rows.Row{{ID: "kiro", Reason: reason, StateAfterExpiry: &rows.ExpiryState{Reason: reason},
		Accounts: []rows.Account{{LastFailure: &rows.Failure{Code: rows.CodeLoginExpired, Class: rows.ClassUserMustAct, Action: rows.ActionOpenTool, Text: &said, NextStep: &said}}}}}}
	for _, negotiated := range []bool{false, true} {
		b, err := json.Marshal(wire.ProjectWithEvents(projection, nil, false, true, true, true, true, false, false, true, true, true, true, true, true, true, true, negotiated))
		if err != nil {
			t.Fatal(err)
		}
		if n := strings.Count(string(b), `"class":`); negotiated && n != 3 || !negotiated && n != 0 {
			t.Errorf("negotiated=%v: %d classes in %s", negotiated, n, b)
		}
		if strings.Contains(string(b), `"action":"open_tool"`) != negotiated {
			t.Errorf("negotiated=%v: %s", negotiated, b)
		}
		if strings.Contains(string(b), said.EN) != negotiated || !strings.Contains(string(b), `"code":"login_expired"`) {
			t.Errorf("negotiated=%v: %s", negotiated, b)
		}
	}
	row := projection.Rows[0]
	if row.Reason.Class == "" || row.StateAfterExpiry.Reason.Class == "" || row.Accounts[0].LastFailure.Text == nil {
		t.Fatal("projection mutated the shared snapshot")
	}
}
