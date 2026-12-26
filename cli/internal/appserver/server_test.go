// SPDX-License-Identifier: MIT
package appserver

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

const testScope = "claude.account_usage.saved_login"

// memoryBackend is a test double at U3's backend seam. Its receipts do not prove
// shared-store durability or the real U2 migration/admission implementation.
type memoryBackend struct {
	mu        sync.Mutex
	view      View
	changed   chan struct{}
	committed chan struct{}
	accepted  int
	receipts  map[string]GrantResult
}

func newMemoryBackend() *memoryBackend {
	choice := wire.KeychainAllow
	b := &memoryBackend{changed: make(chan struct{}, 1), committed: make(chan struct{}, 1), receipts: map[string]GrantResult{}}
	b.view = View{Stamp: Stamp{Epoch: "epoch-test", Generation: 1}, Projection: rows.Build(rows.Input{Now: time.Now(), ConsentGeneration: 1, Catalogue: []rows.CatalogueEntry{{ToolID: "claude", Detected: true, ReaderExists: true}}, Consents: []rows.ConsentRecord{{ToolID: "claude", State: rows.ConsentAllowed, Generation: 1}}}), Scopes: []string{testScope}, Consent: wire.ConsentFacts{Scopes: []wire.ConsentScope{{Scope: testScope, Tool: "claude", Route: rows.RouteSavedLoginAPI, State: wire.ConsentAllowed, Keychain: &choice}}}, Diagnostics: []wire.ScopeDiag{}, Health: wire.Health{State: wire.HealthReady, Code: "ok"}}
	return b
}
func (b *memoryBackend) Get(ctx context.Context) (View, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.view, ctx.Err()
}
func (b *memoryBackend) Publish(ctx context.Context, stamp Stamp, write func() error) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if stamp != b.view.Stamp {
		return ProtocolError{wire.CodeConsentChanged}
	}
	return write()
}
func (b *memoryBackend) Changes(context.Context) <-chan struct{} { return b.changed }
func (b *memoryBackend) Grant(ctx context.Context, p wire.ConsentGrantParams) (GrantResult, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if r, ok := b.receipts[p.RequestID]; ok {
		return r, nil
	}
	if p.ExpectStoreEpoch != b.view.Stamp.Epoch || p.ExpectGeneration != b.view.Stamp.Generation {
		return GrantResult{}, ProtocolError{wire.CodeConsentStale}
	}
	b.view.Stamp.Generation++
	gen := b.view.Stamp.Generation
	b.view.Projection.ConsentGeneration = gen
	r := GrantResult{Stamp: b.view.Stamp, Receipt: wire.ConsentReceipt{RequestID: p.RequestID, Committed: true, CommittedGeneration: &gen, Code: wire.ReceiptOK}}
	if len(p.Deny) > 0 || len(p.Forget) > 0 {
		b.view.Consent = wire.ConsentFacts{Scopes: []wire.ConsentScope{{Scope: testScope, Tool: "claude", Route: rows.RouteSavedLoginAPI, State: wire.ConsentDenied}}}
		b.view.Projection = rows.Build(rows.Input{Now: time.Now(), ConsentGeneration: gen, ReadersOff: true})
		b.view.Health = wire.Health{State: wire.HealthDegraded, Code: "revoked"}
	}
	for scope, choice := range p.Keychain {
		if choice == wire.KeychainAllow {
			r.Credentials = append(r.Credentials, CredentialNeed{Provider: "claude", Scope: scope, Interactive: true})
		}
	}
	b.receipts[p.RequestID] = r
	select {
	case b.changed <- struct{}{}:
	default:
	}
	select {
	case b.committed <- struct{}{}:
	default:
	}
	return r, nil
}
func (b *memoryBackend) AcceptCredential(ctx context.Context, stamp Stamp, need CredentialNeed, result wire.CredentialResult) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if stamp != b.view.Stamp {
		return ProtocolError{wire.CodeCredentialRejected}
	}
	if result.Outcome == wire.OutcomeOK {
		b.accepted++
	}
	return ctx.Err()
}

type pipeClient struct {
	exitDetail func() string
	validate   func(map[string]json.RawMessage) error
	pending    []map[string]json.RawMessage
	in         *os.File
	out        *os.File
	messages   chan map[string]json.RawMessage
	done       chan struct{}
	server     *Server
}

