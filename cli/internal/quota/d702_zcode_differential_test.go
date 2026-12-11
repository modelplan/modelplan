// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

type zcodeReferenceWindow struct {
	Kind      string
	Minutes   *int
	UsedRatio *float64
	Reset     *time.Time
}

func TestD702ZCodePublicationRouteReplay(t *testing.T) {
	var sample struct {
		Clock       time.Time
		Publication json.RawMessage
		Reads       map[string]any
	}
	b, err := os.ReadFile("../../../testdata/d702-publication-replay.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(b, &sample); err != nil {
		t.Fatal(err)
	}
	publication, err := json.Marshal(map[string]any{"schemaVersion": 1, "kind": "client", "data": sample.Publication})
	if err != nil {
		t.Fatal(err)
	}
	d, err := digest.Parse("client", publication)
	if err != nil {
		t.Fatal(err)
	}
	covered := false
	for _, c := range loadReplayCases(t) {
		if c.Route != "zcode.provider_file_key" {
			continue
		}
		covered = true
		c.Synthetic.Responses = sample.Reads
		c.Steps = []replayStep{
			{ID: "success", Do: "refresh", At: "0m", Status: 200, Scope: "api_key", Response: "success"},
			{ID: "empty", Do: "refresh", At: NativeEvery.String(), Status: 200, Scope: "api_key", Response: "empty"},
			{ID: "stale", Do: "observe", At: "2h"},
		}
		t.Run(c.ID, func(t *testing.T) {
			t.Setenv("MODELPLAN_IDENTITY", "")
			results := replayZCode(t, c, sample.Clock)
			var ref string
			for _, want := range []struct {
				id                string
				windows, requests int
				state             rows.ValueState
			}{
				{"success", 2, 1, rows.ValueStateCurrent},
				{"empty", 2, 2, rows.ValueStateRetained},
				{"stale", 1, 2, rows.ValueStateRetained},
			} {
				o := results[want.id]
				if o.actionErr != nil || o.requests != want.requests || o.row == nil || len(o.row.Accounts) != 1 {
					t.Fatalf("%s: missing quota card after %d requests: %v", want.id, o.requests, o.actionErr)
				}
				a := o.row.Accounts[0]
				if a.SubscriptionRef == nil || a.ObservedAt == nil || !a.ObservedAt.Equal(sample.Clock) || a.ValueState != want.state || len(a.Windows) != want.windows {
					t.Fatalf("%s: wrong card provenance or windows: %+v", want.id, a)
				}
				if ref == "" {
					ref = *a.SubscriptionRef
				} else if *a.SubscriptionRef != ref {
					t.Errorf("%s: bound subscription changed", want.id)
				}
				if m := d.Model("d702-model"); m == nil || m.Rec() == nil || m.Rec().Ability == nil || *m.Rec().Ability != 42 || m.Recommended != "high" {
					t.Fatalf("%s: reader changed the published recommendation or ability", want.id)
				}
			}
		})
	}
	if !covered {
		t.Fatal("no provider-file route in the replay catalogue")
	}
}

