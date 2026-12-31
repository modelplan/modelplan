// SPDX-License-Identifier: MIT
package speed

import (
	"context"
	"path/filepath"
	"slices"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/toolid"
)

func TestHistoryRegistry(t *testing.T) {
	// OpenCode uses ObserveOpenCode to read its database directly into the
	// performance ledger. It has neither an Import job nor a live activity signal.
	registry := []struct {
		source   string
		imported bool
		clearDB  bool
		activity string
	}{
		{toolid.ClaudeCodeSource, true, false, "session-file"},
		{toolid.Codex, true, false, "session-file"},
		{toolid.OpenCodeSource, false, true, ""},
		{toolid.ZCodeSource, true, true, "log"},
	}

	var ledger, imports, clearTools, activity []string
	for _, entry := range registry {
		ledger = append(ledger, entry.source)
		if entry.imported {
			imports = append(imports, entry.source)
		}
		if entry.clearDB {
			clearTools = append(clearTools, toolid.LedgerTool(entry.source))
		}
		if entry.activity != "" {
			activity = append(activity, entry.source+":"+entry.activity)
		}
	}

	check := func(name string, got, want []string) {
		t.Helper()
		slices.Sort(got)
		slices.Sort(want)
		if !slices.Equal(got, want) {
			t.Errorf("%s = %v, want %v", name, got, want)
		}
	}
	check("ledger sources", toolid.LedgerSources(), ledger)
	check("importSources", slices.Clone(importSources), imports)

	// History off returns every configured job before opening any local history.
	t.Setenv("MODELPLAN_HISTORY", "off")
	result, err := Import(context.Background(), t.TempDir(), ImportOptions{
		Admission: admitted(),
		ZCode:     &ImportRoot{},
	})
	if err != nil {
		t.Fatal(err)
	}
	var jobs []string
	for _, job := range result.Sources {
		jobs = append(jobs, job.Source)
	}
	check("Import jobs", jobs, imports)

	var cleared []string
	for tool := range clearedDBs {
		cleared = append(cleared, tool)
	}
	check("clearedDBs", cleared, clearTools)

	var signals []string
	for _, signal := range ActivitySignals {
		if signal.Implemented {
			signals = append(signals, signal.Source+":"+signal.Kind)
		}
	}
	check("implemented activity signals", signals, activity)

	// An empty home disables its root. In particular, a missing Codex home
	// cannot fall through to the ZCode home, or enable a reference-only tool.
	wantRoots := []liveRoot{
		{filepath.Join("a", "projects"), "claude-code", true},
		{"sessions", "codex", false},
		{filepath.Join("b", "cli", "log"), "zcode", true},
	}
	if got := activityRoots("a", "", "b"); !slices.Equal(got, wantRoots) {
		t.Errorf("activity roots = %v, want %v", got, wantRoots)
	}
}
