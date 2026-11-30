// SPDX-License-Identifier: MIT
package shapecapture

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// D506: model ids are kept as written (mapping them is what a capture is for); identifying
// values next to them still never survive.
func TestModelIDsKeptAsWritten(t *testing.T) {
	a := Allow{"model": Model}
	for _, id := range []string{"GLM-5.3-Flash", "glm-5.3-flash", "claude-opus-4-5-20251101", "MODEL_PLACEHOLDER_M26",
		"gemini-3-pro-high", "claude-opus-4-5[1m]", "zai/glm-4.6", "claude-sonnet-4@20250514"} {
		if got := shape(t, a, `{"model":"`+id+`"}`); got != `{"model":"`+id+`"}` {
			t.Errorf("%s: %s", id, got)
		}
	}
	for _, bad := range append([]string{"arn:aws:bedrock:us-east-1:123456789012:inference-profile/x",
		"gpt 5 with spaces", strings.Repeat("a1", 41), "0123456789abcdef0123456789abcdef"}, poison[:10]...) {
		// poison[10] (Acme-Internal) has a model-id shape: a custom model name is kept, by design
		got := shape(t, a, `{"model":`+jsonStr(bad)+`}`)
		if got != `{"model":"<string>"}` {
			t.Errorf("%q kept: %s", bad, got)
		}
	}
}

func jsonStr(s string) string { b, _ := marshal(s, false); return strings.TrimSpace(string(b)) }

// Value-keeping kinds apply only to the key names approved for them; anywhere else they are struct.
func TestValueKindsOnlyOnApprovedKeys(t *testing.T) {
	for _, k := range []string{"userName", "email", "account", "title", "cwd", "displayEmail"} {
		for _, kind := range []Kind{Model, Ref, Label, Endpoint, Envelope} {
			if got := effectiveKind(k, kind); got != Struct {
				t.Errorf("%s as %s became %s", k, kind, got)
			}
		}
	}
	got := shape(t, Allow{"userName": Label, "email": Model, "account": Ref}, `{"userName":"Alice","email":"glm-4.6","account":"builtin:x"}`)
	if got != `{"account":"<string>","email":"<string>","userName":"<string>"}` {
		t.Fatal(got)
	}
}

func TestRefSelectorsKeepVendorPartsOnly(t *testing.T) {
	for in, want := range map[string]string{
		"builtin:zai-coding-plan":             "builtin:zai-coding-plan",
		"coding-plan:builtin:zai-coding-plan": "coding-plan:builtin:zai-coding-plan",
		"account:12345":                       "account:<id>",
		"account:bob":                         "account:<id>",
		"custom:Acme":                         "custom:<id>",
		"account-provider:coding-plan:account:zai-individual-coding-plan:account:alice%40example.com:api-key": "account-provider:coding-plan:account:zai-individual-coding-plan:account:<id>:api-key",
		"oauth:zai:user_info":                  "oauth:zai:user_info",
		"oauth:deadbeef01:x":                   "oauth:<id>:x",
		"11111111-2222-3333-4444-555555555555": "<id>",
	} {
		if got := refValue(in); got != want {
			t.Errorf("%s: got %s want %s", in, got, want)
		}
	}
}

func TestEndpointsNameOnlyVendorHosts(t *testing.T) {
	for in, want := range map[string]string{
		"https://api.z.ai/api/anthropic":               "<url:api.z.ai/api/anthropic>",
		"https://open.bigmodel.cn/api/coding/paas/v4/": "<url:open.bigmodel.cn/api/coding/paas/v4/>",
		"https://relay.example.com/v1":                 "<url>",
		"https://user:pw@api.z.ai/api/anthropic":       "<url>",
		"https://api.z.ai:8443/api/anthropic":          "<url>",
		"https://api.z.ai/api/anthropic?key=sk-x":      "<url:api.z.ai>",
		"http://api.z.ai/api/anthropic":                "<url:http:api.z.ai/api/anthropic>",
		"/home/alice/proxy.sock":                       "<url>",
	} {
		if got := endpointValue(in); got != want {
			t.Errorf("%s: got %s want %s", in, got, want)
		}
		if GuardHit(endpointValue(in)) {
			t.Errorf("%s: output trips the guard", in)
		}
	}
}

