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
		"oauth:deadbeef01:x":                   "oauth:<id>:<id>",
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
		"https://open.bigmodel.cn/api/coding/paas/v4/": "<url:open.bigmodel.cn/api/coding/paas/v4>",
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
	env := Env{CacheDir: t.TempDir(), Home: t.TempDir(), Live: func(ms []string) map[string][]byte {
		out := map[string][]byte{}
		for _, n := range ms {
			if s, ok := live[n]; ok {
				out[n] = []byte(s)
			}
		}
		return out
	},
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
			Live: func([]string) map[string][]byte { live++; return nil }}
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

// The capture covers every adapter the native readers support (quota.readerAdapters), plus the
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

// #914 review macrev2-914-3: each live response has its own prompt, and only the approved ones
// are requested; a declined one is recorded as skipped and never fetched.
func TestLiveResponsesRequestedOnlyWhenApproved(t *testing.T) {
	for _, c := range []struct {
		summary, status bool
	}{{true, false}, {false, true}, {false, false}, {true, true}} {
		var requested [][]string
		env := Env{CacheDir: t.TempDir(), Home: t.TempDir(),
			Confirm: func(_ string, s Source) bool {
				return s.Label == "hub-descriptor" || (s.Label == "quota-summary" && c.summary) || (s.Label == "user-status" && c.status)
			},
			Live: func(ms []string) map[string][]byte {
				requested = append(requested, append([]string(nil), ms...))
				out := map[string][]byte{}
				for _, m := range ms {
					out[m] = []byte(`{"response":{"groups":[]}}`)
				}
				return out
			}}
		m, err := Capture(toolByName(t, "antigravity"), env, t.TempDir(), now)
		if err != nil {
			t.Fatal(err)
		}
		var want []string
		if c.summary {
			want = append(want, "RetrieveUserQuotaSummary")
		}
		if c.status {
			want = append(want, "GetUserStatus")
		}
		switch {
		case len(want) == 0 && len(requested) != 0:
			t.Errorf("%+v: requested %v", c, requested)
		case len(want) > 0 && (len(requested) != 1 || strings.Join(requested[0], ",") != strings.Join(want, ",")):
			t.Errorf("%+v: requested %v, want one call with %v", c, requested, want)
		}
		for _, f := range m.Files {
			declined := (f.Source == "quota-summary" && !c.summary) || (f.Source == "user-status" && !c.status)
			if declined && (f.Skipped != SkippedByUser || f.Output != "") {
				t.Errorf("%+v: %s not recorded as skipped: %+v", c, f.Source, f)
			}
			if !declined && f.Skipped != "" && (f.Source == "quota-summary" || f.Source == "user-status") {
				t.Errorf("%+v: approved %s skipped", c, f.Source)
			}
		}
	}
}

// #914 review macrev2-914-1: project markers in selectors, model aliases, labels and endpoint
// paths never survive, even with the right shape; public vendor identifiers stay readable.
func TestProjectMarkersNeverSurvive(t *testing.T) {
	a := Allow{"providerId": Ref, "modelId": Model, "label": Label, "baseUrl": Endpoint}
	for _, in := range []string{
		`{"providerId":"custom:acme-launch"}`, `{"providerId":"builtin:acme"}`, `{"providerId":"acme-launch-plan"}`,
		`{"modelId":"acme-launch-model"}`, `{"modelId":"claude-acme-launch"}`, `{"modelId":"glm-4.6-acmelaunch"}`, `{"modelId":"acme/glm-4.6"}`,
		`{"label":"Acme Launch Pro"}`, `{"label":"Gemini Acme"}`,
		`{"baseUrl":"https://api.openai.com/v1/projects/acme-launch"}`, `{"baseUrl":"https://api.z.ai/acme-launch/api/anthropic"}`,
	} {
		got := strings.ToLower(shape(t, a, in))
		if strings.Contains(got, "acme") || strings.Contains(got, "launch") || strings.Contains(got, "projects") {
			t.Errorf("%s kept a project marker: %s", in, got)
		}
	}
	for in, want := range map[string]string{
		`{"providerId":"builtin:zai-coding-plan"}`:              `{"providerId":"builtin:zai-coding-plan"}`,
		`{"providerId":"zhipuai-coding-plan"}`:                  `{"providerId":"zhipuai-coding-plan"}`,
		`{"modelId":"GLM-5.3-Flash"}`:                           `{"modelId":"GLM-5.3-Flash"}`,
		`{"modelId":"claude-opus-4-5-20251101"}`:                `{"modelId":"claude-opus-4-5-20251101"}`,
		`{"modelId":"MODEL_PLACEHOLDER_M26"}`:                   `{"modelId":"MODEL_PLACEHOLDER_M26"}`,
		`{"modelId":"zai/glm-4.6"}`:                             `{"modelId":"zai/glm-4.6"}`,
		`{"modelId":"gpt-5.1-codex-max"}`:                       `{"modelId":"gpt-5.1-codex-max"}`,
		`{"label":"Gemini 3 Pro (High)"}`:                       `{"label":"Gemini 3 Pro (High)"}`,
		`{"label":"Claude and GPT models"}`:                     `{"label":"Claude and GPT models"}`,
		`{"baseUrl":"https://api.z.ai/api/anthropic"}`:          `{"baseUrl":"<url:api.z.ai/api/anthropic>"}`,
		`{"baseUrl":"https://api.openai.com/v1/projects/acme"}`: `{"baseUrl":"<url:api.openai.com>"}`,
	} {
		if got := shape(t, a, in); got != want {
			t.Errorf("%s: got %s want %s", in, got, want)
		}
	}
}

