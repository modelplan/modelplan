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

// #2866: only a windowExpiryV1 client receives expiresAt. An older one, whose decoder refuses unknown keys, reads a
// window with no known reset; it never receives the expiry as a reset.
func TestWindowExpiryOnlyForNegotiatedClients(t *testing.T) {
	at := time.Date(2026, 12, 24, 8, 0, 0, 0, time.UTC)
	projection := rows.Projection{Rows: []rows.Row{{ID: "kiro", Accounts: []rows.Account{{
		Windows: []rows.Window{{ID: "other", PoolKey: "other", ResetMode: rows.ResetModeUnknown, ExpiresAt: &at, OneTime: true}}}}}}}
	for _, negotiated := range []bool{false, true} {
		b, err := json.Marshal(wire.ProjectWithEvents(projection, nil, false, true, true, true, true, false, false, true, true, true, true, negotiated))
		if err != nil {
			t.Fatal(err)
		}
		text := string(b)
		if strings.Contains(text, `"expiresAt":"2026-12-24`) != negotiated || !strings.Contains(text, `"resetsAt":null`) || strings.Contains(strings.ToLower(text), "onetime") {
			t.Errorf("negotiated=%v: %s", negotiated, text)
		}
	}
	if projection.Rows[0].Accounts[0].Windows[0].ExpiresAt == nil {
		t.Fatal("projection mutated the shared snapshot")
	}
}
