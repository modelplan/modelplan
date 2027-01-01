// SPDX-License-Identifier: MIT
package appserver

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"maps"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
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

	ledger.update(now, []unreadObservation{{record: first}, {record: expires}})
	opened := ledger.snapshot(now)
	requireD667Windows(t, opened, "session", "weekly")
	requireD667Windows(t, ledger.snapshot(now), "session", "weekly")
	batch := []string{opened.Records[0].ID, opened.Records[1].ID}

	ledger.update(now.Add(time.Second), []unreadObservation{{record: first}, {record: expires}, {record: arrived}})
	ledger.acknowledge(now.Add(time.Minute), batch)
	requireD667Windows(t, ledger.snapshot(now.Add(time.Minute)), "daily")
	ledger.update(now.Add(2*time.Minute), []unreadObservation{{record: first}, {record: arrived}})
	requireD667Windows(t, ledger.snapshot(now.Add(2*time.Minute)), "daily")
	ledger.acknowledge(now.Add(2*time.Minute), batch)
	requireD667Windows(t, ledger.snapshot(now.Add(2*time.Minute)), "daily")
}

func TestD667AnExpiredIDCannotAcknowledgeARecurringRecord(t *testing.T) {
	now := time.Date(2026, time.December, 15, 12, 0, 0, 0, time.UTC)
	var ledger unreadLedger
	record := wire.UnreadRecord{Source: "codex", SubscriptionRef: "0123456789abcdef", WindowID: "weekly", Severity: "critical", ExpiresAt: now.Add(time.Minute)}
	ledger.update(now, []unreadObservation{{record: record}})
	previous := ledger.snapshot(now).Records[0].ID
	requireD667Windows(t, ledger.snapshot(record.ExpiresAt))
	record.ExpiresAt = now.Add(time.Hour)
	ledger.update(now.Add(time.Minute), []unreadObservation{{record: record}})
	ledger.acknowledge(now.Add(time.Minute), []string{previous})
	requireD667Windows(t, ledger.snapshot(now.Add(time.Minute)), "weekly")
}