func startClient(t *testing.T, config Config) *pipeClient {
	t.Helper()
	inR, inW, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	outR, outW, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	server := New(config)
	client := &pipeClient{in: inW, out: outR, done: make(chan struct{}), server: server}
	go func() { _ = server.Serve(context.Background(), inR, outW); close(client.done) }()
	t.Cleanup(func() {
		_ = inW.Close()
		_ = outR.Close()
		select {
		case <-client.done:
		case <-time.After(2 * time.Second):
			t.Error("server did not close on EOF")
		}
	})
	return client
}
func (c *pipeClient) readMessages() {
	c.messages = make(chan map[string]json.RawMessage, 64)
	go func() {
		defer close(c.messages)
		scanner := bufio.NewScanner(c.out)
		scanner.Buffer(make([]byte, 4096), wire.MaxFrameBytes)
		for scanner.Scan() {
			var m map[string]json.RawMessage
			if json.Unmarshal(scanner.Bytes(), &m) == nil {
				c.messages <- m
			}
		}
	}()
}
func (c *pipeClient) send(t *testing.T, id int, method string, p any) {
	t.Helper()
	raw, err := json.Marshal(p)
	if err != nil {
		t.Fatal(err)
	}
	r := wire.Request{JSONRPC: wire.JSONRPC, ID: json.RawMessage(fmt.Sprint(id)), Method: method, Params: raw}
	b, _ := json.Marshal(r)
	if _, err := c.in.Write(append(b, '\n')); err != nil {
		t.Fatal(err)
	}
}
func (c *pipeClient) next(t *testing.T, predicate func(map[string]json.RawMessage) bool) map[string]json.RawMessage {
	t.Helper()
	for i, m := range c.pending {
		if predicate(m) {
			c.pending = append(c.pending[:i], c.pending[i+1:]...)
			return m
		}
	}
	// A loaded machine can take well over three seconds to answer; the deadline only matters when a reply never comes.
	timeout := time.NewTimer(30 * time.Second)
	defer timeout.Stop()
	for {
		select {
		case m, ok := <-c.messages:
			if !ok {
				detail := ""
				if c.exitDetail != nil {
					detail = c.exitDetail()
				}
				t.Fatalf("server closed before expected response: %s", detail)
			}
			if c.validate != nil {
				if err := c.validate(m); err != nil {
					t.Fatalf("real wire message violates generated schema: %v", err)
				}
			}
			if predicate(m) {
				return m
			}
			c.pending = append(c.pending, m)
		case <-timeout.C:
			detail := ""
			if c.exitDetail != nil {
				detail = c.exitDetail()
			}
			t.Fatalf("timed out waiting for message: %s", detail)
		}
	}
}
func (c *pipeClient) response(t *testing.T, id int) map[string]json.RawMessage {
	return c.next(t, func(m map[string]json.RawMessage) bool { return string(m["id"]) == fmt.Sprint(id) })
}
func (c *pipeClient) initialize(t *testing.T) {
	t.Helper()
	c.initializeWith(t, []string{"rows", "consent", "credentials", "diagnostics"})
}
func (c *pipeClient) initializeWith(t *testing.T, capabilities []string) {
	t.Helper()
	c.readMessages()
	c.send(t, 1, "initialize", wire.InitializeParams{SessionID: "s-test", ProtocolVersion: wire.ProtocolVersion, AppVersion: "test", Capabilities: capabilities})
	m := c.response(t, 1)
	if m["error"] != nil {
		t.Fatalf("initialize: %s", m["error"])
	}
	c.next(t, func(m map[string]json.RawMessage) bool { return string(m["method"]) == `"engine/health"` })
}
func errorOf(t *testing.T, m map[string]json.RawMessage) wire.RPCError {
	t.Helper()
	var e wire.RPCError
	if err := json.Unmarshal(m["error"], &e); err != nil {
		t.Fatal(err)
	}
	return e
}
func deny(id string, gen uint64) wire.ConsentGrantParams {
	return wire.ConsentGrantParams{RequestID: id, ExpectStoreEpoch: "epoch-test", ExpectGeneration: gen, TextVersion: 2, Allow: []string{}, Deny: []string{testScope}}
}

func TestSubscribeReturnsUnchangedCurrentSnapshot(t *testing.T) {
	c := startClient(t, Config{Backend: newMemoryBackend()})
	c.initialize(t)
	c.send(t, 2, "rows/subscribe", wire.Empty{})
	first := c.response(t, 2)
	c.send(t, 3, "rows/subscribe", wire.Empty{})
	second := c.response(t, 3)
	var snapshot wire.Envelope[wire.RowsSnapshot]
	if err := json.Unmarshal(first["result"], &snapshot); err != nil || len(snapshot.Data.Projection.Rows) == 0 {
		t.Fatalf("initial snapshot missing: %v", err)
	}
	if !bytes.Equal(first["result"], second["result"]) {
		t.Fatalf("unchanged subscription did not return the current snapshot: %s", second["result"])
	}
}

func TestHandshakeRowsGenerationAndEOF(t *testing.T) {
	backend := newMemoryBackend()
	c := startClient(t, Config{Backend: backend})
	c.readMessages()
	c.send(t, 2, "rows/subscribe", wire.Empty{})
	if e := errorOf(t, c.response(t, 2)); e.Code != wire.CodeNotInitialized {
		t.Fatal(e)
	}
	c.send(t, 1, "initialize", wire.InitializeParams{SessionID: "s-test", ProtocolVersion: "1.7", AppVersion: "test", Capabilities: []string{"rows", "future"}})
	m := c.response(t, 1)
	var init wire.Envelope[wire.InitializeResult]
	_ = json.Unmarshal(m["result"], &init)
	if init.SessionID != "s-test" || init.StoreEpoch != "epoch-test" || len(init.Data.Capabilities) != 4 {
		t.Fatalf("bad handshake: %+v", init)
	}
	c.send(t, 3, "rows/subscribe", wire.Empty{})
	m = c.response(t, 3)
	var first wire.Envelope[wire.RowsSnapshot]
	_ = json.Unmarshal(m["result"], &first)
	if len(first.Data.Projection.Rows) != 1 || first.Data.Projection.Rows[0].ID != "claude" {
		t.Fatal("row membership changed")
	}
	c.send(t, 4, "consent/grant", deny("r-revoke", 1))
	m = c.response(t, 4)
	var receipt wire.Envelope[wire.ConsentReceipt]
	_ = json.Unmarshal(m["result"], &receipt)
	if !receipt.Data.Committed || receipt.ConsentGeneration != 2 {
		t.Fatal("commit receipt missing")
	}
	m = c.next(t, func(m map[string]json.RawMessage) bool { return string(m["method"]) == `"rows/changed"` })
	var changed wire.Envelope[wire.RowsSnapshot]
	_ = json.Unmarshal(m["params"], &changed)
	if changed.ConsentGeneration != 2 || changed.Data.Sequence <= first.Data.Sequence || len(changed.Data.Projection.Rows) != 0 || changed.Data.Projection.RowsSummary.State != rows.SummaryStateReadersOff {
		t.Fatal("revoke did not replace rows")
	}
	c.send(t, 5, "shutdown", wire.Empty{})
	if m := c.response(t, 5); m["error"] != nil {
		t.Fatal("shutdown failed")
	}
	select {
	case <-c.done:
	case <-time.After(time.Second):
		t.Fatal("shutdown did not exit")
	}
}

