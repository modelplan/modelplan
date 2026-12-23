// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

type refreshCredentialBackend struct {
	*memoryBackend
	scheduler *RefreshScheduler
}

func (b refreshCredentialBackend) AcceptCredential(ctx context.Context, stamp Stamp, need CredentialNeed, result wire.CredentialResult) error {
	return b.scheduler.AcceptCredential(ctx, stamp, need, result)
}

type credentialTestTransport struct{ roundTripFunc }

func (credentialTestTransport) ReaderSingleAttempt() {}

func TestD702V1ClaudeKeychainCallbackKeepsManualRetryAdmission(t *testing.T) {
	const scope = consent.ScopeClaudeAccountUsageSavedLogin
	for _, name := range []string{"at the floor", "before a new floor", "during a provider hold", "automatic"} {
		t.Run(name, func(t *testing.T) {
			backend, paths, cache := refreshFixture(t, scope)
			if err := os.Mkdir(filepath.Join(os.Getenv("HOME"), ".claude"), 0700); err != nil {
				t.Fatal(err)
			}
			now := time.Now().UTC().Truncate(time.Second)
			clock := &syntheticRefreshClock{now: now}
			failure, automaticAt := now.Add(-5*time.Minute), now.Add(5*time.Minute)
			if name == "automatic" {
				clock.set(automaticAt)
			}
			statePath := filepath.Join(cache, "observed", "readers", "claude.json")
			gatePath := filepath.Join(cache, "observed", "reader-attempts", "claude.json")
			writeFailure := func(at, floor, gate time.Time) {
				t.Helper()
				fixtures := map[string]any{
					statePath: map[string]any{
						"schemaVersion": 1, "provider": "claude", "attemptedAt": at, "earlyFloorAt": floor,
						"nextAttemptAt": automaticAt, "intervalMinutes": 10, "failures": 1,
						"entries": []map[string]any{{"profileKey": "fixture", "status": "unavailable", "attemptedAt": at,
							"lastFailure": map[string]any{"code": "network", "at": at}}},
					},
					gatePath: map[string]any{"schemaVersion": 1, "nextAttemptAt": gate},
				}
				for path, fixture := range fixtures {
					if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
						t.Fatal(err)
					}
					body, err := json.Marshal(fixture)
					if err != nil {
						t.Fatal(err)
					}
					if err := os.WriteFile(path, body, 0600); err != nil {
						t.Fatal(err)
					}
				}
			}
			writeFailure(failure, now, automaticAt)
			plan, err := quota.PlanScopeRefresh(paths(consent.Capture()), scope, now)
			if err != nil || !plan.Admitted || !plan.BudgetKnown || !plan.At.Equal(automaticAt) || !plan.Deadline(true).Equal(now) {
				t.Fatalf("fixture must have a manual-only window at the floor: %+v %v", plan, err)
			}

			wantManual := name != "automatic"
			wantRead := name == "at the floor" || !wantManual
			const syntheticToken = "claude-keychain-test"
			var reads atomic.Int32
			transport := http.DefaultTransport
			t.Cleanup(func() { http.DefaultTransport = transport })
			http.DefaultTransport = credentialTestTransport{func(req *http.Request) (*http.Response, error) {
				reads.Add(1)
				if !wantRead || quota.IsManualRefresh(req.Context()) != wantManual ||
					req.URL.Host != "api.anthropic.com" || req.URL.Path != "/api/oauth/profile" ||
					req.Header.Get("Authorization") != "Bearer "+syntheticToken {
					t.Error("unexpected Claude quota request or lost trigger/credential")
				}
				if unlock, free := consent.TryCacheLock(statePath + ".lock"); free {
					unlock()
					t.Error("Claude request is missing its provider lock")
				}
				// A rejected profile read ends the round after one request.
				return &http.Response{StatusCode: http.StatusUnauthorized, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("{}"))}, nil
			}}

			var server *Server
			s := NewRefreshScheduler(context.Background(), RefreshConfig{
				Backend: backend, Paths: paths, Now: clock.read, Run: quota.ExecuteScopeRefresh,
				CredentialRequest: func(need CredentialNeed) (string, error) { return server.RequestCredential(need) },
			})
			defer s.Close()
			c := startClient(t, Config{Backend: refreshCredentialBackend{backend, s}})
			server = c.server
			c.initialize(t)
			results, _, err := s.request(context.Background(), wire.RefreshRequestParams{Scopes: []string{scope}}, !wantManual)
			if err != nil || len(results) != 1 || results[0].DisabledReason != nil {
				t.Fatalf("refresh did not open the credential operation: %+v %v", results, err)
			}
			request := credentialRequestOf(t, c).Data
			if request.Interactive || request.Scope != scope {
				t.Fatalf("unexpected credential request: %+v", request)
			}

			// A concurrent reader can establish a new floor or provider hold
			// while the desktop is obtaining its credential.
			switch name {
			case "before a new floor":
				writeFailure(failure.Add(time.Second), now.Add(time.Second), automaticAt)
			case "during a provider hold":
				writeFailure(failure, now, now.Add(15*time.Minute))
			}
			token := syntheticToken
			result := wire.CredentialResult{OperationID: request.OperationID, Outcome: wire.OutcomeOK, AccessToken: &token}
			c.send(t, 2, "credentials/result", result)
			if reply := c.response(t, 2); reply["error"] != nil {
				t.Fatalf("credential callback failed: %s", reply["error"])
			}
			c.send(t, 3, "credentials/result", result)
			if reply := c.response(t, 3); reply["error"] == nil || errorOf(t, reply).Code != wire.CodeCredentialRejected {
				t.Fatal("desktop was able to use the same credential operation twice")
			}
			want := int32(0)
			if wantRead {
				want = 1
			}
			if got := reads.Load(); got != want {
				t.Fatalf("Claude requests after the desktop callback = %d, want %d", got, want)
			}
		})
	}
}

