// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// The normal app-server constructor gives the credential broker the scheduler's entry for user
// reads. The user's "Deny" needs no provider request, and it ends the withholding after a wake.
func TestKeychainGrantReadReachesTheReadSchedule(t *testing.T) {
	testenv.IsolateHome(t)
	home := os.Getenv("HOME")
	t.Setenv("MODELPLAN_CACHE", filepath.Join(home, "cache"))
	t.Setenv("MODELPLAN_BASE", "http://127.0.0.1:1")
	t.Setenv("MODELPLAN_AIHOT_BASE", "http://127.0.0.1:1")
	t.Setenv("MODELPLAN_READERS", "automatic")
	if err := os.MkdirAll(filepath.Join(home, ".claude"), 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	if err := consent.Change(consent.Path(), func(state *consent.State) error {
		if err := consent.Set(state, "claude", true, "native:claude", "native", time.Now()); err != nil {
			return err
		}
		state.Scopes[consent.ScopeClaudeAccountUsageSavedLogin] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion, Keychain: "allowed"}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var shared *appserver.SharedBackend
	var scheduler *appserver.RefreshScheduler
	_, closeBackend, err := newAppServerWithSources(ctx, appServerOptions{}, appServerSources{
		Built: func(b *appserver.SharedBackend, s *appserver.RefreshScheduler) { shared, scheduler = b, s }})
	if err != nil || shared == nil || scheduler == nil {
		t.Fatalf("app-server: %v", err)
	}
	defer closeBackend()
	scheduler.Signal(wire.SystemSignal{Kind: wire.SignalWake})
	if !scheduler.HoldUpdates() {
		t.Fatal("no quiet time")
	}
	fence := consent.Capture().Fence()
	if err := shared.AcceptCredential(ctx, appserver.Stamp{Epoch: fence.StoreEpoch, Generation: fence.Generation},
		appserver.CredentialNeed{Provider: "claude", Scope: consent.ScopeClaudeAccountUsageSavedLogin, Interactive: true},
		wire.CredentialResult{OperationID: "op", Outcome: wire.OutcomeDenied}); err != nil {
		t.Fatal(err)
	}
	if scheduler.HoldUpdates() {
		t.Fatal("the user's answer is still withheld")
	}
}
