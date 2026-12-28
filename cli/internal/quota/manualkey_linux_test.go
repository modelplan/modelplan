// SPDX-License-Identifier: MIT
package quota

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"golang.org/x/sys/unix"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

func legacyMixedKeyPaths(t *testing.T) Paths {
	t.Helper()
	isolateHome(t)
	t.Setenv("OPENCODE_API_KEY", "")
	p := nativePaths(t)
	if err := os.MkdirAll(filepath.Join(p.Cache, "observed"), 0700); err != nil {
		t.Fatal(err)
	}
	path := ManualKeyPath(p.Cache)
	data := []byte(`{"schemaVersion":1,"providers":{"zai":{"key":"` + fakeZaiKey + `","region":"global"}}}`)
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(manualKeyGenerationPath(p.Cache), []byte(`{"zai":1,"opencodego":2}`), 0600); err != nil {
		t.Fatal(err)
	}
	return p
}

func Test3968StoreOnlySelectionDoesNotOpenLegacyKeys(t *testing.T) {
	p := legacyMixedKeyPaths(t)
	d529Set(t, []string{consent.ScopeOpenCodeGoAccountUsageOpenCodeStore}, []string{
		consent.ScopeOpenCodeGoAccountUsageAPIKey, consent.ScopeZaiAccountUsageAPIKey, consent.ScopeDeepSeekAccountUsageAPIKey,
	})
	check := watchManualKeyOpens(t, ManualKeyPath(p.Cache))
	if _, err := SelectionsWithAdmission(p, consent.Capture()); err != nil {
		t.Fatal(err)
	}
	check("store-only consent")
	if openCodeGoSource(p, "") != "" {
		t.Fatal("unconfirmed removal allowed a fallback to the store")
	}
}

func TestLegacyKeySelectionAndDoctorNeverOpenUndecidedKeys(t *testing.T) {
	p := legacyMixedKeyPaths(t)
	check := watchManualKeyOpens(t, ManualKeyPath(p.Cache))
	if _, err := Selections(p); err != nil {
		t.Fatal(err)
	}
	ReaderDiagnostics(p, time.Now())
	check("undecided")
	p = legacyMixedKeyPaths(t)
	d529Set(t, []string{consent.ScopeOpenCodeGoAccountUsageAPIKey}, nil)
	check = watchManualKeyOpens(t, ManualKeyPath(p.Cache))
	ReaderDiagnostics(p, time.Now())
	check("cache-only doctor with key grant")
	if ss, err := Selections(p); err != nil || len(ss) == 0 {
		t.Fatalf("granted selections: %+v, %v", ss, err)
	} else {
		for _, x := range ss {
			if x.Provider == "opencodego" && x.KeySet {
				t.Fatal("legacy file contained another provider's key")
			}
		}
	}
}

func watchManualKeyOpens(t *testing.T, path string) func(string) {
	t.Helper()
	fd, err := unix.InotifyInit1(unix.IN_NONBLOCK | unix.IN_CLOEXEC)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { unix.Close(fd) })
	if _, err := unix.InotifyAddWatch(fd, path, unix.IN_OPEN); err != nil {
		t.Fatal(err)
	}
	return func(stage string) {
		t.Helper()
		if n, err := unix.Read(fd, make([]byte, 4096)); err != unix.EAGAIN {
			t.Errorf("%s: legacy key file open events: %d bytes, %v", stage, n, err)
		}
	}
}
