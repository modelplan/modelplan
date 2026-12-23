// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"encoding/json"
	"io"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/queries"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// #2856: the Deck keys take their models from the comparison. A default-on read with no recorded grant stays readable and
// stays in the session list, but names no model there; a tool the user has allowed keeps its models and current effort.
func TestDeckKeyComparisonNamesOnlyModelsOfAllowedTools(t *testing.T) {
	r := newKnobRig(t, 48*time.Hour)
	r.codex("alpha-alias", "high", r.now.Add(-time.Minute))
	r.observeCodex()
	r.observeLive()
	fence := consent.Capture().Fence()
	stamp := appserver.Stamp{Epoch: fence.StoreEpoch, Generation: fence.Generation}
	for _, c := range []struct {
		name  string
		rows  []rows.Row
		named bool
	}{
		{"allowed", []rows.Row{{ID: "codex", Consent: rows.ConsentAllowed}}, true},
		{"default-on, no grant", []rows.Row{{ID: "codex", Consent: rows.ConsentImplicit}}, false},
		{"another tool allowed", []rows.Row{{ID: "claude", Consent: rows.ConsentAllowed}, {ID: "codex", Consent: rows.ConsentImplicit}}, false},
		{"waiting for consent", []rows.Row{{ID: "codex", Consent: rows.ConsentUnset, State: rows.StateNeedsConsent}}, false},
		{"outdated consent", []rows.Row{{ID: "codex", Consent: rows.ConsentAllowed, State: rows.StateNeedsConsent}}, false},
		{"no row", nil, false},
	} {
		t.Run(c.name, func(t *testing.T) {
			view := appserver.View{Stamp: stamp, Publication: r.published, PublicModels: r.published.Models, Projection: rows.Projection{Rows: c.rows}}
			got := negotiatedCockpitDetails(t, sharedCockpit{cache: r.cache}, view,
				queries.CockpitAdmission{Stamp: stamp, Scopes: []string{consent.ScopeCodexLocalHistory}})
			if got.EffortComparisons == nil {
				t.Fatal("no comparison")
			}
			recent, err := json.Marshal(got.EffortComparisons.Recent7d)
			if err != nil {
				t.Fatal(err)
			}
			if named := strings.Contains(string(recent), `"alpha"`); named != c.named {
				t.Fatalf("model named: %v, want %v: %s", named, c.named, recent)
			}
			if len(got.Sessions) == 0 {
				t.Fatal("the admitted session left the list")
			}
		})
	}
}

// negotiatedCockpitDetails reads the details inside a session whose client asked for the published models, as the app does.
func negotiatedCockpitDetails(t *testing.T, cockpit sharedCockpit, view appserver.View, admission queries.CockpitAdmission) wire.CockpitDetails {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	var details wire.CockpitDetails
	var failure error
	handler := appserver.Handler{Timeout: 5 * time.Second, Query: true, Handle: func(ctx context.Context, _ json.RawMessage, stamp appserver.Stamp) (appserver.Reply, error) {
		details, failure = cockpit.cockpitDetails(ctx, view, admission, nil)
		return appserver.Reply{Stamp: stamp, Data: wire.Empty{}}, nil
	}}
	in, send := io.Pipe()
	receive, out := io.Pipe()
	defer receive.Close()
	backend := cockpitViewBackend{view: appserver.View{Stamp: appserver.Stamp{Epoch: "synthetic"}, Projection: rows.Build(rows.Input{Now: time.Now(), ReadersOff: true}),
		Consent: wire.ConsentFacts{Scopes: []wire.ConsentScope{}}, Diagnostics: []wire.ScopeDiag{}}}
	server := appserver.New(appserver.Config{Backend: backend, Handlers: map[string]appserver.Handler{"cockpit/query": handler}})
	done := make(chan error, 1)
	go func() { done <- server.Serve(ctx, in, out) }()
	client := &queryBinary{t: t, in: send, frames: make(chan []byte, 8)}
	go client.readFrames(ctx, receive)
	if init := client.call("initialize", wire.InitializeParams{SessionID: "deck-keys", ProtocolVersion: wire.ProtocolVersion, AppVersion: "test", Capabilities: []string{appserver.CapabilityCockpitModelsV1}}); init["result"] == nil {
		t.Fatalf("initialize: %s", init["error"])
	}
	if reply := client.call("cockpit/query", wire.Empty{}); reply["result"] == nil {
		t.Fatalf("cockpit query: %s", reply["error"])
	}
	send.Close()
	if err := <-done; err != nil {
		t.Fatalf("app-server exit: %v", err)
	}
	if failure != nil {
		t.Fatalf("cockpit details: %v", failure)
	}
	return details
}
