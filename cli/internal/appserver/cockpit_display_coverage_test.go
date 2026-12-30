// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"slices"
	"testing"
)

func TestCockpitDisplayCoverageNegotiation(t *testing.T) {
	if !slices.Contains((&SharedBackend{}).Capabilities(), "cockpitDisplayCoverageV1") {
		t.Fatal("coverage capability was not offered")
	}
	coverage := context.WithValue(context.Background(), cockpitDisplayCoverageContextKey{}, true)
	if CockpitDisplayCoverageEnabled(coverage) || CockpitDisplayCoverageEnabled(WithCockpitHistoryForTest(context.Background())) {
		t.Fatal("both history and coverage capabilities must be negotiated")
	}
	if !CockpitDisplayCoverageEnabled(WithCockpitHistoryForTest(coverage)) {
		t.Fatal("missing negotiated coverage")
	}
}
