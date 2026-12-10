// SPDX-License-Identifier: MIT
package quota_test

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// macrevb-1583-2: a quota-history ledger that is valid but cannot be read right now (a permission or
// I/O error) is not proof of corruption. Forget leaves it byte for byte and reports the cleanup as owed;
// once it can be read, the retry removes only the rows of the forgotten scope. A ledger that was read and
// is malformed still goes (TestPRIV09ForgetClaudeLocalHistoryRemovesUnreadableLedger).
func TestForgetKeepsAQuotaLedgerItCannotReadAndRetries(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root reads a mode-000 file")
	}
	const mixed = `{"schemaVersion":1,"cycles":[
 {"source":"claude-code","kind":"weekly","feeds":["local_history"]},
 {"source":"claude-code","plan":"max","kind":"weekly","feeds":["other"]},
 {"source":"codex","plan":"pro","kind":"weekly","feeds":["saved_login"]},
 {"source":"codex","plan":"plus","kind":"weekly","feeds":["local_history"]}]}
`
	for _, tc := range []struct {
		scope string
		want  map[string]bool // source/plan kept after the retry
	}{
		{consent.ScopeClaudeLocalHistory, map[string]bool{"claude-code/max": true, "codex/pro": true, "codex/plus": true}},
		{consent.ScopeCodexAccountUsageSavedLogin, map[string]bool{"claude-code/": true, "claude-code/max": true, "codex/plus": true}},
	} {
		t.Run(tc.scope, func(t *testing.T) {
			testenv.IsolateHome(t)
			cache := t.TempDir()
			observed := filepath.Join(cache, "observed")
			if err := os.MkdirAll(observed, 0o700); err != nil {
				t.Fatal(err)
			}
			for _, name := range []string{"cycles.json", "pace.json"} {
				path := filepath.Join(observed, name)
				if err := os.WriteFile(path, []byte(mixed), 0o600); err != nil {
					t.Fatal(err)
				}
				if err := os.Chmod(path, 0); err != nil {
					t.Fatal(err)
				}
			}
			t.Cleanup(func() {
				for _, name := range []string{"cycles.json", "pace.json"} {
					_ = os.Chmod(filepath.Join(observed, name), 0o600)
				}
			})
			if _, err := os.ReadFile(filepath.Join(observed, "cycles.json")); err == nil {
				t.Skip("this file system ignores mode 000")
			}

			s, err := consent.EnsureStore(consent.Path())
			if err != nil {
				t.Fatal(err)
			}
			receipt, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "read-error-forget", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation,
				ConsentTextVersion: consent.TextVersion, Forget: []string{tc.scope}}, consent.GrantHooks{Cleanup: func(scope string, forget bool) error {
				return quota.EraseScope(quota.Paths{Cache: cache}, scope, forget)
			}})
			if err != nil {
				t.Fatal(err)
			}
			if len(receipt.CleanupPending) == 0 {
				t.Fatalf("Forget acknowledged while a ledger could not be read: %+v", receipt)
			}
			for _, name := range []string{"cycles.json", "pace.json"} {
				path := filepath.Join(observed, name)
				if err := os.Chmod(path, 0o600); err != nil {
					t.Fatalf("%s removed after a read error: %v", name, err)
				}
				if b, _ := os.ReadFile(path); string(b) != mixed {
					t.Fatalf("%s changed after a read error:\n%s", name, b)
				}
			}

			if err := quota.EraseScope(quota.Paths{Cache: cache}, tc.scope, true); err != nil {
				t.Fatalf("retry: %v", err)
			}
			for _, name := range []string{"cycles.json", "pace.json"} {
				got := map[string]bool{}
				for _, x := range ledgerRows(t, filepath.Join(observed, name)) {
					got[x.Source+"/"+x.Plan] = true
				}
				if len(got) != len(tc.want) {
					t.Fatalf("%s after retry: %v, want %v", name, got, tc.want)
				}
				for k := range tc.want {
					if !got[k] {
						t.Fatalf("%s after retry: %v, want %v", name, got, tc.want)
					}
				}
			}
		})
	}
}
