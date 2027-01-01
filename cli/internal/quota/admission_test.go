package quota

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

type fixtureAdapter struct {
	readerAdapter
	reader *nativeReader
}

func (a fixtureAdapter) Read() *nativeReader   { return a.reader }
func (fixtureAdapter) DiagnosticRoute() string { return "" }

func installFixtureReader(t *testing.T, provider string, reader *nativeReader) {
	old := readerAdapters[provider]
	readerAdapters[provider] = fixtureAdapter{old, reader}
	t.Cleanup(func() {
		if old == nil {
			delete(readerAdapters, provider)
		} else {
			readerAdapters[provider] = old
		}
	})
}

func TestNativeRefreshRevocationFencesPublication(t *testing.T) {
	isolateHome(t)
	p := nativePaths(t)
	started, release := make(chan struct{}), make(chan struct{})
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
	}()
	installFixtureReader(t, "fixture", &nativeReader{Name: "Synthetic", Regions: []string{"global"}, Collect: func(ctx context.Context, _ *http.Client, _ string, now time.Time) nativeCacheEntry {
		close(started)
		select {
		case <-release:
		case <-ctx.Done():
		}
		return nativeCacheEntry{Status: "ok", ObservedAt: now}
	}})
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		return consent.Set(s, "fixture", true, "native:fixture", "native", time.Now())
	}); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	go func() { done <- RefreshNative(ctx, p, time.Now()) }()
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal("reader did not enter")
	}
	if err := consent.Change(consent.Path(), func(s *consent.State) error { return consent.Set(s, "fixture", false, "", "", time.Now()) }); err != nil {
		t.Fatal(err)
	}
	if err := ForgetTool(p, "fixture"); err == nil {
		t.Fatal("cleanup succeeded during an admitted writer")
	}
	close(release)
	if err := <-done; err == nil || !strings.Contains(err.Error(), "consent changed") {
		t.Fatal("stale native result published", err)
	}
	if _, err := os.Stat(nativePath(p.Cache)); !os.IsNotExist(err) {
		t.Fatal("stale reading cached")
	}
	if err := ForgetTool(p, "fixture"); err != nil {
		t.Fatal(err)
	}
	if err := RefreshNative(ctx, p, time.Now()); err == nil {
		t.Fatal("revoked reader re-admitted")
	}
}

func TestCodexRuntimeRevocationFencesPublication(t *testing.T) {
	isolateHome(t)
	p := Paths{Cache: t.TempDir()}
	inner, _ := fakeCodex(t, acctResponse)
	dir := t.TempDir()
	bin, started, release := filepath.Join(dir, "paused-codex"), filepath.Join(dir, "started"), filepath.Join(dir, "release")
	testenv.SetToolFixture(t, "MODELPLAN_TEST_HELPER_STARTED", started)
	testenv.SetToolFixture(t, "MODELPLAN_TEST_HELPER_RELEASE", release)
	testenv.SetToolFixture(t, "MODELPLAN_TEST_HELPER_INNER", inner)
	script := `#!/bin/sh
[ ! -f "$HOME/.modelplan-test-tool-env" ] || . "$HOME/.modelplan-test-tool-env"
: > "$MODELPLAN_TEST_HELPER_STARTED"
while [ ! -f "$MODELPLAN_TEST_HELPER_RELEASE" ]; do sleep 0.01; done
exec "$MODELPLAN_TEST_HELPER_INNER" "$@"
`
	os.WriteFile(bin, []byte(script), 0700)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	defer os.WriteFile(release, nil, 0600)
	done := make(chan error, 1)
	go func() { done <- RefreshCodexAccount(ctx, p.Cache, bin, acctNow) }()
	for {
		if _, err := os.Stat(started); err == nil {
			break
		}
		if ctx.Err() != nil {
			t.Fatal("runtime did not enter")
		}
		time.Sleep(time.Millisecond)
	}
	// Check the overlap while the writer is held. Revocation itself now stops the process.
	if err := ForgetTool(p, "codex"); err == nil {
		t.Fatal("cleanup succeeded during runtime read")
	}
	if err := consent.Change(consent.Path(), func(s *consent.State) error { return consent.Set(s, "codex", false, "", "", time.Now()) }); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(release, nil, 0600)
	if err := <-done; err == nil || !strings.Contains(err.Error(), "consent changed") {
		t.Fatal("stale runtime result published", err)
	}
	if _, err := os.Stat(accountPath(p.Cache)); !os.IsNotExist(err) {
		t.Fatal("stale runtime cache written")
	}
	if err := ForgetTool(p, "codex"); err != nil {
		t.Fatal(err)
	}
	if err := RefreshCodexAccount(ctx, p.Cache, bin, acctNow); err == nil {
		t.Fatal("revoked runtime re-admitted")
	}
}

// A user-requested Forget that meets a short refresh admission must wait for it, as the
// comment on consent.ReaderLockWait says, instead of reporting busy.
func TestForgetToolWaitsForAShortReaderAdmission(t *testing.T) {
	isolateHome(t)
	p := nativePaths(t)
	unlock, err := consent.ReaderLock()
	if err != nil {
		t.Fatal(err)
	}
	go func() { time.Sleep(300 * time.Millisecond); unlock() }()
	if err := ForgetTool(p, "cursor"); err != nil {
		t.Fatalf("Forget during a short refresh reported %v", err)
	}
}
