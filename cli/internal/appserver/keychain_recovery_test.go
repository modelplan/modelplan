// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// keychainRig runs the real scheduler, broker and Claude reader on a set clock. The app's Keychain
// answer is synthetic, and any request to a provider fails the test.
type keychainRig struct {
	*scheduleRig
	outcome wire.CredentialOutcome
	asked   []time.Duration
	during  func()
}

func newKeychainRig(t *testing.T) *keychainRig {
	backend, paths, cache := claudeGrantFixture(t)
	now := time.Now().UTC()
	r := &keychainRig{outcome: wire.OutcomeTemporarilyUnavailable, scheduleRig: &scheduleRig{t: t, backend: backend, paths: paths, cache: cache,
		clock: &syntheticRefreshClock{now: now}, start: now, waiting: make(chan struct{}, 1)}}
	transport := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = transport })
	http.DefaultTransport = credentialTestTransport{func(*http.Request) (*http.Response, error) {
		t.Error("a failed Keychain read asked a provider")
		return nil, http.ErrServerClosed
	}}
	t.Cleanup(r.stop)
	return r
}

func (r *keychainRig) engine() {
	r.t.Helper()
	broker := &CredentialBroker{PathsFor: r.paths, Request: func(context.Context, CredentialNeed) (wire.CredentialResult, error) {
		r.mu.Lock()
		defer r.mu.Unlock()
		r.asked = append(r.asked, r.clock.read().Sub(r.start))
		if r.during != nil {
			r.during()
			r.during = nil
		}
		result := wire.CredentialResult{OperationID: "op", Outcome: r.outcome}
		if r.outcome == wire.OutcomeOK {
			token, expires := "synthetic-keychain-token", r.clock.read().Add(time.Hour)
			result.AccessToken, result.ExpiresAt = &token, &expires
		}
		return result, nil
	}}
	r.s = NewRefreshScheduler(context.Background(), RefreshConfig{Backend: r.backend, Paths: broker.Paths, Now: r.clock.read, Run: quota.ExecuteScopeRefresh,
		parked: func(idle bool) {
			r.mu.Lock()
			defer r.mu.Unlock()
			if idle && r.ready {
				r.ready = false
				r.waiting <- struct{}{}
			}
		}})
	r.s.StartAutomatic()
	signalAutomatic(r.s)
	r.settle()
}

func (r *keychainRig) wantAsked(want ...time.Duration) {
	r.t.Helper()
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.asked) != len(want) {
		r.t.Fatalf("the Keychain was asked at %v, want %v", r.asked, want)
	}
	for i := range want {
		if r.asked[i] != want[i] {
			r.t.Fatalf("the Keychain was asked at %v, want %v", r.asked, want)
		}
	}
}

func (r *keychainRig) withheld() bool {
	now := r.clock.read()
	observed, remaining := now.Add(-time.Minute), 40.0
	in := rows.Input{Now: now, Profiles: []rows.ProfileState{{ToolID: "claude", LatestAttempt: rows.AttemptResultFailed,
		AttemptedAt: &now, ObservedAt: &observed, LastFailure: &rows.FailureInput{Code: "keychain_temporarily_unavailable", At: &now}}},
		Accounts: []rows.AccountInput{{ToolID: "claude", Windows: []rows.WindowInput{{Kind: "weekly", RemainingPercent: &remaining, ObservedAt: &observed}}}}}
	r.s.WithholdFirstFailures(&in, r.cache)
	return in.Profiles[0].LastFailure == nil
}

func TestUnlockRetriesATemporaryKeychainFailureOnce(t *testing.T) {
	r := newKeychainRig(t)
	r.engine()
	r.wantAsked(0)
	r.at(10 * time.Second)
	r.wantAsked(0)
	r.signal(wire.SignalUnlock)
	r.wantAsked(0, 10*time.Second)
	r.at(20 * time.Second)
	r.wantAsked(0, 10*time.Second)

	// After a wake the retry waits for the quiet time to end.
	r.signal(wire.SignalWake)
	r.signal(wire.SignalUnlock)
	r.at(29 * time.Second)
	r.wantAsked(0, 10*time.Second)
	r.at(30 * time.Second)
	r.wantAsked(0, 10*time.Second, 30*time.Second)
}