func TestLabelsKeepPlainVendorWords(t *testing.T) {
	a := Allow{"displayName": Label}
	for _, ok := range []string{"Claude and GPT models", "Gemini 4 Argon", "Gemini", "Weekly limit"} {
		if got := shape(t, a, `{"displayName":"`+ok+`"}`); got != `{"displayName":"`+ok+`"}` {
			t.Errorf("%s: %s", ok, got)
		}
	}
	for _, bad := range append([]string{"Team 123456", "a b c d e f g", "Alice's team"}, poison[:10]...) {
		if got := shape(t, a, `{"displayName":`+jsonStr(bad)+`}`); got != `{"displayName":"<string>"}` {
			t.Errorf("%q kept: %s", bad, got)
		}
	}
}

func zcodeHome(t *testing.T) string {
	t.Helper()
	home := t.TempDir()
	v2 := filepath.Join(home, ".zcode", "v2")
	if err := os.MkdirAll(v2, 0o700); err != nil {
		t.Fatal(err)
	}
	files := map[string]string{
		// keyless selected provider (G3-158 shape) next to a keyed one
		"provider_config.json": `{"schemaVersion":1,"config":{"defaultModelSelection":{"providerId":"builtin:zai-coding-plan","modelId":"GLM-5.3-Flash"},
			"providerConfigRules":{"providerRules":[
			{"providerId":"builtin:zai-coding-plan","templateId":"zai-api","enabled":true,"config":{"access":{"type":"zhipu-coding-plan-api-key"},"api":{}}},
			{"providerId":"custom:AcmeRelay","enabled":true,"config":{"access":{"type":"api-key","apiKey":"sk-CANARYKEY0123456789abcdef"},"api":{"baseUrl":"https://relay.acme-corp.example/v1"}}}]}},
			"userEmail":"alice@example.com"}`,
		"setting.json": `{"providerFamilyDomain":"zai","providerFamilyConnectionSelections":{"zai":{"kind":"individual-coding-plan"}},
			"modelProviderFamilySelectedKeys":{"zai":"coding-plan:builtin:zai-coding-plan"},"lastProjectDir":"/Users/alice/acme"}`,
		"config.json": `{"provider":{"builtin:zai-coding-plan":{"enabled":false,"systemDisabledReason":"oauth_provider_inactive","options":{"apiKey":"CANARYMIRROR","baseURL":"https://api.z.ai/api/anthropic"}},
			"account:alice@example.com":{"enabled":true}},"mcpServers":{"secret":{"command":"/home/alice/bin/x"}}}`,
		"credentials.json": `{"oauth:zai:user_info":"enc:v1:AAAA.BBBB.CANARYSEALED","zcodejwttoken":"enc:v2:os:fp1:CANARYSEALED2",
			"account-provider:coding-plan:account:zai-individual-coding-plan:account:alice%40example.com:api-key":"enc:v1:CANARY3","plain":"CANARYPLAIN"}`,
		"credential-source": "os",
	}
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(v2, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return home
}

func toolByName(t *testing.T, name string) Tool {
	for _, tl := range Tools() {
		if tl.Name == name {
			return tl
		}
	}
	t.Fatalf("no tool %s", name)
	return Tool{}
}

func readAll(t *testing.T, dir string) string {
	t.Helper()
	var b strings.Builder
	_ = filepath.Walk(dir, func(p string, fi os.FileInfo, err error) error {
		if err == nil && fi.Mode().IsRegular() {
			x, _ := os.ReadFile(p)
			b.Write(x)
			b.WriteByte('\n')
		}
		return nil
	})
	return b.String()
}

// D506: the ZCode provider file (keyless selected provider), sign-in selection, registry and
// credential store are captured as shapes: selection and key presence kept, values never.
func TestZCodeProviderAndSignInShapes(t *testing.T) {
	home := zcodeHome(t)
	out := t.TempDir()
	m, err := Capture(toolByName(t, "zcode"), Env{Home: home, Getenv: func(string) string { return "" }, Confirm: func(string, Source) bool { return true }}, out, now)
	if err != nil {
		t.Fatal(err)
	}
	got := readAll(t, out)
	for _, want := range []string{
		`"providerId": "builtin:zai-coding-plan"`, `"modelId": "GLM-5.3-Flash"`, `"type": "zhipu-coding-plan-api-key"`,
		`"apiKey": "<string>"`, `"baseUrl": "<url>"`, `"providerId": "custom:<id>"`, `"templateId": "zai-api"`,
		`"kind": "individual-coding-plan"`, `"zai": "coding-plan:builtin:zai-coding-plan"`, `"providerFamilyDomain": "zai"`,
		`"$key": "builtin:zai-coding-plan"`, `"systemDisabledReason": "oauth_provider_inactive"`, `"baseURL": "<url:api.z.ai/api/anthropic>"`,
		`"$key": "account:<id>"`, `"$value": "enc:v1:<sealed>"`, `"$value": "enc:v2:os:<sealed>"`,
		`"$key": "account-provider:coding-plan:account:zai-individual-coding-plan:account:<id>:api-key"`, `"$key": "oauth:zai:user_info"`,
	} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %s", want)
		}
	}
	for _, canary := range []string{"CANARY", "alice", "acme", "Acme", "/Users", "/home", "example.com", "sk-", "mcpServers", "userEmail", "lastProjectDir"} {
		if strings.Contains(got, canary) {
			t.Errorf("leaked %q", canary)
		}
	}
	present := false
	for _, f := range m.Files {
		if f.Source == "credential-source" && f.Present && f.Output == "" {
			present = true
		}
		if f.Withheld != "" {
			t.Errorf("%s withheld: %s", f.Source, f.Withheld)
		}
	}
	if !present {
		t.Error("credential-source presence not recorded")
	}
}

