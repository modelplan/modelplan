package quota

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// stubClaudeManaged replaces the Claude read with one fixed outcome and counts the calls.
func stubClaudeManaged(t *testing.T, calls *int, read func(context.Context, readerContext) readerOutcome) {
	t.Helper()
	old := claudeAccountReader.Managed
	claudeAccountReader.Managed = func(ctx context.Context, _ *http.Client, r readerContext) readerOutcome {
		*calls++
		return read(ctx, r)
	}
	t.Cleanup(func() { claudeAccountReader.Managed = old })
}

func claudeOKOutcome(r readerContext) readerOutcome {
	return readerOutcome{Entry: readerEntry{Status: "ok", Account: &Account{Source: "claude-code", ObservedAt: r.Now}}}
}

func claudeStillValid(p Paths, valid func() bool) {
	g := p.ReaderAccess.Grants["claude"]
	g.StillValid = valid
	p.ReaderAccess.Grants["claude"] = g
}

// Invariant: a consent change that lands inside the read leaves no wait for the re-admitted tool, whatever it stops;
// a wait the provider asked for and the wait after a real failure stay.
func TestConsentChangeInsideManagedRead(t *testing.T) {
	failure := func(code string, retryAfter time.Duration) func(context.Context, readerContext) readerOutcome {
		return func(_ context.Context, r readerContext) readerOutcome {
			out := readerOutcome{Entry: readerEntry{Status: "error", ErrorCode: code}}
			if retryAfter > 0 {
				out.RetryAfter = r.Now.Add(retryAfter)
			}
			return out
		}
	}
	for _, c := range []struct {
		name  string
		read  func(context.Context, readerContext) readerOutcome
		calls int           // after the retry at the same clock
		wait  time.Duration // the least wait left in the reader-attempt file
	}{
		{"a good answer", func(_ context.Context, r readerContext) readerOutcome { return claudeOKOutcome(r) }, 2, 0},
		{"stopped by the change", failure("consent_required", 0), 2, 0},
		{"429", failure("http_429", 0), 1, 5 * time.Minute},
		{"429 with Retry-After", failure("http_429", time.Hour), 1, time.Hour},
		{"503 with Retry-After", failure("http_5xx", time.Hour), 1, time.Hour},
		{"refused login", failure("http_401", 0), 1, 5 * time.Minute},
	} {
		t.Run(c.name, func(t *testing.T) {
			p := claudeTestPaths(t)
			allowed, calls := true, 0
			claudeStillValid(p, func() bool { return allowed })
			stubClaudeManaged(t, &calls, func(ctx context.Context, r readerContext) readerOutcome {
				if calls == 1 {
					allowed = false
				}
				return c.read(ctx, r)
			})
			if err := refreshManaged(context.Background(), p, "claude", claudeTestNow); err == nil {
				t.Fatal("a reading of a withdrawn grant was published")
			}
			_ = refreshManaged(context.Background(), p, "claude", claudeTestNow)
			if calls != 1 {
				t.Fatal("a revoked tool was read")
			}
			allowed = true
			if due := managedDue(p, "claude", claudeTestNow); due != (c.calls == 2) {
				t.Fatalf("re-admitted tool due = %v", due)
			}
			attempt, err := readReaderAttempt(p.Cache, "claude")
			if err != nil || c.wait > 0 && attempt.NextAttemptAt.Before(claudeTestNow.Add(c.wait)) {
				t.Fatalf("the wait was shortened: %+v %v", attempt, err)
			}
			_ = refreshManaged(context.Background(), p, "claude", claudeTestNow)
			if calls != c.calls {
				t.Fatalf("%d reads, want %d", calls, c.calls)
			}
		})
	}
}

