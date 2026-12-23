// SPDX-License-Identifier: MIT
package quota

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// Test-only bridges keep the replay in the external package so it can also
// call connections.DiagnoseWithAdmission without an import cycle.
func D692ReplayZCode(t *testing.T, cache string, savedLogin bool, at time.Time) (scope, authorization string) {
	t.Helper()
	isolateHome(t)
	t.Setenv("Z_AI_API_KEY", "")
	t.Setenv("MODELPLAN_HISTORY", "off")
	t.Cleanup(lcRestart)
	if !savedLogin {
		if err := SetManualKey(cache, "zai", fakeZaiKey, "global"); err != nil {
			t.Fatal(err)
		}
		return consent.ScopeZaiAccountUsageAPIKey, "Bearer " + fakeZaiKey
	}
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	writeZCodeLogin(t, home, zcodeFixture{family: "zai", kind: "individual-coding-plan", accountKey: true, jwt: zcodeTestJWT(at.Add(24 * time.Hour))})
	grantZCodeKeychain(t, "allow")
	return consent.ScopeZaiAccountUsageSavedLogin, "Bearer " + zcodeAccountCanary
}

// The route cases change only ZCode's own synthetic files, as the desktop app would.
func D692ReplayZCodeSelectedKey(t *testing.T) (authorization string) {
	t.Helper()
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	writeZCodeProviders(t, home, zcodeTemplateProvider)
	return "zcode-key-canary"
}

func D692ReplayZCodeKeylessLeftover(t *testing.T) {
	t.Helper()
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	writeZCodeProviders(t, home, zcodeStaleProviderFiles["no_selection"])
}

// D692ReplayZCodeStartPlan replaces the sign-in with a Start Plan one, whose only credential is the JWT.
func D692ReplayZCodeStartPlan(t *testing.T, expires time.Time) {
	t.Helper()
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	writeZCodeLogin(t, home, zcodeFixture{family: "zai", kind: "start-plan", jwt: zcodeTestJWT(expires)})
}

func D692ReplayZCodeSwitchAccount(t *testing.T, id string) (authorization string) {
	t.Helper()
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	review1284SwitchAccount(t, filepath.Join(home, ".zcode", "v2"), id)
	return "Bearer key-of-" + id
}

// D692ReplayElapse passes the in-process attempt floor, which holds wall-clock time; persisted gates still apply.
func D692ReplayElapse() { lcElapse() }

func D692ReplayHTTP(t *testing.T, server *httptest.Server, hosts ...string) {
	t.Helper()
	t.Cleanup(server.Close)
	useClient(t, server, hosts...)
}

func D692ReplayColdStart(cache string) {
	nativeMemory.Delete(cache)
}

func D692ReplayCodexRuntime(t *testing.T, result string) (bin, calls string) {
	t.Helper()
	return fakeCodex(t, result)
}

func D692ReplayCodexHome(t *testing.T, mainLast bool) (string, time.Time) {
	t.Helper()
	isolateHome(t)
	return poolHome(t, mainLast), poolNow
}

func D692ReplayUseCodexReserve(t *testing.T, home string, at time.Time) {
	t.Helper()
	path := filepath.Join(home, "sessions", "2026", "10", "17", "rollout-2026-10-17T11-00-00-t1.jsonl")
	log, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND, 0600)
	if err != nil {
		t.Fatal(err)
	}
	_, err = log.WriteString(tokenCount(at, "base_model_inference", `"gpt-reserve"`, 25, 10080, at.Add(6*24*time.Hour)) + "\n")
	closeErr := log.Close()
	if err != nil || closeErr != nil {
		t.Fatalf("append synthetic Codex turn: %v, close: %v", err, closeErr)
	}
}

func D692ReplayCodexLogin(t *testing.T, home, account string, now time.Time) {
	t.Helper()
	data := codexSignedIn(t, now.Add(24*time.Hour))
	tokens := data["tokens"].(map[string]any)
	tokens["account_id"] = account
	tokens["id_token"] = codexTestJWT(t, map[string]any{"email": account + "@example.test"})
	writeCodexAuth(t, home, data)
}
