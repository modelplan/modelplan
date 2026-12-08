// SPDX-License-Identifier: MIT
package wire_test

import (
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

func TestFallbackEventsOnlyForClientsThatDeclareIt(t *testing.T) {
	at := time.Date(2026, 12, 4, 0, 0, 0, 0, time.UTC)
	events := []rows.ResetEvent{
		{Version: 1, ID: "p", Source: rows.ResetSource{Kind: "publication", PublicationID: "0123456789abcdef01234567"}, PublishedAt: at, ExpiresAt: at},
		{Version: 1, ID: "f", Source: rows.ResetSource{Kind: "aihot-fallback", PublicationID: "000000000000000000000000"}, PublishedAt: at, ExpiresAt: at},
	}
	proj := rows.Projection{}
	// sourceEnabled: windowSources, members, links, today, forecast, fallback
	without := wire.ProjectWithEvents(proj, &events, true, false, false, true, false, false)
	if got := *without.ResetEvents; len(got) != 1 || got[0].ID != "p" {
		t.Fatalf("client without resetEventFallbackV1 received %+v", got)
	}
	with := wire.ProjectWithEvents(proj, &events, true, false, false, true, false, false, true)
	if got := *with.ResetEvents; len(got) != 2 {
		t.Fatalf("client with resetEventFallbackV1 received %+v", got)
	}
}
