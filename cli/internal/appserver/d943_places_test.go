// SPDX-License-Identifier: MIT
package appserver

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/logindex"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// D943 (#2990), through the production rows backend and with Kiro, the tool of the report: a first failed read has no
// place. After a good read, a closed service has none either and comes back with the next good read; an ended sign-in keeps
// the place with "?", a new engine still knows it, signing out hides it and withdrawing the permission forgets it.
func TestD943KiroFollowsTheCauseAfterAGoodRead(t *testing.T) {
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
	grant("d943-allow", []string{scope}, nil)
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
		for _, r := range b.buildView(consent.Capture(), logindex.Ticket{}, false, nil).Projection.Rows {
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
	write("error", "login_expired")
	if r := row(backend); hasDockSurface(r) {
		t.Fatal("a read-only engine recorded the reading")
	}
	write("ok", "", month)
	if r := row(backend); !hasDockSurface(r) || r.Accounts[0].ValueState != rows.ValueStateCurrent {
		t.Fatalf("good read: %+v", r)
	}
	write("error", "closed")
	if r := row(backend); r.ID == "" || hasDockSurface(r) {
		t.Fatalf("read before, service closed: %+v", r)
	}
	write("ok", "", month)
	if r := row(backend); !hasDockSurface(r) || *r.Accounts[0].SubscriptionRef != ref {
		t.Fatalf("back with the next good read: %+v", r)
	}
	write("error", "login_expired")
	backend = engine(false) // the app was started again
	r := row(backend)
	if !hasDockSurface(r) || len(r.Accounts) != 1 || r.Accounts[0].ValueState != rows.ValueStateNone || r.Accounts[0].LastFailure == nil ||
		r.Accounts[0].QuotaDisplay[0].State != rows.QuotaStateFailed {
		t.Fatalf("read before, sign-in expired: %+v", r)
	}
	if last := r.Accounts[0].ObservedAt; last == nil || !last.Equal(at) {
		t.Fatalf("the place says %v for the last good read, want %v", last, at)
	}
	write("error", "not_signed_in")
	if r := row(backend); r.Reason.Code != rows.CodeNotSignedIn || hasDockSurface(r) {
		t.Fatalf("signed out: %+v", r)
	}
	write("error", "login_expired")
	if r := row(backend); !hasDockSurface(r) {
		t.Fatalf("signed in again: %+v", r)
	}
	grant("d943-deny", nil, []string{scope})
	grant("d943-allow-again", []string{scope}, nil)
	write("error", "login_expired")
	if r := row(backend); r.ID == "" || hasDockSurface(r) {
		t.Fatalf("a withdrawn permission left the place: %+v", r)
	}
}
