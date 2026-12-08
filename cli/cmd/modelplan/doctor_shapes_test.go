// SPDX-License-Identifier: MIT
package main

import (
	"archive/zip"
	"bytes"
	"database/sql"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/shapecapture"
)

func TestDoctorShapesRefusesUnknownToolAndNonEmptyOut(t *testing.T) {
	var o, e bytes.Buffer
	if doctorShapes(nil, &o, &e, "nope", t.TempDir(), false) != exitUsage {
		t.Fatal("unknown tool accepted")
	}
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, "x"), []byte("x"), 0o600)
	if doctorShapes(nil, &o, &e, "codex", dir, false) != exitUsage || !strings.Contains(e.String(), "empty") {
		t.Fatal("non-empty output accepted")
	}
}

func TestDoctorShapesWritesManifestOnly(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("MODELPLAN_CACHE", filepath.Join(home, "cache"))
	out := filepath.Join(t.TempDir(), "out")
	var o, e bytes.Buffer
	if rc := doctorShapes(nil, &o, &e, "all", out, false); rc != 0 {
		t.Fatal(rc, e.String())
	}
	for _, p := range []string{filepath.Join(out, "manifest.json"), filepath.Join(out, "README.txt"), out + ".zip"} {
		if _, err := os.Stat(p); err != nil {
			t.Fatal(err)
		}
	}
}

// D506: with no flags the owner gets one new folder on the Desktop and a zip of it beside it.
func TestDoctorShapesDefaultFolderAndZip(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("MODELPLAN_CACHE", filepath.Join(home, "cache"))
	if err := os.MkdirAll(filepath.Join(home, "Desktop"), 0o700); err != nil {
		t.Fatal(err)
	}
	var o, e bytes.Buffer
	if rc := doctorShapes(nil, &o, &e, "", "", false); rc != 0 {
		t.Fatal(rc, e.String())
	}
	zips, _ := filepath.Glob(filepath.Join(home, "Desktop", "modelplan-shapes-*.zip"))
	if len(zips) != 1 {
		t.Fatalf("zips %v; out %s", zips, o.String())
	}
	zr, err := zip.OpenReader(zips[0])
	if err != nil {
		t.Fatal(err)
	}
	defer zr.Close()
	names := map[string]bool{}
	for _, f := range zr.File {
		names[filepath.Base(f.Name)] = true
		if !strings.HasPrefix(f.Name, shapesZipRoot+"/") {
			t.Errorf("entry outside the folder: %s", f.Name)
		}
	}
	if !names["manifest.json"] || !names["README.txt"] {
		t.Fatalf("zip entries %v", names)
	}
}

