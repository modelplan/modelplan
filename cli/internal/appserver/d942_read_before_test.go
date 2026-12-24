// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/logindex"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// D942 (#2990), through the production rows backend and with Kiro, the tool of the report: its first
// failed read has no place, a failed read after a good one keeps the place, a new engine still knows it,
// signing out hides it and withdrawing the permission forgets it.
func TestD942KiroKeepsItsPlaceAfterAGoodRead(t *testing.T) {
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	cache := t.TempDir()
	at := time.Now().UTC().Truncate(time.Second)
	const scope, ref = consent.ScopeKiroRuntimeUsage, "0123456789abcdef"
	paths := func(a consent.Admission) quota.Paths {
		return quota.Paths{Cache: cache, ConnectionsFile: filepath.Join(cache, "connections.json"), Admission: &a}
	}
	engine := func(readOnly bool) *SharedBackend {
		t.Helper()
		b, err := NewSharedBackend(SharedConfig{now: func() time.Time { return at }, Paths: paths, ReadOnly: readOnly, Cleanup: func(scope string, forget bool, guard consent.EraseGuard) error {
			return quota.EraseScopeGuarded(paths(consent.Capture()), scope, forget, guard)
		}, Detect: func() detect.Report {
			return detect.Report{Tools: []detect.Tool{{Entry: detect.Entry{ProviderID: "kiro", Preferred: "native", ReaderID: "native:kiro"}, Detected: true}}}
		}})
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	grant := func(id string, allow, deny []string) {
		t.Helper()
		state := consent.Capture().State()
		admit := func(consent.ScopeDefinition) (consent.Record, error) {
			return consent.Record{ReaderID: "native:kiro", Backend: "native"}, nil
		}
		if _, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: id, ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation,
			ConsentTextVersion: consent.TextVersion, Allow: allow, Deny: deny}, consent.GrantHooks{Admit: admit, Cleanup: func(scope string, forget bool) error {
			return quota.EraseScope(paths(consent.Capture()), scope, forget)
		}}); err != nil {
			t.Fatal(err)
		}
	}
	grant("d942-allow", []string{scope}, nil)
	if err := quota.SetConnection(paths(consent.Capture()).ConnectionsFile, quota.QuotaSource{Provider: "kiro", Backend: quota.BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(cache, "observed"), 0o700); err != nil {
		t.Fatal(err)
	}
	write := func(status, code string, windows ...quota.Window) {
		t.Helper()
		admission := consent.Capture()
		entry := map[string]any{"provider": "kiro", "status": status, "errorCode": code, "admission": admission.State().CaptureStamp(scope), "observedAt": at, "attemptedAt": at, "windows": windows}
		if len(windows) > 0 {
			entry["subscriptionRef"] = ref
		}
		data, _ := json.Marshal(map[string]any{"schemaVersion": 1, "providers": []any{entry}})
		if err := os.WriteFile(filepath.Join(cache, "observed", "native.json"), data, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	row := func(b *SharedBackend) rows.Row {
		t.Helper()
		for _, r := range b.buildView(consent.Capture(), logindex.Ticket{}, false).Projection.Rows {
			if r.ID == "kiro" {
				return r
			}
		}
		return rows.Row{}
	}
	month := quota.Window{Kind: "monthly", UsedPercent: new(float64), ObservedAt: at, ResetsAt: timePointer(at.Add(time.Hour))}

	backend := engine(false)
	write("error", "closed")
	if r := row(backend); r.ID == "" || hasDockSurface(r) {
		t.Fatalf("never read: %+v", r)
	}
	write("ok", "", month)
	if r := row(engine(true)); !hasDockSurface(r) {
		t.Fatalf("good read: %+v", r)
	}
	write("error", "closed")
	if r := row(backend); hasDockSurface(r) {
		t.Fatal("a read-only engine recorded the reading")
	}
	write("ok", "", month)
	if r := row(backend); !hasDockSurface(r) || r.Accounts[0].ValueState != rows.ValueStateCurrent {
		t.Fatalf("good read: %+v", r)
	}
	write("error", "closed")
	backend = engine(false) // the app was started again
	r := row(backend)
	if !hasDockSurface(r) || len(r.Accounts) != 1 || r.Accounts[0].ValueState != rows.ValueStateNone || r.Accounts[0].LastFailure == nil {
		t.Fatalf("read before, failed read: %+v", r)
	}
	write("error", "not_signed_in")
	if r := row(backend); r.Reason.Code != rows.CodeNotSignedIn || hasDockSurface(r) {
		t.Fatalf("signed out: %+v", r)
	}
	write("error", "closed")
	if r := row(backend); !hasDockSurface(r) {
		t.Fatalf("signed in again: %+v", r)
	}
	grant("d942-deny", nil, []string{scope})
	grant("d942-allow-again", []string{scope}, nil)
	write("error", "closed")
	if r := row(backend); r.ID == "" || hasDockSurface(r) {
		t.Fatalf("a withdrawn permission left the place: %+v", r)
	}
}

// The "?" of any tool can be refreshed: it has no route of its own, so the one granted live scope is read.
func TestD942TheUserCanRefreshAPlaceholder(t *testing.T) {
	const scope, ref = consent.ScopeKiroRuntimeUsage, "0123456789abcdef"
	backend, paths, _ := refreshFixture(t, scope)
	backend.view.Projection.Rows = []rows.Row{{ID: "kiro", State: rows.StateFailed, Accounts: []rows.Account{{Route: rows.RouteUnknown, SubscriptionRef: ptrString(ref), ValueState: rows.ValueStateNone}}}}
	ran := make(chan string, 1)
	s := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths,
		Run: func(_ context.Context, _ quota.Paths, scope string, _ time.Time) error {
			ran <- scope
			return nil
		}})
	t.Cleanup(s.Close)
	member := wire.RefreshMember{RowID: "kiro", Route: rows.RouteUnknown, SubscriptionRef: "fedcba9876543210"}
	if got, _, err := s.RequestMember(context.Background(), member); err != nil || got.Outcome != wire.MemberRefreshDeferred {
		t.Fatalf("another reference: %+v, %v", got, err)
	}
	member.SubscriptionRef = ref
	if got, _, err := s.RequestMember(context.Background(), member); err != nil || got.Outcome != wire.MemberRefreshStarted {
		t.Fatalf("placeholder: %+v, %v", got, err)
	}
	select {
	case got := <-ran:
		if got != scope {
			t.Fatalf("wrong scope: %s", got)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the read did not start")
	}
}
