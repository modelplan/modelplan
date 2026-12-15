// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"encoding/json"
	"reflect"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

func TestD667UnreadBatchKeepsArrivalsAndRevokesExpiry(t *testing.T) {
	now := time.Date(2026, time.December, 15, 12, 0, 0, 0, time.UTC)
	var ledger unreadLedger
	first := wire.UnreadRecord{Source: "codex", SubscriptionRef: "0123456789abcdef", WindowID: "weekly", Severity: "critical", ExpiresAt: now.Add(time.Hour)}
	expires := first
	expires.WindowID = "session"
	expires.ExpiresAt = now.Add(time.Minute)
	arrived := first
	arrived.WindowID = "daily"

	ledger.update(now, []wire.UnreadRecord{first, expires})
	opened := ledger.snapshot(now)
	requireD667Windows(t, opened, "session", "weekly")
	requireD667Windows(t, ledger.snapshot(now), "session", "weekly")
	batch := []string{opened.Records[0].ID, opened.Records[1].ID}

	ledger.update(now.Add(time.Second), []wire.UnreadRecord{first, expires, arrived})
	ledger.acknowledge(now.Add(time.Minute), batch)
	requireD667Windows(t, ledger.snapshot(now.Add(time.Minute)), "daily")
	ledger.update(now.Add(2*time.Minute), []wire.UnreadRecord{first, arrived})
	requireD667Windows(t, ledger.snapshot(now.Add(2*time.Minute)), "daily")
	ledger.acknowledge(now.Add(2*time.Minute), batch)
	requireD667Windows(t, ledger.snapshot(now.Add(2*time.Minute)), "daily")
}

func TestD667AnExpiredIDCannotAcknowledgeARecurringRecord(t *testing.T) {
	now := time.Date(2026, time.December, 15, 12, 0, 0, 0, time.UTC)
	var ledger unreadLedger
	record := wire.UnreadRecord{Source: "codex", SubscriptionRef: "0123456789abcdef", WindowID: "weekly", Severity: "critical", ExpiresAt: now.Add(time.Minute)}
	ledger.update(now, []wire.UnreadRecord{record})
	previous := ledger.snapshot(now).Records[0].ID
	requireD667Windows(t, ledger.snapshot(record.ExpiresAt))
	record.ExpiresAt = now.Add(time.Hour)
	ledger.update(now.Add(time.Minute), []wire.UnreadRecord{record})
	ledger.acknowledge(now.Add(time.Minute), []string{previous})
	requireD667Windows(t, ledger.snapshot(now.Add(time.Minute)), "weekly")
}

func TestD667RowsAndCockpitShareTheSameUnreadBatch(t *testing.T) {
	backend := newMemoryBackend()
	now := time.Now()
	expires := now.Add(time.Hour)
	ref, remaining := "0123456789abcdef", 10.0
	setWindows := func(ids ...string) {
		backend.mu.Lock()
		defer backend.mu.Unlock()
		windows := make([]rows.Window, 0, len(ids))
		for _, id := range ids {
			windows = append(windows, rows.Window{ID: id, Current: true, ValidUntil: &expires, RemainingPercent: &remaining})
		}
		backend.view.Projection.Rows = []rows.Row{{ID: "claude", Kind: rows.KindTool, Surfaces: []rows.Surface{rows.SurfaceDock},
			Accounts: []rows.Account{{SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent, Windows: windows}}}}
	}
	setWindows("weekly")
	client := startClient(t, Config{Backend: backend, Handlers: map[string]Handler{
		"cockpit/query": {Query: true, Private: true, Handle: func(ctx context.Context, _ json.RawMessage, stamp Stamp) (Reply, error) {
			view, err := backend.Get(ctx)
			return Reply{Stamp: stamp, Scopes: view.Scopes, Data: wire.CockpitData{Projection: wire.Project(view.Projection)}}, err
		}},
	}})
	client.readMessages()
	client.send(t, 1, "initialize", wire.InitializeParams{SessionID: "d667-test", ProtocolVersion: wire.ProtocolVersion, AppVersion: "test", Capabilities: []string{CapabilityUnreadRecordsV1}})
	if reply := client.response(t, 1); reply["error"] != nil {
		t.Fatal(string(reply["error"]))
	}
	rowsFrom := func(message json.RawMessage) wire.RowsSnapshot {
		t.Helper()
		var envelope wire.Envelope[wire.RowsSnapshot]
		if err := json.Unmarshal(message, &envelope); err != nil || envelope.Data.Projection.Unread == nil {
			t.Fatalf("rows projection missing the negotiated feed: %s (%v)", message, err)
		}
		return envelope.Data
	}
	cockpitFrom := func(request int) wire.UnreadState {
		t.Helper()
		client.send(t, request, "cockpit/query", wire.Empty{})
		var envelope wire.Envelope[wire.CockpitData]
		if err := json.Unmarshal(client.response(t, request)["result"], &envelope); err != nil || envelope.Data.Projection.Unread == nil {
			t.Fatalf("cockpit projection missing the negotiated feed: %v", err)
		}
		return *envelope.Data.Projection.Unread
	}
	rowsChanged := func() wire.RowsSnapshot {
		t.Helper()
		return rowsFrom(client.next(t, func(m map[string]json.RawMessage) bool { return string(m["method"]) == `"rows/changed"` })["params"])
	}

	client.send(t, 2, "rows/subscribe", wire.Empty{})
	opened := *rowsFrom(client.response(t, 2)["result"]).Projection.Unread
	requireD667Windows(t, opened, "weekly")
	if got := cockpitFrom(3); !reflect.DeepEqual(got, opened) {
		t.Fatalf("opening the Deck or Glance changed the Widget and menu-bar set: %+v", got)
	}

	setWindows("weekly", "daily")
	backend.changed <- struct{}{}
	requireD667Windows(t, *rowsChanged().Projection.Unread, "daily", "weekly")
	client.send(t, 4, "unread/acknowledge", wire.UnreadAcknowledgeParams{IDs: []string{opened.Records[0].ID}})
	if reply := client.response(t, 4); reply["error"] != nil {
		t.Fatal(string(reply["error"]))
	}
	current := *rowsChanged().Projection.Unread
	requireD667Windows(t, current, "daily")
	if got := cockpitFrom(5); !reflect.DeepEqual(got, current) {
		t.Fatalf("two surfaces report different IDs after acknowledgement: rows=%+v cockpit=%+v", current, got)
	}

	client.send(t, 6, "consent/grant", deny("d667-revoke", 1))
	client.response(t, 6)
	requireD667Windows(t, *rowsChanged().Projection.Unread)
	requireD667Windows(t, cockpitFrom(7))
}