// #2760: the same retries when the Keychain was asked because the saved-login file has expired.
func TestExpiredClaudeFileRetriesATemporaryKeychainFailure(t *testing.T) {
	for _, unlock := range []bool{false, true} {
		t.Run(map[bool]string{false: "short retry", true: "unlock"}[unlock], func(t *testing.T) {
			r := newKeychainRig(t)
			writeClaudeFileLogin(t, r.start.Add(-time.Hour))
			r.engine()
			r.wantAsked(0)
			if !r.withheld() {
				t.Fatal("a failure inside the retry window was shown")
			}
			var requests atomic.Int32
			http.DefaultTransport = credentialTestTransport{func(req *http.Request) (*http.Response, error) {
				requests.Add(1)
				body := `{"five_hour":{"utilization":25}}`
				if req.URL.Path == "/api/oauth/profile" {
					body = `{"account":{"uuid":"keychain-account"}}`
				}
				return &http.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(body))}, nil
			}}
			r.mu.Lock()
			r.outcome = wire.OutcomeOK
			r.mu.Unlock()
			at := 10 * time.Second
			r.at(at)
			r.wantAsked(0)
			if unlock {
				r.signal(wire.SignalUnlock)
			} else {
				at = 45 * time.Second // past the scheduler's spread
				r.at(at)
			}
			r.wantAsked(0, at)
			if requests.Load() != 2 {
				t.Fatalf("the recovered read sent %d requests", requests.Load())
			}
			if got := quota.ScopeRefreshOutcome(r.paths(consent.Capture()), consent.ScopeClaudeAccountUsageSavedLogin, r.start.Add(at)); got != "succeeded" {
				t.Fatalf("the read did not recover: %q", got)
			}
		})
	}
}

// The app reports the unlock to a new engine after the handshake: the retry kept on disk moves up.
func TestUnlockReachesTheRetryAnEarlierEngineLeft(t *testing.T) {
	r := newKeychainRig(t)
	r.engine()
	r.stop()
	r.clock.set(r.start.Add(5 * time.Second))
	r.engine()
	r.wantAsked(0)
	r.signal(wire.SignalUnlock)
	r.wantAsked(0, 5*time.Second)
}

func TestUnlockDuringTheFailingReadRetries(t *testing.T) {
	r := newKeychainRig(t)
	r.during = func() {
		r.clock.set(r.start.Add(2 * time.Second))
		r.s.Signal(wire.SystemSignal{Kind: wire.SignalUnlock})
	}
	r.engine()
	r.at(3 * time.Second)
	if len(r.asked) != 2 {
		t.Fatalf("the Keychain was asked at %v", r.asked)
	}
}

func TestUnlockLeavesOtherKeychainResultsAlone(t *testing.T) {
	r := newKeychainRig(t)
	r.outcome = wire.OutcomeInteractionRequired
	r.engine()
	r.at(time.Minute)
	r.signal(wire.SignalUnlock)
	r.at(2 * time.Minute)
	r.wantAsked(0)
}

// The last reading stays while the retries run; past them, or when the user asks, the cause shows.
func TestTemporaryKeychainFailureIsShownAfterItsRetries(t *testing.T) {
	r := newKeychainRig(t)
	r.engine()
	at := time.Duration(0)
	for i, wait := range []time.Duration{30 * time.Second, time.Minute, 2 * time.Minute, 4 * time.Minute} {
		if !r.withheld() {
			t.Fatalf("failure %d inside the retry window was shown", i+1)
		}
		at += wait + 15*time.Second // past the scheduler's spread
		r.at(at)
		r.mu.Lock()
		asked := len(r.asked)
		r.mu.Unlock()
		if asked != i+2 {
			t.Fatalf("retry %d did not run: %v", i+1, r.asked)
		}
	}
	if r.withheld() {
		t.Fatal("the cause stayed hidden after the last retry")
	}
}

func TestTemporaryKeychainFailureOfAUserReadIsShown(t *testing.T) {
	r := newKeychainRig(t)
	r.engine()
	r.s.mu.Lock()
	settle := r.s.beginRead(r.cache, consent.ScopeClaudeAccountUsageSavedLogin, r.backend.view.Stamp, true)
	r.s.mu.Unlock()
	settle(refreshRecovering, false)
	if r.withheld() {
		t.Fatal("the user asked and nothing was said")
	}
}

// credentialRecoveryV1: the outcome is accepted only from a client that declared it.
func TestTemporaryOutcomeNeedsTheNegotiatedCapability(t *testing.T) {
	for _, declared := range []bool{false, true} {
		c := startClient(t, Config{Backend: newMemoryBackend()})
		if declared {
			c.readMessages()
			c.send(t, 1, "initialize", wire.InitializeParams{SessionID: "s-test", ProtocolVersion: wire.ProtocolVersion, AppVersion: "test", Capabilities: []string{"rows", "consent", "credentials", CapabilityCredentialRecoveryV1}})
			if m := c.response(t, 1); m["error"] != nil {
				t.Fatalf("initialize: %s", m["error"])
			}
		} else {
			c.initialize(t)
		}
		op, err := c.server.RequestCredential(CredentialNeed{Provider: "claude", Scope: testScope})
		if err != nil {
			t.Fatal(err)
		}
		c.next(t, func(m map[string]json.RawMessage) bool { return string(m["method"]) == `"credentials/request"` })
		c.send(t, 2, "credentials/result", wire.CredentialResult{OperationID: op, Outcome: wire.OutcomeTemporarilyUnavailable})
		m := c.response(t, 2)
		if accepted := m["error"] == nil; accepted != declared {
			t.Fatalf("declared=%v accepted=%v", declared, accepted)
		}
	}
}
