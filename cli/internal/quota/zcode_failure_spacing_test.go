// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// #2592 point 2: after a timeout the configured Z.ai routes wait 10, 20, 40, then 60 minutes (the reader's own
// state and docs/readers/zai.md). The dispatcher reserved a flat 30 minutes on top, so one timeout after a good
// read cost half an hour. The 10-minute read cadence is the lower bound: nothing is read more often than after a
// good answer.
func TestZCodeConfiguredRouteWaitsItsOwnTimeoutSpacing(t *testing.T) {
	isolateHome(t)
	t.Setenv("Z_AI_API_KEY", "")
	t.Setenv("MODELPLAN_HISTORY", "off")
	t.Cleanup(lcRestart)
	home, _ := os.UserHomeDir()
	writeZCodeProviders(t, home, zcodeTemplateProvider)
	at := time.Now().UTC().Truncate(time.Second).Add(-6 * time.Hour)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(b861Quota(at))) }))
	t.Cleanup(server.Close)
	useClient(t, server, "api.z.ai")
	fault := lcHTTPFaults(t)
	cache := t.TempDir()
	paths := func() Paths { return ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture()) }
	read := func(step string, mode lcFault, want time.Duration) {
		t.Helper()
		fault(mode)
		lcElapse()
		_ = ExecuteScopeRefresh(context.Background(), paths(), consent.ScopeZaiAccountUsageAPIKey, at)
		if s := loadZaiConfigState(cache); !s.AttemptAt.Equal(at) {
			t.Fatalf("%s: no read at its deadline", step)
		}
		plan, err := PlanScopeRefresh(paths(), consent.ScopeZaiAccountUsageAPIKey, at.Add(time.Second))
		if err != nil || !plan.Admitted || !plan.BudgetKnown {
			t.Fatalf("%s: plan %+v, %v", step, plan, err)
		}
		if got := plan.At.Sub(at); got != want {
			t.Fatalf("%s: next automatic read after %v, want %v", step, got, want)
		}
		if NativeDue(paths(), at.Add(want-time.Second)) || !NativeDue(paths(), at.Add(want)) {
			t.Fatalf("%s: the dispatcher does not follow the planned time", step)
		}
		at = at.Add(want)
	}
	read("good", "", NativeEvery)
	read("first timeout", lcTimeout, 10*time.Minute)
	read("second timeout", lcTimeout, 20*time.Minute)
	read("third timeout", lcTimeout, 40*time.Minute)
	read("fourth timeout", lcTimeout, time.Hour)
	read("recovered", "", NativeEvery)
	read("refused key", lcHTTP401, nativeRetryAfter) // a refusal is no transient failure: it keeps the longer wait
}
