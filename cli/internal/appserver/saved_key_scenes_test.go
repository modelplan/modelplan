// SPDX-License-Identifier: MIT
package appserver

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

var updateSavedKeyScenes = flag.Bool("update-saved-key-scenes", false, "write the engine's rows and permissions for the saved-key pictures")

// savedKeyScene is what the app is sent for one profile: the rows, the permissions and the state of the key form of the
// three tools with a shared key file.
type savedKeyScene struct {
	Rows    []rows.Row               `json:"rows"`
	Consent wire.ConsentFacts        `json:"consent"`
	Keys    map[string]savedKeyOnRow `json:"keys"`
}

type savedKeyOnRow struct {
	Present  bool `json:"present"`
	Refused  bool `json:"refused"`
	Unusable bool `json:"unusable"`
}

// savedKeySceneBackend has one older key file with an entry per tool, and a connection per tool from before the
// permissions existed. Every key is synthetic.
func savedKeySceneBackend(t *testing.T, entry string, variables bool) (*SharedBackend, string) {
	t.Helper()
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	t.Setenv("MODELPLAN_NATIVE", "")
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	cache := t.TempDir()
	paths := func(a consent.Admission) quota.Paths { return quota.ProductionPathsWithAdmission(cache, "1.0.0", a) }
	var entries []string
	var tools []detect.Tool
	for _, c := range savedKeyTools {
		value := ""
		if variables {
			value = "synthetic-environment-0002"
		}
		t.Setenv(c.keyEnv, value)
		entries = append(entries, `"`+c.tool+`":`+entry)
		tools = append(tools, detect.Tool{Entry: detect.Entry{ProviderID: c.tool, Preferred: "native", ReaderID: "native:" + c.tool}, Detected: variables})
	}
	data := `{"schemaVersion":1,"providers":{` + strings.Join(entries, ",") + `}}`
	if err := os.WriteFile(filepath.Join(cache, "reader-keys-v1.json"), []byte(data), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, c := range savedKeyTools {
		if err := quota.SetConnection(paths(consent.Capture()).ConnectionsFile, quota.QuotaSource{Provider: c.tool, Backend: quota.BackendNative, Enabled: true}); err != nil {
			t.Fatal(err)
		}
	}
	b, err := NewSharedBackend(SharedConfig{Detect: func() detect.Report { return detect.Report{Tools: tools} },
		Paths: paths, Cleanup: func(string, bool, consent.EraseGuard) error { return nil }})
	if err != nil {
		t.Fatal(err)
	}
	return b, cache
}

func savedKeySceneOf(t *testing.T, b *SharedBackend, cache string) savedKeyScene {
	t.Helper()
	view, err := b.Get(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	shown := map[string]bool{}
	scene := savedKeyScene{Consent: view.Consent, Keys: map[string]savedKeyOnRow{}}
	for _, c := range savedKeyTools {
		shown[c.tool] = true
		r, _, err := callReaderKey(t, ReaderKeyHandlers(ReaderKeyConfig{Dir: cache}), "readerkey/status", `{"provider":"`+c.tool+`","region":"none","key":""}`)
		if err != nil {
			t.Fatal(err)
		}
		scene.Keys[c.tool] = savedKeyOnRow{Present: r.Present, Refused: r.Refused, Unusable: r.Unusable}
	}
	for _, row := range view.Projection.Rows {
		if shown[row.ID] {
			scene.Rows = append(scene.Rows, row)
		}
	}
	scene.Consent.Scopes = nil
	for _, scope := range view.Consent.Scopes {
		if shown[scope.Tool] {
			scene.Consent.Scopes = append(scene.Consent.Scopes, scope)
		}
	}
	return scene
}

// #4291: the pictures of a waiting and of an unusable saved key are drawn from what the engine sends for such a
// profile, so that no picture shows a state the engine does not have.
func TestSavedKeyScenesAreTheEngines(t *testing.T) {
	scenes := map[string]savedKeyScene{}
	for name, variables := range map[string]bool{"waits-no-variable": false, "waits-variable-set": true} {
		b, cache := savedKeySceneBackend(t, `{"key":"synthetic-saved-0001"}`, variables)
		scenes[name] = savedKeySceneOf(t, b, cache)
	}
	b, cache := savedKeySceneBackend(t, `{"key":"two words"}`, true)
	for _, c := range savedKeyTools {
		grantScope(t, b, c.scope)
	}
	scenes["unusable-entry"] = savedKeySceneOf(t, b, cache)

	// The Deck: OpenCode Go was read with the key OpenCode saved, and the older key file now holds that back.
	b, cache = savedKeySceneBackend(t, `{"key":"synthetic-saved-0001"}`, false)
	grantScope(t, b, consent.ScopeOpenCodeGoAccountUsageOpenCodeStore)
	at, ref := time.Now().Add(-time.Hour), "0123456789abcdef"
	quota.RememberReadBefore(cache, rows.Projection{Rows: []rows.Row{{ID: "opencodego", Kind: rows.KindTool, Surfaces: []rows.Surface{rows.SurfaceDock}, Accounts: []rows.Account{
		{SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent, ObservedAt: &at}}}}}, consent.Capture().Fence())
	scenes["read-before"] = savedKeySceneOf(t, b, cache)

	got, err := json.MarshalIndent(map[string]any{
		"comment": "#4291: the engine's rows, permissions and key state for an older key file. Written by: go test ./internal/appserver -run TestSavedKeyScenes -args -update-saved-key-scenes",
		"scenes":  scenes}, "", " ")
	if err != nil {
		t.Fatal(err)
	}
	got = append(regexp.MustCompile(`"\d{4}-\d\d-\d\dT[0-9:.]+(Z|[+-]\d\d:\d\d)"`).ReplaceAll(got, []byte(`"2026-12-30T09:00:00Z"`)), '\n')
	path := filepath.Join("..", "..", "..", "desktop", "tests", "shared", "saved-key-scenes.json")
	if *updateSavedKeyScenes {
		if err := os.WriteFile(path, got, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	if want, err := os.ReadFile(path); err != nil || !bytes.Equal(want, got) {
		t.Errorf("%s is out of date (%v); run: go test ./internal/appserver -run TestSavedKeyScenes -args -update-saved-key-scenes", path, err)
	}
}