func TestD702V1ManualRefreshSkipsOnlyAutomaticFailureBackoff(t *testing.T) {
	for _, scope := range []string{
		consent.ScopeZaiAccountUsageAPIKey, consent.ScopeZaiAccountUsageSavedLogin,
		consent.ScopeCodexRuntimeUsage, consent.ScopeClaudeAccountUsageSavedLogin,
		consent.ScopeAntigravityRuntimeUsage, consent.ScopeKiroRuntimeUsage, consent.ScopeCopilotRuntimeUsage,
	} {
		t.Run(scope, func(t *testing.T) {
			backend, paths, _ := refreshFixture(t, scope)
			definition, _ := consent.Definition(scope)
			key := definition.Tool
			start := time.Now().UTC()
			clock := &syntheticRefreshClock{now: start}
			calls := make(chan bool, 4)
			s := NewRefreshScheduler(context.Background(), RefreshConfig{
				Backend: backend, Paths: paths, Now: clock.read,
				Plan: func(_ quota.Paths, _ string, now time.Time) (quota.ScopeRefreshPlan, error) {
					return quota.ScopeRefreshPlan{Admitted: true, BudgetKnown: true, At: now}, nil
				},
				Run: func(ctx context.Context, _ quota.Paths, _ string, _ time.Time) error {
					calls <- quota.IsManualRefresh(ctx)
					return errors.New("fixture: local failure")
				},
			})
			defer s.Close()

			params := wire.RefreshRequestParams{Scopes: []string{scope}}
			_, _, err := s.request(context.Background(), params, true)
			if err != nil {
				t.Fatal(err)
			}
			select {
			case manual := <-calls:
				if manual {
					t.Fatal("automatic dispatch marked manual")
				}
			case <-time.After(time.Second):
				t.Fatal("automatic refresh did not run")
			}
			waitAutomaticFloor(t, s, key, start)

			result, _, err := s.Request(context.Background(), params)
			if err != nil || len(result) != 1 || result[0].DisabledReason == nil || *result[0].DisabledReason != wire.RefreshCooldown || !result[0].At.Equal(start.Add(30*time.Second)) {
				t.Fatalf("manual refresh ignored the dispatch floor: %+v %v", result, err)
			}
			clock.set(start.Add(31 * time.Second))
			signalAutomatic(s)
			select {
			case manual := <-calls:
				if !manual {
					t.Fatal("pending manual refresh lost its trigger")
				}
			case <-time.After(time.Second):
				t.Fatal("manual refresh waited out the automatic failure backoff")
			}
		})
	}
}

type countedRefreshBackend struct {
	*memoryBackend
	reads atomic.Int32
}

func (b *countedRefreshBackend) Get(ctx context.Context) (View, error) {
	b.reads.Add(1)
	return b.memoryBackend.Get(ctx)
}

func TestD702V1AutomaticPlansAllSourcesFromOneView(t *testing.T) {
	scopes := []string{
		consent.ScopeZaiAccountUsageAPIKey, consent.ScopeCodexRuntimeUsage,
		consent.ScopeClaudeAccountUsageSavedLogin, consent.ScopeAntigravityRuntimeUsage,
		consent.ScopeKiroRuntimeUsage, consent.ScopeCopilotRuntimeUsage,
	}
	base, paths, _ := refreshFixture(t, scopes[0])
	if err := consent.Change(consent.Path(), func(state *consent.State) error {
		for _, scope := range scopes {
			state.Scopes[scope] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		}
		state.Scopes[consent.ScopeCodexLocalHistory] = consent.Record{Allowed: false, ConsentTextVersion: consent.TextVersion}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	base.view.Stamp = stampOfFence(consent.Capture().Fence())
	base.view.Scopes = scopes
	backend := &countedRefreshBackend{memoryBackend: base}
	var firstPlan sync.Map
	runs := make(chan string, len(scopes)+1)
	s := NewRefreshScheduler(context.Background(), RefreshConfig{
		Backend: backend, Paths: paths,
		Plan: func(_ quota.Paths, scope string, now time.Time) (quota.ScopeRefreshPlan, error) {
			firstPlan.LoadOrStore(scope, backend.reads.Load())
			return quota.ScopeRefreshPlan{Admitted: true, BudgetKnown: true, At: now}, nil
		},
		Run: func(ctx context.Context, _ quota.Paths, scope string, _ time.Time) error {
			select {
			case runs <- scope:
			case <-ctx.Done():
			}
			return nil
		},
	})
	defer s.Close()
	s.StartAutomatic()
	deadline := time.After(3 * time.Second)
	seen := make(map[string]bool, len(scopes))
	for range scopes {
		select {
		case scope := <-runs:
			if seen[scope] {
				t.Fatalf("duplicate dispatch of %s", scope)
			}
			seen[scope] = true
		case <-deadline:
			t.Fatalf("only dispatched %v", seen)
		}
	}
	for _, scope := range scopes {
		if !seen[scope] {
			t.Fatalf("missing dispatch of %s", scope)
		}
		if reads, ok := firstPlan.Load(scope); !ok || reads != int32(1) {
			t.Fatalf("first plan for %s used %v views", scope, reads)
		}
	}
}
