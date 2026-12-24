// SPDX-License-Identifier: MIT

package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/queries"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/testenv"
	"github.com/modelplan/modelplan/cli/internal/usedprofile"
)

// enterUsedProfile writes one profile and points this test's environment at it.
func enterUsedProfile(t *testing.T, name string) *usedprofile.Profile {
	t.Helper()
	profile, err := usedprofile.Load(filepath.Join("../../..", usedprofile.Dir), name)
	if err != nil {
		t.Fatal(err)
	}
	testenv.IsolateHome(t)
	env, err := profile.Write(t.TempDir(), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	// Nothing of a developer's own setup may reach the profile.
	for _, name := range append([]string{"MODELPLAN_CACHE", "MODELPLAN_HISTORY", "MODELPLAN_READERS", "MODELPLAN_NATIVE",
		"MODELPLAN_GEMINI", "MODELPLAN_GEMINI_HOME", "GEMINI_CLI_HOME", "GROK_HOME", "GROK_AUTH_PATH", "MODELPLAN_KIRO"}, hostSessionHints...) {
		t.Setenv(name, "")
	}
	for name, value := range env {
		t.Setenv(name, value)
	}
	return profile
}

// readUsedRecords fills the engine's usage cache, as the earlier session's own read did.
func readUsedRecords(t *testing.T, profile *usedprofile.Profile) {
	t.Helper()
	cache := filepath.Join(os.Getenv("MODELPLAN_PROFILE_ROOT"), "engine", "cache")
	for _, expectation := range profile.Expect {
		if expectation.Surface != "usage" {
			continue
		}
		read := localusage.ProductionHistory(os.Getenv("HOME"), cache, expectation.Row, false, time.Now())
		if read.Availability != "ok" || len(read.Rows) == 0 {
			t.Fatalf("%s records: %+v", expectation.Row, read)
		}
	}
}

func usedProfileResult(t *testing.T, app *queryBinary, method string, params, into any) {
	t.Helper()
	reply := app.call(method, params)
	if reply["error"] != nil {
		t.Fatalf("%s: %s", method, reply["error"])
	}
	if err := json.Unmarshal(reply["result"], into); err != nil {
		t.Fatalf("%s: %v", method, err)
	}
}

// Every used profile, through the built command as the app runs it: Settings and the Deck read
// the rows, Glance and the widget read surfaces/query. The expected values are those of the state tables
// (issues #3016 and #3020), not of the current output.
func TestUsedProfilesThroughTheAppServer(t *testing.T) {
	// The expected states are those of a Linux run; on a Mac the readers would also turn to its Keychain.
	if runtime.GOOS != "linux" {
		t.Skip("used profiles run on Linux")
	}
	names, err := usedprofile.Names(filepath.Join("../../..", usedprofile.Dir))
	if err != nil {
		t.Fatal(err)
	}
	binary := buildAppBinary(t)
	for _, name := range names {
		t.Run(name, func(t *testing.T) {
			profile := enterUsedProfile(t, name)
			usage := slices.ContainsFunc(profile.Expect, func(e usedprofile.Expectation) bool { return e.Surface == "usage" })
			if usage {
				readUsedRecords(t, profile)
			}
			app := startQueryBinaryCapsArgs(t, binary, []string{"rows", "consent", "cockpit", appserver.CapabilityQuotaDisplayV1, appserver.CapabilityCockpitHistoryV1, queries.CapabilitySurfacesV1}, "--offline")
			var projected wire.Envelope[struct {
				Projection rows.Projection `json:"projection"`
			}]
			usedProfileResult(t, app, "rows/subscribe", map[string]any{}, &projected)
			var surfaces wire.Envelope[wire.Surfaces]
			usedProfileResult(t, app, "surfaces/query", wire.SurfacesQueryParams{Order: []string{}, Hidden: []string{}, Aliases: []wire.SurfaceAlias{},
				Basis: wire.SurfaceBasisRemaining, TimeZone: "UTC", GlanceSlots: 8}, &surfaces)
			views := usedprofile.Views{Projection: projected.Data.Projection, Surfaces: surfaces.Data, Now: time.Now()}
			// The cockpit answers only where something is allowed, so it is asked only where usage is expected.
			if usage {
				var cockpit wire.Envelope[wire.CockpitData]
				usedProfileResult(t, app, "cockpit/query", map[string]any{}, &cockpit)
				if cockpit.Data.History == nil {
					t.Fatal("cockpit/query carries no history")
				}
				views.History = cockpit.Data.History.ProviderHistory
			}
			if len(profile.Expect) == 0 {
				t.Fatal("a profile without expectations proves nothing")
			}
			for _, expectation := range profile.Expect {
				// What the engine does over several reads is counted by the engine tests.
				if expectation.Surface == "engine" {
					continue
				}
				got, err := views.Observe(expectation)
				if err != nil {
					t.Error(err)
					continue
				}
				wrong, waiting := expectation.Check(got)
				for _, line := range wrong {
					t.Error(line)
				}
				for _, line := range waiting {
					t.Log(line)
				}
			}
		})
	}
}