// R11 ruling on #914 (round 3): the hub descriptor is asked first. With No, no live prompt is
// asked, the reader never runs (so it opens no descriptor and sends no RPC), the descriptor file
// is never opened, and both live responses are recorded as skipped (descriptor declined). With
// Yes, the descriptor prompt precedes every read and only approved responses are requested.
func TestDescriptorGatesLiveResponses(t *testing.T) {
	home := t.TempDir()
	daemon := filepath.Join(home, ".gemini", "antigravity", "daemon")
	if err := os.MkdirAll(daemon, 0o700); err != nil {
		t.Fatal(err)
	}
	desc := filepath.Join(daemon, "hub_4242.json")
	if err := os.WriteFile(desc, []byte(`{"pid":7,"httpPort":4242,"csrfToken":"CANARYTOKEN"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, liveYes := range [][2]bool{{true, false}, {false, true}, {true, true}, {false, false}} {
		// descriptor No; the file is unreadable, so an open would show as "unreadable"
		if err := os.Chmod(desc, 0); err != nil {
			t.Fatal(err)
		}
		var events []string
		env := Env{CacheDir: t.TempDir(), Home: home,
			Confirm: func(_ string, s Source) bool {
				events = append(events, "ask:"+s.Label)
				return (s.Label == "quota-summary" && liveYes[0]) || (s.Label == "user-status" && liveYes[1])
			},
			Live: func(ms []string) map[string][]byte { events = append(events, "live"); return nil }}
		m, err := Capture(toolByName(t, "antigravity"), env, t.TempDir(), now)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Join(events, ",") != "ask:hub-descriptor" {
			t.Errorf("descriptor No %v: events %v", liveYes, events)
		}
		for _, f := range m.Files {
			want := map[string]string{"hub-descriptor": SkippedByUser, "quota-summary": SkippedGateDeclined, "user-status": SkippedGateDeclined}[f.Source]
			if want != "" && (f.Skipped != want || f.Output != "" || f.Withheld != "") {
				t.Errorf("descriptor No %v: %+v", liveYes, f)
			}
		}
		_ = os.Chmod(desc, 0o600)
		// descriptor Yes: asked first, then the live prompts, then one reader run with the approved methods
		events = nil
		var requested []string
		env.Confirm = func(_ string, s Source) bool {
			events = append(events, "ask:"+s.Label)
			return s.Label == "hub-descriptor" || (s.Label == "quota-summary" && liveYes[0]) || (s.Label == "user-status" && liveYes[1])
		}
		env.Live = func(ms []string) map[string][]byte { events = append(events, "live"); requested = ms; return nil }
		out := t.TempDir()
		if _, err := Capture(toolByName(t, "antigravity"), env, out, now); err != nil {
			t.Fatal(err)
		}
		want := []string{"ask:hub-descriptor", "ask:quota-summary", "ask:user-status"}
		var methods []string
		if liveYes[0] {
			methods = append(methods, "RetrieveUserQuotaSummary")
		}
		if liveYes[1] {
			methods = append(methods, "GetUserStatus")
		}
		if len(methods) > 0 {
			want = append(want, "live")
		}
		if strings.Join(events, ",") != strings.Join(want, ",") || strings.Join(requested, ",") != strings.Join(methods, ",") {
			t.Errorf("descriptor Yes %v: events %v requested %v", liveYes, events, requested)
		}
		if got := readAll(t, out); !strings.Contains(got, `"csrfToken": "<string>"`) || strings.Contains(got, "CANARY") {
			t.Errorf("descriptor sample: %s", got)
		}
	}
}

// R11 ruling (round 3) on macrev2-914-1: model ids are kept only on an exact match with the fixed
// public list or the published catalog; glued or partial aliases carrying project text never are.
func TestModelIDsExactMatchOnly(t *testing.T) {
	a := Allow{"modelId": Model}
	for _, bad := range []string{"glm4acme", "glm4.6acme", "gpt5acme-launch", "qwen3acme", "claude-opus-4-5-acme", "gemini-3-pro-acmelaunch", "glm-5.3-flash-acme", "opusacme", "acme"} {
		if got := shape(t, a, `{"modelId":"`+bad+`"}`); got != `{"modelId":"<string>"}` {
			t.Errorf("%s kept: %s", bad, got)
		}
	}
	for _, ok := range []string{"GLM-5.3-Flash", "glm4.6", "glm-4.6", "gpt-5.1-codex-max", "claude-opus-4-5[1m]", "MODEL_PLACEHOLDER_M26", "zai/glm-4.6", "o4-mini"} {
		if got := shape(t, a, `{"modelId":"`+ok+`"}`); got != `{"modelId":"`+ok+`"}` {
			t.Errorf("%s lost: %s", ok, got)
		}
	}
	// a published catalog id or alias counts, exactly
	r := NewRedactor(a, now)
	r.Models = map[string]bool{"glm-6-preview": true}
	for in, want := range map[string]string{"GLM-6-Preview": "GLM-6-Preview", "glm-6-preview-acme": "<string>"} {
		if got := r.Shape(map[string]any{"modelId": in}).(map[string]any)["modelId"]; got != want {
			t.Errorf("published %s: got %v", in, got)
		}
	}
}
