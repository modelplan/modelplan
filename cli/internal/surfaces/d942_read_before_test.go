// SPDX-License-Identifier: MIT
package surfaces

import (
	"testing"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// D942 (#2990): the Glance and the widget show a subscription of any tool that was read before with "?",
// at the place it had, and never one that was not read or is signed out, also when nothing else is there.
func TestD942TheGlanceAndTheWidgetFollowTheEnginesPlace(t *testing.T) {
	const ref = "00000000000000a1"
	for _, tool := range []string{"claude", "kiro", "zai"} {
		for _, tc := range []struct {
			name, code string
			before     bool
			shown      bool
		}{
			{"read before", "network", true, true},
			{"never read", "network", false, false},
			{"signed out", "not_signed_in", true, false},
		} {
			for _, beside := range []bool{false, true} {
				input := rows.Input{Now: now,
					Catalogue: []rows.CatalogueEntry{{ToolID: tool, Detected: true, ReaderExists: true}},
					Consents:  []rows.ConsentRecord{{ToolID: tool, State: rows.ConsentAllowed}},
					Profiles:  []rows.ProfileState{{ToolID: tool, LatestAttempt: rows.AttemptResultFailed, AttemptedAt: in(0), LastFailure: &rows.FailureInput{Code: tc.code, At: in(0)}}}}
				if tc.before {
					input.Established = map[string]rows.Established{tool: {SubscriptionRefs: []string{ref}}}
				}
				p := rows.Build(input)
				if beside {
					p.Rows = append(p.Rows, project(codexOK).Rows...)
				}
				// The host's memory of good reads does not know it: the engine's proof is enough.
				s := at(p, now, func(in *Input) { in.Params.Seen, in.Params.Order = &[]string{}, []string{ref} })
				for form, list := range map[string][]wire.SurfaceRow{"Glance": s.Glance.Rows, "widget": s.Widget.Rows} {
					shown := len(list) > 0 && list[0].MemberID == ref
					if shown != tc.shown || shown && list[0].Mark != wire.SurfaceMarkQuestion {
						t.Errorf("%s, %s, beside another %t: the %s shows %+v", tool, tc.name, beside, form, list)
					}
					for _, row := range list {
						if row.RowID == tool && !tc.shown {
							t.Errorf("%s, %s, beside another %t: the %s lists it", tool, tc.name, beside, form)
						}
					}
				}
			}
		}
	}
}