func TestProtocolMismatchAndMalformedFramesExit(t *testing.T) {
	t.Run("major mismatch", func(t *testing.T) {
		c := startClient(t, Config{})
		c.readMessages()
		c.send(t, 1, "initialize", wire.InitializeParams{SessionID: "s", ProtocolVersion: "2.0", AppVersion: "test", Capabilities: []string{}})
		if e := errorOf(t, c.response(t, 1)); e.Code != wire.CodeProtocolMismatch {
			t.Fatal(e)
		}
		select {
		case <-c.done:
		case <-time.After(time.Second):
			t.Fatal("mismatch session stayed alive")
		}
	})
	for _, frame := range []string{"[]\n", "{\"jsonrpc\":\"2.0\",\"method\":\"a\",\"method\":\"b\"}\n", string([]byte{0xff, '\n'})} {
		t.Run("invalid frame", func(t *testing.T) {
			c := startClient(t, Config{})
			_, _ = io.WriteString(c.in, frame)
			select {
			case <-c.done:
			case <-time.After(time.Second):
				t.Fatal("bad frame did not end session")
			}
		})
	}
	t.Run("unterminated oversized", func(t *testing.T) {
		c := startClient(t, Config{})
		writeDone := make(chan struct{})
		go func() { defer close(writeDone); _, _ = io.WriteString(c.in, strings.Repeat("x", wire.MaxFrameBytes+1)) }()
		select {
		case <-c.done:
		case <-time.After(time.Second):
			t.Fatal("unterminated frame waited for newline")
		}
		<-writeDone
	})
}

func TestQueryCapsCancellationAndControlPriority(t *testing.T) {
	backend := newMemoryBackend()
	started := make(chan struct{}, 16)
	wait := func(ctx context.Context, _ json.RawMessage, stamp Stamp) (Reply, error) {
		started <- struct{}{}
		<-ctx.Done()
		return Reply{}, ctx.Err()
	}
	c := startClient(t, Config{Backend: backend, Handlers: map[string]Handler{"history/query": {Query: true, Private: true, Handle: wait}}, RequestTimeout: time.Second})
	c.initialize(t)
	c.send(t, 10, "history/query", wire.Empty{})
	c.send(t, 11, "history/query", wire.Empty{})
	<-started
	<-started
	c.send(t, 12, "history/query", wire.Empty{})
	if e := errorOf(t, c.response(t, 12)); e.Code != wire.CodeBusy {
		t.Fatal(e)
	}
	c.send(t, 13, "consent/grant", deny("tighten", 1))
	if m := c.response(t, 13); m["error"] != nil {
		t.Fatal("revoke blocked behind queries")
	}
	cancel := wire.Request{JSONRPC: wire.JSONRPC, Method: "$/cancel", Params: json.RawMessage(`{"id":10}`)}
	b, _ := json.Marshal(cancel)
	_, _ = c.in.Write(append(b, '\n'))
	if e := errorOf(t, c.response(t, 10)); e.Code != wire.CodeCanceled {
		t.Fatal(e)
	}
}

func TestLateCredentialRejectedAndNoTokenExposure(t *testing.T) {
	backend := newMemoryBackend()
	c := startClient(t, Config{Backend: backend})
	c.initialize(t)
	if _, err := c.server.RequestCredential(CredentialNeed{Provider: "claude", Scope: testScope, Interactive: true}); err == nil {
		t.Fatal("background entry admitted foreground prompt")
	}
	op, err := c.server.RequestCredential(CredentialNeed{Provider: "claude", Scope: testScope})
	if err != nil {
		t.Fatal(err)
	}
	m := c.next(t, func(m map[string]json.RawMessage) bool { return string(m["method"]) == `"credentials/request"` })
	var request wire.Envelope[wire.CredentialRequest]
	_ = json.Unmarshal(m["params"], &request)
	if request.Data.Interactive || request.Data.OperationID != op {
		t.Fatal("background operation may prompt")
	}
	if _, err := c.server.RequestCredential(CredentialNeed{Provider: "claude", Scope: testScope}); err == nil {
		t.Fatal("per-provider credential cap ignored")
	}
	c.send(t, 5, "consent/grant", deny("revoke-credential", 1))
	c.response(t, 5)
	token := "token-canary-must-never-be-echoed"
	c.send(t, 6, "credentials/result", wire.CredentialResult{OperationID: op, Outcome: wire.OutcomeOK, AccessToken: &token})
	m = c.response(t, 6)
	if e := errorOf(t, m); e.Code != wire.CodeCredentialRejected {
		t.Fatal(e)
	}
	b, _ := json.Marshal(m)
	if strings.Contains(string(b), token) {
		t.Fatal("token echoed")
	}
	backend.mu.Lock()
	accepted := backend.accepted
	backend.mu.Unlock()
	if accepted != 0 {
		t.Fatal("late credential used")
	}
	c.send(t, 7, "diagnostics/get", wire.Empty{})
	b, _ = json.Marshal(c.response(t, 7))
	if strings.Contains(string(b), token) {
		t.Fatal("token in diagnostics")
	}
}

