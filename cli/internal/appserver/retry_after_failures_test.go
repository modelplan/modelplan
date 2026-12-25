// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// #3344, the journey the packaged measurement walks (desktop/native/tools/perf/packaged_perf.py): Codex
// fails four times, answers again, and 31 seconds after the last read the person presses Retry. The
// scheduler, the reader and the rows are the engine's own; the provider is a script and the clock is
// the test's. The app is started again before the press, as the measurement does, or keeps running.
func TestRetryAfterFourFailedReadsPublishesAFreshReading(t *testing.T) {
	for name, restart := range map[string]bool{"the app keeps running": false, "the app was started again": true} {
		t.Run(name, func(t *testing.T) {
			testenv.IsolateHome(t)
			t.Setenv("MODELPLAN_READERS", "")
			t.Setenv("MODELPLAN_CODEX_ACCOUNT", "")
			dir, codexHome, cache := t.TempDir(), t.TempDir(), t.TempDir()
			t.Setenv("CODEX_HOME", codexHome)
			readable, calls, bin := filepath.Join(dir, "readable"), filepath.Join(dir, "calls"), filepath.Join(dir, "codex")
			clock := &syntheticRefreshClock{now: time.Now().UTC().Truncate(time.Second)}
			writeRetryFile(t, bin, `#!/bin/sh
[ "$1" = app-server ] || exit 2
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
  case "$line" in
    *'"method":"initialize"'*) echo '{"id":'"$id"',"result":{"userAgent":"synthetic"}}' ;;
    *'"method":"account/read"'*) echo '{"id":'"$id"',"result":{"account":{"type":"chatgpt","email":"journey@example.invalid","planType":"pro"}}}' ;;
    *'"method":"account/rateLimits/read"'*) echo read >> "`+calls+`"
      if [ -e "`+readable+`" ]; then echo '{"id":'"$id"',"result":{"rateLimits":{"planType":"pro","limitId":"codex","primary":{"usedPercent":63,"windowDurationMins":300,"resetsAt":'"$(($(date +%s) + 7200))"'}}}}'
      else echo '{"id":'"$id"',"error":{"message":"synthetic provider unreadable"}}'; fi ;;
    *'"id":'*) echo '{"id":'"$id"',"error":{"message":"unsupported synthetic method"}}' ;;
  esac
done
`, 0o700)
			t.Setenv("MODELPLAN_CODEX", bin)
			if _, err := consent.EnsureStore(consent.Path()); err != nil {
				t.Fatal(err)
			}
			if err := consent.Change(consent.Path(), func(s *consent.State) error {
				return consent.Set(s, "codex", true, "native:codex", quota.BackendNative, clock.read())
			}); err != nil {
				t.Fatal(err)
			}
			paths := func(a consent.Admission) quota.Paths { return quota.ProductionPathsWithAdmission(cache, "1.0.0", a) }
			backend, err := NewSharedBackend(SharedConfig{now: clock.read, Paths: paths,
				Detect: func() detect.Report {
					return detect.Report{Tools: []detect.Tool{{Entry: detect.Entry{ProviderID: "codex", Preferred: "native", ReaderID: "native:codex"}, Detected: true}}}
				}, Cleanup: func(string, bool, consent.EraseGuard) error { return nil }})
			if err != nil {
				t.Fatal(err)
			}
			count := func() int { b, _ := os.ReadFile(calls); return strings.Count(string(b), "\n") }
			row := func() rows.Row {
				view, err := backend.Get(context.Background())
				if err != nil {
					t.Fatal(err)
				}
				for _, row := range view.Projection.Rows {
					if row.ID == "codex" {
						return row
					}
				}
				t.Fatal("no Codex row")
				return rows.Row{}
			}
			start := func() *RefreshScheduler {
				s := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths, Now: clock.read, Changed: backend.Notify, Run: quota.ExecuteScopeRefresh})
				t.Cleanup(s.Close)
				backend.WithholdFailures = s.WithholdFirstFailures
				s.StartAutomatic()
				return s
			}
			settled := func(s *RefreshScheduler, reads int, step string) {
				t.Helper()
				for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(5 * time.Millisecond) {
					s.mu.Lock()
					until, pending := s.pending["codex"]
					_, queued := s.scheduled["codex"]
					s.mu.Unlock()
					if count() == reads && (!pending || queued && until.After(clock.read())) {
						return
					}
					if time.Now().After(deadline) {
						t.Fatalf("%s: %d reads, want %d; row %s %s", step, count(), reads, row().State, row().Reason.Code)
					}
				}
			}
			s := start()
			settled(s, 1, "the first read")
			last := clock.read()
			for reads := 2; reads <= 4; reads++ {
				last = last.Add(quota.CodexFailureWait(cache) + 30*time.Second) // past the scheduler's own spread
				clock.set(last)
				signalAutomatic(s)
				settled(s, reads, "a failed read")
			}
			if got := row(); got.State != rows.StateFailed {
				t.Fatalf("after four failures the row is %s %s", got.State, got.Reason.Code)
			}
			if restart {
				s.Close()
				clock.set(last.Add(15 * time.Second))
				s = start()
				time.Sleep(200 * time.Millisecond)
				settled(s, 4, "the start of the app reads nothing by itself")
			}
			writeRetryFile(t, readable, "", 0o600)
			clock.set(last.Add(31 * time.Second))
			scheduled, _, err := s.Request(context.Background(), wire.RefreshRequestParams{})
			if err != nil || !slices.ContainsFunc(scheduled, func(r wire.RefreshScheduled) bool {
				return r.Scope == consent.ScopeCodexRuntimeUsage && r.DisabledReason == nil
			}) {
				t.Errorf("Retry was not admitted: %+v %v", scheduled, err)
			}
			settled(s, 5, "Retry")
			if got := row(); got.State != rows.StateFresh {
				t.Fatalf("after Retry the row is %s %s", got.State, got.Reason.Code)
			}
		})
	}
}

func writeRetryFile(t *testing.T, path, body string, mode os.FileMode) {
	t.Helper()
	if err := os.WriteFile(path, []byte(body), mode); err != nil {
		t.Fatal(err)
	}
}
