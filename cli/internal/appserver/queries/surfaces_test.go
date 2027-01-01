// SPDX-License-Identifier: MIT
package queries

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

type surfacesBackend struct {
	appserver.UnavailableBackend
	view appserver.View
}

func (b surfacesBackend) Get(ctx context.Context) (appserver.View, error) { return b.view, ctx.Err() }

const surfacesPreferences = `{"order":[],"hidden":[],"aliases":[],"basis":"remaining","timeZone":"Asia/Shanghai","glanceSlots":8}`

func TestSurfacesAnswerBeforeAnyConsent(t *testing.T) {
	now := time.Date(2026, 12, 15, 2, 30, 0, 0, time.UTC)
	stamp := appserver.Stamp{Epoch: "synthetic", Generation: 1}
	view := appserver.View{Stamp: stamp, Projection: rows.Build(rows.Input{Now: now,
		Catalogue: []rows.CatalogueEntry{{ToolID: "codex", Detected: true, ReaderExists: true}},
		Consents:  []rows.ConsentRecord{{ToolID: "codex", State: rows.ConsentUnset}}})}
	looks := 0
	handler, err := SurfacesHandler(SurfacesConfig{
		State: surfacesBackend{view: view}, Now: func() time.Time { return now },
		GlanceOpened: func() { looks++ },
	})
	if err != nil {
		t.Fatal(err)
	}
	if !handler.Private || !handler.Unscoped || handler.Capability != CapabilitySurfacesV1 {
		t.Fatalf("handler: %+v", handler)
	}
	reply, err := handler.Handle(t.Context(), json.RawMessage(surfacesPreferences), stamp)
	if err != nil {
		t.Fatal(err)
	}
	if got := reply.Data.(wire.Surfaces); got.Glance.State != wire.SurfaceConsent || len(got.Glance.Rows) != 1 || len(got.Widget.Rows) != 1 {
		t.Fatalf("surfaces: %+v", got)
	}
	stale := stamp
	stale.Generation++
	opening := json.RawMessage(strings.Replace(surfacesPreferences, `"order":[]`, `"order":[],"glanceOpened":true`, 1))
	if _, err := handler.Handle(t.Context(), opening, stale); !isProtocol(err, wire.CodeConsentChanged) {
		t.Fatalf("a view of another consent was drawn: %v", err)
	}
	if looks != 0 {
		t.Fatalf("widget or stale request recorded %d looks", looks)
	}
	if _, err := handler.Handle(t.Context(), opening, stamp); err != nil || looks != 1 {
		t.Fatalf("Glance recorded %d looks, error %v", looks, err)
	}
}

func TestSurfacesRefuseUnknownPreferences(t *testing.T) {
	for _, change := range [][2]string{
		{`"glanceSlots":8`, `"glanceSlots":9`}, {`"glanceSlots":8`, `"glanceSlots":3`}, {`"basis":"remaining"`, `"basis":"left"`},
		{`"Asia/Shanghai"`, `"Nowhere/Town"`}, {`"Asia/Shanghai"`, `""`}, {`"order":[]`, `"order":null`}, {`"order":[]`, `"order":[],"seen":null`},
		{`"order":[]`, `"order":[],"path":"x"`}, {`"order":[]`, `"order":[],"at":null`}, {`"order":[]`, `"order":[],"at":"later"`},
		{`"order":[]`, `"order":[],"glanceOpened":null`}, {`"order":[]`, `"order":[],"glanceOpened":"yes"`},
		{`"order":[]`, `"order":[],"lastReads":null`},
		{`"order":[]`, `"order":[],"lastReads":[{"memberId":"a"}]`},
		{`"order":[]`, `"order":[],"lastReads":[{"memberId":"a","at":"2026-12-16T03:30:00Z"},{"memberId":"a","at":"2026-12-16T03:31:00Z"}]`},
		{surfacesPreferences, ``}, {surfacesPreferences, `{}`},
	} {
		raw := strings.Replace(surfacesPreferences, change[0], change[1], 1)
		if _, _, err := surfacesParams(json.RawMessage(raw)); !isProtocol(err, wire.CodeInvalidParams) {
			t.Errorf("accepted %s: %v", raw, err)
		}
	}
	if p, _, err := surfacesParams(json.RawMessage(strings.Replace(surfacesPreferences, `"order":[]`, `"order":[],"seen":[]`, 1))); err != nil || p.Seen == nil {
		t.Errorf("an empty memory is a memory: %+v %v", p, err)
	}
	preview := strings.Replace(surfacesPreferences, `"order":[]`, `"order":[],"at":"2026-12-16T03:30:00Z"`, 1)
	if p, _, err := surfacesParams(json.RawMessage(preview)); err != nil || p.At == nil {
		t.Errorf("the time strip's instant: %+v %v", p, err)
	}
}

func isProtocol(err error, code int) bool {
	var p appserver.ProtocolError
	return errors.As(err, &p) && p.Code == code
}
