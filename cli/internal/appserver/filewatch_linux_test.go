// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

func TestD725SymlinkedConsentDirectory(t *testing.T) {
	t.Run("native coverage", func(t *testing.T) {
		parent := t.TempDir()
		realDir, link := filepath.Join(parent, "real"), filepath.Join(parent, "link")
		if err := os.Mkdir(realDir, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(realDir, link); err != nil {
			t.Fatal(err)
		}
		watch := newNativeFileWatch()
		if watch == nil {
			t.Fatal("inotify is unavailable")
		}
		defer watch.close()
		if !watch.sync(map[string]struct{}{realDir: {}}, realDir) {
			t.Fatal("native watch did not cover a real directory")
		}
		if watch.sync(map[string]struct{}{link: {}}, link) {
			t.Fatal("native watch claimed coverage of a symlink's target directory")
		}
	})

	t.Run("restored consent", func(t *testing.T) {
		_, _, cache := refreshFixture(t, consent.ScopeCodexRuntimeUsage)
		configDir := filepath.Dir(consent.Path())
		target := filepath.Join(t.TempDir(), "config")
		if err := os.Rename(configDir, target); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(target, configDir); err != nil {
			t.Fatal(err)
		}
		targetFile := filepath.Join(target, filepath.Base(consent.Path()))
		saved, err := os.ReadFile(targetFile)
		if err != nil {
			t.Fatal(err)
		}
		b, err := NewSharedBackend(SharedConfig{
			Detect:  func() detect.Report { return detect.Report{} },
			Paths:   func(consent.Admission) quota.Paths { return quota.Paths{Cache: cache} },
			Cleanup: func(string, bool, consent.EraseGuard) error { return nil },
		})
		if err != nil {
			t.Fatal(err)
		}
		savedFence := consent.Capture().Fence()
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan struct{})
		go func() {
			defer close(done)
			b.watchChanges(ctx)
		}()
		defer func() {
			cancel()
			select {
			case <-done:
			case <-time.After(time.Second):
				t.Error("watcher did not release its native watches")
			}
		}()
		await := func(reason string) {
			t.Helper()
			select {
			case <-b.changes:
			case <-time.After(time.Second):
				t.Fatalf("watcher did not report %s within the fallback window", reason)
			}
		}
		await("the initial scan")
		if err := os.Remove(targetFile); err != nil {
			t.Fatal(err)
		}
		await("removal")
		if consent.Capture().Fence() == savedFence {
			t.Fatal("missing consent file retained the saved consent fence")
		}
		// Drain any trailing native hints from the deleted inode before restoring.
		time.Sleep(250 * time.Millisecond)
		if err := os.WriteFile(targetFile, saved, 0o600); err != nil {
			t.Fatal(err)
		}
		await("restoration")
		if consent.Capture().Fence() != savedFence {
			t.Fatal("restoration did not recover the saved consent fence")
		}
	})
}
