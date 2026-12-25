// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"encoding/json"
	"sync"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
)

// heldReadBackend reads the view at one generation and returns it only when released, as a slow
// refresh does while the next grant commits.
type heldReadBackend struct {
	*memoryBackend
	once       sync.Once
	generation uint64
	read       chan struct{}
	release    chan struct{}
}

func newHeldReadBackend(generation uint64) *heldReadBackend {
	return &heldReadBackend{memoryBackend: newMemoryBackend(), generation: generation, read: make(chan struct{}), release: make(chan struct{})}
}

func (b *heldReadBackend) Get(ctx context.Context) (View, error) {
	v, err := b.memoryBackend.Get(ctx)
	if v.Stamp.Generation == b.generation {
		b.once.Do(func() {
			close(b.read)
			select {
			case <-b.release:
			case <-ctx.Done():
			}
		})
	}
	return v, err
}

func allow(id string, gen uint64) wire.ConsentGrantParams {
	return wire.ConsentGrantParams{RequestID: id, ExpectStoreEpoch: "epoch-test", ExpectGeneration: gen, TextVersion: 2, Allow: []string{testScope}, Deny: []string{}}
}

func frameGeneration(t *testing.T, m map[string]json.RawMessage) uint64 {
	t.Helper()
	raw := m["result"]
	if raw == nil {
		raw = m["params"]
	}
	if m["error"] != nil {
		data := errorOf(t, m).Data
		if data.ConsentGeneration == nil {
			t.Fatal("error without a generation")
		}
		return *data.ConsentGeneration
	}
	var e wire.Envelope[json.RawMessage]
	if err := json.Unmarshal(raw, &e); err != nil {
		t.Fatal(err)
	}
	return e.ConsentGeneration
}

func consentState(t *testing.T, m map[string]json.RawMessage) wire.ConsentState {
	t.Helper()
	var e wire.Envelope[wire.ConsentFacts]
	if err := json.Unmarshal(m["params"], &e); err != nil || len(e.Data.Scopes) != 1 {
		t.Fatalf("consent facts: %s, %v", m["params"], err)
	}
	return e.Data.Scopes[0].State
}

func isConsentChanged(m map[string]json.RawMessage) bool {
	return string(m["method"]) == `"consent/changed"`
}

// A refresh reads generation 2 and is held there until the client has the reply for generation 3.
// Nothing for generation 2 may follow that reply, and generation 3 must still be announced: a
// revocation in either change reaches the client, ends an open credential operation and stops reads.
func TestNoOlderConsentChangeAfterNewerReply(t *testing.T) {
	for _, tc := range []struct {
		name          string
		first, second wire.ConsentGrantParams
		external      bool // generation 3 is committed elsewhere; the reply is the refusal of a stale grant
		state         wire.ConsentState
	}{
		{name: "grant", first: allow("a", 1), second: allow("b", 2), state: wire.ConsentAllowed},
		{name: "revocation is the newer change", first: allow("a", 1), second: deny("b", 2), state: wire.ConsentDenied},
		{name: "revocation is the overtaken change", first: deny("a", 1), second: allow("b", 2), state: wire.ConsentDenied},
		{name: "refusal names the newer generation", first: allow("a", 1), second: allow("b", 2), external: true, state: wire.ConsentDenied},
	} {
		t.Run(tc.name, func(t *testing.T) {
			backend := newHeldReadBackend(2)
			c := startClient(t, Config{Backend: backend})
			c.initialize(t)
			if _, err := c.server.RequestCredential(CredentialNeed{Provider: "claude", Scope: testScope}); err != nil {
				t.Fatal(err)
			}
			c.send(t, 2, "consent/grant", tc.first)
			if m := c.response(t, 2); m["error"] != nil {
				t.Fatalf("first grant: %s", m["error"])
			}
			<-backend.read
			if tc.external {
				if _, err := backend.Grant(context.Background(), deny("elsewhere", 2)); err != nil {
					t.Fatal(err)
				}
			}
			c.send(t, 3, "consent/grant", tc.second)
			if m := c.response(t, 3); (m["error"] != nil) != tc.external || frameGeneration(t, m) != 3 {
				t.Fatalf("second grant: %s, %s", m["result"], m["error"])
			}
			c.pending = nil // every frame from here on came after the reply
			close(backend.release)

			changed := c.next(t, isConsentChanged)
			if gen := frameGeneration(t, changed); gen != 3 {
				t.Fatalf("consent/changed for generation %d after the reply for generation 3", gen)
			}
			if state := consentState(t, changed); state != tc.state {
				t.Fatalf("announced state %q, want %q", state, tc.state)
			}
			for _, m := range c.pending {
				if gen := frameGeneration(t, m); gen < 3 {
					t.Fatalf("%s for generation %d after the reply for generation 3", m["method"], gen)
				}
			}
			c.server.mu.Lock()
			open := len(c.server.credentials)
			c.server.mu.Unlock()
			if open != 0 {
				t.Fatal("a credential operation of generation 1 outlived the change")
			}
			for gen := uint64(1); gen < 3; gen++ {
				if err := c.server.mayEmit(Stamp{Epoch: "epoch-test", Generation: gen}); errorCode(err) != wire.CodeConsentChanged {
					t.Fatalf("a private frame of generation %d is still admitted: %v", gen, err)
				}
			}
		})
	}
}

