// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// Invariant: with identity references off (MODELPLAN_IDENTITY=off) no account key is kept, so windows kept from
// an earlier read can never be shown for whichever account the helper answers for after a switch.
func TestCodexBarIdentityOffNeverCarriesWindowsAcrossAnAccountSwitch(t *testing.T) {
	for _, tc := range []struct{ name, failure string }{
		{"other account without usable windows", "other-account"},
		{"transient failure", "timeout"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			isolateHome(t)
			t.Setenv("MODELPLAN_CODEXBAR", "")
			t.Setenv("MODELPLAN_READERS", "")
			t.Setenv("MODELPLAN_HISTORY", "off")
			t.Setenv("MODELPLAN_IDENTITY", "off")
			standaloneKiroCLI(t)
			p := cbPaths(t, "kiro")
			if err := consent.Change(consent.Path(), func(s *consent.State) error {
				return consent.Set(s, "kiro", true, "codexbar:kiro", BackendCodexBar, time.Now())
			}); err != nil {
				t.Fatal(err)
			}
			dir := t.TempDir()
			bin := filepath.Join(dir, "helper")
			testenv.SetToolFixture(t, "MODELPLAN_TEST_LIFECYCLE_FAILURE", "")
			script := "#!/bin/sh\n[ ! -f \"$HOME/.modelplan-test-tool-env\" ] || . \"$HOME/.modelplan-test-tool-env\"\n" + fakeConfigMetadata(t) + `
case "$MODELPLAN_TEST_LIFECYCLE_FAILURE" in
timeout)
  printf '[{"provider":"%s","error":{"code":4}}]\n' "$2"
  exit 4 ;;
other-account)
  printf '[{"provider":"%s","usage":{"primary":{"usedPercent":-1},"identity":{"accountID":"account-b"}}}]\n' "$2"
  exit 0 ;;
esac
printf '[{"provider":"%s","source":"api","usage":{"primary":{"usedPercent":25,"windowMinutes":300},"identity":{"accountID":"account-a"}}}]\n' "$2"
`
			if err := os.WriteFile(bin, []byte(script), 0o700); err != nil {
				t.Fatal(err)
			}
			if err := RefreshCodexBar(context.Background(), p, bin, cbNow); err != nil {
				t.Fatal(err)
			}
			first := loadCodexBar(p.Cache)
			if first == nil || len(first.Providers) != 1 || len(first.Providers[0].Windows) == 0 || first.Providers[0].SubscriptionRef != "" {
				t.Fatalf("fixture needs account A's windows with no account reference: %+v", first)
			}
			testenv.SetToolFixture(t, "MODELPLAN_TEST_LIFECYCLE_FAILURE", tc.failure)
			if err := RefreshCodexBar(context.Background(), p, bin, cbNow.Add(time.Minute)); err != nil {
				t.Fatal(err)
			}
			second := loadCodexBar(p.Cache)
			if second == nil || len(second.Providers) != 1 {
				t.Fatalf("snapshot after the switch: %+v", second)
			}
			if got := second.Providers[0]; len(got.Windows) != 0 || got.Plan != "" {
				t.Fatalf("account A's windows were kept after the switch: %+v", got)
			}
		})
	}
}
