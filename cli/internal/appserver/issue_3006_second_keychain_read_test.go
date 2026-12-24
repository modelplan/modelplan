// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"encoding/json"
	"slices"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// twoLoginBackend allows Claude Code's and ZCode's saved logins with their Keychain access. Its
// grant asks for both prompts in the given order, and it records which answers it got.
type twoLoginBackend struct {
	*memoryBackend
	order   []CredentialNeed
	answers []string
}

func newTwoLoginBackend(order ...string) *twoLoginBackend {
	b := &twoLoginBackend{memoryBackend: newMemoryBackend()}
	allow := wire.KeychainAllow
	b.view.Consent.Scopes = nil
	scopes := map[string]string{"claude": testScope, "zai": consent.ScopeZaiAccountUsageSavedLogin}
	for _, provider := range order {
		b.order = append(b.order, CredentialNeed{Provider: provider, Scope: scopes[provider], Interactive: true})
		b.view.Consent.Scopes = append(b.view.Consent.Scopes, wire.ConsentScope{Scope: scopes[provider], Tool: provider, Route: rows.RouteSavedLoginAPI, State: wire.ConsentAllowed, Keychain: &allow})
	}
	return b
}

func (b *twoLoginBackend) Grant(ctx context.Context, p wire.ConsentGrantParams) (GrantResult, error) {
	result, err := b.memoryBackend.Grant(ctx, p)
	result.Credentials = b.order
	return result, err
}

func (b *twoLoginBackend) AcceptCredential(_ context.Context, _ Stamp, need CredentialNeed, result wire.CredentialResult) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.answers = append(b.answers, need.Provider+" "+string(result.Outcome))
	return nil
}

func (b *twoLoginBackend) got() []string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return slices.Clone(b.answers)
}

func (b *twoLoginBackend) allowBoth(t *testing.T, c *pipeClient) {
	t.Helper()
	p := wire.ConsentGrantParams{RequestID: "both", ExpectStoreEpoch: b.view.Stamp.Epoch, ExpectGeneration: b.view.Stamp.Generation, TextVersion: 1, Deny: []string{}, Keychain: map[string]wire.KeychainChoice{}}
	for _, need := range b.order {
		p.Allow = append(p.Allow, need.Scope)
		p.Keychain[need.Scope] = wire.KeychainAllow
	}
	c.send(t, 2, "consent/grant", p)
	if m := c.response(t, 2); m["error"] != nil {
		t.Fatalf("grant refused: %s", m["error"])
	}
}

// noPrompt reads the consent back, which orders every frame sent before it, and fails when a
// credentials request is among them.
func noPrompt(t *testing.T, c *pipeClient, id int, why string) {
	t.Helper()
	c.send(t, id, "consent/get", wire.Empty{})
	if m := c.response(t, id); m["error"] != nil {
		t.Fatalf("consent readback failed: %s", m["error"])
	}
	for _, m := range c.pending {
		if string(m["method"]) == `"credentials/request"` {
			t.Fatalf("%s: %s", why, m["params"])
		}
	}
}

func answer(t *testing.T, c *pipeClient, id int, operation string, outcome wire.CredentialOutcome) map[string]json.RawMessage {
	t.Helper()
	result := wire.CredentialResult{OperationID: operation, Outcome: outcome}
	if outcome == wire.OutcomeOK {
		token := "synthetic-3006"
		result.AccessToken = &token
	}
	c.send(t, id, "credentials/result", result)
	return c.response(t, id)
}

