// SPDX-License-Identifier: MIT
package quota

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

func TestGrokScopeRefreshAuthorisesOnlySavedLogin(t *testing.T) {
	const login = consent.ScopeGrokAccountUsageSavedLogin
	routes := providers.Routes(toolid.Grok)
	if len(routes) != 1 || routes[0].ID != "grok.saved_login" || routes[0].Permission != login {
		t.Fatalf("registered routes: %+v", routes)
	}
	for _, grant := range []string{login, consent.ScopeGrokLocalHistory, ""} {
		state := consent.Empty()
		state.RequireConsent = true
		if grant != "" {
			state.Scopes[grant] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		}
		for _, asked := range []string{login, consent.ScopeGrokLocalHistory} {
			want := grant == login && asked == login
			if got := adapterAllowsScopeRefresh(Paths{}, toolid.Grok, asked, state, consent.Automatic); got != want {
				t.Errorf("grant %q, refresh %q: got %v, want %v", grant, asked, got, want)
			}
		}
	}
}

func TestGrokAdapterParsesTheLiveReading(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("testdata", "grok-quota", "unified.json"))
	if err != nil {
		t.Fatal(err)
	}
	p := grokTestPaths(t)
	mode, hits := "unified", 0
	grokTestServer(t, &mode, &hits)
	if err := RefreshNative(t.Context(), p, grokNow); err != nil {
		t.Fatal(err)
	}
	state, _ := loadReaderState(p.Cache, toolid.Grok)
	live := state.Entries[0].Account
	got := readerAdapters[toolid.Grok].ParseWindows(raw, grokNow)
	if hits != 1 || live == nil || got.Status != "ok" || got.Plan != live.Plan ||
		!reflect.DeepEqual(got.Windows, live.Windows) || !reflect.DeepEqual(got.Balance, live.Credits) {
		t.Fatal("adapter reading differs from the saved-login refresh")
	}
}