func TestUnreadForecastExpiresWithQuotaDisplay(t *testing.T) {
	now := time.Date(2026, time.December, 16, 12, 0, 0, 0, time.UTC)
	staleAt, runOut, reset := now.Add(10*time.Minute), now.Add(30*time.Minute), now.Add(time.Hour)
	ref, remaining := "0123456789abcdef", 60.0
	account := rows.Account{
		SubscriptionRef: &ref,
		ValueState:      rows.ValueStateCurrent,
		ObservedAt:      &now,
		Windows: []rows.Window{{
			ID: "weekly", Current: true, ObservedAt: &now, ValidUntil: &reset, ResetsAt: &reset, RemainingPercent: &remaining,
			Forecast: &rows.WindowForecast{Basis: "recent-rate", RunsOutAt: &runOut},
		}},
		QuotaDisplay: []rows.QuotaDisplay{
			{State: rows.QuotaStateRunsOut, Windows: []rows.QuotaWindowDisplay{{ID: "weekly", State: rows.QuotaStateRunsOut, RunsOutAt: &runOut}}},
			{From: &staleAt, State: rows.QuotaStateStale, Windows: []rows.QuotaWindowDisplay{{ID: "weekly", State: rows.QuotaStateStale}}},
		},
	}
	projection := rows.Projection{Rows: []rows.Row{{
		ID: "codex", Kind: rows.KindTool, State: rows.StateFresh, Consent: rows.ConsentAllowed,
		Surfaces: []rows.Surface{rows.SurfaceDock}, Accounts: []rows.Account{account},
	}}}
	records := projectUnread(projection, now)
	if len(records) != 1 || records[0].record.Severity != wire.UnreadWarning || !records[0].record.ExpiresAt.Equal(staleAt) {
		t.Fatalf("forecast reminder must expire with its verdict: %+v", records)
	}
	var ledger unreadLedger
	ledger.update(now, records)
	kept := &projection.Rows[0].Accounts[0]
	kept.ValueState = rows.ValueStateRetained
	kept.LastFailure = &rows.Failure{Code: rows.CodeTimeout, At: now.Add(time.Minute)}
	kept.Windows[0].Current = false
	kept.QuotaDisplay = nil
	ledger.update(kept.LastFailure.At, projectUnread(projection, kept.LastFailure.At))
	requireD667Windows(t, ledger.snapshot(kept.LastFailure.At), "weekly")
	if got := ledger.snapshot(staleAt); len(got.Records) != 0 {
		t.Fatalf("expired verdict still has an unread reminder: %+v", got)
	}
	*kept = account
	ledger.update(staleAt, projectUnread(projection, staleAt))
	if got := ledger.snapshot(staleAt); len(got.Records) != 0 {
		t.Fatalf("stale verdict re-created an unread reminder: %+v", got)
	}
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
			view, err := BoundView(ctx, backend)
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

	// A lost receipt can leave the client unsure whether the operation completed.
	// Retrying the same ID must leave the later record unread.
	client.send(t, 6, "unread/acknowledge", wire.UnreadAcknowledgeParams{IDs: []string{opened.Records[0].ID}})
	if reply := client.response(t, 6); reply["error"] != nil {
		t.Fatal(string(reply["error"]))
	}
	if got := cockpitFrom(7); !reflect.DeepEqual(got, current) {
		t.Fatalf("retry changed the remaining unread set: got %+v, want %+v", got, current)
	}

	client.send(t, 8, "consent/grant", deny("d667-revoke", 1))
	client.response(t, 8)
	requireD667Windows(t, *rowsChanged().Projection.Unread)
	requireD667Windows(t, cockpitFrom(9))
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

// AUD-09: a frame can wait behind an earlier one. A reminder that expires meanwhile is not shown, in
// each of the three frames that carry reminders; one that is still due stays.
func TestUnreadExpiresWhileAFrameWaitsForOutput(t *testing.T) {
	for name, method := range map[string]string{"subscribe reply": "rows/subscribe", "cockpit reply": "cockpit/query", "rows update": ""} {
		t.Run(name, func(t *testing.T) {
			backend := newMemoryBackend()
			expires := time.Now().Add(1500 * time.Millisecond)
			later := expires.Add(time.Hour)
			ref, remaining := "0123456789abcdef", 10.0
			soon := []rows.Row{{ID: "claude", Kind: rows.KindTool, Surfaces: []rows.Surface{rows.SurfaceDock},
				Accounts: []rows.Account{{SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent, Windows: []rows.Window{
					{ID: "weekly", Current: true, ValidUntil: &expires, RemainingPercent: &remaining},
					{ID: "daily", Current: true, ValidUntil: &later, RemainingPercent: &remaining},
				}}}}}
			if method != "" {
				backend.view.Projection.Rows = soon
			}
			inR, inW := io.Pipe()
			outR, outW := io.Pipe()
			server := New(Config{Backend: backend, WriteTimeout: 10 * time.Second, Handlers: map[string]Handler{
				"cockpit/query": {Query: true, Private: true, Handle: func(ctx context.Context, _ json.RawMessage, stamp Stamp) (Reply, error) {
					view, err := BoundView(ctx, backend)
					return Reply{Stamp: stamp, Scopes: view.Scopes, Data: wire.CockpitData{Projection: wire.Project(view.Projection)}}, err
				}},
			}})
			served := make(chan struct{})
			go func() { defer close(served); _ = server.Serve(context.Background(), inR, outW) }()
			defer func() { _ = inW.Close(); _ = outR.Close(); <-served }()
			// Whole lines: a frame whose newline is not taken ends the session.
			in, out := json.NewEncoder(inW), bufio.NewReader(outR)
			send := func(id int, method string, p any) {
				t.Helper()
				raw, _ := json.Marshal(p)
				if err := in.Encode(wire.Request{JSONRPC: wire.JSONRPC, ID: json.RawMessage(strconv.Itoa(id)), Method: method, Params: raw}); err != nil {
					t.Fatal(err)
				}
			}
			read := func(want func(map[string]json.RawMessage) bool) map[string]json.RawMessage {
				t.Helper()
				for {
					raw, err := out.ReadBytes('\n')
					if err != nil {
						t.Fatal(err)
					}
					var m map[string]json.RawMessage
					if json.Unmarshal(raw, &m) == nil && want(m) {
						return m
					}
				}
			}
			answer := func(id string) func(map[string]json.RawMessage) bool {
				return func(m map[string]json.RawMessage) bool { return string(m["id"]) == id }
			}
			send(1, "initialize", wire.InitializeParams{SessionID: "aud09", ProtocolVersion: wire.ProtocolVersion, AppVersion: "test", Capabilities: []string{CapabilityUnreadRecordsV1}})
			read(answer("1"))
			want := answer("2")
			if method != "" {
				// The health notification that follows is not read yet, so the writer waits on it.
				send(2, method, wire.Empty{})
			} else {
				send(2, "rows/subscribe", wire.Empty{})
				read(answer("2"))
				server.out.controlMessage("hold") // the writer waits on this frame until it is read
				for held := false; !held; time.Sleep(time.Millisecond) {
					if !time.Now().Before(expires) {
						t.Fatal("the writer did not take the holding frame before the reminder expired")
					}
					server.out.mu.Lock()
					held = len(server.out.control) == 0
					server.out.mu.Unlock()
				}
				backend.mu.Lock()
				backend.view.Projection.Rows = soon
				backend.mu.Unlock()
				backend.changed <- struct{}{}
				want = func(m map[string]json.RawMessage) bool { return string(m["method"]) == "\"rows/changed\"" }
			}
			for queued := false; !queued; time.Sleep(time.Millisecond) {
				if !time.Now().Before(expires) {
					t.Fatal("the frame was not queued before the reminder expired")
				}
				server.mu.Lock()
				sent := server.out
				server.mu.Unlock()
				sent.mu.Lock()
				queued = len(sent.data) == 1 && method != "" || sent.latest != nil
				sent.mu.Unlock()
			}
			time.Sleep(time.Until(expires) + 10*time.Millisecond)
			m := read(want)
			raw := m["result"]
			if method == "" {
				raw = m["params"]
			}
			var reply wire.Envelope[struct {
				Projection struct {
					Unread wire.UnreadState `json:"unread"`
				} `json:"projection"`
			}]
			if err := json.Unmarshal(raw, &reply); err != nil {
				t.Fatal(err)
			}
			requireD667Windows(t, reply.Data.Projection.Unread, "daily")
		})
	}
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

type subscribePublishGate struct {
	*memoryBackend
	armed   atomic.Bool
	waiting chan struct{}
	resume  chan struct{}
}

func (b *subscribePublishGate) Publish(ctx context.Context, stamp Stamp, write func() error) error {
	if b.armed.Swap(false) {
		close(b.waiting)
		select {
		case <-b.resume:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	return b.memoryBackend.Publish(ctx, stamp, write)
}

func TestRowsSubscribeKeepsQuotaUnreadAndResetEventsInOneView(t *testing.T) {
	backend := &subscribePublishGate{memoryBackend: newMemoryBackend(), waiting: make(chan struct{}), resume: make(chan struct{})}
	event := func(id string) *[]rows.ResetEvent { return &[]rows.ResetEvent{{ID: id, RowID: "claude"}} }
	backend.view.ResetEvents = event("before")
	var holdRefresh atomic.Bool
	refreshResume := make(chan struct{})
	client := startClient(t, Config{
		Backend: backend,
		HoldUpdates: func() bool {
			if holdRefresh.Load() {
				<-refreshResume
			}
			return false
		},
		Handlers: map[string]Handler{
			"cockpit/query": {Query: true, Private: true, Handle: func(ctx context.Context, _ json.RawMessage, stamp Stamp) (Reply, error) {
				view, err := BoundView(ctx, backend)
				projection := wire.ProjectWithEvents(view.Projection, view.ResetEvents, true)
				return Reply{Stamp: stamp, Scopes: view.Scopes, Data: wire.CockpitData{Projection: projection}}, err
			}},
		},
	})
	defer close(refreshResume)
	client.readMessages()
	client.send(t, 1, "initialize", wire.InitializeParams{SessionID: "reset-feed-test", ProtocolVersion: wire.ProtocolVersion, AppVersion: "test", Capabilities: []string{CapabilityUnreadRecordsV1, CapabilityResetEvents}})
	if reply := client.response(t, 1); reply["error"] != nil {
		t.Fatal(string(reply["error"]))
	}

	backend.armed.Store(true)
	client.send(t, 2, "rows/subscribe", wire.Empty{})
	select {
	case <-backend.waiting:
	case <-time.After(10 * time.Second):
		t.Fatal("subscription did not reach publication")
	}
	ref, remaining, expires := "0123456789abcdef", 10.0, time.Now().Add(time.Hour)
	backend.mu.Lock()
	projection := backend.view.Projection
	projection.Rows = []rows.Row{{ID: "claude", Kind: rows.KindTool, Surfaces: []rows.Surface{rows.SurfaceDock},
		Accounts: []rows.Account{{SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent, Windows: []rows.Window{
			{ID: "weekly", Current: true, ValidUntil: &expires, RemainingPercent: &remaining},
		}}}}}
	backend.view.Projection, backend.view.ResetEvents = projection, event("after")
	backend.mu.Unlock()
	holdRefresh.Store(true)

	client.send(t, 3, "cockpit/query", wire.Empty{})
	var query wire.Envelope[wire.CockpitData]
	if reply := client.response(t, 3); json.Unmarshal(reply["result"], &query) != nil || query.Data.Projection.Unread == nil {
		t.Fatalf("cockpit query missed the new view: %s", reply)
	}
	requireD667Windows(t, *query.Data.Projection.Unread, "weekly")

	close(backend.resume)
	var subscription wire.Envelope[wire.RowsSnapshot]
	if reply := client.response(t, 2); json.Unmarshal(reply["result"], &subscription) != nil {
		t.Fatalf("subscription did not return a snapshot: %s", reply)
	}
	got, want := subscription.Data.Projection, query.Data.Projection
	if !reflect.DeepEqual(got.Rows, want.Rows) || !reflect.DeepEqual(got.Unread, want.Unread) {
		t.Fatalf("subscription quota rows and reminders did not match the newer captured view: %+v", got)
	}
	if got.ResetEvents == nil || len(*got.ResetEvents) != 1 || (*got.ResetEvents)[0].ID != "after" {
		t.Fatalf("subscription paired the newer quota rows and reminders with stale reset events: %v", got.ResetEvents)
	}
}

type reminderBackend struct {
	*SharedBackend
	view View
}

func (b reminderBackend) Get(context.Context) (View, error) { return b.view, nil }

func TestUnreadRestart(t *testing.T) {
	f := newUpgradeFixture(t)
	grant := func(allow bool) {
		t.Helper()
		fence := consent.Capture().Fence()
		change := consent.Grant{RequestID: "withdraw", ExpectStoreEpoch: fence.StoreEpoch, ExpectGeneration: fence.Generation, ConsentTextVersion: consent.TextVersion, Deny: []string{testScope}}
		if allow {
			change.RequestID = "allow-" + strconv.FormatUint(fence.Generation, 10)
			change.Allow, change.Deny = change.Deny, nil
			change.Keychain = map[string]string{testScope: "allow"}
		}
		receipt, err := consent.ApplyGrant(consent.Path(), change, consent.GrantHooks{
			Admit: func(consent.ScopeDefinition) (consent.Record, error) {
				return consent.Record{ReaderID: "native:claude", Backend: "native"}, nil
			},
			Cleanup: func(scope string, forget bool) error {
				return quota.EraseScope(f.paths(consent.Capture()), scope, forget)
			},
		})
		if err != nil || !receipt.Committed || len(receipt.CleanupPending) > 0 {
			t.Fatalf("grant: %+v %v", receipt, err)
		}
	}
	grant(true)
	now := time.Now()
	reset := now.Add(time.Hour)
	ref, remaining := "0123456789abcdef", 20.0
	open := func() (*pipeClient, wire.UnreadState) {
		engine := f.engine()
		view, err := engine.Get(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		view.Projection.Rows = []rows.Row{{ID: "claude", Kind: rows.KindTool, Consent: rows.ConsentAllowed, Surfaces: []rows.Surface{rows.SurfaceDock},
			Accounts: []rows.Account{{SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent, Windows: []rows.Window{{ID: "weekly", Current: true, ValidUntil: &reset, ResetsAt: &reset, RemainingPercent: &remaining}}}}}}
		client := startClient(t, Config{Backend: reminderBackend{engine, view}})
		client.initializeWith(t, []string{CapabilityUnreadRecordsV1})
		client.send(t, 2, "rows/subscribe", wire.Empty{})
		var reply struct {
			Data wire.RowsSnapshot `json:"data"`
		}
		if err := json.Unmarshal(client.response(t, 2)["result"], &reply); err != nil || reply.Data.Projection.Unread == nil {
			t.Fatalf("unread missing: %v", err)
		}
		return client, *reply.Data.Projection.Unread
	}
	client, state := open()
	requireD667Windows(t, state, "weekly")
	client.send(t, 3, "unread/acknowledge", wire.UnreadAcknowledgeParams{IDs: []string{state.Records[0].ID}})
	if reply := client.response(t, 3); reply["error"] != nil {
		t.Fatal(string(reply["error"]))
	}
	client.in.Close()
	<-client.done
	path := filepath.Join(f.cache, "observed", "reminder-reads.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var reads []quota.ReminderRead
	if err := json.Unmarshal(raw, &reads); err != nil || len(reads) != 1 || reads[0].Ref != ref {
		t.Fatalf("saved reads: %s (%v)", raw, err)
	}
	reset = reset.Add(time.Second)
	client, state = open()
	requireD667Windows(t, state)
	client.in.Close()
	<-client.done
	grant(false)
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("withdrawal kept reminder reads", err)
	}
	grant(true)
	_, state = open()
	requireD667Windows(t, state, "weekly")
}

func TestUnreadFailedRefresh(t *testing.T) {
	now := time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC)
	fresh, reset := now.Add(10*time.Minute), now.Add(time.Hour)
	ref, remaining := "0123456789abcdef", 15.0
	account := rows.Account{SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent, ObservedAt: &now,
		Windows: []rows.Window{{ID: "weekly", Current: true, RemainingPercent: &remaining, ObservedAt: &now,
			ValidUntil: &fresh, ResetsAt: &reset, DisplayUntil: &reset}}}
	view := View{Projection: rows.Projection{Rows: []rows.Row{{
		ID: "codex", Kind: rows.KindTool, State: rows.StateFresh, Consent: rows.ConsentAllowed,
		Surfaces: []rows.Surface{rows.SurfaceDock}, Accounts: []rows.Account{account},
	}}}}
	s := Server{clientCapabilities: map[string]bool{CapabilityUnreadRecordsV1: true}}
	s.updateUnreadLocked(view, now)
	first := s.unread.snapshot(now)
	requireD667Windows(t, first, "weekly")
	if !first.Records[0].ExpiresAt.Equal(reset) {
		t.Fatal("critical reminder must follow the display deadline")
	}
	row := &view.Projection.Rows[0]
	kept := &row.Accounts[0]
	row.State = rows.StateStale
	kept.ValueState = rows.ValueStateRetained
	kept.Windows[0].Current = false
	kept.LastFailure = &rows.Failure{Code: rows.CodeTimeout}
	for _, delay := range []time.Duration{5 * time.Minute, 15 * time.Minute} {
		at := now.Add(delay)
		kept.LastFailure.At = at
		if s.updateUnreadLocked(view, at) || !reflect.DeepEqual(s.unread.snapshot(at), first) {
			t.Fatalf("failure after %v changed the reminder", delay)
		}
		failure := kept.LastFailure
		kept.LastFailure = nil
		retry := at.Add(time.Minute)
		if s.updateUnreadLocked(view, retry) || !reflect.DeepEqual(s.unread.snapshot(retry), first) {
			t.Fatalf("pending retry after %v changed the reminder", delay)
		}
		kept.LastFailure = failure
	}
	afterFailure := s.unread
	at := now.Add(20 * time.Minute)
	kept.LastFailure = nil
	kept.Windows[0].ObservedAt = &fresh
	s.updateUnreadLocked(view, at)
	requireD667Windows(t, s.unread.snapshot(at))
	kept.Windows[0].ObservedAt = &now
	s.unread = unreadLedger{entries: maps.Clone(afterFailure.entries)}
	if !s.unread.acknowledge(at, []string{first.Records[0].ID}) {
		t.Fatal("could not acknowledge the reminder during retry")
	}
	s.updateUnreadLocked(view, at)
	requireD667Windows(t, s.unread.snapshot(at))
	s.unread = unreadLedger{}
	s.updateUnreadLocked(view, at)
	requireD667Windows(t, s.unread.snapshot(at))

	s.unread = afterFailure
	s.updateUnreadLocked(view, reset)
	requireD667Windows(t, s.unread.snapshot(reset))
	kept.LastFailure = &rows.Failure{Code: rows.CodeTimeout, At: at}
	s.unread = afterFailure
	kept.Windows[0].DisplayUntil = &at
	s.updateUnreadLocked(view, at)
	requireD667Windows(t, s.unread.snapshot(at))
	kept.Windows[0].DisplayUntil = &reset
	s.unread = afterFailure
	view.ResetEvents = &[]rows.ResetEvent{{RowID: row.ID, Arrivals: []rows.ResetArrival{
		{SubscriptionRef: ref, State: "arrived", ArrivedAt: &fresh},
	}}}
	s.updateUnreadLocked(view, at)
	requireD667Windows(t, s.unread.snapshot(at))
	view.ResetEvents = nil
	s.unread = afterFailure
	kept.LastFailure.Code = rows.CodeNotSignedIn
	s.updateUnreadLocked(view, at)
	requireD667Windows(t, s.unread.snapshot(at))
	kept.LastFailure.Code = rows.CodeNetwork
	s.updateUnreadLocked(view, at)
	requireD667Windows(t, s.unread.snapshot(at))

	s.unread = afterFailure
	kept.LastFailure = nil
	s.updateUnreadLocked(view, at)
	requireD667Windows(t, s.unread.snapshot(at), "weekly")
	kept.ValueState = rows.ValueStateCurrent
	kept.Windows[0].Current = true
	kept.Windows[0].ObservedAt, kept.Windows[0].ValidUntil = &at, &reset
	remaining = 50
	s.updateUnreadLocked(view, at)
	requireD667Windows(t, s.unread.snapshot(at))
}

func TestUnreadSkippedSnapshots(t *testing.T) {
	now := time.Now()
	expired, future := now.Add(-time.Minute), now.Add(time.Hour)
	ref, unverified := "0123456789abcdef", "unknown"
	low, negative, high, zero := 15.0, -1.0, 101.0, 0.0
	tests := []struct {
		name   string
		change func(*rows.Row, *rows.Account, *rows.Window)
	}{
		{"denied", func(r *rows.Row, _ *rows.Account, _ *rows.Window) { r.Consent = rows.ConsentDenied }},
		{"declared", func(r *rows.Row, _ *rows.Account, _ *rows.Window) { r.Kind = rows.KindDeclared }},
		{"missing source", func(r *rows.Row, _ *rows.Account, _ *rows.Window) { r.ID = "" }},
		{"long source", func(r *rows.Row, _ *rows.Account, _ *rows.Window) { r.ID = strings.Repeat("a", 33) }},
		{"outside Dock", func(r *rows.Row, _ *rows.Account, _ *rows.Window) { r.Surfaces = nil }},
		{"never read", func(r *rows.Row, a *rows.Account, _ *rows.Window) {
			r.State, r.Reason.Code = rows.StatePending, rows.CodeNotReadYet
			a.ValueState, a.Windows = rows.ValueStateNone, nil
		}},
		{"no value", func(_ *rows.Row, a *rows.Account, _ *rows.Window) { a.ValueState = rows.ValueStateNone }},
		{"missing subscription", func(_ *rows.Row, a *rows.Account, _ *rows.Window) { a.SubscriptionRef = nil }},
		{"unverified", func(_ *rows.Row, a *rows.Account, _ *rows.Window) { a.SubscriptionRef = &unverified }},
		{"signed out", func(r *rows.Row, a *rows.Account, _ *rows.Window) {
			r.Reason.Code, a.ValueState = rows.CodeNotSignedIn, rows.ValueStateRetained
		}},
		{"non-failure outcome", func(_ *rows.Row, a *rows.Account, _ *rows.Window) {
			a.ValueState, a.LastFailure = rows.ValueStateRetained, &rows.Failure{Code: rows.CodeNotSignedIn}
		}},
		{"missing window", func(_ *rows.Row, a *rows.Account, _ *rows.Window) { a.Windows = nil }},
		{"missing remaining", func(_ *rows.Row, _ *rows.Account, w *rows.Window) { w.RemainingPercent = nil }},
		{"noncurrent window", func(_ *rows.Row, _ *rows.Account, w *rows.Window) { w.Current = false }},
		{"missing validity", func(_ *rows.Row, _ *rows.Account, w *rows.Window) { w.ValidUntil = nil }},
		{"expired validity", func(_ *rows.Row, _ *rows.Account, w *rows.Window) { w.ValidUntil = &expired }},
		{"missing window ID", func(_ *rows.Row, _ *rows.Account, w *rows.Window) { w.ID = "" }},
		{"long window ID", func(_ *rows.Row, _ *rows.Account, w *rows.Window) { w.ID = strings.Repeat("a", 129) }},
		{"expired display", func(_ *rows.Row, _ *rows.Account, w *rows.Window) { w.DisplayUntil = &now }},
		{"expired reset", func(_ *rows.Row, _ *rows.Account, w *rows.Window) { w.ResetsAt = &now }},
		{"retained without deadline", func(_ *rows.Row, a *rows.Account, w *rows.Window) {
			a.ValueState = rows.ValueStateRetained
			w.DisplayUntil, w.ValidUntil = nil, nil
		}},
		{"retained without observation", func(_ *rows.Row, a *rows.Account, w *rows.Window) {
			a.ValueState, w.ObservedAt = rows.ValueStateRetained, nil
		}},
		{"retained future observation", func(_ *rows.Row, a *rows.Account, w *rows.Window) {
			a.ValueState, w.ObservedAt = rows.ValueStateRetained, &future
		}},
		{"negative", func(_ *rows.Row, _ *rows.Account, w *rows.Window) { w.RemainingPercent = &negative }},
		{"over 100", func(_ *rows.Row, _ *rows.Account, w *rows.Window) { w.RemainingPercent = &high }},
		{"NaN", func(_ *rows.Row, _ *rows.Account, w *rows.Window) {
			nan := math.NaN()
			w.RemainingPercent = &nan
		}},
		{"full with zero remaining", func(_ *rows.Row, _ *rows.Account, w *rows.Window) {
			w.Full, w.RemainingPercent = true, &zero
		}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			window := rows.Window{ID: "weekly", Current: true, RemainingPercent: &low, ObservedAt: &now,
				ValidUntil: &future, DisplayUntil: &future}
			account := rows.Account{SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent, Windows: []rows.Window{window}}
			row := rows.Row{ID: "codex", Kind: rows.KindTool, Consent: rows.ConsentAllowed, State: rows.StateFresh,
				Surfaces: []rows.Surface{rows.SurfaceDock}, Accounts: []rows.Account{account}}
			test.change(&row, &row.Accounts[0], &row.Accounts[0].Windows[0])
			if got := projectUnread(rows.Projection{Rows: []rows.Row{row}}, now); len(got) != 0 {
				t.Fatalf("unexpected observations: %+v", got)
			}
		})
	}
}

func TestUnreadPause(t *testing.T) {
	now := time.Now()
	reset, runOut := now.Add(time.Hour), now.Add(30*time.Minute)
	ref := "0123456789abcdef"
	for _, tc := range []struct {
		name                string
		first, middle, last float64
		forecast            bool
		pause               string
		want                wire.UnreadSeverity
	}{
		{"stale and back", 20, 20, 20, false, "retained", ""},
		{"expired and back", 20, 20, 20, false, "expired", ""},
		{"missing and back", 20, 20, 20, false, "missing", ""},
		{"forecast pause and back", 40, 40, 40, true, "forecast", ""},
		{"forecast pause above 50 and back", 60, 60, 60, true, "forecast", ""},
		{"forecast recovery and back", 40, 60, 40, true, "recovered", wire.UnreadWarning},
		{"recovery and down", 20, 26, 25, false, "", wire.UnreadCritical},
		{"50 alone", 50, 50, 50, false, "", ""},
		{"forecast at 40", 50, 50, 40, true, "", wire.UnreadWarning},
		{"falling to 25", 40, 40, 25, true, "", wire.UnreadCritical},
		{"new cycle", 20, 20, 20, false, "reset", wire.UnreadCritical},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := Server{clientCapabilities: map[string]bool{CapabilityUnreadRecordsV1: true}}
			read := func(remaining float64, pause string, forecast bool) wire.UnreadState {
				cycle := reset
				window := rows.Window{ID: "weekly", Current: true, ValidUntil: &cycle, ResetsAt: &cycle, RemainingPercent: &remaining}
				account := rows.Account{SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent, Windows: []rows.Window{window}}
				switch pause {
				case "retained":
					account.ValueState = rows.ValueStateRetained
				case "expired":
					account.Windows[0].ValidUntil = &now
				case "missing":
					account.Windows = nil
				case "recovered":
					account.Windows[0].Forecast = &rows.WindowForecast{Pace: string(wire.ForecastOnTrack)}
				}
				if forecast && pause != "forecast" {
					account.QuotaDisplay = []rows.QuotaDisplay{{Windows: []rows.QuotaWindowDisplay{{ID: "weekly", State: rows.QuotaStateRunsOut, RunsOutAt: &runOut}}}}
				}
				view := View{Projection: rows.Projection{Rows: []rows.Row{{ID: "claude", Kind: rows.KindTool, Consent: rows.ConsentAllowed, Surfaces: []rows.Surface{rows.SurfaceDock}, Accounts: []rows.Account{account}}}}}
				s.updateUnreadLocked(view, now)
				return s.unread.snapshot(now)
			}
			first := read(tc.first, "", tc.forecast && tc.first != 50)
			if tc.first == 50 {
				requireD667Windows(t, first)
				if len(s.unread.entries) != 0 {
					t.Fatal("50 alone created an entry")
				}
			} else {
				requireD667Windows(t, first, "weekly")
				s.unread.acknowledge(now, []string{first.Records[0].ID})
			}
			if tc.pause == "reset" {
				reset = reset.Add(time.Hour)
			} else {
				requireD667Windows(t, read(tc.middle, tc.pause, false))
			}
			last := read(tc.last, "", tc.forecast)
			if tc.want == "" {
				requireD667Windows(t, last)
				return
			}
			requireD667Windows(t, last, "weekly")
			if last.Records[0].Severity != tc.want {
				t.Fatalf("got %+v, want %s", last, tc.want)
			}
		})
	}
}

func TestUnreadCycleAnchor(t *testing.T) {
	now := time.Now()
	reset := now.Add(7 * 24 * time.Hour)
	ref, remaining := "0123456789abcdef", 20.0
	for _, tc := range []struct {
		name     string
		mode     rows.ResetMode
		offsets  []time.Duration
		newCycle bool
	}{
		{"plus one second", rows.ResetModeFixed, []time.Duration{time.Second}, false},
		{"minus one second", rows.ResetModeFixed, []time.Duration{-time.Second}, false},
		{"small steps", rows.ResetModeFixed, []time.Duration{30 * time.Second, 60 * time.Second, 90 * time.Second, 120 * time.Second}, true},
		{"extra reset midweek", rows.ResetModeFixed, []time.Duration{-3 * 24 * time.Hour}, true},
		{"rolling", rows.ResetModeRolling, []time.Duration{time.Second, 3 * time.Minute, 6 * time.Hour}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var open, read unreadLedger
			project := func(offset time.Duration) []unreadObservation {
				end := reset.Add(offset)
				window := rows.Window{ID: "weekly", Current: true, ValidUntil: &end, ResetsAt: &end, ResetMode: tc.mode, RemainingPercent: &remaining}
				account := rows.Account{SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent, Windows: []rows.Window{window}}
				row := rows.Row{ID: "codex", Kind: rows.KindTool, Consent: rows.ConsentAllowed, Surfaces: []rows.Surface{rows.SurfaceDock}, Accounts: []rows.Account{account}}
				return projectUnread(rows.Projection{Rows: []rows.Row{row}}, now)
			}
			open.update(now, project(0))
			read.update(now, project(0))
			id := open.snapshot(now).Records[0].ID
			read.acknowledge(now, []string{read.snapshot(now).Records[0].ID})
			for i, offset := range tc.offsets {
				open.update(now, project(offset))
				read.update(now, project(offset))
				changed := tc.newCycle && i == len(tc.offsets)-1
				if (open.snapshot(now).Records[0].ID != id) != changed || (len(read.snapshot(now).Records) > 0) != changed {
					t.Errorf("offset %s: ID changed=%v, read relit=%v, expected new cycle=%v", offset, open.snapshot(now).Records[0].ID != id, len(read.snapshot(now).Records) > 0, changed)
				}
			}
			open.acknowledge(now, []string{id})
			if (len(open.snapshot(now).Records) > 0) != tc.newCycle {
				t.Error("opening ID acknowledged the wrong cycle")
			}
		})
	}
}