func TestSlowReaderEndsSessionAndReceiptReplays(t *testing.T) {
	backend := newMemoryBackend()
	completed := make(chan struct{}, 2)
	handler := func(_ context.Context, _ json.RawMessage, stamp Stamp) (Reply, error) {
		completed <- struct{}{}
		return Reply{Stamp: stamp, Scopes: []string{testScope}, Data: wire.HistoryPage{Items: []wire.HistoryItem{{At: time.Now(), Model: ptrString(strings.Repeat("synthetic", 32768))}}}}, nil
	}
	c := startClient(t, Config{Backend: backend, Handlers: map[string]Handler{"history/query": {Query: true, Private: true, Handle: handler}}, WriteTimeout: wire.WriteTimeout})
	// Read just the handshake and health, then stop draining the actual OS pipe.
	reader := bufio.NewReader(c.out)
	c.send(t, 1, "initialize", wire.InitializeParams{SessionID: "s-slow", ProtocolVersion: "1.0", AppVersion: "test", Capabilities: []string{"rows"}})
	for i := 0; i < 2; i++ {
		if _, err := reader.ReadBytes('\n'); err != nil {
			t.Fatal(err)
		}
	}
	c.send(t, 10, "history/query", wire.Empty{})
	c.send(t, 11, "history/query", wire.Empty{})
	<-completed
	<-completed
	// Establish that a large data frame has started before committing revoke;
	// otherwise the generation fence may discard both frames before any write.
	if _, err := reader.ReadByte(); err != nil {
		t.Fatal(err)
	}
	c.send(t, 12, "consent/grant", deny("lost-receipt", 1))
	select {
	case <-backend.committed:
	case <-time.After(time.Second):
		t.Fatal("revoke stalled behind data writer")
	}
	select {
	case <-c.done:
	case <-time.After(wire.WriteTimeout + 2*time.Second):
		t.Fatal("stuck writer exceeded bounded timeout")
	}
	backend.mu.Lock()
	health := backend.view.Health
	backend.mu.Unlock()
	if health.State != wire.HealthDegraded {
		t.Fatal("health change lost")
	}
	replay := startClient(t, Config{Backend: backend})
	replay.initialize(t)
	replay.send(t, 3, "consent/grant", deny("lost-receipt", 1))
	m := replay.response(t, 3)
	var result wire.Envelope[wire.ConsentReceipt]
	_ = json.Unmarshal(m["result"], &result)
	if !result.Data.Committed || *result.Data.CommittedGeneration != 2 {
		t.Fatal("receipt did not replay across session")
	}
}
func ptrString(s string) *string { return &s }

func TestSupervisionContractAndEnvironment(t *testing.T) {
	now := time.Now()
	crashes := []time.Time{}
	for i, want := range []time.Duration{time.Second, 2 * time.Second, 4 * time.Second, 8 * time.Second} {
		crashes = append(crashes, now.Add(-time.Duration(i)*time.Second))
		delay, ok := RestartDelay(crashes, now, false)
		if !ok || delay != want {
			t.Fatalf("restart %d = %v %v", i, delay, ok)
		}
	}
	crashes = append(crashes, now)
	if _, ok := RestartDelay(crashes, now, false); ok {
		t.Fatal("fifth crash did not stop")
	}
	if _, ok := RestartDelay(nil, now, true); ok {
		t.Fatal("protocol mismatch restarted")
	}
	filtered := ChildEnvironment([]string{"HOME=/synthetic", "PATH=/bin", "SECRET=canary", "KIMI_AUTH_TOKEN=canary", "KIMI_CODE_API_KEY=synthetic"})
	if strings.Contains(strings.Join(filtered, "\n"), "canary") || len(filtered) != 3 {
		t.Fatal("child environment not allow-listed")
	}
}

func TestErrorsAreSanitized(t *testing.T) {
	c := startClient(t, Config{Backend: newMemoryBackend(), Handlers: map[string]Handler{"test/error": {Handle: func(context.Context, json.RawMessage, Stamp) (Reply, error) {
		return Reply{}, errors.New("provider token-canary /private/user")
	}}}})
	c.initialize(t)
	c.send(t, 2, "test/error", wire.Empty{})
	m := c.response(t, 2)
	b, _ := json.Marshal(m)
	if strings.Contains(string(b), "canary") || strings.Contains(string(b), "/private") {
		t.Fatal("raw implementation error exported")
	}
	if errorOf(t, m).Code != wire.CodeInternal {
		t.Fatal("unexpected error classification")
	}
}

func TestRequestCapStillAdmitsTightening(t *testing.T) {
	backend := newMemoryBackend()
	started := make(chan struct{}, wire.MaxRequests)
	c := startClient(t, Config{Backend: backend, RequestTimeout: 5 * time.Second, Handlers: map[string]Handler{"test/wait": {Handle: func(ctx context.Context, _ json.RawMessage, _ Stamp) (Reply, error) {
		started <- struct{}{}
		<-ctx.Done()
		return Reply{}, ctx.Err()
	}}}})
	c.initialize(t)
	for i := 0; i < wire.MaxRequests; i++ {
		c.send(t, 20+i, "test/wait", wire.Empty{})
	}
	for i := 0; i < wire.MaxRequests; i++ {
		<-started
	}
	c.send(t, 50, "test/wait", wire.Empty{})
	if errorOf(t, c.response(t, 50)).Code != wire.CodeBusy {
		t.Fatal("request cap ignored")
	}
	c.send(t, 51, "consent/grant", deny("revoke-at-cap", 1))
	if m := c.response(t, 51); m["error"] != nil {
		t.Fatal("tightening was busy at normal request cap")
	}
	_, _ = io.WriteString(c.in, "{\"jsonrpc\":\"2.0\",\"method\":\"$/cancel\",\"params\":{\"id\":20}}\n")
	if errorOf(t, c.response(t, 20)).Code != wire.CodeCanceled {
		t.Fatal("cancel did not produce terminal response")
	}
}