// D506: Antigravity's RetrieveUserQuotaSummary (weekly-only groups) and GetUserStatus responses
// come from Env.Live; groups, windows and model ids are kept, account fields dropped.
func TestAntigravityLiveShapes(t *testing.T) {
	live := map[string]string{
		"RetrieveUserQuotaSummary": `{"response":{"groups":[{"displayName":"Claude and GPT models","buckets":[{"bucketId":"claude-weekly","window":"weekly","remainingFraction":0.4,"resetTime":"2026-11-15T12:00:00Z","description":"Resets for alice@example.com"}]},
			{"displayName":"Gemini 4 Argon","buckets":[{"window":"WEEKLY","remaining":{"case":"remainingFraction","value":1},"resetTime":{"seconds":"1763208000"}}]}]}}`,
		"GetUserStatus": `{"userStatus":{"name":"Alice Example","email":"alice@example.com","planStatus":{"planInfo":{"planName":"Pro","teamsTier":"teams_tier_pro"}},
			"cascadeModelConfigData":{"clientModelConfigs":[{"label":"Gemini 3 Pro (High)","modelOrAlias":{"model":"MODEL_PLACEHOLDER_M26"},"quotaInfo":{"remainingFraction":0.5,"resetTime":"2026-11-12T17:00:00Z"}}]}}}`,
	}
	env := Env{CacheDir: t.TempDir(), Home: t.TempDir(), Live: func(n string) ([]byte, bool) { s, ok := live[n]; return []byte(s), ok },
		Confirm: func(string, Source) bool { return true }}
	out := t.TempDir()
	m, err := Capture(toolByName(t, "antigravity"), env, out, now)
	if err != nil {
		t.Fatal(err)
	}
	got := readAll(t, out)
	for _, want := range []string{`"displayName": "Claude and GPT models"`, `"displayName": "Gemini 4 Argon"`, `"window": "weekly"`,
		`"bucketId": "claude-weekly"`, `"case": "remainingFraction"`, `"resetTime": "259200s"`, `"model": "MODEL_PLACEHOLDER_M26"`,
		`"label": "Gemini 3 Pro (High)"`, `"planName": "Pro"`, `"teamsTier": "teams_tier_pro"`, `"description": "<string>"`} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %s in %s", want, got)
		}
	}
	for _, canary := range []string{"alice", "Alice", "example.com", "email"} {
		if strings.Contains(got, canary) {
			t.Errorf("leaked %q", canary)
		}
	}
	if len(m.Files) != 2 {
		t.Fatalf("files %+v", m.Files)
	}
	// without the live hook nothing is fetched or written for the live sources
	m2, _ := Capture(toolByName(t, "antigravity"), Env{CacheDir: t.TempDir(), Home: t.TempDir()}, t.TempDir(), now)
	if len(m2.Files) != 0 {
		t.Fatalf("live sources ran without Env.Live: %+v", m2.Files)
	}
}

