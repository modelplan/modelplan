package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/store"
)

func consentFixtureHome(t *testing.T) string {
	t.Helper()
	isolateHome(t)
	home := os.Getenv("HOME")
	t.Setenv("MODELPLAN_CACHE", filepath.Join(home, "modelplan-cache"))
	t.Setenv("PATH", filepath.Join(home, "bin"))
	t.Setenv("MODELPLAN_READERS", "")
	for _, dir := range []string{".claude", ".codex"} {
		if err := os.MkdirAll(filepath.Join(home, dir), 0700); err != nil {
			t.Fatal(err)
		}
	}
	old := version
	version = "1.0.0"
	t.Cleanup(func() { version = old })
	oldStart := startDetached
	startDetached = func(...string) error { t.Fatal("started reader/process"); return nil }
	t.Cleanup(func() { startDetached = oldStart })
	return home
}
func consentRun(args []string, input string) (int, string, string) {
	var out, errOut bytes.Buffer
	code := run(args, strings.NewReader(input), &out, &errOut)
	return code, out.String(), errOut.String()
}
func TestConnectDetectedJSONIsReadOnlyPreview(t *testing.T) {
	home := consentFixtureHome(t)
	code, out, errOut := consentRun([]string{"connect", "--detected", "--json", "--privacy", "passive"}, "")
	if code != 0 || errOut != "" {
		t.Fatal(code, errOut)
	}
	var r struct {
		DryRun             bool
		EffectivePrivacy   string
		ConsentTextVersion int
		Tools              []consentChoice
	}
	if err := json.Unmarshal([]byte(out), &r); err != nil {
		t.Fatal(err)
	}
	if !r.DryRun || r.EffectivePrivacy != "passive" || r.ConsentTextVersion != consent.TextVersion || len(r.Tools) != 2 {
		t.Fatal(out)
	}
	for _, x := range r.Tools {
		if !x.Selected {
			t.Fatal(x)
		}
	}
	for _, path := range []string{consent.Path(), filepath.Join(home, "modelplan-cache"), filepath.Join(home, ".config")} {
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatal("preview wrote", path)
		}
	}
}
func TestConnectDetectedOneConfirmationAndPersistentSelection(t *testing.T) {
	consentFixtureHome(t)
	code, out, errOut := consentRun([]string{"connect", "--detected", "--privacy", "passive", "--lang", "en"}, "1\ny\n")
	if code != 0 || errOut != "" {
		t.Fatal(code, out, errOut)
	}
	if strings.Count(out, "Allow selected tools?") != 1 || !strings.Contains(out, "[x] 1.") || !strings.Contains(out, "[x] 2.") {
		t.Fatal(out)
	}
	s, err := consent.Load(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	if s.Privacy != consent.Passive || !s.Tools["claude"].Allowed || s.Tools["codex"].Allowed || s.Tools["claude"].ConsentTextVersion != consent.TextVersion {
		t.Fatal(s)
	}
	if consent.Allowed("codex", consent.Runtime) {
		t.Fatal("unselected tool admitted")
	}
	if consent.Allowed("claude", consent.Credential) {
		t.Fatal("passive allowed credential import")
	}
}
func TestNotNowEOFAndInvalidSelectionEnableNothing(t *testing.T) {
	for _, input := range []string{"none\n", "\nno\n", "", "\nmaybe\n", "999\ny\n"} {
		t.Run(strings.ReplaceAll(input, "\n", "_"), func(t *testing.T) {
			consentFixtureHome(t)
			consentRun([]string{"connect", "--detected"}, input)
			s, err := consent.Load(consent.Path())
			if err != nil {
				t.Fatal(err)
			}
			if len(s.Tools) != 0 {
				t.Fatal("saved permissions without confirmation")
			}
		})
	}
}
func TestChoiceNeverFallsBackAndRequiresAudit(t *testing.T) {
	tool := detect.Tool{Entry: detect.Entry{ProviderID: "claude", ReaderID: "native:claude-code", Preferred: "native"}, Detected: true}
	if x := choice(tool, consent.Automatic); x.Backend != "native" || !x.Selected {
		t.Fatal(x)
	}
	tool.Preferred = "codexbar"
	if x := choice(tool, consent.Automatic); x.Selected || x.Status != "native-not-supported" {
		t.Fatal(x)
	}
	tool.Preferred = "off"
	if x := choice(tool, consent.Automatic); x.Selected {
		t.Fatal(x)
	}
}
func TestDisconnectDeletesOnlyOwnReadingsAndAll(t *testing.T) {
	home := consentFixtureHome(t)
	cache := filepath.Join(home, "modelplan-cache", "observed")
	os.MkdirAll(cache, 0700)
	for _, file := range []string{"native.json", "codexbar.json"} {
		os.WriteFile(filepath.Join(cache, file), []byte(`{"schemaVersion":1,"providers":[{"provider":"cursor","windows":[{"usedPercent":25}]},{"provider":"zai","windows":[{"usedPercent":10}]}]}`), 0600)
	}
	for _, file := range []string{"cycles.json", "pace.json"} {
		os.WriteFile(filepath.Join(cache, file), []byte(`{"schemaVersion":1,"cycles":[{"source":"native:cursor"},{"source":"native:zai"}]}`), 0600)
	}
	for _, file := range []string{"speed.json", "perf.json", "daily-long.json"} {
		os.WriteFile(filepath.Join(cache, file), []byte(`{"schemaVersion":1,"rows":[{"source":"cursor"},{"source":"zai"}],"sessions":[{"source":"cursor"},{"source":"zai"}],"hourly":[{"source":"cursor"},{"source":"zai"}],"live":[{"source":"cursor"},{"source":"zai"}]}`), 0600)
	}
	os.WriteFile(filepath.Join(cache, "claude-code.json"), []byte(`synthetic snapshot`), 0600)
	toolFile := filepath.Join(home, ".claude", ".credentials.json")
	os.WriteFile(toolFile, []byte("SYNTHETIC-DO-NOT-TOUCH"), 0600)
	gate := filepath.Join(cache, "attempt-gates.json")
	os.WriteFile(gate, []byte("KEEP-GATE"), 0600)
	code, out, errOut := consentRun([]string{"disconnect", "cursor", "--json"}, "")
	if code != 0 {
		t.Fatal(code, out, errOut)
	}
	for _, file := range []string{"native.json", "codexbar.json", "cycles.json", "pace.json", "perf.json"} {
		b, _ := os.ReadFile(filepath.Join(cache, file))
		if bytes.Contains(b, []byte("cursor")) || !bytes.Contains(b, []byte("zai")) {
			t.Fatal(file, string(b))
		}
	}
	s, _ := consent.Load(consent.Path())
	if s.Tools["cursor"].Allowed || s.Tools["cursor"].ConsentTextVersion != consent.TextVersion {
		t.Fatal(s)
	}
	code, out, errOut = consentRun([]string{"disconnect", "--all", "--json"}, "")
	if code != 0 {
		t.Fatal(code, out, errOut)
	}
	if _, err := os.Stat(filepath.Join(cache, "claude-code.json")); !os.IsNotExist(err) {
		t.Fatal("snapshot not removed")
	}
	if b, _ := os.ReadFile(toolFile); string(b) != "SYNTHETIC-DO-NOT-TOUCH" {
		t.Fatal("changed owner tool data")
	}
	if b, _ := os.ReadFile(gate); string(b) != "KEEP-GATE" {
		t.Fatal("cleared rate-limit gate")
	}
}
func TestDisconnectBusyCacheKeepsRevocation(t *testing.T) {
	home := consentFixtureHome(t)
	cache := filepath.Join(home, "modelplan-cache", "observed")
	os.MkdirAll(cache, 0700)
	unlock, ok := consent.TryCacheLock(filepath.Join(cache, "native.lock"))
	if !ok {
		t.Fatal("could not hold the cache lock")
	}
	defer unlock()
	code, _, errOut := consentRun([]string{"disconnect", "cursor"}, "")
	if code == 0 || !strings.Contains(errOut, "permissions revoked") {
		t.Fatal(code, errOut)
	}
	s, _ := consent.Load(consent.Path())
	if s.Tools["cursor"].Allowed {
		t.Fatal("revocation lost")
	}
}
func TestReview1905BusyDisconnectRemainsVisible(t *testing.T) {
	for _, name := range []string{"no legacy connection", "existing connection"} {
		t.Run(name, func(t *testing.T) {
			home := consentFixtureHome(t)
			st, err := store.Locate()
			if err != nil {
				t.Fatal(err)
			}
			if err := consent.Change(consent.Path(), func(s *consent.State) error {
				return consent.Set(s, "copilot", true, "native:copilot", "native", time.Now())
			}); err != nil {
				t.Fatal(err)
			}
			connectionsFile := quotaPaths(st).ConnectionsFile
			existing := name == "existing connection"
			if existing {
				if err := quota.SetConnection(connectionsFile, quota.QuotaSource{Provider: "copilot", Backend: quota.BackendNative, Enabled: true}); err != nil {
					t.Fatal(err)
				}
			} else if entries, err := quota.LoadConnections(connectionsFile); err != nil || len(entries) != 0 {
				t.Fatalf("expected no legacy connections, got %v, %v", entries, err)
			}
			observed := filepath.Join(home, "modelplan-cache", "observed")
			if err := os.MkdirAll(observed, 0700); err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(observed, "copilot-v1.json")
			capture := []byte(`{"pools":[],"goodGeneration":1}`)
			if err := os.WriteFile(path, capture, 0600); err != nil {
				t.Fatal(err)
			}
			lock := filepath.Join(observed, "native.lock")
			unlock, ok := consent.TryCacheLock(lock)
			if !ok {
				t.Fatal("could not hold the cache lock")
			}
			release := sync.OnceFunc(unlock)
			defer release()

			code, _, stderr := consentRun([]string{"disconnect", "copilot"}, "")
			if code == 0 || !strings.Contains(stderr, "permissions revoked") {
				t.Fatalf("busy disconnect returned %d, %q", code, stderr)
			}
			if got, err := os.ReadFile(path); err != nil || !bytes.Equal(got, capture) {
				t.Fatalf("busy disconnect changed the capture to %q, %v", got, err)
			}
			code, out, stderr := consentRun([]string{"connections", "status", "--lang", "en"}, "")
			if code != 0 || !strings.Contains(out, "copilot     off") {
				t.Errorf("text status did not report Copilot off: %d, %q, %q", code, out, stderr)
			}
			code, out, stderr = consentRun([]string{"connections", "status", "--json"}, "")
			var status struct {
				Connections []quota.Selection `json:"connections"`
			}
			if err := json.Unmarshal([]byte(out), &status); code != 0 || err != nil || len(status.Connections) != 1 ||
				status.Connections[0].Provider != "copilot" || status.Connections[0].Backend != quota.BackendOff {
				t.Errorf("JSON status did not report Copilot off: %d, %q, %q, %v", code, out, stderr, err)
			}
			if !consent.Capture().CleanupPending("copilot") {
				t.Error("busy disconnect left no durable cleanup obligation")
			}
			entries, err := quota.LoadConnections(connectionsFile)
			if err != nil || len(entries) != 1 || entries[0].Provider != "copilot" || entries[0].Enabled {
				t.Fatalf("disabled connection was not written before erasure: %v, %v", entries, err)
			}
			if !existing {
				// Model a reader landing between the consent commit and the connection write.
				if err := os.Remove(connectionsFile); err != nil {
					t.Fatal(err)
				}
			}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			var backend *appserver.SharedBackend
			_, closeBackend, err := newAppServerWithSources(ctx, appServerOptions{Offline: true}, appServerSources{
				Built: func(b *appserver.SharedBackend, _ *appserver.RefreshScheduler) { backend = b },
			})
			if err != nil || backend == nil {
				t.Fatalf("app-server: %v", err)
			}
			defer closeBackend()
			view, err := backend.Get(ctx)
			if err != nil {
				t.Fatal(err)
			}
			var pendingRow bool
			for _, row := range view.Projection.Rows {
				if row.ID == "copilot" {
					pendingRow = row.Reason.Code == rows.CodeCleanupPending && len(row.Accounts) == 0
				}
			}
			if !pendingRow {
				t.Fatal("shared engine did not report Copilot cleanup pending")
			}

			state, err := consent.Load(consent.Path())
			if err != nil {
				t.Fatal(err)
			}
			grant := consent.Grant{RequestID: "regrant-copilot", ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation, ConsentTextVersion: consent.TextVersion, Allow: []string{consent.ScopeCopilotRuntimeUsage}}
			receipt, err := consent.ApplyGrant(consent.Path(), grant, consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) {
				return consent.Record{ReaderID: "native:copilot", Backend: "native"}, nil
			}})
			if err != nil || !receipt.Committed {
				t.Fatalf("regrant: %+v, %v", receipt, err)
			}
			view, err = backend.Get(ctx)
			if err != nil {
				t.Fatal(err)
			}
			pendingRow = false
			for _, row := range view.Projection.Rows {
				if row.ID == "copilot" {
					pendingRow = row.State == rows.StatePending && row.Reason.Code == rows.CodeNotReadYet && row.Consent == rows.ConsentAllowed && len(row.Accounts) == 0
				}
			}
			if !pendingRow {
				t.Fatalf("regranted reader did not show the existing pending state: %+v", view.Projection.Rows)
			}

			release()
			if existing {
				backend.IdleSteps().Watch(time.Now())
				deadline := time.Now().Add(5 * time.Second)
				for consent.Capture().CleanupPending("copilot") && time.Now().Before(deadline) {
					time.Sleep(10 * time.Millisecond)
				}
			} else if code, out, stderr := consentRun([]string{"consent", "cleanup", "--json"}, ""); code != 0 {
				t.Fatalf("guarded CLI retry returned %d, %q, %q", code, out, stderr)
			}
			if consent.Capture().CleanupPending("copilot") {
				t.Fatal("guarded retry did not clear the obligation")
			}
			if allowed, _, _, _ := consent.Capture().ScopeGrant(consent.ScopeCopilotRuntimeUsage); !allowed {
				t.Fatal("successful cleanup did not release the regranted reader")
			}
			if got, err := os.ReadFile(path); err != nil || !bytes.Contains(got, []byte(`"consent_required"`)) ||
				bytes.Contains(got, []byte(`"goodGeneration"`)) {
				t.Fatalf("guarded retry left the capture as %q, %v", got, err)
			}
		})
	}
}

