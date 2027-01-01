// SPDX-License-Identifier: MIT
package speed

import (
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// A turn that is observed without any verification decides nothing about a hold.
func TestCodexHoldWaitsForAVerification(t *testing.T) {
	at := time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC)
	hold := &CodexHold{Ref: "a", Period: "p", VerifiedAt: at}
	s := PerfSession{Source: toolid.Codex, Unbound: true, Held: hold, BindingReason: SignedOutAtRead}
	l := &PerfLedger{}
	l.bindSession(&s, at.Add(time.Minute), false, false)
	if s.Held != hold || !s.Unbound || s.SubscriptionRef != "" {
		t.Fatalf("an undecided hold changed: %+v", s)
	}
	l.Sessions = []PerfSession{s}
	l.settleCodexSessions(CodexVerification{Ref: "a", Period: "p", Since: at, Observed: at.Add(2 * time.Minute), Limit: time.Hour})
	s = l.Sessions[0]
	if s.Held != nil || s.Unbound || s.SubscriptionRef != "a" {
		t.Fatalf("the next verification did not settle the hold: %+v", s)
	}
}
