// SPDX-License-Identifier: MIT
package swiftwire

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/appserver"
)

func TestChildEnvironmentContractMatchesSupervisor(t *testing.T) {
	expected := appserver.ChildEnvironmentKeys()
	if !sort.StringsAreSorted(expected) {
		t.Fatal("environment names must have stable order")
	}
	seen := map[string]bool{}
	var input []string
	for _, key := range expected {
		if key == "" || seen[key] {
			t.Fatal("empty/duplicate supervision key")
		}
		seen[key] = true
		value := "synthetic"
		if values, ok := appserver.ChildEnvironmentRestrictedValues()[key]; ok {
			value = values[0]
		}
		input = append(input, key+"="+value)
	}
	input = append(input, "SECRET=synthetic", "KIMI_API_KEY=synthetic", "KIMI_AUTH_TOKEN=synthetic")
	var filtered []string
	for _, entry := range appserver.ChildEnvironment(input) {
		key, _, _ := strings.Cut(entry, "=")
		filtered = append(filtered, key)
	}
	if !reflect.DeepEqual(filtered, expected) {
		t.Fatal("published keys differ from actual Go child filtering")
	}
	generated, err := ChildEnvironmentContract()
	if err != nil {
		t.Fatal(err)
	}
	stored, err := os.ReadFile(filepath.Join(repoRoot(t), "schema/app-cli/child-environment.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(stored, generated) {
		t.Fatal("environment contract drift: run go run ./internal/swiftwire/cmd --write")
	}
	var contract struct {
		AllowedKeys []string `json:"allowedKeys"`
	}
	if err := json.Unmarshal(stored, &contract); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(contract.AllowedKeys, expected) {
		t.Fatal("schema environment set differs from Go supervision")
	}
	expected[0] = "MUTATED"
	if appserver.ChildEnvironmentKeys()[0] == "MUTATED" {
		t.Fatal("caller changed the canonical allow-list")
	}
}

func TestProxyKeysReachTheChild(t *testing.T) {
	keys := map[string]bool{}
	for _, key := range appserver.ChildEnvironmentKeys() {
		keys[key] = true
	}
	for _, key := range []string{"HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "no_proxy", "all_proxy"} {
		if !keys[key] {
			t.Fatalf("%s is not in the child environment", key)
		}
	}
	got := appserver.ChildEnvironment([]string{"HTTPS_PROXY=http://proxy.invalid:1", "SSL_CERT_FILE=/x", "UNRELATED_SECRET=x"})
	if len(got) != 1 || got[0] != "HTTPS_PROXY=http://proxy.invalid:1" {
		t.Fatalf("child environment: %v", got)
	}
}

func TestEngineKeepsRestrictionsAndReaderKeys(t *testing.T) {
	keys := []string{"MODELPLAN_HISTORY", "MODELPLAN_READERS", "MODELPLAN_VERIFY_READERS", "MODELPLAN_CODEX_ACCOUNT", "MODELPLAN_NATIVE", "MODELPLAN_IDENTITY", "MODELPLAN_GEMINI", "MODELPLAN_QWEN", "DEEPSEEK_API_KEY", "KIMI_CODE_API_KEY", "MINIMAX_CODING_API_KEY", "OPENCODE_API_KEY", "Z_AI_API_KEY"}
	var input []string
	for _, key := range keys {
		input = append(input, key+"=synthetic-"+key)
	}
	if got := appserver.ChildEnvironment(input); !reflect.DeepEqual(got, input) {
		t.Fatal("engine lost a restriction or reader credential")
	}
}

func TestZCodeDataBaseDirReachesTheChild(t *testing.T) {
	got := appserver.ChildEnvironment([]string{"ZCODE_DATA_BASE_DIR=/synthetic/zcode", "UNRELATED_SECRET=x"})
	if !reflect.DeepEqual(got, []string{"ZCODE_DATA_BASE_DIR=/synthetic/zcode"}) {
		t.Fatalf("child environment: %v", got)
	}
}

func TestMixedUseEngineSwitchesOnlyDisable(t *testing.T) {
	input := []string{"MODELPLAN_CODEXBAR=OFF", "MODELPLAN_EFFORT_SUGGESTION=off", "CODEXBAR_DISABLE_KEYCHAIN_ACCESS=1"}
	if got := appserver.ChildEnvironment(input); !reflect.DeepEqual(got, []string{"MODELPLAN_EFFORT_SUGGESTION=off"}) {
		t.Fatal("retired switches forwarded or disabling value lost")
	}
	if got := appserver.ChildEnvironment([]string{"MODELPLAN_CODEXBAR=/synthetic/tool", "MODELPLAN_EFFORT_SUGGESTION=on", "CODEXBAR_DISABLE_KEYCHAIN_ACCESS=0"}); len(got) != 0 {
		t.Fatal("enabled a feature or forwarded an executable override")
	}
}
