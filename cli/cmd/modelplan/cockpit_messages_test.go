// SPDX-License-Identifier: MIT
package main

import (
	"testing"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

func TestCockpitSummaryMessageNegotiation(t *testing.T) {
	projection := rows.Build(rows.Input{ReadersOff: true})
	old := queryCockpitData(t, projection, []string{"cockpit"})
	current := queryCockpitData(t, projection, []string{"cockpit", appserver.CapabilityDisplayMessagesV1})
	if old.SummaryMessage != nil || current.SummaryMessage == nil || current.SummaryMessage.Key != rows.SummaryReadersOff {
		t.Fatalf("summary before and after negotiation: %+v, %+v", old.SummaryMessage, current.SummaryMessage)
	}
	if old.Projection.RowsSummary.Text != current.Projection.RowsSummary.Text || rows.SummaryCatalog()[current.SummaryMessage.Key] != old.Projection.RowsSummary.Text {
		t.Fatal("the message must preserve the bilingual row summary")
	}
}
