// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"os"
	"reflect"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

func TestCursorScopeRefreshRequiresSavedLogin(t *testing.T) {
	const scope = consent.ScopeCursorAccountUsageSavedLogin
	for _, tc := range []struct {
		name, grant string
		want        bool
	}{
		{"saved login alone", scope, true},
		{"local history alone", consent.ScopeCursorLocalHistory, false},
		{"no grant", "", false},
	} {
		state := consent.Empty()
		state.RequireConsent = true
		if tc.grant != "" {
			state.Scopes[tc.grant] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		}
		if got := adapterAllowsScopeRefresh(Paths{}, toolid.Cursor, scope, state, consent.Automatic); got != tc.want {
			t.Errorf("cursor.saved_login with %s: allowed = %v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestCursorAdapterParsesPlanAndPeriod(t *testing.T) {
	plan, err := os.ReadFile("testdata/cursor/merged-plan.json")
	if err != nil {
		t.Fatal(err)
	}
	usage, err := os.ReadFile("testdata/cursor/period-usage.json")
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(map[string]json.RawMessage{"plan": plan, "usage": usage})
	if err != nil {
		t.Fatal(err)
	}
	name, details := parseCursorPlan(plan)
	windows, ok := parseCursorPeriod(usage, details, cursorNow)
	got := (cursorAdapter{}).ParseWindows(raw, cursorNow)
	if !ok || got.Status != "ok" || got.Plan != name || !reflect.DeepEqual(got.Windows, windows) {
		t.Fatalf("adapter reading %+v, want plan %q and windows %+v", got, name, windows)
	}
}
