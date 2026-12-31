package connections

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

func TestGeminiLocalConsentDiagnostics(t *testing.T) {
	home := t.TempDir()
	find := func() Connection {
		t.Helper()
		for _, c := range Diagnose(Env{Home: home}, quota.Report{}) {
			if c.ID == "gemini" {
				return c
			}
		}
		t.Fatal("missing Gemini diagnostics")
		return Connection{}
	}
	if c := find(); c.Authorization.Status != "off" || c.Quota.Status != "not-applicable" || c.LocalUsage == nil || len(c.LocalUsage.Hosts) != 0 || len(c.LocalUsage.ReadPaths) != 2 {
		t.Fatalf("%+v", c)
	}
	if err := localusage.SetGemini(home, true); err != nil {
		t.Fatal(err)
	}
	if c := find(); c.Authorization.Status != "yes" || c.History.Status != "unknown" {
		t.Fatalf("%+v", c)
	}
}

func TestDiagnose(t *testing.T) {
	for _, k := range []string{"MODELPLAN_NATIVE", "MODELPLAN_CODEX_ACCOUNT"} {
		t.Setenv(k, "")
	}
	t.Setenv("PATH", "/bin")
	dir := t.TempDir()
	enabled := filepath.Join(dir, "connections.json")
	os.WriteFile(enabled, []byte(`{"schemaVersion":1,"quotaSources":[{"provider":"kiro","backend":"native","enabled":true},{"provider":"zai","backend":"native","enabled":true}]}`), 0o600)
	t.Setenv("Z_AI_API_KEY", "synthetic-key")
	paths := map[string]bool{"/home/u/.codex": true, "/bin/kiro-cli": true, "/home/u/.local/share/opencode": true, "/home/u/.local/share/opencode/opencode.db": true}
	looked := []string{}
	e := Env{Home: "/home/u", CodexHome: "/home/u/.codex", ConnectionsFile: enabled, Exists: func(p string) bool { looked = append(looked, p); return paths[p] }}
	t.Setenv("XDG_DATA_HOME", "")
	at := time.Date(2026, 10, 21, 9, 0, 0, 0, time.UTC)
	used := 20.0
	r := quota.Report{
		Accounts: []quota.Account{{Source: "codex", ObservedAt: at, Harness: &quota.Harness{Model: "m", ObservedAt: &at}, Windows: []quota.Window{{Kind: "five_hour", UsedPercent: &used}}},
			{Source: "native:kiro", ObservedAt: at, Windows: []quota.Window{{Kind: "monthly", UsedPercent: &used}}}},
		Sources: []quota.SourceStatus{{Source: "claude-code", Status: "missing"}, {Source: "codex", Status: "ok"}, {Source: "native:kiro", Status: "ok"}, {Source: "native:zai", Status: "unavailable", ErrorCode: "network"}},
	}
	got := map[string]Connection{}
	for _, c := range Diagnose(e, r) {
		got[c.ID] = c
	}
	cx, cc, oc, kiro, zai, cur := got["codex"], got["claude-code"], got["opencode"], got["native:kiro"], got["native:zai"], got["native:cursor"]
	if cx.Installed.Status != "yes" || cx.History.Status != "yes" || cx.Authorization.Via != "agent-owned-reader" || cx.Quota.Status != "yes" || cx.Quota.Binding != "unknown" || !cx.Quota.At.Equal(at) {
		t.Errorf("codex = %+v", cx)
	}
	if cc.Installed.Status != "no" || cc.History.Status != "no" || cc.History.Reason != "missing" || cc.Authorization.Status != "not-applicable" || cc.Quota.Status != "no" {
		t.Errorf("claude-code = %+v", cc)
	}
	if oc.Installed.Status != "yes" || oc.History.Status != "yes" || oc.Support != "sessions-only" {
		t.Errorf("opencode = %+v", oc)
	}
	if zc := got["zcode"]; zc.Installed.Status != "no" || zc.History.Reason != "no-database" || zc.Quota.Reason != "see-zai" {
		t.Errorf("zcode = %+v", zc)
	}
	if kiro.Installed.Status != "yes" || kiro.Support != "quota-only" || kiro.Authorization.Via != "agent-owned-reader" || kiro.Quota.Status != "yes" {
		t.Errorf("kiro = %+v", kiro)
	}
	if zai.Authorization.Status != "yes" || zai.Quota.Status != "no" || zai.Quota.Reason != "network" || cur.Authorization.Reason != "not-enabled" {
		t.Errorf("zai = %+v, cursor = %+v", zai, cur)
	}
	for _, p := range looked {
		if strings.Contains(p, "auth") || strings.Contains(p, "credentials") || strings.Contains(p, "Keychain") {
			t.Errorf("looked at %s", p)
		}
	}

	t.Setenv("MODELPLAN_NATIVE", "off")
	t.Setenv("MODELPLAN_CODEX_ACCOUNT", "off")
	for _, c := range Diagnose(e, r) {
		if (c.ID == "codex" || c.ID == "native:kiro" || c.ID == "native:zai") && c.Authorization.Status != "off" {
			t.Errorf("%s with its switch off: %+v", c.ID, c.Authorization)
		}
	}
	b, _ := json.Marshal(Diagnose(e, quota.Report{}))
	if !strings.Contains(string(b), `"id":"codex","kind":"agent"`) {
		t.Errorf("json = %s", b)
	}
}

func TestCopilotRuntimeDisclosure(t *testing.T) {
	path := filepath.Join(t.TempDir(), "connections.json")
	if err := quota.SetConnection(path, quota.QuotaSource{Provider: "copilot", Backend: quota.BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	for _, c := range Diagnose(Env{ConnectionsFile: path}, quota.Report{}) {
		if c.ID == "native:copilot" {
			if c.Authorization.Via != "agent-owned-reader" || !strings.Contains(c.Read, "account.getQuota") || len(c.Hosts) == 0 || !strings.Contains(c.SecretPolicy, "never printed or stored") {
				t.Fatalf("%+v", c)
			}
			return
		}
	}
	t.Fatal("Copilot diagnostics missing")
}
