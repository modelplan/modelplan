// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// The rule of #3219 on its own; read_again_journey_test.go drives it for each tool.
func TestReadAgainRule(t *testing.T) {
	last := now
	next, floor := last.Add(30*time.Minute), last.Add(readerFloor)
	hold := last.Add(time.Hour)
	for _, c := range []struct {
		name         string
		next, last   time.Time
		code         string
		returned     time.Time
		signIn       bool
		server       *time.Time
		auto, manual time.Time
		early        bool
	}{
		{"nothing happened", next, last, "network", time.Time{}, false, nil, next, floor, false},
		{"the network returned", next, last, "network", last.Add(time.Second), false, nil, floor, floor, true},
		{"after a timeout", next, last, "timeout", last.Add(time.Second), false, nil, floor, floor, true},
		{"a response before the attempt", next, last, "network", last.Add(-time.Second), false, nil, next, floor, false},
		{"a response at the same instant", next, last, "timeout", last, false, nil, next, floor, false},
		{"a response during Retry-After", next, last, "timeout", last.Add(time.Second), false, &hold, hold, hold, true},
		{"another failure", next, last, "http_5xx", last.Add(time.Second), false, nil, next, floor, false},
		{"after a good read", next, last, "", last.Add(time.Second), false, nil, next, floor, false},
		{"a new sign-in", next, last, "login_expired", time.Time{}, true, nil, floor, floor, true},
		{"a Retry-After outlasts everything", next, last, "network", last.Add(time.Second), true, &hold, hold, hold, true},
		{"a wait shorter than the floor", last.Add(time.Minute), last, "network", last.Add(time.Second), true, nil, last.Add(time.Minute), last.Add(time.Minute), true},
		{"an attempt without a time", next, time.Time{}, "network", last.Add(time.Second), true, nil, next, next, false},
	} {
		d := Paths{NetworkReturnedAt: c.returned}.readAgain(c.next, c.last, c.code, c.signIn, c.server)
		if !d.auto.Equal(c.auto) || !d.manual.Equal(c.manual) || d.early != c.early {
			t.Errorf("%s: automatic %v, requested %v after the attempt, early %v; want %v, %v", c.name, d.auto.Sub(last), d.manual.Sub(last), d.early, c.auto.Sub(last), c.manual.Sub(last))
		}
	}
}

// A key reader without a journey of its own follows the same rule: OpenCode Go with a key pasted in ModelPlan.
func TestReadAgainKeyReader(t *testing.T) {
	isolateHome(t)
	p := schedulePaths(t, consent.ScopeOpenCodeGoAccountUsageAPIKey)
	if err := SetManualKey(p.Cache, "opencodego", fakeGoKey, ""); err != nil {
		t.Fatal(err)
	}
	ctx, err := startReaderAttempt(context.Background(), p.Cache, "opencodego", "", now, now.Add(readerFloor))
	if err != nil {
		t.Fatal(err)
	}
	if err := finishReaderAttempt(ctx, p.Cache, "opencodego", "network", now.Add(nativeRetryAfter)); err != nil {
		t.Fatal(err)
	}
	read := codexbarEntry{Provider: "opencodego", ErrorCode: "network", ManualKeyGeneration: manualKeyGenerations(p.Cache)["opencodego"]}
	want := func(step string, wait time.Duration) {
		t.Helper()
		d, err := legacyRefreshDeadlines(p, "opencodego", read, now)
		if err != nil || !d.auto.Equal(now.Add(wait)) || !d.manual.Equal(now.Add(readerFloor)) {
			t.Fatalf("%s: automatic %v, requested %v (%v), want %v and the floor", step, d.auto.Sub(now), d.manual.Sub(now), err, wait)
		}
	}
	want("no signal", nativeRetryAfter)
	p.NetworkReturnedAt = now.Add(time.Minute)
	want("the network returned", readerFloor)
	p.NetworkReturnedAt = time.Time{}
	if err := SetManualKey(p.Cache, "opencodego", fakeGoKey+"b", ""); err != nil {
		t.Fatal(err)
	}
	want("a new key", readerFloor)
}

// readAgainKeyRoute drives a key reader through the plan and the real dispatcher with a synthetic key.
type readAgainKeyRoute struct {
	t               *testing.T
	scope, provider string
	cache, answer   string
	returned        time.Time
	calls           int
}

func newReadAgainKeyRoute(t *testing.T, scope, provider, good string) *readAgainKeyRoute {
	t.Helper()
	r := &readAgainKeyRoute{t: t, scope: scope, provider: provider}
	p := schedulePaths(t, scope)
	r.cache = p.Cache
	d529Set(t, []string{scope}, nil) // the key alone: a saved login would be read first
	if ManualKeyProvider(provider) {
		r.save("synthetic-key-a")
	} else {
		t.Setenv(nativeReaders[provider].KeyEnv, "synthetic-key-a")
	}
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: provider, Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	client := nativeClient
	t.Cleanup(func() { nativeClient = client })
	nativeClient = &http.Client{Transport: readerFixtureRoundTripper(func(q *http.Request) (*http.Response, error) {
		r.calls++
		res := &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(good)), Request: q}
		switch r.answer {
		case "network":
			return nil, errors.New("synthetic: no network")
		case "refused":
			res.StatusCode = http.StatusUnauthorized
		case "http_5xx":
			res.StatusCode = http.StatusServiceUnavailable
		case "limited", "retry-after":
			res.StatusCode = http.StatusTooManyRequests
			if r.answer == "retry-after" {
				res.Header.Set("Retry-After", "3600")
			}
		}
		return res, nil
	})}
	return r
}