// The change lands at every consent check of the read in turn (before the dispatch, after the answer, before the
// publication): the re-admitted tool is read at once each time.
func TestConsentChangeAtEveryManagedCheckLeavesNoWait(t *testing.T) {
	stopped := 0
	for at := 1; ; at++ {
		p := claudeTestPaths(t)
		checks, calls, armed := 0, 0, true
		claudeStillValid(p, func() bool {
			if armed {
				checks++
				return checks < at
			}
			return true
		})
		stubClaudeManaged(t, &calls, func(_ context.Context, r readerContext) readerOutcome { return claudeOKOutcome(r) })
		err := refreshManaged(context.Background(), p, "claude", claudeTestNow)
		if err == nil {
			break // no check left to fail
		}
		stopped++
		armed = false
		if err := refreshManaged(context.Background(), p, "claude", claudeTestNow); err != nil {
			t.Fatalf("change at check %d: retry: %v", at, err)
		}
		if s, err := loadReaderState(p.Cache, "claude"); err != nil || len(s.Entries) != 1 {
			t.Fatalf("change at check %d left a wait: %v %+v", at, err, s)
		}
	}
	if stopped < 4 { // admission, before the dispatch, after the answer, before the publication
		t.Fatalf("only %d checks exercised", stopped)
	}
}

// A read admitted early, ahead of a failure's back-off, spends that back-off: discarding it must not bring it back.
func TestConsentChangeInsideEarlyReadLeavesNoBackoff(t *testing.T) {
	p := claudeTestPaths(t)
	allowed, calls := true, 0
	claudeStillValid(p, func() bool { return allowed })
	stubClaudeManaged(t, &calls, func(_ context.Context, r readerContext) readerOutcome {
		switch calls {
		case 1:
			return readerOutcome{Entry: readerEntry{Status: "error", ErrorCode: "http_401"}}
		case 2:
			allowed = false
		}
		return claudeOKOutcome(r)
	})
	_ = refreshManaged(context.Background(), p, "claude", claudeTestNow)
	g := p.ReaderAccess.Grants["claude"]
	g.Generation = "synthetic-grant-2"
	p.ReaderAccess.Grants["claude"] = g
	early := claudeTestNow.Add(6 * time.Minute) // past the floor, inside the ten-minute back-off
	if err := refreshManaged(context.Background(), p, "claude", early); err == nil || calls != 2 {
		t.Fatalf("the early read was not stopped: %v, %d reads", err, calls)
	}
	allowed = true
	if err := refreshManaged(context.Background(), p, "claude", early); err != nil || calls != 3 {
		t.Fatalf("the discarded early read left a wait: %v, %d reads", err, calls)
	}
}

// twoKeyRefresh runs one native refresh of two entered-key providers. change runs inside a request: during the
// first one, or during the second one, which is after the first provider's own checks.
func twoKeyRefresh(t *testing.T, firstStatus int, change func(p Paths, request int, first string)) (Paths, time.Time, func() map[string]int, error) {
	t.Helper()
	isolateHome(t)
	p := nativePaths(t)
	var requests atomic.Int32
	var first atomic.Value
	counts := map[string]*atomic.Int32{"zai": {}, "opencodego": {}}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		provider, body := "zai", zaiOKBody
		if r.Host == "opencode.ai" || r.URL.Path != "/api/monitor/usage/quota/limit" {
			provider, body = "opencodego", goOKBody
		}
		counts[provider].Add(1)
		n := int(requests.Add(1))
		if n == 1 {
			first.Store(provider)
		}
		if n <= 2 {
			change(p, n, first.Load().(string))
		}
		if n == 1 && firstStatus != http.StatusOK {
			if firstStatus == http.StatusServiceUnavailable {
				w.Header().Set("Retry-After", "3600")
			}
			w.WriteHeader(firstStatus)
			return
		}
		w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	useClient(t, srv, "api.z.ai", "opencode.ai")
	d529Set(t, []string{consent.ScopeOpenCodeGoAccountUsageAPIKey, consent.ScopeZaiAccountUsageAPIKey}, nil)
	if err := SetManualKey(p.Cache, "zai", fakeZaiKey, "global"); err != nil {
		t.Fatal(err)
	}
	if err := SetManualKey(p.Cache, "opencodego", fakeGoKey, ""); err != nil {
		t.Fatal(err)
	}
	for _, provider := range []string{"zai", "opencodego"} {
		if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: provider, Backend: BackendNative, Enabled: true}); err != nil {
			t.Fatal(err)
		}
	}
	now := time.Now().Add(time.Hour)
	refreshErr := RefreshNative(context.Background(), p, now)
	if requests.Load() == 0 {
		t.Fatal("nothing was read")
	}
	return p, now, func() map[string]int {
		return map[string]int{"zai": int(counts["zai"].Load()), "opencodego": int(counts["opencodego"].Load()), first.Load().(string) + " (first)": int(counts[first.Load().(string)].Load())}
	}, refreshErr
}