// Owner 11-30: a source the app reads only after consent is never opened without a yes. The store
// is made unreadable: had it been opened, the manifest would say "unreadable", not "skipped by user".
func TestConfirmSourcesNotReadWithoutYes(t *testing.T) {
	home := zcodeHome(t)
	store := filepath.Join(home, ".zcode", "v2", "credentials.json")
	if err := os.Chmod(store, 0); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(store, 0o600)
	asked := map[string]bool{}
	no := func(tool string, s Source) bool { asked[s.Label] = true; return false }
	for _, confirm := range []func(string, Source) bool{nil, no} {
		out := t.TempDir()
		live := 0
		env := Env{Home: home, Getenv: func(string) string { return "" }, Confirm: confirm,
			Live: func(string) ([]byte, bool) { live++; return nil, false }}
		m, err := Capture(toolByName(t, "zcode"), env, out, now)
		if err != nil {
			t.Fatal(err)
		}
		for _, f := range m.Files {
			switch f.Source {
			case "provider-config", "setting", "registry", "credential-store":
				if f.Skipped != SkippedByUser || f.Output != "" || f.Withheld != "" {
					t.Errorf("%s: %+v", f.Source, f)
				}
			}
		}
		if got := readAll(t, out); got != "" {
			t.Errorf("wrote %s", got)
		}
		ag, _ := Capture(toolByName(t, "antigravity"), env, t.TempDir(), now)
		if live != 0 {
			t.Errorf("live sources fetched without yes")
		}
		for _, f := range ag.Files {
			if f.Output != "" {
				t.Errorf("antigravity wrote %+v", f)
			}
		}
	}
	for _, l := range []string{"provider-config", "setting", "registry", "credential-store"} {
		if !asked[l] {
			t.Errorf("not asked for %s", l)
		}
	}
}

var secretKey = regexp.MustCompile(`(?i)(access_?token|refresh_?token|id_?token|auth_?token|api_?key|csrf|credential|^key$|^access$|^refresh$)`)

// Every source holding a credential, key or sign-in selection carries a prompt.
func TestCredentialSourcesAllPrompt(t *testing.T) {
	for _, tl := range Tools() {
		for _, s := range tl.Sources {
			risky := s.Format == "live" || s.RootKind == RefMap
			for k := range s.Allow {
				if secretKey.MatchString(k) {
					risky = true
				}
			}
			if risky && s.Confirm == "" && s.Label != "sessions" {
				t.Errorf("%s/%s reads credential-bearing data without a prompt", tl.Name, s.Label)
			}
		}
	}
}

// The capture covers every adapter the native readers support (quota.nativeReaders), plus the
// local-log tools; tools without a file source say why in their note.
func TestEveryReaderHasATool(t *testing.T) {
	names := map[string]bool{}
	for _, tl := range Tools() {
		names[tl.Name] = true
		if len(tl.Sources) == 0 && tl.Note == "" {
			t.Errorf("%s: no source and no note", tl.Name)
		}
	}
	for _, id := range []string{"antigravity", "grok", "gemini", "claude", "zcode", "kimi", "cursor", "minimax", "opencodego", "kiro", "copilot", "codex", "opencode"} {
		if !names[id] {
			t.Errorf("no capture entry for reader %s", id)
		}
	}
}
