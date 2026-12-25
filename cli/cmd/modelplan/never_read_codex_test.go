// SPDX-License-Identifier: MIT
//go:build !windows

package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/store"
)

// #3001: the worker that hooks and status commands start for Codex does not read a paused Codex,
// so the row's "automatic reading is paused" holds there too.
func TestPausedCodexBackgroundWorkerStartsNoProgram(t *testing.T) {
	home := consentFixtureHome(t)
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		return consent.Set(s, "codex", true, "native:codex", "native", time.Now())
	}); err != nil {
		t.Fatal(err)
	}
	calls := filepath.Join(home, "codex-calls")
	bin := filepath.Join(home, "codex")
	if err := os.WriteFile(bin, []byte("#!/bin/sh\necho \"$*\" >> \""+calls+"\"\nexit 1\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MODELPLAN_CODEX", bin)
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}

	var started []string
	old := startDetached
	t.Cleanup(func() { startDetached = old })
	startDetached = func(args ...string) error { started = append(started, strings.Join(args, " ")); return nil }
	refreshAccountLater(st)
	if len(started) != 1 || started[0] != "quota --refresh-account --quiet --scheduled" {
		t.Fatalf("started = %q", started)
	}

	if err := os.MkdirAll(filepath.Join(st.Dir, "first-read"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(st.Dir, "first-read", "codex.json"), []byte(`{"schemaVersion":1,"failures":5}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if code, _, errOut := consentRun(strings.Fields(started[0]), ""); code != 0 {
		t.Fatal(code, errOut)
	}
	if b, _ := os.ReadFile(calls); len(b) != 0 {
		t.Fatalf("the background worker started a paused Codex: %s", b)
	}
	if code, _, errOut := consentRun([]string{"quota", "--refresh-account", "--quiet"}, ""); code != 0 {
		t.Fatal(code, errOut)
	}
	if b, _ := os.ReadFile(calls); len(b) == 0 {
		t.Fatal("a requested refresh did not start Codex")
	}
}
