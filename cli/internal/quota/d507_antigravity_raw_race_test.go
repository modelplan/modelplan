// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"
)

// Codex review on #1386 (antigravity.go:253): several same-kind servers answer at once and share the capture sink.
// Run with -race: an unsynchronized sink is a concurrent map write.
func TestAntigravityRawCaptureIsSafeWithConcurrentServers(t *testing.T) {
	oldVerify, oldOwner := antigravityVerify, antigravitySocketOwner
	antigravityVerify = func(context.Context, AntigravityServer) error { return nil }
	antigravitySocketOwner = func(context.Context, AntigravityServer, int) bool { return true }
	defer func() { antigravityVerify, antigravitySocketOwner = oldVerify, oldOwner }()
	var servers []AntigravityServer
	for i := 0; i < 8; i++ {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Write([]byte(`{"userStatus":{"cascadeModelConfigData":{"clientModelConfigs":[]}}}`))
		}))
		defer srv.Close()
		_, portText, _ := net.SplitHostPort(srv.Listener.Addr().String())
		port, _ := strconv.Atoi(portText)
		servers = append(servers, AntigravityServer{PID: i + 1, Port: port, CSRF: "csrf-token-abc", Kind: "ide"})
	}
	now := time.Now().UTC()
	for round := 0; round < 20; round++ {
		ctx, snapshot := antigravityRawCapture(context.Background(), map[string]bool{"GetUserStatus": true})
		fetchAntigravityCandidates(ctx, nil, servers, now, false)
		got := snapshot() // read while slower candidates may still be writing
		for range got {
		}
		time.Sleep(time.Millisecond)
	}
}
