// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// A06 (audit 2026-12-08): the Start Plan saved-login route (billing balance) took an empty
// "balances" array as a good reading with zero windows and replaced the last good reading, the
// failure #1602 fixed for the quota-limit route. Same rule here: no usable window is
// no_limits, the kept reading stays (retained) and recovery replaces it.
// Reference: none new; the behaviour ported in #1602 (Pulse@fd98328 ZaiUsageService.swift).

var zcodeEmptyBalances = map[string]string{
	"empty array":      `{"code":200,"data":{"plans":[{"name":"ZCode Start Plan","status":"active"}],"balances":[]}}`,
	"only unusable":    `{"code":200,"data":{"plans":[],"balances":[{"entitlement_id":"e1","show_name":"GLM-5.3"}]}}`,
	"success no array": `{"code":200,"data":{"plans":[]}}`,
}

func TestIssue3906StartPlanExpiredGrant(t *testing.T) {
	var r zcodeBillingResponse
	if err := json.Unmarshal([]byte(`{"code":200,"data":{"balances":[
		{"show_name":"Model","period":"daily","total_units":100,"used_units":100,"expires_at":1800000000},
		{"show_name":"Model","period":"daily","total_units":100,"used_units":25,"period_end":1800086400}
	]}}`), &r); err != nil {
		t.Fatal(err)
	}
	e := parseZCodeBilling(r, time.Unix(1800000000, 0))
	if len(e.Windows) != 1 || e.Windows[0].UsedPercent == nil {
		t.Fatal(e)
	}
	w := e.Windows[0]
	if *w.UsedPercent != 25 || w.ResetsAt == nil || w.ResetsAt.Unix() != 1800086400 || w.WindowMinutes != 1440 {
		t.Errorf("used = %v, reset = %v, minutes = %d", *w.UsedPercent, w.ResetsAt, w.WindowMinutes)
	}
}

func TestParseZCodeBillingNoUsableBalancesIsAFailureNotAReading(t *testing.T) {
	now := time.Now().UTC()
	for name, body := range zcodeEmptyBalances {
		t.Run(name, func(t *testing.T) {
			var r zcodeBillingResponse
			if err := json.Unmarshal([]byte(body), &r); err != nil {
				t.Fatal(err)
			}
			e := parseZCodeBilling(r, now)
			if e.Status == "ok" || len(e.Windows) != 0 || e.ErrorCode != zaiNoLimitsCode {
				t.Fatalf("entry %+v, want an error coded %s", e, zaiNoLimitsCode)
			}
			if !readingSurvivesFailure(e.ErrorCode) {
				t.Fatal("an empty answer must not clear the last good reading")
			}
		})
	}
}

func TestStartPlanEmptyBalancesAfterGoodReadingKeepsTheReadingStale(t *testing.T) {
	isolateHome(t)
	t.Setenv("Z_AI_API_KEY", "")
	t.Setenv("MODELPLAN_HISTORY", "off")
	home, _ := os.UserHomeDir()
	writeZCodeLogin(t, home, zcodeFixture{family: "zai", kind: "start-plan", jwt: zcodeTestJWT(time.Now().Add(6 * time.Hour)), deviceMid: true})
	good := `{"code":200,"data":{"plans":[{"name":"ZCode Start Plan","status":"active","plan_id":"p1","entitlements":[{"entitlement_id":"e1","period":"daily"}]}],
	 "balances":[{"entitlement_id":"e1","plan_id":"p1","show_name":"GLM-5.3","total_units":1000,"used_units":250,"remaining_units":750,"expires_at":` + jsonInt(time.Now().Add(12*time.Hour).Unix()) + `}]}}`
	var empty atomic.Bool
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if empty.Load() {
			_, _ = w.Write([]byte(zcodeEmptyBalances["empty array"]))
			return
		}
		_, _ = w.Write([]byte(good))
	}))
	t.Cleanup(server.Close)
	useClient(t, server, "zcode.z.ai")
	t.Cleanup(lcRestart)
	grantZCodeKeychain(t, "allow")
	t0 := time.Now().UTC().Truncate(time.Second)
	cache := t.TempDir()
	read := func(at time.Time) {
		t.Helper()
		lcElapse()
		p := ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
		if err := ExecuteScopeRefresh(context.Background(), p, consent.ScopeZaiAccountUsageSavedLogin, at); err != nil {
			t.Fatal(err)
		}
	}
	read(t0)
	if a := zcodeAccount(func() Report { r, _, _ := zcodeReport(t, cache, t0.Add(time.Minute)); return r }()); a == nil || len(a.Windows) == 0 {
		t.Fatalf("no good reading to start from: %+v", a)
	}

	empty.Store(true)
	at := t0.Add(NativeEvery)
	read(at)
	r, s, _ := zcodeReport(t, cache, at.Add(time.Minute))
	a := zcodeAccount(r)
	if s.Status == "empty" || a == nil || len(a.Windows) == 0 || !a.retained || !a.ObservedAt.Equal(t0) {
		t.Fatalf("source %+v account %+v: the last reading must stay, marked retained", s, a)
	}
	calls.Store(0)
	read(at.Add(zaiEmptyRetry))
	if calls.Load() == 0 {
		t.Fatalf("an empty answer is retried after %s, not the failure back-off", zaiEmptyRetry)
	}

	empty.Store(false)
	read(at.Add(2 * zaiEmptyRetry))
	r, s, _ = zcodeReport(t, cache, at.Add(2*zaiEmptyRetry+time.Minute))
	if a := zcodeAccount(r); s.Status != "ok" || a == nil || a.retained || len(a.Windows) == 0 {
		t.Fatalf("recovery: source %+v account %+v", s, a)
	}
}
