// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// D506 backstop: a subscription read under the current consent that the projection no longer joins
// (here ZCode's sign-in reading filed under another generation than the route now has, the missed
// join behind b8-owner-6) is never "waiting for the first reading". The report says the reading was
// lost, the row's reason asks for a refresh, and doctor names the cause. A first run still waits.
func TestD506ReadThenUnjoinedIsFlaggedNotNotReadYet(t *testing.T) {
	c := lcCase{tool: "zai", setup: lcZCode(true, "")}
	d := c.setup(t)
	cache := t.TempDir()
	lcCaches.Store(t.Name(), cache)
	t.Cleanup(func() { lcCaches.Delete(t.Name()) })
	at := d.at

	// First run: nothing read yet is "not read yet", not a lost reading.
	if o := lcObserveAt(lcPaths(cache), "zai", d.source, at); o.row == nil || o.row.Reason.Code != rows.CodeNotReadYet {
		t.Fatalf("first run: %+v", o.sources)
	}
	if err := d.refresh(lcPaths(cache), at); err != nil {
		t.Fatal(err)
	}
	if o := lcObserveAt(lcPaths(cache), "zai", d.source, at.Add(time.Minute)); o.account == nil {
		t.Fatalf("fixture: no reading (%+v)", o.sources)
	}

	// The cached reading drifts to another generation: the projection's join misses.
	s := loadNative(cache)
	for i := range s.Providers {
		if s.Providers[i].Provider == "zai" {
			s.Providers[i].ZCodeLoginGeneration = strings.Repeat("ab", 32)
		}
	}
	b, _ := json.Marshal(s)
	if err := os.WriteFile(nativePath(cache), b, 0o600); err != nil {
		t.Fatal(err)
	}
	now := at.Add(2 * time.Minute)
	o := lcObserveAt(lcPaths(cache), "zai", d.source, now)
	if len(o.sources) != 1 || o.sources[0].Reason != readingLostReason || o.sources[0].ErrorCode != "other" {
		t.Fatalf("source %+v, want the reading-lost backstop", o.sources)
	}
	if o.row == nil || o.row.Reason.Code == rows.CodeNotReadYet || o.row.Reason.Code != rows.CodeOther {
		t.Fatalf("row reason %+v, want other (refresh), never not_read_yet", o.row)
	}
	found := false
	for _, diag := range ReaderDiagnostics(lcPaths(cache), now) {
		if diag.Provider == "zai" {
			found = true
			if diag.State != readingLostState || diag.Cause != "reading_lost" {
				t.Fatalf("doctor row %+v", diag)
			}
		}
	}
	if !found {
		t.Fatal("no doctor row for zai")
	}

	// Consent withdrawn: the reading may not be shown, so it is not "lost" either.
	if err := consent.Change(consent.Path(), func(st *consent.State) error {
		return consent.Set(st, "zai", false, "native:zai", BackendNative, time.Now())
	}); err != nil {
		t.Fatal(err)
	}
	for _, s := range ReadPermitted(lcPaths(cache), now).Sources {
		if s.Reason == readingLostReason {
			t.Fatalf("revoked consent flagged as a lost reading: %+v", s)
		}
	}
}