func TestLateQueryAndFailureDoNotChangeRows(t *testing.T) {
	backend := newMemoryBackend()
	started := make(chan struct{})
	release := make(chan struct{})
	c := startClient(t, Config{Backend: backend, Handlers: map[string]Handler{
		"history/query": {Query: true, Private: true, Handle: func(ctx context.Context, _ json.RawMessage, stamp Stamp) (Reply, error) {
			close(started)
			select {
			case <-release:
			case <-ctx.Done():
				return Reply{}, ctx.Err()
			}
			return Reply{Stamp: stamp, Scopes: []string{testScope}, Data: wire.HistoryPage{Items: []wire.HistoryItem{{At: time.Now(), Model: ptrString("private-query-canary")}}}}, nil
		}},
		"cockpit/query": {Query: true, Private: true, Handle: func(context.Context, json.RawMessage, Stamp) (Reply, error) {
			return Reply{}, ProtocolError{wire.CodeHistoryUnavailable}
		}},
	}})
	c.initialize(t)
	c.send(t, 2, "rows/subscribe", wire.Empty{})
	c.response(t, 2)
	c.send(t, 3, "history/query", wire.Empty{})
	<-started
	c.send(t, 4, "consent/grant", deny("revoke-query", 1))
	c.response(t, 4)
	close(release)
	response := c.response(t, 3)
	b, _ := json.Marshal(response)
	if errorOf(t, response).Code != wire.CodeConsentChanged || strings.Contains(string(b), "private-query-canary") {
		t.Fatal("late private query escaped fence")
	}
	c.send(t, 5, "cockpit/query", wire.Empty{})
	if errorOf(t, c.response(t, 5)).Code != wire.CodeHistoryUnavailable {
		t.Fatal("query error classification lost")
	}
	c.send(t, 6, "rows/subscribe", wire.Empty{})
	var snapshot wire.Envelope[wire.RowsSnapshot]
	response = c.response(t, 6)
	_ = json.Unmarshal(response["result"], &snapshot)
	if snapshot.ConsentGeneration != 2 || len(snapshot.Data.Projection.Rows) != 0 {
		t.Fatal("query failure mutated rows")
	}
}

type committedErrorBackend struct{ *memoryBackend }

func (b committedErrorBackend) Grant(ctx context.Context, p wire.ConsentGrantParams) (GrantResult, error) {
	r, err := b.memoryBackend.Grant(ctx, p)
	if err != nil {
		return r, err
	}
	return r, context.Canceled
}
func TestCommittedReceiptSurvivesBackendCancellation(t *testing.T) {
	c := startClient(t, Config{Backend: committedErrorBackend{newMemoryBackend()}})
	c.initialize(t)
	c.send(t, 2, "consent/grant", deny("commit-before-cancel", 1))
	m := c.response(t, 2)
	if m["error"] != nil {
		t.Fatal("committed change returned error")
	}
	var result wire.Envelope[wire.ConsentReceipt]
	_ = json.Unmarshal(m["result"], &result)
	if !result.Data.Committed || result.Data.CommittedGeneration == nil || *result.Data.CommittedGeneration != 2 {
		t.Fatal("committed generation lost")
	}
}

func TestMatchingCredentialIsConsumedOnce(t *testing.T) {
	backend := newMemoryBackend()
	c := startClient(t, Config{Backend: backend})
	c.initialize(t)
	op, err := c.server.RequestCredential(CredentialNeed{Provider: "claude", Scope: testScope})
	if err != nil {
		t.Fatal(err)
	}
	c.next(t, func(m map[string]json.RawMessage) bool { return string(m["method"]) == `"credentials/request"` })
	token := "synthetic-valid-access-token"
	result := wire.CredentialResult{OperationID: op, Outcome: wire.OutcomeOK, AccessToken: &token}
	c.send(t, 2, "credentials/result", result)
	m := c.response(t, 2)
	if m["error"] != nil {
		t.Fatal("matching operation rejected")
	}
	b, _ := json.Marshal(m)
	if strings.Contains(string(b), token) {
		t.Fatal("token in acknowledgment")
	}
	c.send(t, 3, "credentials/result", result)
	if errorOf(t, c.response(t, 3)).Code != wire.CodeCredentialRejected {
		t.Fatal("credential operation reused")
	}
	backend.mu.Lock()
	accepted := backend.accepted
	backend.mu.Unlock()
	if accepted != 1 {
		t.Fatal("credential used more than once")
	}
}

func TestStringCancellationUsesDecodedID(t *testing.T) {
	started := make(chan struct{})
	c := startClient(t, Config{Backend: newMemoryBackend(), RequestTimeout: 5 * time.Second, Handlers: map[string]Handler{"test/wait": {Handle: func(ctx context.Context, _ json.RawMessage, _ Stamp) (Reply, error) {
		close(started)
		<-ctx.Done()
		return Reply{}, ctx.Err()
	}}}})
	c.initialize(t)
	_, _ = io.WriteString(c.in, "{\"jsonrpc\":\"2.0\",\"id\":\"thread\",\"method\":\"test/wait\",\"params\":{}}\n")
	<-started
	_, _ = io.WriteString(c.in, "{\"jsonrpc\":\"2.0\",\"method\":\"$/cancel\",\"params\":{\"id\":\"\\u0074hread\"}}\n")
	response := c.next(t, func(m map[string]json.RawMessage) bool { return string(m["id"]) == `"thread"` })
	if errorOf(t, response).Code != wire.CodeCanceled {
		t.Fatal("equivalent string ID was not canceled")
	}
}

