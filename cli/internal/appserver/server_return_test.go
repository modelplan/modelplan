// SPDX-License-Identifier: MIT
package appserver

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
)

// heldViewBackend holds one armed Get, as a view build that is still reading, and writing, when
// the client closes the input.
type heldViewBackend struct {
	*memoryBackend
	armed            atomic.Bool
	entered, release chan struct{}
	finished         atomic.Bool
}

func (b *heldViewBackend) Get(ctx context.Context) (View, error) {
	if b.armed.CompareAndSwap(true, false) {
		close(b.entered)
		<-b.release
		defer b.finished.Store(true)
	}
	return b.memoryBackend.Get(ctx)
}

func TestServeReturnsAfterItsViewBuilds(t *testing.T) {
	for name, start := range map[string]func(b *heldViewBackend, send func(id, method string, p any)){
		"the rebuild after a change": func(b *heldViewBackend, _ func(string, string, any)) { b.changed <- struct{}{} },
		"a request":                  func(_ *heldViewBackend, send func(string, string, any)) { send("2", "rows/subscribe", wire.Empty{}) },
	} {
		t.Run(name, func(t *testing.T) {
			backend := &heldViewBackend{memoryBackend: newMemoryBackend(), entered: make(chan struct{}), release: make(chan struct{})}
			inR, inW := io.Pipe()
			outR, outW := io.Pipe()
			defer outR.Close()
			returned := make(chan struct{})
			go func() {
				defer close(returned)
				if err := New(Config{Backend: backend}).Serve(context.Background(), inR, outW); err != nil {
					t.Errorf("serve: %v", err)
				}
			}()
			send := func(id, method string, p any) {
				t.Helper()
				raw, _ := json.Marshal(p)
				if err := json.NewEncoder(inW).Encode(wire.Request{JSONRPC: wire.JSONRPC, ID: json.RawMessage(id), Method: method, Params: raw}); err != nil {
					t.Fatal(err)
				}
			}
			send("1", "initialize", wire.InitializeParams{SessionID: "return-order", ProtocolVersion: wire.ProtocolVersion, AppVersion: "test", Capabilities: []string{"rows"}})
			reader := bufio.NewReader(outR)
			// The reply and the health notification: the session is initialized.
			for range 2 {
				if _, err := reader.ReadBytes('\n'); err != nil {
					t.Fatal(err)
				}
			}
			go func() { _, _ = io.Copy(io.Discard, reader) }()
			backend.armed.Store(true)
			start(backend, send)
			select {
			case <-backend.entered:
			case <-time.After(5 * time.Second):
				t.Fatal("no view build started")
			}
			inW.Close()
			select {
			case <-returned:
				close(backend.release)
				t.Fatal("the server returned while its view build was still running")
			case <-time.After(300 * time.Millisecond):
			}
			close(backend.release)
			select {
			case <-returned:
			case <-time.After(5 * time.Second):
				t.Fatal("the server did not return")
			}
			if !backend.finished.Load() {
				t.Fatal("the server returned before its view build finished")
			}
		})
	}
}
