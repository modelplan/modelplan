// SPDX-License-Identifier: MIT
package quota

import (
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/sys/unix"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

func Test3968StoreOnlySelectionDoesNotOpenLegacyKeys(t *testing.T) {
	isolateHome(t)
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
	d529Set(t, []string{consent.ScopeOpenCodeGoAccountUsageOpenCodeStore}, []string{
		consent.ScopeOpenCodeGoAccountUsageAPIKey, consent.ScopeZaiAccountUsageAPIKey, consent.ScopeDeepSeekAccountUsageAPIKey,
	})
	fd, err := unix.InotifyInit1(unix.IN_NONBLOCK | unix.IN_CLOEXEC)
	if err != nil {
		t.Fatal(err)
	}
	defer unix.Close(fd)
	if _, err := unix.InotifyAddWatch(fd, path, unix.IN_OPEN); err != nil {
		t.Fatal(err)
	}
	if _, err := SelectionsWithAdmission(p, consent.Capture()); err != nil {
		t.Fatal(err)
	}
	if n, err := unix.Read(fd, make([]byte, 4096)); err != unix.EAGAIN {
		t.Fatalf("legacy key file open events under store-only consent: %d bytes, %v", n, err)
	}
	if openCodeGoSource(p, "") != "" {
		t.Fatal("unconfirmed removal allowed a fallback to the store")
	}
}