func (r *readAgainKeyRoute) save(key string) {
	r.t.Helper()
	if err := SetManualKey(r.cache, r.provider, key, ""); err != nil {
		r.t.Fatal(err)
	}
}

func (r *readAgainKeyRoute) paths() Paths {
	p := ProductionPathsWithAdmission(r.cache, "1.0.0", consent.Capture())
	p.NetworkReturnedAt = r.returned
	return p
}

// wantPlan: minutes after the first read at which an automatic and a requested read may go.
func (r *readAgainKeyRoute) wantPlan(step string, minute, auto, manual time.Duration) {
	r.t.Helper()
	at := now.Add(minute * time.Minute)
	plan, err := PlanScopeRefresh(r.paths(), r.scope, at)
	if err != nil || !plan.BudgetKnown || !plan.At.Equal(now.Add(auto*time.Minute)) || !plan.Deadline(true).Equal(now.Add(manual*time.Minute)) {
		r.t.Fatalf("%s: automatic at %v, requested at %v (%v), want minutes %d and %d", step, plan.At.Sub(now), plan.Deadline(true).Sub(now), err, auto, manual)
	}
}

func (r *readAgainKeyRoute) read(step string, minute time.Duration, manual, asked bool) {
	r.t.Helper()
	ctx, before := context.Background(), r.calls
	if manual {
		ctx = WithManualRefresh(ctx)
	}
	err := ExecuteScopeRefresh(ctx, r.paths(), r.scope, now.Add(minute*time.Minute))
	if (r.calls > before) != asked {
		r.t.Fatalf("%s: the provider was asked: %v, want %v (%v)", step, r.calls > before, asked, err)
	}
}

// Kimi's key route also has a shared budget file; it holds the floor and a Retry-After, never the back-off.
// Its key comes from the environment alone, so no new key can be seen.
func TestReadAgainKimiKey(t *testing.T) {
	start := func(t *testing.T, answer string) *readAgainKeyRoute {
		r := newReadAgainKeyRoute(t, consent.ScopeKimiAccountUsageAPIKey, toolid.Kimi, string(kimiFixture(t, "counts")))
		r.answer = answer
		r.read("the first read", 0, false, true)
		r.answer = ""
		return r
	}
	t.Run("a refresh after a good read", func(t *testing.T) {
		r := start(t, "")
		r.wantPlan("after a good read", 1, 10, 5)
		r.read("a refresh inside the floor", 4, true, false)
		r.read("an automatic read at the floor", 5, false, false)
		r.read("a refresh at the floor", 5, true, true)
	})
	t.Run("a retained reading keeps its time but the automatic attempt failed", func(t *testing.T) {
		r := start(t, "")
		r.answer = "http_5xx"
		r.read("automatic read after a success", 11, false, true)
		entry := loadNative(r.cache).Providers[0]
		if !entry.ObservedAt.Equal(now) || len(entry.Windows) == 0 || entry.ErrorCode != "http_5xx" {
			t.Fatalf("expected the earlier quota and the new failure, got %+v", entry)
		}
		at := now.Add(11 * time.Minute)
		if got := ScopeRefreshOutcome(r.paths(), r.scope, at); got != "failed" {
			t.Fatalf("automatic attempt reported %q, want failed", got)
		}
		r.read("inside the back-off", 12, false, false)
		if got := ScopeRefreshOutcome(r.paths(), r.scope, at.Add(time.Minute)); got != "not_attempted" {
			t.Fatalf("skipped read reported %q, want not_attempted", got)
		}
	})
	t.Run("a refresh after a failure", func(t *testing.T) {
		r := start(t, "refused")
		r.wantPlan("after a failure", 1, 30, 5)
		r.read("an automatic read inside the back-off", 29, false, false)
		r.read("a refresh", 29, true, true)
	})
	t.Run("no signal", func(t *testing.T) {
		r := start(t, "network")
		r.read("inside the back-off", 29, false, false)
		r.read("after the back-off", 30, false, true)
	})
	t.Run("the network returns", func(t *testing.T) {
		r := start(t, "network")
		r.returned = now.Add(2 * time.Minute)
		r.wantPlan("the network returned", 2, 5, 5)
		r.read("inside the floor", 4, false, false)
		r.read("at the floor", 5, false, true)
	})
	t.Run("a Retry-After outlasts all of them", func(t *testing.T) {
		r := start(t, "retry-after")
		r.returned = now.Add(2 * time.Minute)
		r.wantPlan("a Retry-After", 2, 60, 60)
		r.read("a refresh", 59, true, false)
		r.read("an automatic read", 59, false, false)
		r.read("after the Retry-After", 60, false, true)
	})
	t.Run("a 429 without a Retry-After holds a refresh too", func(t *testing.T) {
		r := start(t, "limited")
		r.wantPlan("a 429", 2, 30, 30)
		r.read("a refresh", 29, true, false)
		r.read("after the wait", 30, false, true)
	})
}

// A signal ends a wait once: a new key that is refused too gets the normal back-off, not a read every five minutes.
func TestReadAgainRefusedNewKeyBacksOff(t *testing.T) {
	r := newReadAgainKeyRoute(t, consent.ScopeOpenCodeGoAccountUsageAPIKey, toolid.OpenCodeGo,
		`{"usage":{"rolling":{"usagePercent":12,"resetInSec":600},"weekly":{"usagePercent":40,"resetInSec":86400}}}`)
	r.read("a good read with the first key", 0, false, true)
	r.save("synthetic-key-b")
	r.answer = "refused"
	r.read("the new key at the floor", 5, false, true)
	r.wantPlan("the new key was refused", 6, 35, 10)
	for minute := time.Duration(10); minute < 35; minute += 5 {
		r.read("inside the back-off", minute, false, false)
	}
	r.read("after the back-off", 35, false, true)
}
