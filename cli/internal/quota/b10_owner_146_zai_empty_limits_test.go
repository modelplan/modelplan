// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// b10-owner-146 (test build 10): the ZCode card flipped to "no usage windows" roughly hourly and
// recovered 1-10 minutes later. The quota endpoint answered HTTP 200 and success with no usable
// limit entry (an empty "limits" array, or only kinds this reader does not know); parseZai took
// that as a good reading with zero windows and the row said "empty" over the last good reading.
//
// Reference: Pulse@fd98328 Sources/Pulse/Providers/ZaiUsageService.swift (no windows ->
// .unavailable(.noLimitsReported)) and Sources/Pulse/Usage/UsageCache.swift (an unavailable answer
// serves the banked reading, stale); CodexBar@7447bc7 zai.js keeps no reading (shows a bare line),
// so Pulse is the model. The recorded shapes carry no keys.

var emptyLimitsShapes = map[string]string{
	"empty array":        `{"code":200,"msg":"success","success":true,"data":{"limits":[],"level":"pro"}}`,
	"only unknown kinds": `{"code":200,"msg":"success","success":true,"data":{"limits":[{"type":"SOMETHING_NEW","unit":3,"number":5,"percentage":10}],"level":"pro"}}`,
}

func TestIssue3906MCPRemainingWithoutTotal(t *testing.T) {
	for _, tc := range []struct {
		field string
		want  float64
	}{
		{`"remaining":0,`, 100},
		{"", 70},
	} {
		raw := `{"code":200,"success":true,"data":{"limits":[{` + tc.field + `"type":"TIME_LIMIT","number":1,"unit":5,"percentage":70}]}}`
		e := (zaiAdapter{}).ParseWindows([]byte(raw), time.Now())
		if len(e.Windows) != 1 || e.Windows[0].UsedPercent == nil {
			t.Fatal(e)
		}
		w := e.Windows[0]
		if *w.UsedPercent != tc.want || (w.MCPRemaining == nil) != (tc.field == "") {
			t.Errorf("%s used = %v, remaining = %v", tc.field, *w.UsedPercent, w.MCPRemaining)
		}
	}
}

func TestParseZaiNoUsableLimitsIsAFailureNotAReading(t *testing.T) {
	for name, body := range emptyLimitsShapes {
		t.Run(name, func(t *testing.T) {
			e := zaiParse(t, body)
			if e.Status == "ok" || len(e.Windows) != 0 || e.ErrorCode != zaiNoLimitsCode {
				t.Fatalf("entry %+v, want an error coded %s", e, zaiNoLimitsCode)
			}
			if !readingSurvivesFailure(e.ErrorCode) {
				t.Fatal("an empty answer must not clear the last good reading")
			}
		})
	}
}

func TestEmptyLimitsAfterGoodReadingKeepsTheReadingStale(t *testing.T) {
	isolateHome(t)
	t.Setenv("Z_AI_API_KEY", "")
	t.Setenv("MODELPLAN_HISTORY", "off")
	home, _ := os.UserHomeDir()
	writeZCodeProviders(t, home, zcodeTemplateProvider)
	t0 := time.Now().UTC().Truncate(time.Second).Add(-2 * time.Hour)
	var empty atomic.Bool
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if empty.Load() {
			_, _ = w.Write([]byte(emptyLimitsShapes["empty array"]))
			return
		}
		_, _ = w.Write([]byte(b861Quota(t0)))
	}))
	t.Cleanup(server.Close)
	useClient(t, server, "api.z.ai")
	t.Cleanup(lcRestart)
	cache := t.TempDir()
	read := func(at time.Time) {
		t.Helper()
		lcElapse()
		p := ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
		if err := ExecuteScopeRefresh(context.Background(), p, consent.ScopeZaiAccountUsageAPIKey, at); err != nil {
			t.Fatal(err)
		}
	}
	read(t0)
	if a := zcodeAccount(func() Report { r, _, _ := zcodeReport(t, cache, t0.Add(time.Minute)); return r }()); a == nil || len(a.Windows) == 0 {
		t.Fatalf("no good reading to start from: %+v", a)
	}

	empty.Store(true)
	// The failed-read retry for an empty answer is short while the kept reading is young.
	at := t0.Add(NativeEvery)
	read(at)
	r, s, _ := zcodeReport(t, cache, at.Add(time.Minute))
	a := zcodeAccount(r)
	if s.Status == "empty" || a == nil || len(a.Windows) == 0 || !a.retained || !a.ObservedAt.Equal(t0) {
		t.Fatalf("source %+v account %+v: the last reading must stay, marked retained", s, a)
	}
	if next, err := loadReaderAttempt(cache, "zai"); err != nil || next.After(at.Add(zaiEmptyRetry)) {
		t.Fatalf("next read reserved at %s (err %v), want within %s of the empty answer", next, err, zaiEmptyRetry)
	}
	calls.Store(0)
	read(at.Add(zaiEmptyRetry))
	if calls.Load() == 0 {
		t.Fatalf("an empty answer is retried after %s, not the 30-minute failure back-off", zaiEmptyRetry)
	}

	empty.Store(false)
	read(at.Add(2 * zaiEmptyRetry))
	r, s, _ = zcodeReport(t, cache, at.Add(2*zaiEmptyRetry+time.Minute))
	if a := zcodeAccount(r); s.Status != "ok" || a == nil || a.retained || len(a.Windows) == 0 {
		t.Fatalf("recovery: source %+v account %+v", s, a)
	}
}
