// SPDX-License-Identifier: MIT
package speed

import (
	"testing"
	"time"
)

func TestClaudeCustomEndpointAfterAccountSwitchLimitsToday(t *testing.T) {
	f := newTopFixture(t)
	seedPerf(t, f.cache, f.from)
	const account = "acct-1"
	f.observe("own", account, f.now.Add(-5*time.Minute), 149, false)
	path := f.observe("shared", account, f.now.Add(-4*time.Minute), 99, false)
	f.observe("shared", "acct-2", f.now.Add(-3*time.Minute), 199, false)

	writeLines(t, path, `{"type":"api-request-route","provider":"customEndpoint"}`)
	f.observe("shared", "acct-2", f.now.Add(-2*time.Minute), 899, false)
	v := view(t, f.cache, f.now)
	own, off := v.OffEndpointToday("claude-code", account)
	if !off || own.Total != 150 {
		t.Fatalf("Today: off endpoint %v, account tokens %d, want true and 150", off, own.Total)
	}
	for _, s := range v.Ledger.Sessions {
		if s.Key == fileKey(path) && (s.Endpoint != ClaudeEndpointOther || s.BindingReason != TwoAccounts || !s.Unbound) {
			t.Fatalf("shared session: endpoint %q, reason %q, unbound %v", s.Endpoint, s.BindingReason, s.Unbound)
		}
	}
}
