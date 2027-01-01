// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// The real profile's shape: a schema-1 bare GLM allow from before ZCode's route. It is not
// a choice of another source, so ZCode's own Coding Plan key is read.
func TestLegacyBareGLMAllowReadsZCode(t *testing.T) {
	isolateHome(t)
	home, _ := os.UserHomeDir()
	writeZCodeProviders(t, home, zcodeTemplateProvider)
	writeLegacyConsent(t, `"zai":{"allowed":true,`+legacyAt+`,"readerId":"native:zai","backend":"native"}`)
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		_, _ = w.Write([]byte(`{"success":true,"code":200,"data":{"limits":[]}}`))
	}))
	defer server.Close()
	oldClient := nativeClient
	t.Cleanup(func() { nativeClient = oldClient })
	nativeClient = readerFixtureClient(t, server, "api.z.ai", "open.bigmodel.cn")
	p := ProductionPathsWithAdmission(t.TempDir(), "1.0.0", consent.Capture())
	if g, ok := p.ReaderAccessGrant("zai"); !ok || g.ConfigSource == nil || g.ConfigSource.Tool != "zcode" {
		t.Fatalf("legacy GLM allow did not reach ZCode's route: %+v %v", g, ok)
	}
	if err := ExecuteScopeRefresh(context.Background(), p, consent.ScopeZaiAccountUsageAPIKey, now); err != nil {
		t.Fatal(err)
	}
	if calls.Load() != 1 {
		t.Fatalf("quota endpoint calls = %d", calls.Load())
	}
}

// A refusal or a recorded source keeps ZCode's key unread.
func TestLegacyGLMDecisionsKeepZCodeUnread(t *testing.T) {
	for name, record := range map[string]string{
		"refused":  `"allowed":false,` + legacyAt,
		"key":      `"allowed":true,` + legacyAt + `,"readerId":"native:zai","backend":"native","keyEnv":"Z_AI_API_KEY"`,
		"profile":  `"allowed":true,` + legacyAt + `,"readerId":"native:zai","backend":"native","profiles":["claude-code"]`,
		"codexbar": `"allowed":true,` + legacyAt + `,"readerId":"codexbar:zai","backend":"codexbar"`,
	} {
		t.Run(name, func(t *testing.T) {
			isolateHome(t)
			home, _ := os.UserHomeDir()
			writeZCodeProviders(t, home, zcodeTemplateProvider)
			writeLegacyConsent(t, `"zai":{`+record+`}`)
			p := ProductionPathsWithAdmission(t.TempDir(), "1.0.0", consent.Capture())
			if g, ok := p.ReaderAccessGrant("zai"); ok && g.ConfigSource != nil && g.ConfigSource.Tool == "zcode" {
				t.Fatal("ZCode's key was admitted over a recorded decision")
			}
		})
	}
}

// A dropped helper leaves GLM waiting for a source choice, even with a bare tool grant.
func TestDroppedGLMHelperSelectionWaitsForConsent(t *testing.T) {
	for _, tc := range []struct {
		name, file                 string
		signedIn, legacy, migrated bool
	}{
		{name: "key"},
		{name: "key and sign-in", signedIn: true},
		{name: "bare allow with connections", file: "connections.json", legacy: true},
		{name: "bare allow with helper settings", file: "codexbar.json", legacy: true},
		{name: "migrated bare allow", file: "connections.json", legacy: true, migrated: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			isolateHome(t)
			home, _ := os.UserHomeDir()
			if tc.signedIn {
				writeZCodeLogin(t, home, zcodeFixture{family: "zai", kind: "individual", accountKey: true})
			}
			writeZCodeProviders(t, home, zcodeTemplateProvider)
			if tc.legacy {
				writeLegacyConsent(t, `"zai":{"allowed":true,`+legacyAt+`,"readerId":"native:zai","backend":"native"}`)
			}
			if tc.migrated {
				if _, err := consent.Load(consent.Path()); err != nil {
					t.Fatal(err)
				}
			}
			if err := os.MkdirAll(filepath.Dir(consent.Path()), 0o700); err != nil {
				t.Fatal(err)
			}
			for file, body := range map[string]string{
				"connections.json": `{"schemaVersion":1,"quotaSources":[{"provider":"zai","enabled":true,"backend":"codexbar-compat"}]}`,
				"codexbar.json":    `{"schemaVersion":1,"providers":["zai"]}`,
			} {
				if tc.file != "" && file != tc.file {
					continue
				}
				if err := os.WriteFile(filepath.Join(filepath.Dir(consent.Path()), file), []byte(body), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				_, _ = w.Write([]byte(`{"success":true,"code":200,"data":{"limits":[]}}`))
			}))
			defer server.Close()
			oldClient := nativeClient
			t.Cleanup(func() { nativeClient = oldClient })
			nativeClient = readerFixtureClient(t, server, "api.z.ai", "open.bigmodel.cn", "zcode.z.ai")

			cache := t.TempDir()
			var reads atomic.Int32
			oldRead := zcodeProviderRead
			t.Cleanup(func() { zcodeProviderRead = oldRead })
			zcodeProviderRead = func(path string) ([]byte, error) {
				reads.Add(1)
				return oldRead(path)
			}
			p := ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
			if _, ok := p.ReaderAccessGrant("zai"); ok {
				t.Error("GLM admitted a reader that could open the provider file")
			}
			_ = ExecuteScopeRefresh(context.Background(), p, consent.ScopeZaiAccountUsageAPIKey, now)
			if reads.Load() != 0 {
				t.Errorf("read the provider file %d times before a source choice", reads.Load())
			}
			if calls.Load() != 0 {
				t.Errorf("sent %d requests before a source choice", calls.Load())
			}
			// The card is built from these records: none for GLM means it still asks.
			admission := consent.NewAdmission(consent.Current())
			if tc.migrated && !admission.Allows("zai", consent.Local) {
				t.Fatal("the helper choice removed the existing local history permission")
			}
			for _, record := range admission.RowsInput(now).Consents {
				if record.ToolID == "zai" {
					t.Fatalf("GLM card consent = %q", record.State)
				}
			}

			state, err := consent.EnsureStore(consent.Path())
			if err != nil {
				t.Fatal(err)
			}
			hooks := consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) {
				return consent.Record{ReaderID: "native:zai", Backend: BackendNative}, nil
			}}
			if _, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "dropped-helper", ExpectStoreEpoch: state.StoreEpoch,
				ExpectGeneration: state.Generation, ConsentTextVersion: consent.TextVersion, Allow: []string{consent.ScopeZaiAccountUsageAPIKey}}, hooks); err != nil {
				t.Fatal(err)
			}
			p = ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
			if err := ExecuteScopeRefresh(context.Background(), p, consent.ScopeZaiAccountUsageAPIKey, now); err != nil {
				t.Fatal(err)
			}
			if calls.Load() != 1 {
				t.Fatalf("quota endpoint calls after consent = %d", calls.Load())
			}
			if reads.Load() == 0 {
				t.Fatal("provider file was never read after consent")
			}
		})
	}
}