func TestUnreadCacheFailure(t *testing.T) {
	for _, name := range []string{"damaged", "locked", "unwritable", "changed fence"} {
		t.Run(name, func(t *testing.T) {
			f := newUpgradeFixture(t)
			cache := f.cache
			path := filepath.Join(cache, "observed", "reminder-reads.json")
			if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
				t.Fatal(err)
			}
			backend := newMemoryBackend()
			view := backend.view
			view.unreadCache = cache
			view.Stamp = stampOf(consent.Capture().Fence())
			view.Projection.ConsentGeneration = view.Stamp.Generation
			ref, remaining, reset := "0123456789abcdef", 20.0, time.Now().Add(time.Hour)
			window := rows.Window{ID: "weekly", Current: true, ValidUntil: &reset, ResetsAt: &reset, RemainingPercent: &remaining}
			account := rows.Account{SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent, Windows: []rows.Window{window}}
			view.Projection.Rows = []rows.Row{{ID: "claude", Kind: rows.KindTool, Consent: rows.ConsentAllowed, Surfaces: []rows.Surface{rows.SurfaceDock}, Accounts: []rows.Account{account}}}
			source := reminderBackend{f.engine(), view}
			if name == "damaged" {
				if err := os.WriteFile(path, []byte("{"), 0600); err != nil {
					t.Fatal(err)
				}
			}
			client := startClient(t, Config{Backend: source})
			client.initializeWith(t, []string{CapabilityUnreadRecordsV1})
			client.send(t, 2, "rows/subscribe", wire.Empty{})
			var reply struct {
				Data wire.RowsSnapshot `json:"data"`
			}
			if err := json.Unmarshal(client.response(t, 2)["result"], &reply); err != nil || reply.Data.Projection.Unread == nil {
				t.Fatalf("missing projection: %v", err)
			}
			state := *reply.Data.Projection.Unread
			requireD667Windows(t, state, "weekly")
			var unlock func()
			if name == "locked" {
				// The backend's first change scan can still be refreshing, and that refresh holds the lock for its own update.
				var ok bool
				for deadline := time.Now().Add(2 * time.Second); ; time.Sleep(time.Millisecond) {
					if unlock, ok = consent.TryCacheLock(path); ok {
						break
					}
					if !time.Now().Before(deadline) {
						t.Fatal("lock")
					}
				}
				defer func() {
					if unlock != nil {
						unlock()
					}
				}()
			}
			if name == "unwritable" {
				if err := os.Mkdir(path, 0700); err != nil {
					t.Fatal(err)
				}
			}
			if name == "changed fence" {
				_, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "withdraw", ExpectStoreEpoch: view.Stamp.Epoch, ExpectGeneration: view.Stamp.Generation, ConsentTextVersion: consent.TextVersion, Deny: []string{testScope}}, consent.GrantHooks{})
				if err != nil {
					t.Fatal(err)
				}
			}
			client.send(t, 3, "unread/acknowledge", wire.UnreadAcknowledgeParams{IDs: []string{state.Records[0].ID}})
			result := client.response(t, 3)
			if name == "changed fence" {
				if got := errorOf(t, result); got.Code != wire.CodeConsentChanged {
					t.Fatalf("wrong error: %+v", got)
				}
				return
			}
			if result["error"] != nil {
				t.Fatalf("acknowledgement refused: %s", result["error"])
			}
			if unlock != nil {
				unlock()
				unlock = nil
			}
			client.server.mu.Lock()
			client.server.updateUnreadLocked(view, time.Now())
			state = client.server.unread.snapshot(time.Now())
			client.server.mu.Unlock()
			requireD667Windows(t, state)
			if name == "damaged" || name == "locked" {
				raw, err := os.ReadFile(path)
				var reads []quota.ReminderRead
				if err != nil || json.Unmarshal(raw, &reads) != nil || len(reads) != 1 {
					t.Fatalf("file not repaired: %s %v", raw, err)
				}
			}
		})
	}
}

