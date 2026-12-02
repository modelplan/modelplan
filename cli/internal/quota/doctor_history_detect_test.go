// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/localusage"
)

func mkdirs(t *testing.T, paths ...string) {
	t.Helper()
	for _, p := range paths {
		if err := os.MkdirAll(p, 0o700); err != nil {
			t.Fatal(err)
		}
	}
}

// Owner 52: Kimi with both stores gave detected=no because the joined path list was stat'ed as one path.
func TestDoctorKimiHistoryDetectedWithBothStores(t *testing.T) {
	isolateHome(t)
	t.Setenv("KIMI_DATA_DIR", "")
	home, _ := os.UserHomeDir()
	mkdirs(t, filepath.Join(home, ".kimi", "sessions"), filepath.Join(home, ".kimi-code", "sessions"))
	row := diagnosticRow(t, ReaderDiagnostics(ProductionPaths(t.TempDir(), "1.0.0"), claudeTestNow), "kimi:history")
	if row.Detected != "yes" {
		t.Fatal(row)
	}
}

// Owner 53: Codex with only archived_sessions is detected, the same stores the import reads.
func TestDoctorCodexHistoryDetectedFromArchivedSessions(t *testing.T) {
	isolateHome(t)
	p := ProductionPaths(t.TempDir(), "1.0.0")
	mkdirs(t, filepath.Join(p.CodexHome, "archived_sessions"))
	if row := diagnosticRow(t, ReaderDiagnostics(p, claudeTestNow), "codex:history"); row.Detected != "yes" {
		t.Fatal(row)
	}
	p2 := ProductionPaths(t.TempDir(), "1.0.0")
	p2.CodexHome = filepath.Join(t.TempDir(), "empty")
	mkdirs(t, p2.CodexHome)
	if row := diagnosticRow(t, ReaderDiagnostics(p2, claudeTestNow), "codex:history"); row.Detected != "no" {
		t.Fatal(row)
	}
}

// Owner 54: ~/.gemini created by Antigravity alone is not Gemini CLI history (G3-104).
func TestDoctorGeminiHistoryIgnoresAntigravityHome(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_GEMINI_HOME", "")
	home, _ := os.UserHomeDir()
	mkdirs(t, filepath.Join(home, ".gemini", "antigravity"))
	paths := ProductionPaths(t.TempDir(), "1.0.0")
	if row := diagnosticRow(t, ReaderDiagnostics(paths, claudeTestNow), "gemini:history"); row.Detected != "no" {
		t.Fatal(row)
	}
	mkdirs(t, filepath.Join(home, ".gemini", "tmp"))
	if row := diagnosticRow(t, ReaderDiagnostics(paths, claudeTestNow), "gemini:history"); row.Detected != "yes" {
		t.Fatal(row)
	}
}

// macrevb-1406-1: Doctor and its refresh use the production reader's admission, both Kimi stores.
func TestDoctorKimiAdmissionAndRefreshMatchReader(t *testing.T) {
	isolateHome(t)
	t.Setenv("KIMI_DATA_DIR", "")
	t.Setenv("MODELPLAN_HISTORY", "")
	home, _ := os.UserHomeDir()
	mkdirs(t, filepath.Join(home, ".kimi", "sessions"), filepath.Join(home, ".kimi-code", "sessions"))
	productionConsent(t, "kimi", true)
	cache := t.TempDir()
	p := ProductionPaths(cache, "1.0.0")
	row := diagnosticRow(t, ReaderDiagnostics(p, claudeTestNow), "kimi:history")
	if row.Detected != "yes" || row.Admitted != "yes" || row.State == "unavailable:not_admitted" {
		t.Fatal(row)
	}
	root, a := localusage.ProductionHistoryAccess(home, "kimi", false)
	if !historyDiagnosticAdmission("kimi", root, a) {
		t.Fatal("refresh would skip Kimi")
	}
	_ = RefreshReaderDiagnostics(context.Background(), p, claudeTestNow)
	_, a = localusage.ProductionHistoryAccess(home, "kimi", false)
	if r := localusage.ReadHistoryCache(cache, "kimi", a, claudeTestNow); r.NextAttemptAt.IsZero() {
		t.Fatalf("refresh did not reach the Kimi reader: %+v", r)
	}
	productionConsent(t, "kimi", false)
	root, a = localusage.ProductionHistoryAccess(home, "kimi", false)
	if historyDiagnosticAdmission("kimi", root, a) {
		t.Fatal("denied scope admitted")
	}
}

// macrevb-1406-2: a symlinked Gemini root the reader refuses is refused by diagnostics too.
func TestDoctorRejectsSymlinkedGeminiRoot(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_GEMINI_HOME", "")
	home, _ := os.UserHomeDir()
	real := filepath.Join(t.TempDir(), "real-gemini")
	mkdirs(t, filepath.Join(real, "tmp"))
	if err := os.Symlink(real, filepath.Join(home, ".gemini")); err != nil {
		t.Fatal(err)
	}
	if row := diagnosticRow(t, ReaderDiagnostics(ProductionPaths(t.TempDir(), "1.0.0"), claudeTestNow), "gemini:history"); row.Detected != "no" {
		t.Fatal(row)
	}
}