func TestHintOnceAndNoReaskAfterDecision(t *testing.T) {
	consentFixtureHome(t)
	st, _ := store.Locate()
	var out bytes.Buffer
	detectedHint(st, &out, common{json: true})
	if out.Len() != 0 {
		t.Fatal("JSON polluted")
	}
	detectedHint(st, &out, common{})
	if strings.Count(out.String(), "connect --detected") != 1 {
		t.Fatal(out.String())
	}
	out.Reset()
	detectedHint(st, &out, common{})
	if out.Len() != 0 {
		t.Fatal("repeated hint")
	}
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		s.Hinted = map[string]bool{}
		consent.Set(s, "claude", false, "", "", time.Now())
		return consent.Set(s, "codex", false, "", "", time.Now())
	}); err != nil {
		t.Fatal(err)
	}
	detectedHint(st, &out, common{})
	if out.Len() != 0 {
		t.Fatal("asked revoked tools again")
	}
}
func TestReadersOffAndPassiveAdmission(t *testing.T) {
	consentFixtureHome(t)
	t.Setenv("MODELPLAN_READERS", "off")
	code, out, errOut := consentRun([]string{"quota", "--refresh-account", "--json"}, "")
	if code != 0 || errOut != "" || !strings.Contains(out, `"accounts": []`) {
		t.Fatal(code, out, errOut)
	}
	if r := quota.ReadPermitted(quota.Paths{Cache: t.TempDir()}, time.Now()); len(r.Accounts) != 0 {
		t.Fatal(r)
	}
	if !consent.CurrentFence(consent.Fence{}) {
		t.Fatal("missing state generation")
	}
}

