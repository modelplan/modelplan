// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"net/http"
	"strings"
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

// PRIV-05a: with only the OpenCode store grant, a distinct OPENCODE_API_KEY is neither sent nor used to judge
// the retained store reading after a transient failure: the projection still shows the store windows, stale.
func TestPRIV05aStoreOnlyRetainedReadingIgnoresTheKeyVariable(t *testing.T) {
	isolateHome(t)
	ks := &keyServer{body: goOKBody}
	useClient(t, ks.serve(t), "opencode.ai")
	p := nativePaths(t)
	t.Setenv("OPENCODE_API_KEY", "")
	openCodeSavedLogin(t)
	d529Set(t, []string{consent.ScopeOpenCodeGoAccountUsageOpenCodeStore}, []string{consent.ScopeOpenCodeGoAccountUsageAPIKey})
	t.Setenv("OPENCODE_API_KEY", fakeOtherKey)
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	_ = RefreshNative(context.Background(), p, now)
	if !hasOpenCodeGoAccount(Read(p, now)) {
		t.Fatal("no store reading to retain")
	}
	ks.mu.Lock()
	ks.body, ks.code = "", 503
	ks.mu.Unlock()
	later := now.Add(10 * time.Minute)
	_ = RefreshNative(context.Background(), p, later)
	for _, auth := range ks.seen() {
		if auth != "Bearer "+fakeGoKey {
			t.Fatalf("a key other than the stored one was sent: %q", auth)
		}
	}
	if len(ks.seen()) != 2 {
		t.Fatalf("requests = %d, want the store read and its retry", len(ks.seen()))
	}
	r := Read(p, later)
	shown := false
	for _, a := range r.Accounts {
		if strings.Contains(a.Source, "opencodego") && len(a.Windows) > 0 {
			shown = true
		}
	}
	if !shown {
		t.Fatalf("the retained store reading was hidden after a transient failure: %+v", r.Sources)
	}
}

// PRIV-05 follow-up: the OpenCode store dispatch keeps the fence too. A store-scope revocation committed after
// the provider's fence check and the key read, just before the request, stops it.
func TestPRIV05StoreDispatchStopsAfterRevocation(t *testing.T) {
	isolateHome(t)
	ks := &keyServer{body: goOKBody}
	useClient(t, ks.serve(t), "opencode.ai")
	p := nativePaths(t)
	t.Setenv("OPENCODE_API_KEY", "")
	openCodeSavedLogin(t)
	d529Set(t, []string{consent.ScopeOpenCodeGoAccountUsageOpenCodeStore}, nil)
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "opencodego", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	previous := accountReadClient
	revoked := false
	accountReadClient = func(scope string, c *http.Client) *http.Client {
		if scope == consent.ScopeOpenCodeGoAccountUsageOpenCodeStore && !revoked {
			revoked = true
			d529Set(t, nil, []string{consent.ScopeOpenCodeGoAccountUsageOpenCodeStore})
		}
		return previous(scope, c)
	}
	t.Cleanup(func() { accountReadClient = previous })
	_ = RefreshNative(context.Background(), p, time.Now())
	if !revoked {
		t.Fatal("the read never reached the dispatch")
	}
	if got := ks.seen(); len(got) != 0 {
		t.Fatalf("the stored key was sent after the revocation committed: %d requests", len(got))
	}
}
