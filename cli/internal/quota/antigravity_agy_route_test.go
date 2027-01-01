package quota

import (
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

// Coordinator ruling A (2026-12-04): the agy CLI lane is a label (sourceDetail "cli"); the route, and with it the
// member identity antigravity#runtime_rpc, does not change.
func TestAgyReadingKeepsRuntimeRouteAndAddsSourceDetail(t *testing.T) {
	at := time.Date(2026, 12, 4, 16, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		entry  nativeCacheEntry
		detail rows.SourceDetail
	}{
		{nativeCacheEntry{Source: "cli"}, rows.SourceDetailCLI},
		{nativeCacheEntry{Source: ""}, ""},
	} {
		account := Account{Source: "native:antigravity", Via: "native", ObservedAt: at, Windows: []Window{}, sourceDetail: nativeSourceDetail("antigravity", tc.entry)}
		var in rows.Input
		AppendReportRows(&in, Report{Accounts: []Account{account}}, false)
		if len(in.Accounts) != 1 || in.Accounts[0].Route != rows.RouteRuntimeRPC || in.Accounts[0].SourceDetail != tc.detail {
			t.Fatalf("%+v: %+v", tc.entry, in.Accounts)
		}
	}
	if nativeSourceDetail("copilot", nativeCacheEntry{Source: "cli"}) != "" {
		t.Fatal("only the Antigravity agy lane is labelled")
	}
}
