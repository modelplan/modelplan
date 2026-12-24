// SPDX-License-Identifier: MIT
package quota

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

// Among more open sessions than are kept, a vendor session's reading may never be kept at all.
func TestVendorSessionWhoseReadingWasNeverKeptIsNotGivenClaudeWindows(t *testing.T) {
	s := newSharedReading(t)
	step := func(session string) { // all of them within ccSessionLive
		s.render(session, 92, 75)
		s.at = s.at.Add(-59 * time.Second)
	}
	for i := 0; i < ccReadingsKept; i++ {
		step(fmt.Sprint("claude", i))
	}
	s.endpoint = "https://vendor.example/v1"
	s.render("vendor", -1, -1)
	s.endpoint = ""
	if snap := s.snapshot(); len(snap.Readings) != ccReadingsKept || snap.reading(SessionKey("vendor"), "https://vendor.example/v1") != nil {
		t.Fatal("fixture must not keep the vendor session's reading")
	}
	for i := 0; i <= ccSessionsKept; i++ {
		step(fmt.Sprint("claude", i))
	}
	s.wantEverywhere("never kept", "vendor", "")
	s.wantEverywhere("never kept", "never seen", "five_hour=75/0 weekly=92/0")
	s.render("vendor", 92, 75)
	if got := s.snapshot().Elsewhere; got != "" {
		t.Fatalf("still listed after a render on Claude's endpoint: %q", got)
	}
}

// A newer vendor reading can be dropped while an older one of the same session, on Claude's endpoint,
// is still kept: the older one does not answer for it.
func TestOlderClaudeReadingDoesNotAnswerForADroppedVendorOne(t *testing.T) {
	s := newSharedReading(t)
	vendor := ccSessionReading{Key: SessionKey("moved"), ObservedAt: s.at, Endpoint: SessionKey("https://vendor.example/v1")}
	older := ccSessionReading{Key: vendor.Key, ObservedAt: s.at.Add(-time.Hour)}
	snap := ccSnapshot{SessionKey: SessionKey("claude"), ObservedAt: s.at, Readings: []ccSessionReading{older}}
	rememberElsewhere(&ccSnapshot{Readings: []ccSessionReading{older, vendor}}, &snap)
	if e, ok := snap.endpointOf(vendor.Key, ""); ok {
		t.Fatalf("answered as %q", e)
	}
}

// Once more vendor sessions were dropped than are listed, a session without a reading may be one of
// them, so its endpoint is unknown. Sessions with a reading, and a read outside a session, are not.
func TestMoreDroppedVendorSessionsThanListedLeaveUnseenSessionsUnknown(t *testing.T) {
	s := newSharedReading(t)
	s.endpoint = "https://vendor.example/v1"
	s.render("vendor", -1, -1)
	s.endpoint = ""
	for i := 0; i < ccReadingsKept; i++ {
		s.render(fmt.Sprint("claude", i), 92, 75)
	}
	snap := s.snapshot()
	if snap.Elsewhere != elsewhereKey(SessionKey("vendor")) || snap.ElsewhereFull {
		t.Fatalf("fixture: %q", snap.Elsewhere)
	}
	for i := 1; i < ccElsewhereKept; i++ {
		snap.Elsewhere += fmt.Sprintf(" %08x", i)
	}
	s.save(snap)
	claude := "five_hour=75/0 weekly=92/0"
	s.render("claude", 92, 75)
	s.wantEverywhere("full", "vendor", "")
	s.wantEverywhere("full", "never seen", claude)
	snap = s.snapshot()
	snap.Sessions = append(snap.Sessions, ccSession{Key: SessionKey("one more"), ObservedAt: s.at, Harness: Harness{Endpoint: "https://vendor.example/v1"}})
	s.save(snap)
	for i := 0; i <= ccSessionsKept; i++ {
		s.render(fmt.Sprint("claude", i), 92, 75)
	}
	if snap = s.snapshot(); len(strings.Fields(snap.Elsewhere)) != ccElsewhereKept || !snap.ElsewhereFull {
		t.Fatalf("%d listed, full %v", len(strings.Fields(snap.Elsewhere)), snap.ElsewhereFull)
	}
	for session, want := range map[string]string{"vendor": "", "one more": "", "never seen": "", "claude": claude, "": claude} {
		s.wantEverywhere("overflowed", session, want)
	}
}

func (s *sharedReading) save(snap ccSnapshot) {
	s.t.Helper()
	if err := writeAtomic(snapshotPath(s.cache), snap.bounded()); err != nil {
		s.t.Fatal(err)
	}
}