// The app shows one macOS prompt at a time. The second prompt of a grant is asked for only when the
// first has its answer, whatever that answer is, and it then has a full time of its own.
func TestSecondKeychainPromptWaitsForTheFirstAnswerAndHasItsOwnTime(t *testing.T) {
	for _, order := range [][]string{{"claude", "zai"}, {"zai", "claude"}} {
		for _, first := range []wire.CredentialOutcome{wire.OutcomeOK, wire.OutcomeDenied, wire.OutcomeCanceled} {
			t.Run(order[0]+" first "+string(first), func(t *testing.T) {
				t.Parallel()
				const limit = 2 * time.Second
				backend := newTwoLoginBackend(order...)
				c := startClient(t, Config{Backend: backend, RequestTimeout: limit})
				c.initialize(t)
				started := time.Now()
				backend.allowBoth(t, c)
				one := credentialRequestOf(t, c)
				if one.Data.Provider != order[0] || !one.Data.Interactive {
					t.Fatalf("first request: %+v", one.Data)
				}
				time.Sleep(limit * 6 / 10)
				noPrompt(t, c, 3, "the second prompt was asked for while the first was open")
				if held, _ := c.server.CredentialHold(order[1]); !held {
					t.Fatal("a background read could take the waiting prompt's place")
				}
				if m := answer(t, c, 4, one.Data.OperationID, first); m["error"] != nil {
					t.Fatalf("first answer refused: %s", m["error"])
				}
				two := credentialRequestOf(t, c)
				if two.Data.Provider != order[1] || !two.Data.Interactive || two.ConsentGeneration != one.ConsentGeneration {
					t.Fatalf("second request: %+v", two)
				}
				// Past the time that began with the grant, inside the second request's own.
				time.Sleep(time.Until(started.Add(limit * 12 / 10)))
				if m := answer(t, c, 5, two.Data.OperationID, wire.OutcomeOK); m["error"] != nil {
					t.Fatalf("second answer refused: %s", m["error"])
				}
				noPrompt(t, c, 6, "a login was asked for twice")
				if got, want := backend.got(), []string{order[0] + " " + string(first), order[1] + " ok"}; !slices.Equal(got, want) {
					t.Fatalf("answers = %v, want %v", got, want)
				}
			})
		}
	}
}

// A consent withdrawn while the prompt waits is seen before the prompt is asked for.
func TestWaitingKeychainPromptIsDroppedWhenConsentIsWithdrawn(t *testing.T) {
	backend := newTwoLoginBackend("claude", "zai")
	c := startClient(t, Config{Backend: backend})
	c.initialize(t)
	backend.allowBoth(t, c)
	one := credentialRequestOf(t, c)
	backend.mu.Lock()
	backend.view.Stamp.Generation++
	backend.view.Projection.ConsentGeneration = backend.view.Stamp.Generation
	scopes := slices.Clone(backend.view.Consent.Scopes)
	scopes[1].State, scopes[1].Keychain = wire.ConsentDenied, nil
	backend.view.Consent.Scopes = scopes
	backend.mu.Unlock()
	// No change signal: the answer itself must bring the new consent.
	if errorOf(t, answer(t, c, 3, one.Data.OperationID, wire.OutcomeDenied)).Code != wire.CodeCredentialRejected {
		t.Fatal("answer from the older consent accepted")
	}
	noPrompt(t, c, 4, "asked for a login whose consent was withdrawn")
}

// The user's action is good for one limit. A first prompt that nobody answers does not leave a
// second one to appear later.
func TestWaitingKeychainPromptEndsWithTheUsersAction(t *testing.T) {
	backend := newTwoLoginBackend("claude", "zai")
	c := startClient(t, Config{Backend: backend, RequestTimeout: 300 * time.Millisecond})
	c.initialize(t)
	backend.allowBoth(t, c)
	one := credentialRequestOf(t, c)
	time.Sleep(400 * time.Millisecond)
	if errorOf(t, answer(t, c, 3, one.Data.OperationID, wire.OutcomeTimeout)).Code != wire.CodeCredentialRejected {
		t.Fatal("late answer accepted")
	}
	noPrompt(t, c, 4, "a prompt outlived the user's action")
	if held, _ := c.server.CredentialHold("zai"); held {
		t.Fatal("an ended wait still holds the provider")
	}
}
