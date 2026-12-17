// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// macrevb-1641-1, the quota read's own files. Invariant: no ZCode file is opened without a consent check at
// that moment, so a withdrawal during a read stops it before the next file.
func TestB11ZC7WithdrawnSignInStopsBeforeTheNextFile(t *testing.T) {
	// opens runs one read and withdraws the grant right after the given open (0: never).
	opens := func(t *testing.T, withdrawAfter int) (opened []string) {
		t.Cleanup(lcRestart)
		_, _, _, read := d632SignIn(t, "")
		read(time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)) // the stamp is memoised: the next read opens the files itself
		old := zcodeLoginRead
		defer func() { zcodeLoginRead = old }()
		zcodeLoginRead = func(path string) ([]byte, error) {
			b, err := old(path)
			opened = append(opened, filepath.Base(path))
			if len(opened) == withdrawAfter {
				s, _ := consent.Current()
				if _, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "zc7-withdraw", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation,
					ConsentTextVersion: consent.TextVersion, Deny: []string{consent.ScopeZaiAccountUsageSavedLogin}}, consent.GrantHooks{}); err != nil {
					t.Fatal(err)
				}
			}
			return b, err
		}
		read(time.Date(2026, 11, 21, 13, 0, 0, 0, time.UTC))
		return opened
	}
	all := opens(t, 0)
	if len(all) < 3 {
		t.Fatalf("control: the standing grant opens the sign-in files, got %v", all)
	}
	for _, n := range []int{1, 2, 3} {
		t.Run(all[n-1], func(t *testing.T) {
			if got := opens(t, n); len(got) != n {
				t.Fatalf("opened %v, want nothing after the withdrawal that followed %s", got, all[n-1])
			}
		})
	}
	t.Logf("a standing read opens %v", all)
}

func TestB11ZC7WithdrawnProviderFileStaysClosed(t *testing.T) {
	isolateHome(t)
	home, _ := os.UserHomeDir()
	writeZCodeProviders(t, home, zcodeTemplateProvider)
	source := ZaiConfigSource{Tool: "zcode", SettingsPath: ZCodeProviderConfig(home)}
	standing := false
	valid := func() bool { return standing }
	p := Paths{ReaderAccess: &ReaderAccess{Grants: map[string]ReaderGrant{"zai": {Generation: "g", StillValid: valid, ConfigSource: &source}}}}
	if got := detectedZaiKey(p, Selection{}); got != "" {
		t.Fatal("the provider file was opened for a withdrawn grant")
	}
	ctx := WithZaiConfigAccess(context.WithValue(context.Background(), zaiConfigSourceKey{}, source), ZaiConfigAccess{Allowed: true, StillValid: valid})
	// A region this route does not serve: the read ends at the file, before any request.
	source.Region = "none"
	ctx = context.WithValue(ctx, zaiConfigSourceKey{}, source)
	if e, _ := fetchZaiConfigKey(ctx, nil, time.Now()); e.ErrorCode != "consent_required" {
		t.Fatalf("the provider file was opened for a withdrawn grant: %q", e.ErrorCode)
	}
	standing = true
	if got := detectedZaiKey(p, Selection{}); got == "" {
		t.Fatal("control: the standing grant reads the key")
	}
	if e, _ := fetchZaiConfigKey(ctx, nil, time.Now()); e.ErrorCode != "unsupported_login" {
		t.Fatalf("control: the standing grant opens the file: %q", e.ErrorCode)
	}
}