func TestPublishedAuditGateAndPassivePolicy(t *testing.T) {
	for _, v := range []struct {
		preferred  string
		audited    bool
		mode, want string
	}{
		{"codexbar", true, "", "catalogue-off"},
		{"native", false, "passive", "reader-consent-or-privacy"},
		{"off", true, "", "catalogue-off"},
	} {
		t.Run(v.preferred+v.mode, func(t *testing.T) {
			consentFixtureHome(t)
			t.Setenv("MODELPLAN_READERS", v.mode)
			f := newPublicationFixture(t, func(doc map[string]json.RawMessage) {
				var data map[string]json.RawMessage
				json.Unmarshal(doc["data"], &data)
				data["detectorSchemaVersion"] = json.RawMessage("1")
				data["detectorRevision"] = json.RawMessage("3")
				data["detectors"] = publicationJSON(t, []any{map[string]any{"providerId": "cursor", "displayName": "Cursor", "readerId": "native:cursor", "preferred": v.preferred, "codexbar": map[string]any{"audited": v.audited, "accessClass": "standard"}, "minCli": "0.1.0", "beta": true, "detectionStatus": "signals", "signals": []any{map[string]string{"type": "path", "value": ".cursor"}}}})
				doc["data"] = publicationJSON(t, data)
			})
			st, err := store.Open()
			if err != nil {
				t.Fatal(err)
			}
			if err := st.PutObject(f.objectHash, f.object); err != nil {
				t.Fatal(err)
			}
			if err := st.PutManifest(f.id, f.manifest); err != nil {
				t.Fatal(err)
			}
			if err := st.SaveState(store.State{PublicationID: f.id, ManifestHash: publicationHash(f.manifest), Component: "client", ComponentHash: f.objectHash}); err != nil {
				t.Fatal(err)
			}
			backend := v.preferred
			if backend == "off" || backend == "codexbar" {
				backend = "native"
			}
			p := quotaPaths(st)
			err = consent.Change(consent.Path(), func(s *consent.State) error {
				return consent.Set(s, "cursor", true, "native:cursor", backend, time.Now())
			})
			if err != nil {
				t.Fatal(err)
			}
			ss, err := quota.Selections(p)
			if err != nil || len(ss) != 1 || ss[0].Blocked != v.want {
				t.Fatal(ss, err, v.want)
			}
			p.CLIVersion = "0.0.1"
			if ss, err := quota.Selections(p); err != nil || len(ss) != 1 || ss[0].Blocked != "update-required" {
				t.Fatal("minCli was bypassed", ss, err)
			}
		})
	}
}