// A view and its notification are one step: while the notification waits for the queue, no reply
// can get between. The change is a revocation that nothing overtakes, and it is delivered.
func TestConsentChangeIsQueuedWithItsView(t *testing.T) {
	backend := newHeldReadBackend(2)
	c := startClient(t, Config{Backend: backend})
	c.initialize(t)
	c.send(t, 2, "consent/grant", deny("a", 1))
	c.response(t, 2)
	<-backend.read

	c.server.out.mu.Lock()
	close(backend.release)
	split := false
	// The refresh either keeps mu while it waits for the queue, or shows the new view without its notification.
	for blocked := time.Now(); !split && time.Since(blocked) < 200*time.Millisecond; time.Sleep(time.Millisecond) {
		if c.server.mu.TryLock() {
			split = c.server.view.Stamp.Generation == 2
			c.server.mu.Unlock()
			blocked = time.Now()
		}
	}
	c.server.out.mu.Unlock()
	if split {
		t.Fatal("generation 2 is in force before its consent/changed is queued")
	}
	if m := c.next(t, isConsentChanged); frameGeneration(t, m) != 2 || consentState(t, m) != wire.ConsentDenied {
		t.Fatalf("revocation not announced: %s", m["params"])
	}
}

// A replayed receipt describes an earlier generation. It must not lower the mark, and a later
// revocation is announced as before.
func TestReplayedReceiptKeepsTheNewestReply(t *testing.T) {
	backend := newHeldReadBackend(2)
	c := startClient(t, Config{Backend: backend})
	c.initialize(t)
	c.send(t, 2, "consent/grant", allow("a", 1))
	c.response(t, 2)
	<-backend.read
	c.send(t, 3, "consent/grant", deny("b", 2))
	c.response(t, 3)
	c.send(t, 4, "consent/grant", allow("a", 1))
	if m := c.response(t, 4); m["error"] != nil || frameGeneration(t, m) != 2 {
		t.Fatalf("replay: %s, %s", m["result"], m["error"])
	}
	close(backend.release)
	if m := c.next(t, isConsentChanged); frameGeneration(t, m) != 3 || consentState(t, m) != wire.ConsentDenied {
		t.Fatalf("after a replayed receipt: %s", m["params"])
	}
}

// A revocation that lands while initialize is being answered is announced first; the health frame
// that follows must not go back to the generation before it.
func TestInitialHealthIsNotOlderThanAnAnnouncedRevocation(t *testing.T) {
	backend := newMemoryBackend()
	var server *Server
	ready := make(chan struct{})
	c := startClient(t, Config{Backend: backend, SystemSignal: func(wire.SystemSignal) {
		<-ready
		if _, err := backend.Grant(context.Background(), deny("elsewhere", 1)); err != nil {
			t.Error(err)
		}
		if err := server.refresh(context.Background()); err != nil {
			t.Error(err)
		}
	}})
	server = c.server
	close(ready)
	c.readMessages()
	c.send(t, 1, "initialize", wire.InitializeParams{SessionID: "s-test", ProtocolVersion: wire.ProtocolVersion, AppVersion: "test", Capabilities: []string{"consent"}, Signals: []wire.SystemSignal{{Kind: wire.SignalWake}}})
	if m := c.response(t, 1); m["error"] != nil || frameGeneration(t, m) != 2 {
		t.Fatalf("initialize: %s, %s", m["result"], m["error"])
	}
	if m := c.next(t, isConsentChanged); frameGeneration(t, m) != 2 || consentState(t, m) != wire.ConsentDenied {
		t.Fatalf("revocation not announced: %s", m["params"])
	}
	c.pending = nil
	if m := c.next(t, func(m map[string]json.RawMessage) bool { return string(m["method"]) == `"engine/health"` }); frameGeneration(t, m) != 2 {
		t.Fatalf("health went back to an older generation: %s", m["params"])
	}
}