// A key replaced after its provider's own check is dropped by the publication, which itself succeeds. The dropped
// reading leaves no wait; the other provider's published reading keeps its interval; a 429 stays.
func TestKeyReplacedBeforePublicationLeavesNoWait(t *testing.T) {
	for _, c := range []struct {
		name   string
		status int
		want   int
	}{{"good reading", 200, 2}, {"429", 429, 1}} {
		t.Run(c.name, func(t *testing.T) {
			changed := ""
			p, now, counts, _ := twoKeyRefresh(t, c.status, func(p Paths, request int, first string) {
				if request != 2 {
					return
				}
				changed = first
				region := ""
				if first == "zai" {
					region = "global"
				}
				if err := SetManualKey(p.Cache, first, "replacement-key", region); err != nil {
					t.Error(err)
				}
			})
			if changed == "" {
				t.Fatal("the key was not replaced during the second provider's read")
			}
			if err := RefreshNative(context.Background(), p, now); err != nil {
				t.Fatal(err)
			}
			got := counts()
			if got[changed] != c.want {
				t.Fatalf("%s: %d requests, want %d (%v)", changed, got[changed], c.want, got)
			}
			if got["zai"]+got["opencodego"]-got[changed] != 1 {
				t.Fatalf("the published reading lost its interval: %v", got)
			}
		})
	}
}

// Consent changing during the first provider's request stops the refresh before the second one, so the publication is
// never reached: the first reading is gone all the same and leaves no wait.
func TestConsentChangeBetweenProvidersLeavesNoWait(t *testing.T) {
	p, now, counts, _ := twoKeyRefresh(t, 200, func(_ Paths, request int, _ string) {
		if request == 1 {
			d529Set(t, []string{consent.ScopeKiroRuntimeUsage}, nil)
		}
	})
	if got := counts(); got["zai"]+got["opencodego"] != 1 {
		t.Fatalf("the refresh went on after the consent change: %v", got)
	}
	if err := RefreshNative(context.Background(), p, now); err != nil {
		t.Fatal(err)
	}
	if got := counts(); got["zai"]+got["opencodego"] != 3 {
		t.Fatalf("the stopped refresh left a wait: %v", got)
	}
}

func TestOpenCodeGoKeyReplacementKeepsRetryAfter(t *testing.T) {
	for _, timing := range []struct {
		name    string
		request int
	}{{"in flight", 1}, {"before publication", 2}} {
		t.Run(timing.name, func(t *testing.T) {
			p, now, counts, err := twoKeyRefresh(t, http.StatusServiceUnavailable, func(p Paths, request int, first string) {
				if request != timing.request {
					return
				}
				if first != "opencodego" {
					t.Error("expected OpenCode Go to be the first provider")
					return
				}
				if err := SetManualKey(p.Cache, first, "replacement-key", ""); err != nil {
					t.Error(err)
				}
			})
			if err != nil || counts()["opencodego"] != 1 || counts()["zai"] != 1 {
				t.Fatalf("initial refresh: %v, requests %v", err, counts())
			}
			deadline := now.Add(time.Hour)
			for _, check := range []struct {
				at   time.Time
				want int
			}{{now, 1}, {deadline.Add(-time.Second), 1}, {deadline, 2}} {
				if err := RefreshNative(context.Background(), p, check.at); err != nil {
					t.Fatal(err)
				}
				if got := counts()["opencodego"]; got != check.want {
					t.Errorf("OpenCode Go calls at +%v: got %d, want %d", check.at.Sub(now), got, check.want)
				}
			}
		})
	}
}