func TestD702ZCodeDifferential(t *testing.T) {
	var input struct {
		Clock time.Time
		Cases map[string]json.RawMessage
	}
	var reference struct {
		Clock  time.Time
		Commit string
		Parser string
		Cases  map[string][]zcodeReferenceWindow
	}
	read := func(path string, target any) {
		t.Helper()
		body, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(body, target); err != nil {
			t.Fatal(err)
		}
	}
	dir := filepath.Join("testdata", "zcode-differential")
	read(filepath.Join(dir, "inputs.json"), &input)
	read(filepath.Join(dir, "reference.json"), &reference)
	var registry struct {
		Routes []struct {
			ID        string
			Authority struct{ Commit string }
		}
	}
	read("routes.registry.json", &registry)
	var pin string
	for _, route := range registry.Routes {
		if route.ID == "zcode.provider_file_key" {
			pin = route.Authority.Commit
		}
	}
	if pin == "" || reference.Commit != pin || reference.Parser != "src/shared/providers/zai/limits.js" ||
		input.Clock.IsZero() || !reference.Clock.Equal(input.Clock) || len(input.Cases) == 0 || len(input.Cases) != len(reference.Cases) {
		t.Fatal("Token Monitor outputs are out of date; regenerate and review them with scripts/zcode-reference-fixtures.mjs")
	}

	for id, body := range input.Cases {
		t.Run(id, func(t *testing.T) {
			want, ok := reference.Cases[id]
			if !ok {
				t.Fatal("missing Token Monitor output")
			}
			var response zaiResponse
			if err := json.Unmarshal(body, &response); err != nil {
				t.Fatal(err)
			}
			assertZCodeReferenceWindows(t, id, parseZai(response, input.Clock).Windows, want)
		})
	}

	for _, c := range loadReplayCases(t) {
		switch c.Route {
		case "zcode.provider_file_key", "zcode.signin":
		default:
			continue
		}
		t.Run(c.Route, func(t *testing.T) {
			const id = "contradictory-counters"
			c.Synthetic.Upstream.Body = input.Cases[id]
			if c.Route == "zcode.provider_file_key" {
				c.Steps = []replayStep{{ID: "read", Do: "refresh", Status: 200, Scope: "api_key"}}
			} else {
				c.Steps = []replayStep{{ID: "read", Do: "first-start"}}
			}
			result := replayZCode(t, c, input.Clock)["read"]
			if result.actionErr != nil || result.requests != 1 || result.account == nil || result.route != c.Route {
				t.Fatalf("refresh for %s issued %d requests via %q, account present: %t, error: %v",
					c.Route, result.requests, result.route, result.account != nil, result.actionErr)
			}
			assertZCodeReferenceWindows(t, id, result.account.Windows, reference.Cases[id])
		})
	}
}

func assertZCodeReferenceWindows(t *testing.T, id string, got []Window, want []zcodeReferenceWindow) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("Go returned %d windows, Token Monitor returned %d", len(got), len(want))
	}
	for i, expected := range want {
		// The oracle's session label denotes five-hour windows in these fixtures.
		if expected.Kind == "session" {
			expected.Kind = "five_hour"
		}
		if id == "implausible-reset-and-monthly-marker" {
			switch expected.Kind {
			case "five_hour":
				// Go drops a reset timestamp more than five hours ahead of the read.
				expected.Reset = nil
			case "billing":
				// Go represents Token Monitor's monthly MCP cadence as a 30-day window.
				monthly := 30 * 24 * 60
				expected.Kind, expected.Minutes = "monthly", &monthly
			}
		}
		w := got[i]
		minutes := 0
		if expected.Minutes != nil {
			minutes = *expected.Minutes
		}
		if w.Kind != expected.Kind || w.WindowMinutes != minutes {
			t.Errorf("window %d: Go = %s/%d min, want %s/%d min", i, w.Kind, w.WindowMinutes, expected.Kind, minutes)
		}
		if (w.UsedPercent == nil) != (expected.UsedRatio == nil) ||
			w.UsedPercent != nil && math.Abs(*w.UsedPercent/100-*expected.UsedRatio) > 1e-12 {
			t.Errorf("window %d: Go ratio = %v, Token Monitor = %v", i, ratioJSON(w.UsedPercent, 100), ratioJSON(expected.UsedRatio, 1))
		}
		if (w.ResetsAt == nil) != (expected.Reset == nil) || w.ResetsAt != nil && !w.ResetsAt.Equal(*expected.Reset) {
			t.Errorf("window %d: Go reset = %v, want %v", i, w.ResetsAt, expected.Reset)
		}
	}
}

func ratioJSON(value *float64, scale float64) any {
	if value == nil {
		return nil
	}
	return *value / scale
}
