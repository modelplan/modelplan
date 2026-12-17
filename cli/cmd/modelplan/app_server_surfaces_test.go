// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"encoding/json"
	"io"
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
