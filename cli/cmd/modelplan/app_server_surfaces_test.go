// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"encoding/json"
	"io"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/queries"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// P2-31: the first run has no admitted scope, and the Glance still has rows to draw.
func TestSurfacesQueryIsDeliveredWithoutAScope(t *testing.T) {
	projection := rows.Build(rows.Input{Now: time.Now(), Catalogue: []rows.CatalogueEntry{{ToolID: "codex", Detected: true, ReaderExists: true}},
		Consents: []rows.ConsentRecord{{ToolID: "codex", State: rows.ConsentUnset}}})
	backend := cockpitViewBackend{view: appserver.View{Stamp: appserver.Stamp{Epoch: "synthetic"}, Projection: projection,
		Consent: wire.ConsentFacts{Scopes: []wire.ConsentScope{}}, Diagnostics: []wire.ScopeDiag{}}}
	handler, err := queries.SurfacesHandler(queries.SurfacesConfig{State: backend, Peaks: surfacePeaks(nil)})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	in, send := io.Pipe()
	receive, out := io.Pipe()
	defer receive.Close()
	server := appserver.New(appserver.Config{Backend: backend, Handlers: map[string]appserver.Handler{"surfaces/query": handler}})
	done := make(chan error, 1)
	go func() { done <- server.Serve(ctx, in, out) }()
	defer func() {
		send.Close()
		if err := <-done; err != nil {
			t.Errorf("app-server exit: %v", err)
		}
	}()
	client := &queryBinary{t: t, in: send, frames: make(chan []byte, 8)}
	go client.readFrames(ctx, receive)
	client.call("initialize", wire.InitializeParams{SessionID: "p2-31", ProtocolVersion: wire.ProtocolVersion, AppVersion: "test", Capabilities: []string{queries.CapabilitySurfacesV1}})
	reply := client.call("surfaces/query", wire.SurfacesQueryParams{Order: []string{}, Hidden: []string{}, Aliases: []wire.SurfaceAlias{},
		Basis: wire.SurfaceBasisRemaining, TimeZone: "UTC", GlanceSlots: 4})
	var envelope wire.Envelope[wire.Surfaces]
	if err := json.Unmarshal(reply["result"], &envelope); err != nil {
		t.Fatalf("surfaces query: %s (%v)", reply["error"], err)
	}
	if got := envelope.Data.Glance; got.State != wire.SurfaceConsent || len(got.Rows) != 1 || got.Rows[0].MemberID != "consent:codex" {
		t.Fatalf("glance: %+v", got)
	}
}

func TestSurfacesQueryCountsUnreadRecords(t *testing.T) {
	backend := &changingQuotaBackend{remaining: 10, until: time.Now().Add(time.Hour), changed: make(chan struct{}, 1)}
	handler, err := queries.SurfacesHandler(queries.SurfacesConfig{State: backend})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	in, send := io.Pipe()
	receive, out := io.Pipe()
	defer receive.Close()
	server := appserver.New(appserver.Config{Backend: backend, Handlers: map[string]appserver.Handler{"surfaces/query": handler}})
	done := make(chan error, 1)
	go func() { done <- server.Serve(ctx, in, out) }()
	defer func() {
		send.Close()
		if err := <-done; err != nil {
			t.Errorf("app-server exit: %v", err)
		}
	}()
	client := &queryBinary{t: t, in: send, frames: make(chan []byte, 8)}
	go client.readFrames(ctx, receive)
	client.call("initialize", wire.InitializeParams{SessionID: "p2-34", ProtocolVersion: wire.ProtocolVersion, AppVersion: "test", Capabilities: []string{queries.CapabilitySurfacesV1, appserver.CapabilityUnreadRecordsV1}})
	var snapshot wire.Envelope[wire.RowsSnapshot]
	if reply := client.call("rows/subscribe", wire.Empty{}); json.Unmarshal(reply["result"], &snapshot) != nil || snapshot.Data.Projection.Unread == nil || len(snapshot.Data.Projection.Unread.Records) != 1 {
		t.Fatalf("expected one unread record: %s", reply["result"])
	}
	query := func() rows.Text {
		t.Helper()
		reply := client.call("surfaces/query", wire.SurfacesQueryParams{Order: []string{}, Hidden: []string{}, Aliases: []wire.SurfaceAlias{},
			Basis: wire.SurfaceBasisRemaining, TimeZone: "UTC", GlanceSlots: 4})
		var envelope wire.Envelope[wire.Surfaces]
		if err := json.Unmarshal(reply["result"], &envelope); err != nil {
			t.Fatalf("surfaces query: %s (%v)", reply["error"], err)
		}
		return envelope.Data.Widget.Sentence
	}
	if got := query(); !strings.Contains(got.EN, "1 unread reminder") || !strings.Contains(got.ZH, "有 1 条未读提醒") {
		t.Errorf("widget sentence missing unread count: %+v", got)
	}
	if reply := client.call("unread/acknowledge", wire.UnreadAcknowledgeParams{IDs: []string{snapshot.Data.Projection.Unread.Records[0].ID}}); reply["error"] != nil {
		t.Fatalf("unread acknowledgement: %s", reply["error"])
	}
	if got := query(); strings.Contains(got.EN, "unread reminder") || strings.Contains(got.ZH, "未读提醒") {
		t.Errorf("widget sentence still counts acknowledged record: %+v", got)
	}
}

