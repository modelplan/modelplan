// SPDX-License-Identifier: MIT
package resetevents

import (
	"os"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// b8-owner-62: the live publication of 2026-12-02T05:05Z projects both the confirmed reset and the reset announced
// for 2026-12-03 16:00 +08:00 onto the Codex row; the app missed them only because it had not fetched it yet.
func TestLivePublicationB8Owner62Projects(t *testing.T) {
	b, err := os.ReadFile("../publication/testdata/b8-owner-62/client.json")
	if err != nil {
		t.Fatal(err)
	}
	d, err := digest.Parse(digest.ComponentClient, b)
	if err != nil {
		t.Fatal(err)
	}
	d.PublicationID = "6d6f937184321db6707eb88d" // set by the loader from the verified state
	p := rows.Projection{Rows: []rows.Row{{ID: "codex", Kind: rows.KindTool, Accounts: []rows.Account{{Plan: rows.Plan{ID: "pro"}}}}}}
	now := time.Date(2026, 12, 2, 5, 20, 0, 0, time.UTC)
	events, dropped := ProjectWithMemo(d, p, now, NewMemo())
	if dropped != 0 || len(events) != 2 {
		t.Fatalf("events %+v dropped %d", events, dropped)
	}
	byID := map[string]Event{}
	for _, e := range events {
		byID[e.ID] = e
	}
	done, next := byID["reset-2127647342405054646-1-1"], byID["reset-2127987172976529572-2-1"]
	if done.Status != "confirmed" || done.RowID != "codex" || done.Kind != KindDirectReset || done.ConfirmedAt == nil {
		t.Fatalf("confirmed reset: %+v", done)
	}
	deadline := time.Date(2026, 12, 3, 8, 0, 0, 0, time.UTC)
	if next.Status != "announced" || next.RowID != "codex" || next.Schedule == nil || next.Schedule.Precision != "deadline" ||
		!next.Schedule.Through.Equal(deadline) || !next.ExpiresAt.Equal(deadline.Add(awaitingLifetime)) {
		t.Fatalf("announced reset: %+v", next)
	}
}