func shapesPromptHome(t *testing.T) string {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("MODELPLAN_CACHE", filepath.Join(home, "cache"))
	t.Setenv("CODEX_HOME", "")
	v2 := filepath.Join(home, ".zcode", "v2")
	if err := os.MkdirAll(v2, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(v2, "credentials.json"), []byte(`{"zcodejwttoken":"enc:v1:CANARY"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	return home
}

func shapesManifest(t *testing.T, out string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(out, "manifest.json"))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// Owner 11-30: the banner is printed, and a source the app reads only after consent is read only
// after an explicit y; no answer, n or anything else skips it unread and the manifest says so.
func TestDoctorShapesPromptsDefaultNo(t *testing.T) {
	for _, answer := range []string{"", "\n", "n\n", "maybe\n"} {
		shapesPromptHome(t)
		out := filepath.Join(t.TempDir(), "out")
		var o, e bytes.Buffer
		if rc := doctorShapes(strings.NewReader(answer), &o, &e, "zcode", out, false); rc != 0 {
			t.Fatal(rc, e.String())
		}
		if !strings.Contains(o.String(), "debugging tool / 调试工具") || !strings.Contains(o.String(), "绝不收集") {
			t.Fatalf("no banner: %s", o.String())
		}
		if !strings.Contains(o.String(), "[zcode] credential-store") || !strings.Contains(o.String(), "[y/N]") {
			t.Fatalf("no prompt: %s", o.String())
		}
		if _, err := os.Stat(filepath.Join(out, "zcode", "credential-store-1.shape.json")); err == nil {
			t.Fatalf("answer %q read the store", answer)
		}
		if m := shapesManifest(t, out); !strings.Contains(m, `"skipped": "skipped by user"`) || !strings.Contains(m, `"nothingCaptured"`) {
			t.Fatalf("manifest: %s", m)
		}
	}
}

func TestDoctorShapesPromptYesAndFlag(t *testing.T) {
	for _, c := range []struct {
		in  string
		yes bool
	}{{"y\n", false}, {"YES\n", false}, {"", true}} {
		shapesPromptHome(t)
		out := filepath.Join(t.TempDir(), "out")
		var o, e bytes.Buffer
		if rc := doctorShapes(strings.NewReader(c.in), &o, &e, "zcode", out, c.yes); rc != 0 {
			t.Fatal(rc, e.String())
		}
		if c.yes && strings.Contains(o.String(), "[y/N]") {
			t.Fatal("--yes still prompted")
		}
		b, err := os.ReadFile(filepath.Join(out, "zcode", "credential-store-1.shape.json"))
		if err != nil {
			t.Fatalf("%+v: store not read: %s", c, shapesManifest(t, out))
		}
		if strings.Contains(string(b), "CANARY") || !strings.Contains(string(b), "enc:v1:<sealed>") {
			t.Fatalf("store sample %s", b)
		}
	}
}

func zipEntries(t *testing.T, path string) map[string]string {
	t.Helper()
	zr, err := zip.OpenReader(path)
	if err != nil {
		t.Fatal(err)
	}
	defer zr.Close()
	out := map[string]string{}
	for _, f := range zr.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(rc)
		rc.Close()
		out[f.Name] = string(b)
	}
	return out
}

// #914 review macrev2-914-1 and -2, through the ordinary entry: a ZCode home and Antigravity
// responses carrying project markers, written to an output folder named for a project. No marker
// reaches any zip entry name or content; public vendor values stay readable; README, manifest and
// samples are all under the fixed root.
func TestDoctorShapesZipHasNoProjectMarkers(t *testing.T) {
	home := shapesPromptHome(t)
	v2 := filepath.Join(home, ".zcode", "v2")
	if err := os.WriteFile(filepath.Join(v2, "provider_config.json"), []byte(`{"schemaVersion":1,"config":{
		"defaultModelSelection":{"providerId":"custom:acme-launch","modelId":"acme-launch-model"},
		"providerConfigRules":{"providerRules":[
		{"providerId":"custom:acme-launch","templateId":"acme","config":{"access":{"type":"api-key","apiKey":"k"},"api":{"baseUrl":"https://api.openai.com/v1/projects/acme-launch"}}},
		{"providerId":"builtin:zai-coding-plan","config":{"access":{"type":"zhipu-coding-plan-api-key"},"api":{"baseUrl":"https://api.z.ai/api/anthropic"}},"models":[{"modelId":"GLM-5.3-Flash"},{"modelId":"glm4acme"},{"modelId":"gpt5launch-acme"}]}]}}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	old := shapesLive
	defer func() { shapesLive = old }()
	shapesLive = func(string) func([]string) map[string][]byte {
		return func(ms []string) map[string][]byte {
			out := map[string][]byte{}
			for _, m := range ms {
				if m == "GetUserStatus" {
					out[m] = []byte(`{"userStatus":{"cascadeModelConfigData":{"clientModelConfigs":[{"label":"Acme Launch Pro","modelOrAlias":{"model":"acme-launch-model"}},{"label":"Gemini 3 Pro (High)","modelOrAlias":{"model":"MODEL_PLACEHOLDER_M26"}}]}}}`)
				} else {
					out[m] = []byte(`{"response":{"groups":[{"displayName":"Acme Launch","buckets":[{"bucketId":"acme-weekly","window":"weekly"}]},{"displayName":"Claude and GPT models","buckets":[]}]}}`)
				}
			}
			return out
		}
	}
	out := filepath.Join(t.TempDir(), "acme-launch-alice")
	var o, e bytes.Buffer
	if rc := doctorShapes(nil, &o, &e, "all", out, true); rc != 0 {
		t.Fatal(rc, e.String())
	}
	entries := zipEntries(t, out+".zip")
	all := ""
	for name, body := range entries {
		if !strings.HasPrefix(name, shapesZipRoot+"/") {
			t.Errorf("entry outside the fixed root: %s", name)
		}
		all += name + "\n" + body + "\n"
	}
	low := strings.ToLower(all)
	for _, marker := range []string{"acme", "launch", "alice", "projects"} {
		if strings.Contains(low, marker) {
			t.Errorf("zip carries %q", marker)
		}
	}
	for _, want := range []string{shapesZipRoot + "/README.txt", shapesZipRoot + "/manifest.json", shapesZipRoot + "/zcode/provider-config-1.shape.json",
		shapesZipRoot + "/antigravity/user-status-1.shape.json", shapesZipRoot + "/antigravity/quota-summary-1.shape.json"} {
		if _, ok := entries[want]; !ok {
			t.Errorf("missing %s", want)
		}
	}
	for _, public := range []string{"builtin:zai-coding-plan", "GLM-5.3-Flash", "<url:api.z.ai/api/anthropic>", "<url:api.openai.com>",
		"MODEL_PLACEHOLDER_M26", "Gemini 3 Pro (High)", "Claude and GPT models", "custom:<id>"} {
		if !strings.Contains(all, public) {
			t.Errorf("public value %q lost", public)
		}
	}
}

// #914 review macrev2-914-3, through the ordinary entry: each answer order of the two live
// prompts requests exactly the approved responses; declines are recorded as skipped.
func TestDoctorShapesLivePromptsMixedAnswers(t *testing.T) {
	old := shapesLive
	defer func() { shapesLive = old }()
	for _, c := range []struct{ answers, want string }{
		// the first answer is the hub descriptor (R11 ruling, round 3)
		{"y\ny\nn\n", "RetrieveUserQuotaSummary"}, {"y\nn\ny\n", "GetUserStatus"}, {"y\nn\nn\n", ""}, {"y\ny\ny\n", "RetrieveUserQuotaSummary,GetUserStatus"},
	} {
		shapesPromptHome(t)
		var calls []string
		shapesLive = func(string) func([]string) map[string][]byte {
			return func(ms []string) map[string][]byte {
				calls = append(calls, strings.Join(ms, ","))
				out := map[string][]byte{}
				for _, m := range ms {
					out[m] = []byte(`{"response":{"groups":[]}}`)
				}
				return out
			}
		}
		out := filepath.Join(t.TempDir(), "out")
		var o, e bytes.Buffer
		if rc := doctorShapes(strings.NewReader(c.answers), &o, &e, "antigravity", out, false); rc != 0 {
			t.Fatal(rc, e.String())
		}
		got := strings.Join(calls, "|")
		if got != c.want {
			t.Errorf("answers %q: requested %q, want %q", c.answers, got, c.want)
		}
		m := shapesManifest(t, out)
		skips := strings.Count(m, `"skipped": "skipped by user"`)
		wantSkips := 2 - len(strings.FieldsFunc(c.want, func(r rune) bool { return r == ',' }))
		if skips != wantSkips {
			t.Errorf("answers %q: %d skipped, want %d: %s", c.answers, skips, wantSkips, m)
		}
	}
}

// R11 ruling (round 3), through the ordinary entry: descriptor No asks nothing more and never
// runs the reader, whatever the live answers would have been.
func TestDoctorShapesDescriptorNoRunsNoReader(t *testing.T) {
	old := shapesLive
	defer func() { shapesLive = old }()
	for _, answers := range []string{"n\ny\ny\n", "n\n", "\n", ""} {
		shapesPromptHome(t)
		calls := 0
		shapesLive = func(string) func([]string) map[string][]byte {
			return func([]string) map[string][]byte { calls++; return nil }
		}
		out := filepath.Join(t.TempDir(), "out")
		var o, e bytes.Buffer
		if rc := doctorShapes(strings.NewReader(answers), &o, &e, "antigravity", out, false); rc != 0 {
			t.Fatal(rc, e.String())
		}
		if calls != 0 {
			t.Errorf("answers %q: reader ran %d times", answers, calls)
		}
		if n := strings.Count(o.String(), "[y/N]"); n != 1 || !strings.Contains(o.String(), "[antigravity] hub-descriptor") {
			t.Errorf("answers %q: %d prompts: %s", answers, n, o.String())
		}
		if m := shapesManifest(t, out); strings.Count(m, `"skipped": "skipped (descriptor declined)"`) != 2 {
			t.Errorf("answers %q: manifest %s", answers, m)
		}
	}
}

// opencodeShapesHome: an OpenCode V2 history database with one message row, which the app reads
// only after the opencode history consent.
func opencodeShapesHome(t *testing.T) {
	t.Helper()
	home := shapesPromptHome(t)
	t.Setenv("XDG_DATA_HOME", "")
	t.Setenv("XDG_CONFIG_HOME", "")
	p := filepath.Join(home, ".local", "share", "opencode", "opencode.db")
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", p)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, q := range []string{
		`CREATE TABLE session_message(id TEXT, session_id TEXT, type TEXT, time_created INTEGER, data TEXT)`,
		`INSERT INTO session_message VALUES('msg_canary','ses_canary','assistant',1764000000000,'{"role":"assistant","modelID":"glm-5","tokens":{"input":3,"output":7}}')`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
}

func opencodeDBEntry(t *testing.T, out string) map[string]any {
	t.Helper()
	var m struct {
		Tools []struct {
			Tool  string           `json:"tool"`
			Files []map[string]any `json:"files"`
		} `json:"tools"`
	}
	raw := shapesManifest(t, out)
	if err := json.Unmarshal([]byte(raw), &m); err != nil {
		t.Fatalf("manifest %v: %s", err, raw)
	}
	for _, tool := range m.Tools {
		for _, f := range tool.Files {
			if tool.Tool == "opencode" && f["source"] == "db" {
				return f
			}
		}
	}
	t.Fatalf("no opencode db entry: %s", raw)
	return nil
}

// Audit A01 (G1): OpenCode V2 history is read by the app only after consent, so doctor shapes
// asks before opening opencode.db; no answer, an empty line or n reads no row and the manifest
// says "skipped by user".
func TestDoctorShapesOpenCodeHistoryAsksFirst(t *testing.T) {
	for _, answer := range []string{"", "\n", "n\n"} {
		opencodeShapesHome(t)
		out := filepath.Join(t.TempDir(), "out")
		var o, e bytes.Buffer
		if rc := doctorShapes(strings.NewReader(answer), &o, &e, "opencode", out, false); rc != 0 {
			t.Fatal(rc, e.String())
		}
		if !strings.Contains(o.String(), "[opencode] db") {
			t.Fatalf("answer %q: no prompt for the history database: %s", answer, o.String())
		}
		if _, err := os.Stat(filepath.Join(out, "opencode", "db-1.shape.json")); err == nil {
			t.Fatalf("answer %q read the history database", answer)
		}
		f := opencodeDBEntry(t, out)
		if f["skipped"] != "skipped by user" || f["records"] != nil && f["records"] != float64(0) {
			t.Fatalf("answer %q: manifest entry %v", answer, f)
		}
	}
}

func TestDoctorShapesOpenCodeHistoryYesCaptures(t *testing.T) {
	for _, c := range []struct {
		in  string
		yes bool
	}{{"y\n", false}, {"", true}} {
		opencodeShapesHome(t)
		out := filepath.Join(t.TempDir(), "out")
		var o, e bytes.Buffer
		if rc := doctorShapes(strings.NewReader(c.in), &o, &e, "opencode", out, c.yes); rc != 0 {
			t.Fatal(rc, e.String())
		}
		b, err := os.ReadFile(filepath.Join(out, "opencode", "db-1.shape.json"))
		if err != nil {
			t.Fatalf("%+v: database not captured: %s", c, shapesManifest(t, out))
		}
		if !strings.Contains(string(b), `"modelID": "glm-5"`) || strings.Contains(string(b), "canary") {
			t.Fatalf("%+v: sample %s", c, b)
		}
		if f := opencodeDBEntry(t, out); f["skipped"] != nil || f["records"] != float64(1) {
			t.Fatalf("%+v: manifest entry %v", c, f)
		}
	}
}

// shapesDenyHistory records a local-history refusal in the test home's store.
func shapesDenyHistory(t *testing.T, scope string) {
	t.Helper()
	s, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	hooks := consent.GrantHooks{
		Admit: func(consent.ScopeDefinition) (consent.Record, error) {
			return consent.Record{ReaderID: "native:codex", Backend: "native"}, nil
		},
		Cleanup: func(string, bool) error { return nil },
	}
	if _, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "deny", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation, ConsentTextVersion: consent.TextVersion, Deny: []string{scope}}, hooks); err != nil {
		t.Fatal(err)
	}
}

func shapesCodexSession(t *testing.T, home string) {
	t.Helper()
	day := filepath.Join(home, ".codex", "sessions", "2026", "11", "30")
	if err := os.MkdirAll(day, 0o700); err != nil {
		t.Fatal(err)
	}
	line := `{"timestamp":"2026-11-30T11:00:00Z","type":"session_meta","payload":{"id":"t","source":"cli"}}` + "\n"
	if err := os.WriteFile(filepath.Join(day, "rollout-2026-11-30T11-00-00-019a0000-0000-7000-8000-000000001408.jsonl"), []byte(line), 0o600); err != nil {
		t.Fatal(err)
	}
}

// macrevb-1408-1: with Codex local history refused, doctor shapes samples Codex sessions only
// after an explicit yes; no answer or a no writes no sample. Without a refusal they are sampled
// unprompted, as the app reads them (D27, D240).
func TestDoctorShapesCodexHistoryRefusalAsksFirst(t *testing.T) {
	for _, c := range []struct {
		name, in      string
		deny, capture bool
	}{
		{"refused-empty", "", true, false},
		{"refused-decline", "n\n", true, false},
		{"refused-yes", "y\n", true, true},
		{"not-refused", "", false, true},
	} {
		t.Run(c.name, func(t *testing.T) {
			home := shapesPromptHome(t)
			shapesCodexSession(t, home)
			if c.deny {
				shapesDenyHistory(t, consent.ScopeCodexLocalHistory)
			}
			out := filepath.Join(t.TempDir(), "out")
			var o, e bytes.Buffer
			if rc := doctorShapes(strings.NewReader(c.in), &o, &e, "codex", out, false); rc != 0 {
				t.Fatal(rc, e.String())
			}
			_, err := os.Stat(filepath.Join(out, "codex", "sessions-1.shape.jsonl"))
			if got := err == nil; got != c.capture {
				t.Fatalf("sample written=%v, want %v: %s", got, c.capture, shapesManifest(t, out))
			}
			if asked := strings.Contains(o.String(), "[codex] sessions"); asked != c.deny {
				t.Fatalf("prompted=%v, want %v: %s", asked, c.deny, o.String())
			}
			if !c.capture && !strings.Contains(shapesManifest(t, out), `"skipped": "skipped by user"`) {
				t.Fatalf("manifest: %s", shapesManifest(t, out))
			}
		})
	}
}

func TestDoctorShapesZCodeOverrideRequiresConfirmation(t *testing.T) {
	for _, tc := range []struct {
		name, input, readers string
		yes, capture         bool
		granted, historyOff  bool
	}{
		{name: "refused-eof"},
		{name: "refused-empty", input: "\n"},
		{name: "refused-no", input: "n\n"},
		{name: "readers-off", readers: "off"},
		{name: "granted-history-off-eof", granted: true, historyOff: true},
		{name: "granted-history-off-no", granted: true, historyOff: true, input: "n\n"},
		{name: "granted-history-off-yes", granted: true, historyOff: true, input: "y\n", capture: true},
		{name: "granted-history-on", granted: true, capture: true},
		{name: "explicit-answer", input: "y\n", capture: true},
		{name: "yes-flag", yes: true, capture: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			isolateHome(t)
			t.Setenv("MODELPLAN_CACHE", t.TempDir())
			t.Setenv("MODELPLAN_READERS", "")
			if tc.historyOff {
				t.Setenv("MODELPLAN_HISTORY", "off")
			}
			if tc.readers == "" && !tc.granted {
				shapesDenyHistory(t, consent.ScopeZaiLocalHistory)
			}
			t.Setenv("MODELPLAN_READERS", tc.readers)

			path := filepath.Join(t.TempDir(), "custom.sqlite")
			db, err := sql.Open("sqlite", path)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { db.Close() })
			if _, err := db.Exec("CREATE TABLE model_usage(model_id TEXT, output_tokens INTEGER)"); err != nil {
				t.Fatal(err)
			}
			if _, err := db.Exec("INSERT INTO model_usage VALUES('glm-4.5-air', 5)"); err != nil {
				t.Fatal(err)
			}
			if err := db.Close(); err != nil {
				t.Fatal(err)
			}
			t.Setenv("MODELPLAN_ZCODE_DB", path)

			out := filepath.Join(t.TempDir(), "out")
			args := []string{"doctor", "shapes", "--tool", "zcode", "--out", out}
			if tc.yes {
				args = append(args, "--yes")
			}
			rc, stdout, stderr := consentRun(args, tc.input)
			if rc != 0 {
				t.Fatalf("doctor shapes exited %d: %s", rc, stderr)
			}
			if asked := strings.Contains(stdout, "[zcode] db:"); asked != (!tc.yes && !tc.granted || tc.historyOff && !tc.yes) {
				t.Errorf("database prompt shown=%v", asked)
			}
			var manifest struct {
				Tools []shapecapture.Manifest `json:"tools"`
			}
			if err := json.Unmarshal([]byte(shapesManifest(t, out)), &manifest); err != nil {
				t.Fatal(err)
			}
			if len(manifest.Tools) != 1 || len(manifest.Tools[0].Files) != 1 {
				t.Fatalf("expected one override database entry: %+v", manifest)
			}
			entry := manifest.Tools[0].Files[0]
			if entry.Source != "db" {
				t.Fatalf("unexpected manifest source: %+v", entry)
			}
			sample, err := os.ReadFile(filepath.Join(out, "zcode", "db-1.shape.json"))
			if tc.capture {
				if err != nil || !bytes.Contains(sample, []byte(`"glm-4.5-air"`)) || entry.Records != 1 || entry.Skipped != "" {
					t.Fatalf("expected one approved sample: %+v, %s, %v", entry, sample, err)
				}
			} else if !os.IsNotExist(err) || entry.Records != 0 || entry.Output != "" || entry.Skipped != shapecapture.SkippedByUser {
				t.Fatalf("declined override was not left unread: %+v, %v", entry, err)
			}
		})
	}
}
