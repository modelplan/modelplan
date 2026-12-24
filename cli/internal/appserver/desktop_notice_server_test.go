// SPDX-License-Identifier: MIT
package appserver

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

func TestP241_D889_RowsCarryAndCancelNotices(t *testing.T) {
	now := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	clock := &syntheticRefreshClock{}
	clock.set(now)
	ref := "0123456789abcdef"
	backend := newMemoryBackend()
	backend.view.Projection.Rows = []rows.Row{{ID: "claude", Kind: rows.KindTool, Accounts: []rows.Account{{
		Route: rows.RouteSavedLoginAPI, SubscriptionRef: &ref, ObservedAt: &now, Windows: []rows.Window{},
	}}}}
	client := startClient(t, Config{Backend: backend, Now: clock.read, DesktopNoticeMarksPath: t.TempDir() + "/marks.json"})
	client.readMessages()
	client.send(t, 1, "initialize", wire.InitializeParams{SessionID: "p241", ProtocolVersion: wire.ProtocolVersion,
		AppVersion: "test", Capabilities: []string{CapabilityDesktopNoticesV1}})
	client.response(t, 1)
	client.send(t, 2, "desktopNotices/configure", wire.DesktopNoticeSettings{Enabled: true, Stale: true, HiddenSubscriptions: []string{}})
	client.response(t, 2)
	client.send(t, 3, "rows/subscribe", wire.Empty{})
	client.response(t, 3)

	read := func() []wire.DesktopNotice {
		t.Helper()
		update := client.next(t, func(message map[string]json.RawMessage) bool {
			return string(message["method"]) == `"rows/changed"`
		})
		var envelope wire.Envelope[wire.RowsSnapshot]
		if err := json.Unmarshal(update["params"], &envelope); err != nil || envelope.Data.Projection.DesktopNotices == nil {
			t.Fatalf("notice projection: %s (%v)", update["params"], err)
		}
		return *envelope.Data.Projection.DesktopNotices
	}

	clock.set(now.Add(time.Hour))
	backend.changed <- struct{}{}
	if notices := read(); len(notices) != 1 || notices[0].Kind != wire.DesktopNoticeStale || notices[0].Form != wire.DesktopFormDiagnostics {
		t.Fatalf("notices = %+v", notices)
	}
	client.send(t, 4, "desktopNotices/configure", wire.DesktopNoticeSettings{Enabled: true, Stale: true, HiddenSubscriptions: []string{ref}})
	client.response(t, 4)
	if notices := read(); len(notices) != 0 {
		t.Fatalf("hidden subscription kept notices: %+v", notices)
	}
}
