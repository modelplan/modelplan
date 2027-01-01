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
	// Another renewal in the same period carries a later reading.
	l.codexHold = &CodexHold{Ref: "a", Period: "p", VerifiedAt: at.Add(5 * time.Minute)}
	l.bindSession(&s, at.Add(7*time.Minute), false, false)
	if s.Held != hold {
		t.Fatalf("a later reading of the same period ended the hold: %+v", s)
	}
	for _, other := range []CodexHold{{Ref: "b", Period: "p", VerifiedAt: at}, {Ref: "a", Period: "q", VerifiedAt: at}} {
		conflict := s
		l.codexHold = &other
		l.bindSession(&conflict, at.Add(7*time.Minute), false, false)
		if conflict.Held != nil {
			t.Fatalf("another account or period kept the hold: %+v", conflict)
		}
	}
	l.codexHold = nil
	l.Sessions = []PerfSession{s}
	l.settleCodexSessions(CodexVerification{Ref: "a", Period: "p", Since: at, Observed: at.Add(2 * time.Minute)})
	s = l.Sessions[0]
	if s.Held != nil || s.Unbound || s.SubscriptionRef != "a" {
		t.Fatalf("the next verification did not settle the hold: %+v", s)
	}
}
