// SPDX-License-Identifier: MIT
package appserver

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

type fallbackCapabilityBackend struct{ *memoryBackend }

func (b fallbackCapabilityBackend) Capabilities() []string {
	return []string{"rows", CapabilityResetEvents, CapabilityResetEventLinksV1, CapabilityResetEventFallbackV1}
}

func resetEventsJSON(t *testing.T, raw json.RawMessage) string {
	t.Helper()
	var env struct {
		Data struct {
			Projection map[string]json.RawMessage `json:"projection"`
		} `json:"data"`
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		t.Fatal(err)
	}
	return string(env.Data.Projection["resetEvents"])
}

// macrev2-1484-2: a negotiated client whose candidates were all filtered out (by the fallback
// projection or the publication cutoff) gets resetEvents: [] in both the subscribe snapshot and
// rows/changed. null violates the array schema and the Swift decoder rejects it
// (clients/swift/ModelPlanWire/Tests/ModelPlanWireTests/DecodeTests.swift, "resetEvents" null).
func TestNegotiatedEmptyResetEventsAreAnArrayOnTheWire(t *testing.T) {
	for _, caps := range [][]string{
		{"rows", "resetEvents", "resetEventLinksV1", "resetEventFallbackV1"},
		{"rows", "resetEvents", "resetEventLinksV1"},
		{"rows", "resetEvents"},
	} {
		b := newMemoryBackend()
		var none []rows.ResetEvent // what a merge that filtered every candidate produced
		b.view.ResetEvents = &none
		c := startClient(t, Config{Backend: fallbackCapabilityBackend{b}})
		c.readMessages()
		c.send(t, 1, "initialize", wire.InitializeParams{SessionID: "s-test", ProtocolVersion: wire.ProtocolVersion, AppVersion: "test", Capabilities: caps})
		if m := c.response(t, 1); m["error"] != nil {
			t.Fatal(string(m["error"]))
		}
		c.send(t, 2, "rows/subscribe", wire.Empty{})
		if got := resetEventsJSON(t, c.response(t, 2)["result"]); got != "[]" {
			t.Fatalf("%v: snapshot resetEvents = %s, want []", caps, got)
		}
		at := time.Now().UTC()
		one := []rows.ResetEvent{{Version: 1, ID: "f", RowID: "claude", Source: rows.ResetSource{Kind: "aihot-fallback", PublicationID: "000000000000000000000000"}, PublishedAt: at, ExpiresAt: at.Add(time.Hour)}}
		for _, next := range []*[]rows.ResetEvent{&one, &none} {
			b.mu.Lock()
			b.view.ResetEvents = next
			b.mu.Unlock()
			b.changed <- struct{}{}
			msg := c.next(t, func(m map[string]json.RawMessage) bool { return string(m["method"]) == `"rows/changed"` })
			got := resetEventsJSON(t, msg["params"])
			if got == "null" || got == "" {
				t.Fatalf("%v: rows/changed resetEvents = %q, want an array", caps, got)
			}
		}
	}
}