func TestUnreadMissingFileZeroFence(t *testing.T) {
	called := false
	err := quota.UpdateReminderReads(t.TempDir(), consent.Fence{}, func(reads []quota.ReminderRead) []quota.ReminderRead {
		called = true
		return reads
	})
	if err == nil && !called {
		t.Fatal("successful update skipped its callback")
	}
}

// Forget of a scope takes the acknowledgements of its readings with it, and neither a restart nor a new
// grant brings one back. An acknowledged reading of the tool's other scope stays read.
func TestUnreadForgetLocalHistory(t *testing.T) {
	const local, login = consent.ScopeClaudeLocalHistory, consent.ScopeClaudeAccountUsageSavedLogin
	f := newUpgradeFixture(t)
	grant := func(change consent.Grant) {
		t.Helper()
		fence := consent.Capture().Fence()
		change.RequestID = "change-" + strconv.FormatUint(fence.Generation, 10)
		change.ExpectStoreEpoch, change.ExpectGeneration, change.ConsentTextVersion = fence.StoreEpoch, fence.Generation, consent.TextVersion
		receipt, err := consent.ApplyGrant(consent.Path(), change, consent.GrantHooks{
			Admit: func(consent.ScopeDefinition) (consent.Record, error) {
				return consent.Record{ReaderID: "native:claude", Backend: "native"}, nil
			},
			Cleanup: func(scope string, forget bool) error {
				return quota.EraseScope(f.paths(consent.Capture()), scope, forget)
			},
		})
		if err != nil || !receipt.Committed || len(receipt.CleanupPending) > 0 {
			t.Fatalf("grant: %+v %v", receipt, err)
		}
	}
	now := time.Now()
	reset := now.Add(time.Hour)
	ref, remaining := "0123456789abcdef", 20.0
	windows := []rows.Window{
		{ID: "from-login", ReadScope: login, Current: true, ValidUntil: &reset, ResetsAt: &reset, RemainingPercent: &remaining},
		{ID: "from-status-line", ReadScope: local, Current: true, ValidUntil: &reset, ResetsAt: &reset, RemainingPercent: &remaining},
	}
	// start is an engine that begins with an empty memory; its first view shows both readings.
	start := func() (*Server, View) {
		view := View{Stamp: stampOf(consent.Capture().Fence()), unreadCache: f.cache}
		view.Projection.Rows = []rows.Row{{ID: "claude", Kind: rows.KindTool, Consent: rows.ConsentAllowed, Surfaces: []rows.Surface{rows.SurfaceDock},
			Accounts: []rows.Account{{SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent, Windows: windows}}}}
		s := &Server{clientCapabilities: map[string]bool{CapabilityUnreadRecordsV1: true}}
		s.updateUnreadLocked(view, now)
		return s, view
	}
	allow := consent.Grant{Allow: []string{local, login}, Keychain: map[string]string{login: "allow"}}
	grant(allow)
	s, view := start()
	opened := s.unread.snapshot(now)
	requireD667Windows(t, opened, "from-login", "from-status-line")
	if err := s.unread.change(view, func(l *unreadLedger) {
		l.acknowledge(now, []string{opened.Records[0].ID, opened.Records[1].ID})
	}); err != nil {
		t.Fatal(err)
	}
	s, _ = start()
	requireD667Windows(t, s.unread.snapshot(now))

	grant(consent.Grant{Forget: []string{local}})
	grant(allow)
	for _, name := range []string{"new grant", "restart"} {
		s, _ = start()
		if state := s.unread.snapshot(now); len(state.Records) != 1 || state.Records[0].WindowID != "from-status-line" {
			t.Fatalf("%s: unread %+v, want only the forgotten status-line reading", name, state.Records)
		}
	}
}

// A reset time learned from another scope's reading is that reading's data too.
func TestUnreadScopeOfABorrowedReset(t *testing.T) {
	now := time.Now()
	record := wire.UnreadRecord{Source: "claude", SubscriptionRef: "0123456789abcdef", WindowID: "weekly", Severity: wire.UnreadCritical, ExpiresAt: now.Add(time.Hour)}
	reset := now.Add(time.Hour).UnixMilli()
	for _, tc := range []struct{ second, want string }{{"claude.local_history", "claude.local_history"}, {"claude.account_usage.saved_login", ""}} {
		var ledger unreadLedger
		ledger.update(now, []unreadObservation{{record: record, scope: "claude.local_history"}})
		ledger.acknowledge(now, []string{ledger.snapshot(now).Records[0].ID})
		ledger.update(now, []unreadObservation{{record: record, scope: tc.second, reset: reset}})
		if reads := ledger.reads(); len(reads) != 1 || reads[0].Reset != reset || reads[0].Scope != tc.want {
			t.Errorf("reset from %s: %+v, want scope %q", tc.second, reads, tc.want)
		}
	}
}
