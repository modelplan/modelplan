// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

func b6ZaiKeyPaths(t *testing.T) Paths {
	t.Helper()
	isolateHome(t)
	t.Setenv("Z_AI_API_KEY", fakeZaiKey)
	writeLegacyConsent(t, `"zai":{"allowed":true,`+legacyAt+`,"readerId":"native:zai","backend":"native","keyEnv":"Z_AI_API_KEY"}`)
	return ProductionPathsWithAdmission(t.TempDir(), "1.0.0", consent.Capture())
}

func TestB6Owner1AdmittedZaiWithoutTypedSourceNamesTheDeferral(t *testing.T) {
	p := b6ZaiKeyPaths(t)
	now := time.Now().UTC()
	before := diagnosticRow(t, ReaderDiagnostics(p, now), "zai")
	if before.Admitted != "yes" || before.Beta || before.Windows != 0 || before.Last != "unknown" || before.State != "unavailable:not_read" {
		t.Fatalf("expected the badcase shape before refresh: %+v", before)
	}
	lock := filepath.Join(p.Cache, "observed", "native.lock")
	if err := os.MkdirAll(filepath.Dir(lock), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(lock, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	_ = RefreshReaderDiagnostics(context.Background(), p, now)
	after := diagnosticRow(t, ReaderDiagnostics(p, now), "zai")
	if before.Cause != "not_read" || after.Cause != "refresh_deferred" || after.NextRetry == "" {
		t.Fatalf("named states for the two owner captures: before %+v, after %+v", before, after)
	}
	for _, pair := range []struct {
		row    ReaderDiagnostic
		result string
	}{{before, "not_read"}, {after, "refresh_deferred"}} {
		checkB6ZaiRefresh(t, pair.row, "detected-key", pair.result, false)
	}
	if _, source, _ := zcodeReport(t, p.Cache, now); source.Status != "reader_busy" {
		t.Fatalf("widget source lost the deferral: %+v", source)
	}
}

func TestB6Owner1QuotaSuccessSurvivesAttemptFinalizationFailure(t *testing.T) {
	p := b6ZaiKeyPaths(t)
	now := time.Now().UTC().Truncate(time.Second)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		// The reservation existed when the request was admitted; its final update hits a write failure.
		if err := os.Remove(readerAttemptPath(p.Cache, "zai")); err != nil {
			t.Error(err)
		}
		if err := os.Mkdir(readerAttemptPath(p.Cache, "zai"), 0o700); err != nil {
			t.Error(err)
		}
		_, _ = w.Write([]byte(b861Quota(now)))
	}))
	t.Cleanup(server.Close)
	useClient(t, server, "api.z.ai")
	t.Cleanup(lcRestart)
	if err := ExecuteScopeRefresh(context.Background(), p, consent.ScopeZaiAccountUsageAPIKey, now); err == nil {
		t.Fatal("lost budget update was not reported")
	}
	if a := zcodeAccount(ReadPermitted(p, now.Add(time.Second))); a == nil || len(a.Windows) == 0 || !a.ObservedAt.Equal(now) {
		t.Fatalf("the completed quota result was not published: %+v", a)
	}
}

func TestB6Owner1ZaiReadResultClassAndRetention(t *testing.T) {
	for _, test := range []struct {
		status int
		body   string
		code   string
	}{
		{http.StatusUnauthorized, `{}`, "http_401"},
		{http.StatusForbidden, `{}`, "http_403"},
		{http.StatusTooManyRequests, `{}`, "http_429"},
		{http.StatusOK, `{"success":true,"code":200,"data":{"limits":[]}}`, "no_limits"},
		{http.StatusOK, `{"broken"`, "parse_error"},
		{0, "", "timeout"},
	} {
		t.Run(test.code, func(t *testing.T) {
			p := b6ZaiKeyPaths(t)
			at := time.Now().UTC().Truncate(time.Second)
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				if calls.Add(1) == 1 {
					_, _ = w.Write([]byte(b861Quota(at)))
					return
				}
				w.WriteHeader(test.status)
				_, _ = w.Write([]byte(test.body))
			}))
			t.Cleanup(server.Close)
			useClient(t, server, "api.z.ai")
			fault := lcHTTPFaults(t)
			t.Cleanup(lcRestart)
			if err := ExecuteScopeRefresh(context.Background(), p, consent.ScopeZaiAccountUsageAPIKey, at); err != nil {
				t.Fatal(err)
			}
			if test.code == "timeout" {
				fault(lcTimeout)
			}
			if err := ExecuteScopeRefresh(context.Background(), p, consent.ScopeZaiAccountUsageAPIKey, at.Add(NativeEvery)); err != nil {
				t.Fatal(err)
			}
			now := at.Add(NativeEvery + time.Second)
			row := diagnosticRow(t, ReaderDiagnostics(p, now), "zai")
			if row.Cause != test.code {
				t.Fatalf("cause = %q, want %q", row.Cause, test.code)
			}
			checkB6ZaiRefresh(t, row, "detected-key", test.code, true)
			report := ReadPermitted(p, now)
			source, _ := zaiSource(report)
			if a := zcodeAccount(report); a == nil || !a.retained || !a.ObservedAt.Equal(at) || source.ErrorCode != test.code {
				t.Fatalf("lost reading or cause at the display boundary: %+v, %+v", a, source)
			}
		})
	}
}

func TestB6Owner1SavedLoginSeparatesProviderResponseFromSignInGuidance(t *testing.T) {
	isolateHome(t)
	t.Setenv("Z_AI_API_KEY", "")
	home, _ := os.UserHomeDir()
	writeZCodeLogin(t, home, zcodeFixture{family: "zai", kind: "individual-coding-plan", accountKey: true})
	grantZCodeLogin(t)
	grantZCodeKeychain(t, "allow")
	newZCodeServer(t, "{}", http.StatusForbidden, "api.z.ai")
	cache := t.TempDir()
	p := ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
	at := time.Now().UTC()
	if err := ExecuteScopeRefresh(context.Background(), p, consent.ScopeZaiAccountUsageSavedLogin, at); err != nil {
		t.Fatal(err)
	}
	_, src, diags := zcodeReport(t, cache, at.Add(time.Second))
	if src.ErrorCode != "login_expired" {
		t.Fatalf("expected actionable saved-login cause, got %+v", src)
	}
	checkB6ZaiRefresh(t, diagnosticRow(t, diags, "zai"), "saved-login", "http_403", true)
}

func checkB6ZaiRefresh(t *testing.T, row ReaderDiagnostic, source, result string, dispatched bool) {
	t.Helper()
	r := row.Refresh
	if r == nil || r.Source != source || r.Result != result || r.Dispatched == nil || *r.Dispatched != dispatched {
		t.Fatalf("refresh = %+v, want source=%q result=%q dispatched=%t", r, source, result, dispatched)
	}
}
