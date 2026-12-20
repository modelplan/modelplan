//go:build darwin || linux

// SPDX-License-Identifier: MIT
package appserver

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

func TestStartupRetriesCleanupAfterLockOwnerExits(t *testing.T) {
	// Run the lock holder in its own process so exit drops its kernel lock
	// while leaving its exclusive-create marker on disk.
	if marker := os.Getenv("MODELPLAN_TEST_CLEANUP_LOCK"); marker != "" {
		unlock, ok := consent.TryCacheLock(marker)
		if !ok {
			t.Fatal("could not take the cache lock")
		}
		defer unlock()
		fmt.Println("locked")
		_, _ = io.Copy(io.Discard, os.Stdin)
		return
	}

	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("MODELPLAN_READERS", "automatic")
	consent.SetReadOnlyProcess(false)
	cache := filepath.Join(home, "cache")
	observed := filepath.Join(cache, "observed")
	capture := filepath.Join(observed, "copilot-v1.json")
	marker := filepath.Join(observed, "pace.lock")
	if err := os.MkdirAll(observed, 0700); err != nil {
		t.Fatal(err)
	}
	const original = `{"pools":[],"goodGeneration":1}`
	if err := os.WriteFile(capture, []byte(original), 0600); err != nil {
		t.Fatal(err)
	}

	holder := exec.Command(os.Args[0], "-test.run=^TestStartupRetriesCleanupAfterLockOwnerExits$")
	holder.Env = append(os.Environ(), "MODELPLAN_TEST_CLEANUP_LOCK="+marker)
	in, err := holder.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	defer in.Close()
	out, err := holder.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := holder.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = holder.Process.Kill()
		_ = holder.Wait()
	})
	if line, err := bufio.NewReader(out).ReadString('\n'); err != nil || line != "locked\n" {
		t.Fatalf("child did not acquire lock: %q, %v", line, err)
	}
	info, err := os.Stat(marker)
	if err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-time.Hour)
	if err := os.Chtimes(marker, old, old); err != nil {
		t.Fatal(err)
	}

	erase := func(scope string, forget bool, guard consent.EraseGuard) error {
		return quota.EraseScopeGuarded(quota.Paths{Cache: cache}, scope, forget, guard)
	}
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	receipt, err := consent.ApplyGrant(consent.Path(), consent.Grant{
		RequestID: "orphaned-cleanup-lock", ExpectStoreEpoch: state.StoreEpoch,
		ExpectGeneration: state.Generation, ConsentTextVersion: consent.TextVersion,
		Deny: []string{consent.ScopeCopilotRuntimeUsage},
	}, consent.GrantHooks{Cleanup: func(scope string, forget bool) error {
		return erase(scope, forget, nil)
	}})
	if err != nil || len(receipt.CleanupPending) != 1 {
		t.Fatalf("live holder must leave the erase owed: %+v, %v", receipt, err)
	}
	if current, err := os.Stat(marker); err != nil || !os.SameFile(current, info) {
		t.Fatalf("live holder lost its marker: %v", err)
	}
	if data, err := os.ReadFile(capture); err != nil || string(data) != original {
		t.Fatalf("a blocked erase changed the capture: %q, %v", data, err)
	}

	if err := holder.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	if err := holder.Wait(); err == nil {
		t.Fatal("holder exited without being killed")
	}
	if _, err := os.Stat(marker); err != nil {
		t.Fatalf("holder did not leave its marker behind: %v", err)
	}

	attempt := make(chan error, 1)
	config := reviewConfig(home, false, nil)
	config.Cleanup = func(scope string, forget bool, guard consent.EraseGuard) error {
		err := erase(scope, forget, guard)
		select {
		case attempt <- err:
		default:
		}
		return err
	}
	backend, err := NewSharedBackend(config)
	if err != nil {
		t.Fatal(err)
	}
	startClient(t, Config{Backend: backend}).initialize(t)
	select {
	case err := <-attempt:
		if err != nil {
			t.Fatalf("first startup erase failed after the holder died: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("startup cleanup did not run")
	}
	if data, err := os.ReadFile(capture); err != nil || string(data) != `{"availability":"consent_required"}` {
		t.Fatalf("startup erase returned success without clearing the capture: %q, %v", data, err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for backend.cleanupBusy.Load() && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if got := owedScopes(t); len(got) != 0 {
		t.Fatalf("successful erase still owed: %v", got)
	}
}
