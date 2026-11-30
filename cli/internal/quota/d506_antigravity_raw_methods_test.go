// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// #914 review macrev2-914-3: a shape capture requests only the Antigravity RPC methods whose
// prompts were answered yes, in every answer order, against a hub (summary first) and a
// standalone server; with no method approved, or the reader not admitted, nothing is requested.
func TestAntigravityRawRequestsOnlyApprovedMethods(t *testing.T) {
	var mu sync.Mutex
	var hits []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		hits = append(hits, r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:])
		mu.Unlock()
		if strings.HasSuffix(r.URL.Path, "RetrieveUserQuotaSummary") {
			w.Write([]byte(`{"response":{"groups":[{"displayName":"Gemini","buckets":[{"window":"weekly","remainingFraction":0.5}]}]}}`))
			return
		}
		w.Write([]byte(`{"userStatus":{"cascadeModelConfigData":{"clientModelConfigs":[]}}}`))
	}))
	defer srv.Close()
	_, portText, _ := net.SplitHostPort(srv.Listener.Addr().String())
	port, _ := strconv.Atoi(portText)
	oldVerify, oldOwner := antigravityVerify, antigravitySocketOwner
	antigravityVerify = func(context.Context, AntigravityServer) error { return nil }
	antigravitySocketOwner = func(context.Context, AntigravityServer, int) bool { return true }
	defer func() { antigravityVerify, antigravitySocketOwner = oldVerify, oldOwner }()
	now := time.Now().UTC()
	const sum, status = "RetrieveUserQuotaSummary", "GetUserStatus"
	for _, hub := range []bool{true, false} {
		ctx := WithAntigravityServer(context.Background(), AntigravityServer{PID: 1, Port: port, CSRF: "csrf-token-abc", Hub: hub})
		for _, methods := range [][]string{{sum}, {status}, {status, sum}, {sum, status}, nil} {
			hits = nil
			got, _ := antigravityRaw(ctx, now, methods)
			want := map[string]bool{}
			for _, m := range methods {
				if m == sum && !hub {
					continue // a standalone server has no summary RPC
				}
				want[m] = true
			}
			for _, h := range hits {
				if !want[h] {
					t.Errorf("hub=%v approved %v: requested %s (all %v)", hub, methods, h, hits)
				}
			}
			for m := range want {
				if got[m] == nil {
					t.Errorf("hub=%v approved %v: %s not returned", hub, methods, m)
				}
			}
			for m := range got {
				if !want[m] {
					t.Errorf("hub=%v approved %v: returned unapproved %s", hub, methods, m)
				}
			}
		}
	}
	// not admitted: nothing is requested, whatever was approved
	hits = nil
	ctx := WithAntigravityServer(context.Background(), AntigravityServer{PID: 1, Port: port, CSRF: "csrf-token-abc", Hub: true})
	if got, code := AntigravityRawResponses(ctx, Paths{}, now, []string{sum, status}); got != nil || code != "not_admitted" || len(hits) != 0 {
		t.Fatalf("not admitted: got %v code %s hits %v", got, code, hits)
	}
}