// resetEventBackend advertises the reset event capability, as the shared backend does.
type resetEventBackend struct{ cockpitViewBackend }

func (resetEventBackend) Capabilities() []string {
	return []string{"rows", appserver.CapabilityResetEvents}
}

// #3140: an announced reset reaches the Glance's lane only for a client that opted into reset events, and a third-party
// fallback report never does.
func TestSurfacesQueryMarksAnAnnouncedResetForAClientThatAskedForEvents(t *testing.T) {
	now := time.Date(2026, 12, 15, 2, 30, 0, 0, time.UTC)
	observed, reset, at, ref, left := now.Add(-time.Minute), now.Add(96*time.Hour), now.Add(72*time.Hour), "00000000000000aa", 50.0
	seconds := int64(604800)
	projection := rows.Build(rows.Input{Now: now, Catalogue: []rows.CatalogueEntry{{ToolID: "codex", Detected: true, ReaderExists: true}},
		Consents: []rows.ConsentRecord{{ToolID: "codex", State: rows.ConsentAllowed}},
		Profiles: []rows.ProfileState{{ToolID: "codex", ProfileKey: ref, LatestAttempt: rows.AttemptResultSucceeded, AttemptedAt: &observed, ObservedAt: &observed, WithinFreshness: true}},
		Accounts: []rows.AccountInput{{ToolID: "codex", ProfileKey: ref, Route: rows.RouteSavedLoginAPI, SubscriptionRef: &ref, Windows: []rows.WindowInput{
			{Kind: "weekly", DurationSeconds: &seconds, Limit: "main", Pool: "main", ResetMode: "fixed", RemainingPercent: &left, ResetsAt: &reset, ObservedAt: &observed}}}}})
	announced := func(id, source string, when time.Time) rows.ResetEvent {
		return rows.ResetEvent{Version: 1, ID: id, RowID: "codex", Status: "announced", PublishedAt: observed, ExpiresAt: when.Add(time.Hour),
			Schedule: &rows.ResetSchedule{Precision: "deadline", From: when, Through: when}, Source: rows.ResetSource{Kind: source}}
	}
	events := []rows.ResetEvent{announced("official", "publication", at), announced("reported", "aihot-fallback", at.Add(time.Hour))}
	backend := resetEventBackend{cockpitViewBackend{view: appserver.View{Stamp: appserver.Stamp{Epoch: "synthetic"}, Projection: projection, ResetEvents: &events,
		Consent: wire.ConsentFacts{Scopes: []wire.ConsentScope{}}, Diagnostics: []wire.ScopeDiag{}}}}
	for _, tc := range []struct {
		capabilities []string
		want         []time.Time
	}{
		{[]string{queries.CapabilitySurfacesV1, appserver.CapabilityResetEvents}, []time.Time{at}},
		{[]string{queries.CapabilitySurfacesV1}, nil},
	} {
		handler, err := queries.SurfacesHandler(queries.SurfacesConfig{State: backend, Now: func() time.Time { return now }})
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
		defer cancel()
		in, send := io.Pipe()
		receive, out := io.Pipe()
		defer receive.Close()
		server := appserver.New(appserver.Config{Backend: backend, Handlers: map[string]appserver.Handler{"surfaces/query": handler}})
		done := make(chan error, 1)
		go func() { done <- server.Serve(ctx, in, out) }()
		client := &queryBinary{t: t, in: send, frames: make(chan []byte, 8)}
		go client.readFrames(ctx, receive)
		client.call("initialize", wire.InitializeParams{SessionID: "i3140", ProtocolVersion: wire.ProtocolVersion, AppVersion: "test", Capabilities: tc.capabilities})
		reply := client.call("surfaces/query", wire.SurfacesQueryParams{Order: []string{}, Hidden: []string{}, Aliases: []wire.SurfaceAlias{},
			Basis: wire.SurfaceBasisRemaining, TimeZone: "UTC", GlanceSlots: 4})
		var envelope wire.Envelope[wire.Surfaces]
		if err := json.Unmarshal(reply["result"], &envelope); err != nil {
			t.Fatalf("surfaces query: %s (%v)", reply["error"], err)
		}
		lane := envelope.Data.Glance.Rows[0].Lane
		if lane == nil || !slices.EqualFunc(lane.Announced, tc.want, time.Time.Equal) {
			t.Errorf("%v: lane %+v, want marks at %v", tc.capabilities, lane, tc.want)
		}
		send.Close()
		if err := <-done; err != nil {
			t.Errorf("app-server exit: %v", err)
		}
	}
}