func TestNativeKeyReplacementWhenConsentRefusesPublication(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		want   int
	}{{"401", http.StatusUnauthorized, 2}, {"429", http.StatusTooManyRequests, 1}} {
		t.Run(tc.name, func(t *testing.T) {
			p, now, counts, err := twoKeyRefresh(t, tc.status, func(p Paths, request int, first string) {
				if request != 2 {
					return
				}
				if first != "opencodego" {
					t.Error("expected OpenCode Go to be the first provider")
					return
				}
				if err := SetManualKey(p.Cache, first, "replacement-key", ""); err != nil {
					t.Error(err)
				}
				d529Set(t, []string{consent.ScopeKiroRuntimeUsage}, nil)
			})
			if !errors.Is(err, consent.ErrChanged) || counts()["opencodego"] != 1 || counts()["zai"] != 1 {
				t.Fatalf("expected publication to refuse the two reads: %v, requests %v", err, counts())
			}
			if err := RefreshNative(context.Background(), p, now); err != nil {
				t.Fatal(err)
			}
			if got := counts()["opencodego"]; got != tc.want {
				t.Fatalf("OpenCode Go calls after key replacement: got %d, want %d", got, tc.want)
			}
		})
	}
}

// The guards of release and the decision of keeps, one row each.
func TestReadingLeaseGuards(t *testing.T) {
	now := time.Now().UTC()
	held := now.Add(5 * time.Minute)
	discarded := readingEnd{consentChanged: true}
	until := now.Add(time.Minute)
	for _, c := range []struct {
		name   string
		end    readingEnd
		before func(cache string) error // what else happens to the file before the read settles
		want   bool
	}{
		{"consent changed", discarded, nil, true},
		{"a newer reservation", discarded, func(cache string) error {
			return setReaderAttempt(cache, "claude", held.Add(time.Minute))
		}, false},
		{"an earlier reservation by another read", discarded, func(cache string) error {
			return setReaderAttempt(cache, "claude", held.Add(-time.Minute))
		}, false},
		{"a future ServerUntil", discarded, func(cache string) error {
			return writeReaderAttempt(cache, "claude", readerAttempt{SchemaVersion: 1, NextAttemptAt: held, ServerUntil: &until})
		}, false},
		{"a past ServerUntil", discarded, func(cache string) error {
			past := now.Add(-time.Minute)
			return writeReaderAttempt(cache, "claude", readerAttempt{SchemaVersion: 1, NextAttemptAt: held, ServerUntil: &past})
		}, true},
		{"an unreadable file", discarded, func(cache string) error {
			return os.WriteFile(readerAttemptPath(cache, "claude"), []byte("{"), 0o600)
		}, false},
		{"published", readingEnd{published: true, consentChanged: true}, nil, false},
		{"nothing changed", readingEnd{}, nil, false},
		{"server wait, consent changed", readingEnd{consentChanged: true, serverWait: true}, nil, false},
		{"server wait, key changed", readingEnd{keyChanged: true, serverWait: true}, nil, false},
		{"failure, consent changed", readingEnd{consentChanged: true, failed: true}, nil, false},
		{"failure, key changed", readingEnd{keyChanged: true, failed: true}, nil, true},
	} {
		t.Run(c.name, func(t *testing.T) {
			cache := t.TempDir()
			lease := leaseReading(cache, "claude", now)
			if err := reserveReaderAttempt(cache, "claude", held); err != nil {
				t.Fatal(err)
			}
			lease.hold()
			if c.before != nil {
				if err := c.before(cache); err != nil {
					t.Fatal(err)
				}
			}
			before, _ := os.ReadFile(readerAttemptPath(cache, "claude"))
			if got := lease.settle(c.end); got != c.want {
				t.Fatalf("given back = %v, want %v", got, c.want)
			}
			after, _ := os.ReadFile(readerAttemptPath(cache, "claude"))
			if !c.want && !reflect.DeepEqual(before, after) {
				t.Fatalf("a kept reservation was rewritten: %s -> %s", before, after)
			}
			if c.want && !readerAttemptDue(cache, "claude", now) {
				t.Fatal("given back but not due")
			}
		})
	}
}