type unreadPublishWait struct {
	until   time.Time
	started chan time.Time
}

type unreadExpiryBackend struct {
	*memoryBackend
	wait atomic.Pointer[unreadPublishWait]
}

func (b *unreadExpiryBackend) Publish(ctx context.Context, stamp Stamp, write func() error) error {
	if wait := b.wait.Swap(nil); wait != nil {
		wait.started <- time.Now()
		timer := time.NewTimer(time.Until(wait.until))
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-timer.C:
		}
	}
	return b.memoryBackend.Publish(ctx, stamp, write)
}

func TestD667UnreadExpiresWhileRowsPublicationWaits(t *testing.T) {
	backend := &unreadExpiryBackend{memoryBackend: newMemoryBackend()}
	client := startClient(t, Config{Backend: backend})
	client.readMessages()
	client.send(t, 1, "initialize", wire.InitializeParams{SessionID: "d667-expiry", ProtocolVersion: wire.ProtocolVersion, AppVersion: "test", Capabilities: []string{CapabilityUnreadRecordsV1}})
	if reply := client.response(t, 1); reply["error"] != nil {
		t.Fatal(string(reply["error"]))
	}
	readUnread := func(raw json.RawMessage) wire.UnreadState {
		t.Helper()
		var envelope wire.Envelope[wire.RowsSnapshot]
		if err := json.Unmarshal(raw, &envelope); err != nil || envelope.Data.Projection.Unread == nil {
			t.Fatalf("rows projection missing unread feed: %s (%v)", raw, err)
		}
		return *envelope.Data.Projection.Unread
	}
	client.send(t, 2, "rows/subscribe", wire.Empty{})
	requireD667Windows(t, readUnread(client.response(t, 2)["result"]))

	expires := time.Now().Add(500 * time.Millisecond)
	activeUntil := expires.Add(time.Hour)
	ref, remaining := "0123456789abcdef", 10.0
	backend.mu.Lock()
	backend.view.Projection.Rows = []rows.Row{{ID: "claude", Kind: rows.KindTool, Surfaces: []rows.Surface{rows.SurfaceDock},
		Accounts: []rows.Account{{SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent, Windows: []rows.Window{
			{ID: "weekly", Current: true, ValidUntil: &expires, RemainingPercent: &remaining},
			{ID: "daily", Current: true, ValidUntil: &activeUntil, RemainingPercent: &remaining},
		}}}}}
	backend.mu.Unlock()
	wait := &unreadPublishWait{until: expires, started: make(chan time.Time, 1)}
	backend.wait.Store(wait)
	backend.changed <- struct{}{}
	update := client.next(t, func(m map[string]json.RawMessage) bool { return string(m["method"]) == `"rows/changed"` })
	select {
	case started := <-wait.started:
		if !started.Before(expires) {
			t.Fatalf("publication wait began at %v after expiry %v", started, expires)
		}
	default:
		t.Fatal("rows notification was published without the intended wait")
	}
	requireD667Windows(t, readUnread(update["params"]), "daily")
}

func requireD667Windows(t *testing.T, state wire.UnreadState, windows ...string) {
	t.Helper()
	if len(state.Records) != len(windows) {
		t.Fatalf("unread records = %+v, want windows %v", state.Records, windows)
	}
	for i, record := range state.Records {
		if record.ID == "" || record.WindowID != windows[i] {
			t.Fatalf("unread record %d = %+v, want window %q with an ID", i, record, windows[i])
		}
	}
}
