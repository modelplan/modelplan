// SPDX-License-Identifier: MIT
package surfaces

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// drawn writes a lane as the hours at which it changes: "+53 -125 +" is usable for 53 h, not usable to 125 h, then usable.
func drawn(l *wire.SurfaceLane) string {
	if l == nil {
		return "none"
	}
	parts := []string{}
	for _, b := range l.Bands {
		sign, until := "-", ""
		if b.Usable {
			sign = "+"
		}
		if b.Until != nil {
			until = fmt.Sprintf("%g", b.Until.Sub(now).Hours())
		}
		parts = append(parts, sign+until)
	}
	if len(l.Resets) > 0 {
		parts = append(parts, "|")
	}
	for _, at := range l.Resets {
		parts = append(parts, fmt.Sprintf("%g", at.Sub(now).Hours()))
	}
	return strings.Join(parts, " ")
}

func TestTheStripDrawsTheRunOutAndReturnOfTheRow(t *testing.T) {
	weekly := func(left float64, reset time.Duration) rows.WindowInput { return week(left, reset) }
	for _, c := range []struct {
		name, want string
		sub        sub
	}{
		{"room all week", "+ | 120", sub{tool: "codex", windows: []rows.WindowInput{weekly(70, 120*hour)}}},
		{"used up until its return", "-26 + | 26", sub{tool: "codex", windows: []rows.WindowInput{weekly(0, 26*hour)}}},
		{"projected out until the reset", "+53 -125 + | 125", sub{tool: "codex", windows: []rows.WindowInput{runsOut(weekly(56, 125*hour), 53*hour)}}},
		{"a five-hour window has no reset mark", "-2 + | 98", sub{tool: "claude", windows: []rows.WindowInput{five(0, 2*hour), weekly(60, 98*hour)}}},
		{"a later run-out of the other window", "-2 +50 -98 + | 98", sub{tool: "claude", windows: []rows.WindowInput{five(0, 2*hour), runsOut(weekly(60, 98*hour), 50*hour)}}},
		{"nothing is spent while it is blocked", "-2 + | 98", sub{tool: "claude", windows: []rows.WindowInput{five(0, 2*hour), runsOut(weekly(60, 98*hour), hour)}}},
		{"two run-outs that meet are one", "+1 -98 + | 98", sub{tool: "claude", windows: []rows.WindowInput{runsOut(five(20, 3*hour), hour), runsOut(weekly(10, 98*hour), 2*hour)}}},
		{"back after the range", "-", sub{tool: "cursor", windows: []rows.WindowInput{month(0, 31*day)}}},
		{"out after the range", "+", sub{tool: "cursor", windows: []rows.WindowInput{runsOut(month(40, 40*day), 31*day)}}},
		{"thirty days with monthly quotas only", "+192 -480 + | 480", sub{tool: "cursor", windows: []rows.WindowInput{runsOut(month(40, 20*day), 8*day)}}},
		{"waiting for consent has no window and no lane", "none", sub{tool: "codex", consent: rows.ConsentUnset}},
		{"a failed reading does not show availability", "- | 120", sub{tool: "codex", failed: "login_expired", windows: []rows.WindowInput{weekly(70, 120*hour)}}},
		{"a prepaid balance has no window and no lane", "none", wallet},
	} {
		if got := drawn(at(project(c.sub), now).Glance.Rows[0].Lane); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}

// The first change on the strip is the instant the row and the sentence name, for every scene.
func TestTheStripAgreesWithTheRow(t *testing.T) {
	for _, s := range scenes() {
		b := &builder{in: Input{Projection: s.Projection, Now: now, Zone: time.UTC, Params: wire.SurfacesQueryParams{Basis: wire.SurfaceBasisRemaining}}}
		for _, m := range b.members() {
			lane := b.lane(m)
			if lane == nil {
				continue
			}
			first := lane.Bands[0]
			switch {
			case m.risk() && b.inRange(m.runsOutAt) && (!first.Usable || !first.Until.Equal(*m.runsOutAt)),
				m.ReadingUsable && m.blocker != nil && b.inRange(m.returnsAt) && (first.Usable || !first.Until.Equal(*m.returnsAt)),
				m.blocker != nil && first.Usable, m.Available && !first.Usable:
				t.Errorf("%s: %s is drawn %s", s.Name, m.name.EN, drawn(lane))
			}
		}
	}
}

func TestTheStripLabelsEachFollowingDayAtNoon(t *testing.T) {
	labels := ""
	var last time.Time
	for i, d := range at(project(codexOK), now).Glance.Days {
		labels += d.Label.ZH
		if i == 0 {
			if d.At != nil || d.Label != text("今", "now") {
				t.Errorf("left edge: %+v", d)
			}
			continue
		}
		if local := d.At.In(time.FixedZone("", 8*3600)); local.Hour() != 12 || !d.At.After(last) || d.At.Sub(now) > horizon {
			t.Errorf("label %d at %v", i, local)
		}
		last = *d.At
	}
	// 2026-12-15 10:30 in Shanghai is a Tuesday; next Tuesday's noon is past the right edge.
	if labels != "今三四五六日一" {
		t.Errorf("labels %q", labels)
	}
	if n := len(at(project(codexOK), now).Widget.Days); n != 0 {
		t.Errorf("the widget has %d day labels", n)
	}
}
