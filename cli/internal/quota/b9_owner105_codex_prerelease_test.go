// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

// b9-owner-105: the owner's Codex app carried 0.171.0-alpha.13.2 and every account read failed with
// rpc_error. A rate-limit read that a prerelease CLI fails with an error no class names tries one
// other CLI (a stable build) in the same read; a stable CLI's unclassified failure, an outage and a
// sign-in failure stay the account's.
func TestCodexPrereleaseUnclassifiedReadFailureFallsBackOnce(t *testing.T) {
	unclassified := `{"id":2,"error":{"code":-32603,"message":"failed to fetch codex rate limits: no snapshots returned"}}`
	for _, c := range []struct {
		name, appVersion, rate string
		fallback               bool
		code                   string
	}{
		{"alpha, unclassified", "0.171.0-alpha.13.2", unclassified, true, ""},
		{"stable, unclassified", "0.171.0", unclassified, false, "rpc_error"},
		{"alpha, outage", "0.171.0-alpha.13.2", `{"id":2,"error":{"code":-32603,"message":"failed to fetch codex rate limits: request failed: 500"}}`, false, "http_5xx"},
		{"alpha, chatgpt auth wording", "0.171.0-alpha.13.2", `{"id":2,"error":{"code":-32600,"message":"chatgpt authentication required to read rate limits"}}`, false, "not_signed_in"},
	} {
		t.Run(c.name, func(t *testing.T) {
			isolateHome(t)
			home, _ := os.UserHomeDir()
			calls := filepath.Join(t.TempDir(), "calls")
			npm := codexStub(t, filepath.Join(home, ".nvm", "versions", "node", "v22.21.1", "bin", "codex"), "0.146.0", codexInitOK, codexRateOK, calls+".npm")
			app := codexStub(t, filepath.Join(home, "Applications", "ChatGPT.app", "Contents", "Resources", "codex"), c.appVersion, codexInitOK, c.rate, calls+".app")
			t.Setenv("PATH", filepath.Dir(npm))
			t.Setenv("MODELPLAN_CODEX", "")
			t.Setenv("CODEX_CLI_PATH", "")
			resetCodexVersions(t)
			codexAppPaths = func(string) []string { return []string{app} }
			cache := t.TempDir()
			err := RefreshCodexAccountDiscover(context.Background(), cache, home, acctNow)
			s := loadAccount(cache)
			if !c.fallback {
				if err == nil || s.Status == "ok" || s.ErrorCode != c.code || countCalls(t, calls+".npm", "app-server") != 0 {
					t.Fatalf("%s moved to another CLI or was misnamed: %v %+v", c.code, err, s)
				}
				return
			}
			if err != nil || s.Status != "ok" || s.CLI == nil || s.CLI.Source != "npm" || countCalls(t, calls+".npm", "app-server") != 1 {
				t.Fatalf("no single fallback read: %v %+v", err, s)
			}
		})
	}
}

func TestCodexPrereleaseVersions(t *testing.T) {
	for v, want := range map[string]bool{"0.171.0-alpha.13.2": true, "0.171.0-rc.1": true, "0.171.0": false, "0.146.0": false, "": false} {
		if got := codexPrerelease(v); got != want {
			t.Fatalf("codexPrerelease(%q) = %v", v, got)
		}
	}
}
