// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// b8-owner-37 end to end, control -> grant -> reader -> reading, for ZCode's QR-scan sign-in (D369,
// D380) with no GLM key on the Mac. The grants are exactly what the app's two controls send
// (ScopeConsentController: the first-run Done with the scan-login tick, and the Settings row's one
// "Allow reading" click); the reader then reads the quota with no key and no further step.
func TestB8Owner37ScanLoginControlToReading(t *testing.T) {
	login := consent.ScopeZaiAccountUsageSavedLogin
	controls := map[string]consent.Grant{
		"first-run Done with the scan-login tick": {Allow: []string{consent.ScopeZaiLocalHistory, consent.ScopeZaiAccountUsageAPIKey, login}, Keychain: map[string]string{login: "allow"}},
		"Settings row Allow reading":              {Allow: []string{login}, Keychain: map[string]string{login: "allow"}},
	}
	for name, control := range controls {
		t.Run(name, func(t *testing.T) {
			isolateHome(t)
			t.Setenv("Z_AI_API_KEY", "")
			home, _ := os.UserHomeDir()
			writeZCodeLogin(t, home, zcodeFixture{family: "zai", kind: "individual-coding-plan", accountKey: true})
			z := newZCodeServer(t, zcodeQuotaBody, 200, "api.z.ai")
			now := time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
			cache := t.TempDir()
			s, err := consent.EnsureStore(consent.Path())
			if err != nil {
				t.Fatal(err)
			}
			control.RequestID, control.ExpectStoreEpoch, control.ExpectGeneration, control.ConsentTextVersion = "b8-owner-37-e2e", s.StoreEpoch, s.Generation, consent.TextVersion
			// The app server's admission for a ZCode user without an environment key (zcodeKeepsDetectedSource).
			hooks := consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) {
				return consent.Record{ReaderID: "native:zai", Backend: "native"}, nil
			}}
			if _, err := consent.ApplyGrant(consent.Path(), control, hooks); err != nil {
				t.Fatal(err)
			}
			p := ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
			if !zcodeLoginRoute(p, "zai") {
				t.Fatalf("the scan login is not the selected route (Keychain pending %q)", p.ZCodeKeychainPending)
			}
			if err := ExecuteScopeRefresh(context.Background(), p, login, now); err != nil {
				t.Fatal(err)
			}
			r, src, _ := zcodeReport(t, cache, now)
			a := zcodeAccount(r)
			if a == nil || len(a.Windows) == 0 || a.Windows[0].UsedPercent == nil || *a.Windows[0].UsedPercent != 40 {
				t.Fatalf("no reading after the control: source %+v account %+v", src, a)
			}
			if z.calls.Load() == 0 {
				t.Fatal("the reader sent nothing")
			}
		})
	}
}
