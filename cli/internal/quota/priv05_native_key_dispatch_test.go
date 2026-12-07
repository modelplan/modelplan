// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// PRIV-05: a revocation committed after the native loop's per-provider fence check, but before the
// key request leaves, stops the request. Invariant: no API key is sent after a revocation commits.
// The hook commits the revocation when the guarded client is built, which is after the fence check
// and before the dispatch, for the configured key variable and for an entered key.
func TestPRIV05RevocationBeforeDispatchStopsTheKeyRequest(t *testing.T) {
	for _, manual := range []bool{false, true} {
		name := "OPENCODE_API_KEY"
		if manual {
			name = "entered key"
		}
		t.Run(name, func(t *testing.T) {
			isolateHome(t)
			ks := &keyServer{body: goOKBody}
			useClient(t, ks.serve(t), "opencode.ai")
			p := nativePaths(t)
			t.Setenv("OPENCODE_API_KEY", "")
			d529Set(t, []string{consent.ScopeOpenCodeGoAccountUsageAPIKey}, nil)
			if manual {
				if err := SetManualKey(p.Cache, "opencodego", fakeGoKey, ""); err != nil {
					t.Fatal(err)
				}
			} else {
				t.Setenv("OPENCODE_API_KEY", fakeGoKey)
			}
			if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
				t.Fatal(err)
			}
			previous := accountReadClient
			revoked := false
			accountReadClient = func(scope string, c *http.Client) *http.Client {
				if scope == consent.ScopeOpenCodeGoAccountUsageAPIKey && !revoked {
					revoked = true
					d529Set(t, nil, []string{consent.ScopeOpenCodeGoAccountUsageAPIKey})
				}
				return previous(scope, c)
			}
			t.Cleanup(func() { accountReadClient = previous })
			_ = RefreshNative(context.Background(), p, time.Now())
			if !revoked {
				t.Fatal("the read never reached the dispatch (the test did not exercise the race)")
			}
			if got := ks.seen(); len(got) != 0 {
				t.Fatalf("the key was sent after the revocation committed: %d requests", len(got))
			}
		})
	}
}
