// SPDX-License-Identifier: MIT
package queries

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"sort"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/surfaces"
)

// CapabilitySurfacesV1 advertises surfaces/query: the finished rows of the native Glance and widget.
const CapabilitySurfacesV1 = "surfacesV1"

type SurfacesConfig struct {
	State appserver.Backend
	// GlanceOpened records a look for the scheduler after the query passes validation.
	GlanceOpened func()
	// Peaks reads the published peak windows from the verified local cache; nil means none are known.
	Peaks func(context.Context, appserver.View, time.Time) ([]wire.CockpitPeak, error)
	// Spent reads today's and seven days' estimated spend by subscription from the admitted local usage records; nil means none is known.
	Spent func(context.Context, appserver.View, time.Time) (map[string]float64, map[string]float64, error)
	Now   func() time.Time
}

// SurfacesHandler answers from the current view and can signal a look to the scheduler.
func SurfacesHandler(config SurfacesConfig) (appserver.Handler, error) {
	if config.State == nil {
		return appserver.Handler{}, protocol(wire.CodeInternal)
	}
	if config.Now == nil {
		config.Now = time.Now
	}
	// Unscoped: before the first consent there is no scope, and that is a state these forms draw.
	return appserver.Handler{Capability: CapabilitySurfacesV1, Query: true, Private: true, Unscoped: true, Handle: func(ctx context.Context, raw json.RawMessage, stamp appserver.Stamp) (appserver.Reply, error) {
		p, zone, err := surfacesParams(raw)
		if err != nil {
			return appserver.Reply{}, err
		}
		view, err := appserver.BoundView(ctx, config.State)
		if err != nil {
			return appserver.Reply{}, err
		}
		if view.Stamp != stamp {
			return appserver.Reply{}, protocol(wire.CodeConsentChanged)
		}
		if p.GlanceOpened != nil && *p.GlanceOpened && p.At == nil && config.GlanceOpened != nil {
			config.GlanceOpened()
		}
		in := surfaces.Input{Projection: view.Projection, Params: p, Zone: zone, Now: config.Now()}
		// Only a client that opted into reset events gets them; no surfaces client declares the third-party fallback.
		if view.ResetEvents != nil && appserver.ResetEventsEnabled(ctx) {
			in.ResetEvents = wire.WithoutFallbackEvents(*view.ResetEvents)
		}
		if view.Unread != nil {
			in.Unread = view.Unread.Records
		}
		if config.Peaks != nil {
			if in.Peaks, err = config.Peaks(ctx, view, in.Now); err != nil {
				return appserver.Reply{}, err
			}
		}
		if config.Spent != nil {
			if in.SpentToday, in.SpentSevenDays, err = config.Spent(ctx, view, in.Now); err != nil {
				return appserver.Reply{}, err
			}
		}
		if err := ctx.Err(); err != nil {
			return appserver.Reply{}, err
		}
		scopes := append([]string{}, view.Scopes...)
		sort.Strings(scopes)
		return appserver.Reply{Stamp: stamp, Scopes: scopes, Data: surfaces.BuildQuery(in)}, nil
	}}, nil
}

func surfacesParams(raw json.RawMessage) (p wire.SurfacesQueryParams, zone *time.Location, err error) {
	invalid := protocol(wire.CodeInvalidParams)
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if len(raw) > wire.SurfacesParamsLimit || decoder.Decode(&p) != nil || decoder.Decode(new(any)) != io.EOF {
		return p, nil, invalid
	}
	var presence map[string]json.RawMessage
	null := func(key string) bool { return bytes.Equal(bytes.TrimSpace(presence[key]), []byte("null")) }
	if json.Unmarshal(raw, &presence) != nil || null("seen") || null("lastReads") || len(p.LastReads) > 256 || null("glanceOpened") || null("at") {
		return p, nil, invalid
	}
	dates := make(map[string]bool)
	for _, read := range p.LastReads {
		if read.MemberID == "" || len(read.MemberID) > 256 || dates[read.MemberID] || read.At.IsZero() {
			return p, nil, invalid
		}
		dates[read.MemberID] = true
	}
	lists := [][]string{p.Order, p.Hidden}
	if p.Seen != nil {
		lists = append(lists, *p.Seen)
	}
	for _, list := range lists {
		if list == nil || len(list) > 256 {
			return p, nil, invalid
		}
	}
	if p.Aliases == nil || len(p.Aliases) > 256 || p.GlanceSlots < 4 || p.GlanceSlots > surfaces.MaxSlots ||
		p.Basis != wire.SurfaceBasisRemaining && p.Basis != wire.SurfaceBasisUsed || p.TimeZone == "" || len(p.TimeZone) > 64 {
		return p, nil, invalid
	}
	if zone, err = time.LoadLocation(p.TimeZone); err != nil {
		return p, nil, invalid
	}
	return p, zone, nil
}
