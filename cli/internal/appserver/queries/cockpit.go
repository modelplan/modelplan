// SPDX-License-Identifier: MIT
package queries

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"regexp"
	"slices"
	"sort"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
)

type CockpitAdmission struct {
	RedBelow int
	// HiddenSubscriptions are the requested references, checked for form only; the read applies the verified ones.
	HiddenSubscriptions []string
	Stamp               appserver.Stamp
	Scopes              []string
	// View, when set, is the engine view the admission was decided on; the handler and the
	// read use it instead of building the same view again (WP-17). Never sent anywhere.
	View *appserver.View
}

// CockpitSource admits every covered scope before reading display values.
// Sources use the existing shared backend and never refresh or mutate rows.
type CockpitSource interface {
	AdmitCockpit(context.Context, appserver.Stamp) (CockpitAdmission, error)
	ReadCockpit(context.Context, CockpitAdmission) (wire.CockpitData, error)
}
type CockpitConfig struct {
	State  appserver.Backend
	Source CockpitSource
}

func cockpitScopes(scopes []string) ([]string, bool) {
	result := append([]string{}, scopes...)
	sort.Strings(result)
	for i, s := range result {
		if s == "" || (i > 0 && s == result[i-1]) {
			return nil, false
		}
	}
	return result, len(result) > 0
}
func CockpitHandler(config CockpitConfig) (appserver.Handler, error) {
	if config.State == nil || config.Source == nil {
		return appserver.Handler{}, protocol(wire.CodeInternal)
	}
	return appserver.Handler{Capability: "cockpit", Query: true, Private: true, Handle: func(ctx context.Context, raw json.RawMessage, stamp appserver.Stamp) (appserver.Reply, error) {
		params, err := cockpitParams(raw, appserver.CockpitDetailsEnabled(ctx), appserver.CockpitVisibleScopeEnabled(ctx))
		if err != nil {
			return appserver.Reply{}, err
		}
		if err := ctx.Err(); err != nil {
			return appserver.Reply{}, err
		}
		admission, err := config.Source.AdmitCockpit(ctx, stamp)
		if err != nil {
			return appserver.Reply{}, err
		}
		if admission.Stamp != stamp {
			return appserver.Reply{}, protocol(wire.CodeConsentChanged)
		}
		scopes, ok := cockpitScopes(admission.Scopes)
		if !ok {
			return appserver.Reply{}, protocol(wire.CodeConsentRejected)
		}
		view := admission.View
		if view == nil {
			v, err := config.State.Get(ctx)
			if err != nil {
				return appserver.Reply{}, err
			}
			view = &v
		}
		if view.Stamp != stamp {
			return appserver.Reply{}, protocol(wire.CodeConsentChanged)
		}
		current, ok := cockpitScopes(view.Scopes)
		if !ok || !slices.Equal(scopes, current) {
			return appserver.Reply{}, protocol(wire.CodeConsentRejected)
		}
		if err := ctx.Err(); err != nil {
			return appserver.Reply{}, err
		}
		admission.Scopes = append([]string{}, scopes...)
		admission.RedBelow, admission.HiddenSubscriptions = params.RedBelow, params.HiddenSubscriptions
		data, err := config.Source.ReadCockpit(ctx, admission)
		if err != nil {
			return appserver.Reply{}, err
		}
		if err := ctx.Err(); err != nil {
			return appserver.Reply{}, err
		}
		// A consent change during the read refuses the reply. A backend that can tell its
		// consent fence on its own is asked for that; every consent change moves the fence
		// (WP-17). Any other backend builds the view again, as before.
		if fence, ok := config.State.(appserver.StampReader); ok {
			current, err := fence.CurrentStamp(ctx)
			if err != nil {
				return appserver.Reply{}, err
			}
			if current != stamp {
				return appserver.Reply{}, protocol(wire.CodeConsentChanged)
			}
			return appserver.Reply{Stamp: stamp, Scopes: scopes, Data: data}, nil
		}
		after, err := config.State.Get(ctx)
		if err != nil {
			return appserver.Reply{}, err
		}
		if after.Stamp != stamp {
			return appserver.Reply{}, protocol(wire.CodeConsentChanged)
		}
		current, ok = cockpitScopes(after.Scopes)
		if !ok || !slices.Equal(scopes, current) {
			return appserver.Reply{}, protocol(wire.CodeConsentChanged)
		}
		return appserver.Reply{Stamp: stamp, Scopes: scopes, Data: data}, nil
	}}, nil
}

var cockpitSubscriptionRef = regexp.MustCompile(`^[a-f0-9]{16}$`)

// cockpitParams keeps legacy empty queries valid while requiring an explicit
// negotiated capability for each App-owned parameter: the critical threshold and the hidden subscriptions.
func cockpitParams(raw json.RawMessage, details, visibleScope bool) (wire.CockpitQueryParams, error) {
	p, invalid := wire.CockpitQueryParams{}, protocol(wire.CodeInvalidParams)
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 {
		p.RedBelow = 25
		return p, nil
	}
	if raw[0] != '{' {
		return p, invalid
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&p) != nil || decoder.Decode(new(any)) != io.EOF {
		return p, invalid
	}
	var presence map[string]json.RawMessage
	if json.Unmarshal(raw, &presence) != nil {
		return p, invalid
	}
	// The decoder above matches names without regard to case; the checks below look them up exactly.
	for name := range presence {
		if name != "redBelow" && name != "hiddenSubscriptions" {
			return p, invalid
		}
	}
	null := func(value json.RawMessage) bool { return bytes.Equal(bytes.TrimSpace(value), []byte("null")) }
	if value, present := presence["hiddenSubscriptions"]; present {
		if !visibleScope || null(value) || len(p.HiddenSubscriptions) > 128 {
			return p, invalid
		}
		for i, ref := range p.HiddenSubscriptions {
			if !cockpitSubscriptionRef.MatchString(ref) || slices.Contains(p.HiddenSubscriptions[:i], ref) {
				return p, invalid
			}
		}
	}
	value, present := presence["redBelow"]
	if !present {
		p.RedBelow = 25
		return p, nil
	}
	if !details || null(value) {
		return p, invalid
	}
	switch p.RedBelow {
	case 10, 15, 20, 25, 30, 40:
		return p, nil
	}
	return p, invalid
}