func TestRequestDeadlineProducesTerminalResponse(t *testing.T) {
	c := startClient(t, Config{Backend: newMemoryBackend(), RequestTimeout: 20 * time.Millisecond, Handlers: map[string]Handler{"test/wait": {Handle: func(ctx context.Context, _ json.RawMessage, _ Stamp) (Reply, error) {
		<-ctx.Done()
		return Reply{}, ctx.Err()
	}}}})
	c.initialize(t)
	c.send(t, 2, "test/wait", wire.Empty{})
	if errorOf(t, c.response(t, 2)).Code != wire.CodeCanceled {
		t.Fatal("deadline left request without terminal response")
	}
}

func TestReceiptReplayKeepsCommittedEnvelopeStamp(t *testing.T) {
	backend := newMemoryBackend()
	_, err := backend.Grant(context.Background(), deny("original", 1))
	if err != nil {
		t.Fatal(err)
	}
	_, err = backend.Grant(context.Background(), deny("later", 2))
	if err != nil {
		t.Fatal(err)
	}
	c := startClient(t, Config{Backend: backend})
	c.initialize(t)
	c.send(t, 2, "consent/grant", deny("original", 1))
	var receipt wire.Envelope[wire.ConsentReceipt]
	response := c.response(t, 2)
	if err := json.Unmarshal(response["result"], &receipt); err != nil {
		t.Fatal(err)
	}
	if receipt.StoreEpoch != "epoch-test" || receipt.ConsentGeneration != 2 || receipt.Data.CommittedGeneration == nil || *receipt.Data.CommittedGeneration != receipt.ConsentGeneration {
		t.Fatal("receipt was mislabeled with a later context")
	}
}

func TestPublicMutationResultSurvivesConsentChange(t *testing.T) {
	backend := newMemoryBackend()
	started := make(chan struct{})
	release := make(chan struct{})
	c := startClient(t, Config{Backend: backend, Handlers: map[string]Handler{"test/mutation": {Handle: func(ctx context.Context, _ json.RawMessage, stamp Stamp) (Reply, error) {
		close(started)
		select {
		case <-release:
		case <-ctx.Done():
			return Reply{}, ctx.Err()
		}
		return Reply{Stamp: stamp, Data: "completed"}, nil
	}}}})
	c.initialize(t)
	c.send(t, 2, "test/mutation", wire.Empty{})
	<-started
	c.send(t, 3, "consent/grant", deny("revoke-during-public-mutation", 1))
	c.response(t, 3)
	close(release)
	response := c.response(t, 2)
	if response["error"] != nil {
		t.Fatalf("public mutation receipt was discarded: %s", response["error"])
	}
}

type resetCapabilityBackend struct{ *memoryBackend }

func (b resetCapabilityBackend) Capabilities() []string {
	return []string{"rows", CapabilityResetEvents, CapabilityResetEventLinksV1, CapabilityResetArrivalsV1}
}

func TestResetEventsCapabilityControlsSnapshotsAndChanges(t *testing.T) {
	for _, tc := range []struct {
		name    string
		caps    []string
		enabled bool
		links   bool
	}{
		{"negotiated", []string{"rows", "resetEvents", "resetEventLinksV1"}, true, true},
		{"local evidence", []string{"rows", "resetEvents", "resetArrivalsV1"}, true, false},
		{"old events", []string{"rows", "resetEvents"}, true, false},
		{"links alone", []string{"rows", "resetEventLinksV1"}, false, false},
		{"legacy", []string{"rows"}, false, false},
		{"obsolete alias", []string{"rows", "reset_events_v1"}, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			b := newMemoryBackend()
			events := []rows.ResetEvent{{ID: "first", RowID: "claude", Arrivals: []rows.ResetArrival{{SubscriptionRef: "0123456789abcdef", State: "cannot_tell"}}, Source: rows.ResetSource{Links: []rows.ResetLink{{Type: "aihot", URL: "https://aihot.news/reset"}}}}}
			b.view.ResetEvents = &events
			c := startClient(t, Config{Backend: resetCapabilityBackend{b}})
			c.readMessages()
			c.send(t, 1, "initialize", wire.InitializeParams{SessionID: "s-test", ProtocolVersion: wire.ProtocolVersion, AppVersion: "test", Capabilities: tc.caps})
			var init wire.Envelope[wire.InitializeResult]
			if err := json.Unmarshal(c.response(t, 1)["result"], &init); err != nil {
				t.Fatal(err)
			}
			found := false
			for _, cap := range init.Data.Capabilities {
				if cap == "resetEvents" {
					found = true
				}
				if cap == "reset_events_v1" {
					t.Fatal("obsolete capability advertised")
				}
			}
			if !found {
				t.Fatal("resetEvents not advertised")
			}
			c.send(t, 2, "rows/subscribe", wire.Empty{})
			var first wire.Envelope[wire.RowsSnapshot]
			if err := json.Unmarshal(c.response(t, 2)["result"], &first); err != nil {
				t.Fatal(err)
			}
			if (first.Data.Projection.ResetEvents != nil) != tc.enabled {
				t.Fatalf("subscription capability mismatch: %+v", first.Data.Projection.ResetEvents)
			}
			if tc.enabled && (len((*first.Data.Projection.ResetEvents)[0].Arrivals) > 0) != slices.Contains(tc.caps, CapabilityResetArrivalsV1) {
				t.Fatal("arrival capability mismatch")
			}
			if tc.enabled && (len((*first.Data.Projection.ResetEvents)[0].Source.Links) > 0) != tc.links {
				t.Fatal("snapshot links capability mismatch")
			}
			b.mu.Lock()
			changed := []rows.ResetEvent{{ID: "second", RowID: "claude", Arrivals: []rows.ResetArrival{{SubscriptionRef: "0123456789abcdef", State: "cannot_tell"}}, Source: rows.ResetSource{Links: []rows.ResetLink{{Type: "aihot", URL: "https://aihot.news/reset"}}}}}
			b.view.ResetEvents = &changed
			b.mu.Unlock()
			b.changed <- struct{}{}
			msg := c.next(t, func(m map[string]json.RawMessage) bool { return string(m["method"]) == `"rows/changed"` })
			var next wire.Envelope[wire.RowsSnapshot]
			if err := json.Unmarshal(msg["params"], &next); err != nil {
				t.Fatal(err)
			}
			if (next.Data.Projection.ResetEvents != nil) != tc.enabled {
				t.Fatalf("notification capability mismatch: %+v", next.Data.Projection.ResetEvents)
			}
			if tc.enabled && (len((*next.Data.Projection.ResetEvents)[0].Arrivals) > 0) != slices.Contains(tc.caps, CapabilityResetArrivalsV1) {
				t.Fatal("arrival capability mismatch")
			}
			if tc.enabled && (len((*next.Data.Projection.ResetEvents)[0].Source.Links) > 0) != tc.links {
				t.Fatal("notification links capability mismatch")
			}
			if len(changed[0].Source.Links) != 1 {
				t.Fatal("projection mutated shared event")
			}
			if tc.enabled && (*next.Data.Projection.ResetEvents)[0].ID != "second" {
				t.Fatal("notification lost updated event")
			}
		})
	}
}