func TestOldProfileAsksForNativeConsent(t *testing.T) {
	home := consentFixtureHome(t)
	st, err := store.Locate()
	if err != nil {
		t.Fatal(err)
	}
	write := func(path, data string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(filepath.Join(home, ".cursor", "present"), "")
	write(consent.Path(), `{
  "schemaVersion":2,"storeEpoch":"0123456789abcdef0123456789abcdef","generation":5,"privacy":"automatic",
  "tools":{
   "cursor":{"allowed":true,"consentTextVersion":2,"backend":"codexbar","readerId":"codexbar:cursor"},
   "copilot":{"allowed":true,"consentTextVersion":2,"backend":"codexbar-compat","readerId":"codexbar:copilot"}
  },
  "scopes":{"cursor.account_usage.codexbar":{"allowed":true,"consentTextVersion":2,"backend":"codexbar","readerId":"codexbar:cursor"}},
  "hinted":{"cursor":true,"codex":true,"claude":true}
 }`)
	p := quotaPaths(st)
	write(filepath.Join(filepath.Dir(p.ConnectionsFile), "codexbar.json"), `{"schemaVersion":1,"providers":["copilot"]}`)
	write(p.ConnectionsFile, `{"schemaVersion":1,"quotaSources":[{"provider":"cursor","enabled":true,"backend":"codexbar-compat"},{"provider":"kiro","enabled":false,"backend":"native"}]}`)
	write(filepath.Join(p.Cache, "observed", "codexbar.json"), `{"schemaVersion":1,"status":"ok","providers":[{"provider":"cursor","status":"ok","observedAt":"`+time.Now().UTC().Format(time.RFC3339)+`","windows":[{"kind":"weekly","usedPercent":20}]}]}`)
	selections, err := quota.Selections(p)
	if err != nil || len(selections) != 1 || selections[0].Provider != "kiro" || selections[0].Backend != quota.BackendOff {
		t.Fatalf("old profile selections = %+v, %v", selections, err)
	}
	if report := quota.ReadPermitted(p, time.Now()); len(report.Accounts) != 0 || strings.Contains(fmt.Sprint(report.Sources), "codexbar") {
		t.Fatalf("retired reading projected: %+v", report)
	}
	cursor := apiTools(readConsentAPI(t).Tools)["cursor"]
	if cursor.Allowed || cursor.Backend != "native" || cursor.ReaderID != "native:cursor" || cursor.AccessClass != "standard" {
		t.Fatalf("consent offer = %+v", cursor)
	}
	state, err := consent.Load(consent.Path())
	if err != nil || state.AllowsScope(consent.ScopeCopilotRuntimeUsage, consent.Automatic) || state.AllowsScope(consent.ScopeCursorAccountUsageSavedLogin, consent.Automatic) {
		t.Fatal("old helper granted native access", err)
	}
	if _, present := state.Tools["cursor"]; present {
		t.Fatal("retired selection survived load")
	}
	if _, present := state.Scopes["cursor.account_usage.codexbar"]; present {
		t.Fatal("retired grant survived load")
	}
	var hint bytes.Buffer
	detectedHint(st, &hint, common{})
	if !strings.Contains(hint.String(), "cursor; modelplan connect --detected") || consent.Allowed("cursor", consent.Credential) {
		t.Fatalf("hint = %q, native granted = %t", hint.String(), consent.Allowed("cursor", consent.Credential))
	}
	hint.Reset()
	detectedHint(st, &hint, common{})
	if hint.Len() != 0 {
		t.Fatal("repeated prompt", hint.String())
	}
	if result := grantConsentAPI(t, apiRequest(t, 1, state.Generation+1, []string{"cursor"}, nil, nil)); !apiTools(result.Tools)["cursor"].Allowed || !consent.Allowed("cursor", consent.Credential) {
		t.Fatal("explicit native consent failed", result)
	}
}
