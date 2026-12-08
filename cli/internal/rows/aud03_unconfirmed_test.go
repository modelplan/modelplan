// SPDX-License-Identifier: MIT
package rows

import (
	"strings"
	"testing"
	"time"
)

// Owner D624: accountUnconfirmed is valid only on a retained reading.
func TestRowsAccountUnconfirmedOnlyWhenRetained(t *testing.T) {
	now := time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)
	observed, fresh := now.Add(-time.Minute), now.Add(time.Hour)
	in := Input{Now: now}
	current := Account{Route: RouteRuntimeRPC, Plan: planValue("codex", "", ""), ValueState: ValueStateCurrent, ObservedAt: &observed, FreshUntil: &fresh, Windows: []Window{}, AccountUnconfirmed: true}
	if err := validateAccount(in, "codex", current, "", map[string]bool{}); err == nil || !strings.Contains(err.Error(), "unconfirmed") {
		t.Fatalf("a current reading marked unconfirmed passed validation: %v", err)
	}
	retained := current
	retained.ValueState, retained.FreshUntil = ValueStateRetained, nil
	if err := validateAccount(in, "codex", retained, "", map[string]bool{}); err != nil && strings.Contains(err.Error(), "unconfirmed") {
		t.Fatalf("a retained reading may be unconfirmed: %v", err)
	}
}