func TestDiagnosticsReportTheLastErrorClass(t *testing.T) {
	c := startClient(t, Config{Backend: newMemoryBackend(), LastErrorClass: func() string { return "pac-unsupported" }})
	c.readMessages()
	c.send(t, 1, "initialize", wire.InitializeParams{SessionID: "diag", ProtocolVersion: wire.ProtocolVersion, AppVersion: "test", Capabilities: []string{"diagnostics"}})
	if m := c.response(t, 1); m["error"] != nil {
		t.Fatal(string(m["error"]))
	}
	c.send(t, 2, "diagnostics/get", wire.Empty{})
	m := c.response(t, 2)
	if !bytes.Contains(m["result"], []byte(`"lastErrorClass":"pac-unsupported"`)) {
		t.Fatalf("diagnostics: %s", m["result"])
	}
}

func TestRefreshDecisionDiagnosticsCapability(t *testing.T) {
	for _, enabled := range []bool{false, true} {
		t.Run(fmt.Sprint(enabled), func(t *testing.T) {
			decisions := func() []wire.RefreshDecision {
				return []wire.RefreshDecision{{AgoSeconds: 2, Scope: wire.DecisionCodexRuntime, Outcome: wire.DecisionSucceeded, Reason: wire.DecisionCompleted}}
			}
			c := startClient(t, Config{Backend: newMemoryBackend(), RefreshDecisions: decisions})
			c.readMessages()
			caps := []string{"diagnostics"}
			if enabled {
				caps = append(caps, "refreshDecisionsV1")
			}
			c.send(t, 1, "initialize", wire.InitializeParams{SessionID: "diag", ProtocolVersion: wire.ProtocolVersion, AppVersion: "test", Capabilities: caps})
			if m := c.response(t, 1); m["error"] != nil {
				t.Fatal(string(m["error"]))
			}
			c.send(t, 2, "diagnostics/get", wire.Empty{})
			m := c.response(t, 2)
			var envelope struct {
				Data map[string]json.RawMessage `json:"data"`
			}
			if err := json.Unmarshal(m["result"], &envelope); err != nil {
				t.Fatal(err)
			}
			_, present := envelope.Data["refreshDecisions"]
			if present != enabled {
				t.Fatalf("capability=%v, payload=%s", enabled, m["result"])
			}
		})
	}
}

type blockingCredentialBackend struct {
	*memoryBackend
	entered, release chan struct{}
}

func (b blockingCredentialBackend) AcceptCredential(ctx context.Context, stamp Stamp, need CredentialNeed, result wire.CredentialResult) error {
	close(b.entered)
	<-b.release
	return b.memoryBackend.AcceptCredential(ctx, stamp, need, result)
}

// The operation is spent when its result arrives, but its read is what the one-per-provider
// rule protects: a second operation must wait for the read, not only for the result.
func TestExplicitCredentialHoldsProviderUntilItsReadEnds(t *testing.T) {
	backend := blockingCredentialBackend{newMemoryBackend(), make(chan struct{}), make(chan struct{})}
	c := startClient(t, Config{Backend: backend})
	c.initialize(t)
	op, err := c.server.RequestCredential(CredentialNeed{Provider: "claude", Scope: testScope})
	if err != nil {
		t.Fatal(err)
	}
	c.next(t, func(m map[string]json.RawMessage) bool { return string(m["method"]) == `"credentials/request"` })
	c.send(t, 2, "credentials/result", wire.CredentialResult{OperationID: op, Outcome: wire.OutcomeNotFound})
	<-backend.entered
	if active, _ := c.server.CredentialHold("claude"); !active {
		t.Fatal("provider free while the explicit read runs")
	}
	if _, err := c.server.RequestCredential(CredentialNeed{Provider: "claude", Scope: testScope}); err == nil {
		t.Fatal("second operation opened during the read")
	}
	close(backend.release)
	if m := c.response(t, 2); m["error"] != nil {
		t.Fatal("result rejected")
	}
	active, until := c.server.CredentialHold("claude")
	if active || !until.After(time.Now()) {
		t.Fatalf("after the read: active=%v until=%v", active, until)
	}
}

type racingGrantBackend struct {
	*memoryBackend
	server func() *Server
	raced  chan error
}

// Grant commits, then a background reader reaches the operation table before the handler does.
func (b *racingGrantBackend) Grant(ctx context.Context, p wire.ConsentGrantParams) (GrantResult, error) {
	result, err := b.memoryBackend.Grant(ctx, p)
	if err != nil {
		return result, err
	}
	_, raced := b.server().RequestCredential(CredentialNeed{Provider: "claude", Scope: testScope})
	b.raced <- raced
	result.Credentials = []CredentialNeed{{Provider: "claude", Scope: testScope, Interactive: true}}
	return result, nil
}

// A user who presses Allow gets the Keychain prompt: the provider is theirs from before the
// consent commit, so nothing background can open the one operation first and drop the prompt.
func TestKeychainAllowOwnsProviderBeforeConsentCommits(t *testing.T) {
	backend := &racingGrantBackend{memoryBackend: newMemoryBackend(), raced: make(chan error, 1)}
	c := startClient(t, Config{Backend: backend})
	backend.server = func() *Server { return c.server }
	c.initialize(t)
	view, err := backend.Get(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	c.send(t, 2, "consent/grant", wire.ConsentGrantParams{RequestID: "prompt", ExpectStoreEpoch: view.Stamp.Epoch, ExpectGeneration: view.Stamp.Generation, TextVersion: 1, Allow: []string{testScope}, Deny: []string{}, Keychain: map[string]wire.KeychainChoice{testScope: wire.KeychainAllow}})
	request := c.next(t, func(m map[string]json.RawMessage) bool { return string(m["method"]) == `"credentials/request"` })
	var params wire.Envelope[wire.CredentialRequest]
	if err := json.Unmarshal(request["params"], &params); err != nil {
		t.Fatal(err)
	}
	if !params.Data.Interactive {
		t.Fatalf("the prompt lost to a background read: %+v", params.Data)
	}
	var protocol ProtocolError
	if raced := <-backend.raced; !errors.As(raced, &protocol) || protocol.Code != wire.CodeBusy {
		t.Fatalf("background operation during the grant: %v", raced)
	}
}

func TestKeychainAllowResumesAfterDisconnectCleanup(t *testing.T) {
	for _, tc := range []struct {
		name    string
		revoked bool
		expired bool
	}{
		{name: "same generation"},
		{name: "superseded grant", revoked: true},
		{name: "expired action", expired: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			backend := newMemoryBackend()
			backend.view.Consent.Scopes[0].CleanupPending = true
			stamp := backend.view.Stamp
			c := startClient(t, Config{Backend: backend})
			c.initialize(t)
			c.send(t, 2, "consent/grant", wire.ConsentGrantParams{
				RequestID: "pending-keychain", ExpectStoreEpoch: stamp.Epoch, ExpectGeneration: stamp.Generation,
				TextVersion: 1, Allow: []string{testScope}, Deny: []string{},
				Keychain: map[string]wire.KeychainChoice{testScope: wire.KeychainAllow},
			})
			if m := c.response(t, 2); m["error"] != nil {
				t.Fatalf("re-grant failed: %s", m["error"])
			}
			for _, m := range c.pending {
				if string(m["method"]) == `"credentials/request"` {
					t.Fatal("credential request dispatched during cleanup")
				}
			}
			if held, _ := c.server.CredentialHold("claude"); !held {
				t.Fatal("background reader could displace the deferred interactive request")
			}
			if tc.expired {
				c.server.mu.Lock()
				grant := c.server.deferredCredentialGrants["claude"]
				grant.expires = time.Now().Add(-time.Second)
				c.server.deferredCredentialGrants["claude"] = grant
				c.server.mu.Unlock()
			}
			backend.mu.Lock()
			scope := backend.view.Consent.Scopes[0]
			scope.CleanupPending = false
			if tc.revoked {
				backend.view.Stamp.Generation++
				backend.view.Projection.ConsentGeneration = backend.view.Stamp.Generation
				scope.State = wire.ConsentDenied
			}
			backend.view.Consent.Scopes = []wire.ConsentScope{scope}
			stamp = backend.view.Stamp
			backend.mu.Unlock()
			// The same readView path handles watcher changes. The readback response
			// marks the end of the control frames emitted by this refresh.
			c.send(t, 3, "consent/get", wire.Empty{})
			if m := c.response(t, 3); m["error"] != nil {
				t.Fatalf("consent readback failed: %s", m["error"])
			}
			c.send(t, 4, "consent/get", wire.Empty{})
			if m := c.response(t, 4); m["error"] != nil {
				t.Fatalf("second consent readback failed: %s", m["error"])
			}
			count := 0
			for _, m := range c.pending {
				if string(m["method"]) != `"credentials/request"` {
					continue
				}
				count++
				var request wire.Envelope[wire.CredentialRequest]
				if err := json.Unmarshal(m["params"], &request); err != nil {
					t.Fatal(err)
				}
				if request.StoreEpoch != stamp.Epoch || request.ConsentGeneration != stamp.Generation || !request.Data.Interactive || request.Data.Scope != testScope {
					t.Fatalf("wrong credential request after cleanup: %+v", request)
				}
			}
			want := 1
			if tc.revoked || tc.expired {
				want = 0
			}
			if count != want {
				t.Fatalf("credential requests after cleanup = %d, want %d", count, want)
			}
		})
	}
}
