// SPDX-License-Identifier: MIT
package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// #2893: on a fresh home with only an Orca or T3 Code conversation folder, the history permission
// is offered, the quota permission is not, and allowing history does not let the quota reader run.
func TestConsentOffersAntigravityHistoryFromConversationFolderOnly(t *testing.T) {
	for _, tc := range []struct{ name, dir string }{
		{"Orca only", ".config/orca/agy-sessions/p1/conversations"},
		{"T3 Code only", ".t3/userdata/providers/antigravity/p1/antigravity-acp/conversations"},
		{"neither", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			home := consentAPIHome(t)
			if tc.dir != "" {
				if err := os.MkdirAll(filepath.Join(home, filepath.FromSlash(tc.dir)), 0o700); err != nil {
					t.Fatal(err)
				}
			}
			offered := func() map[string]bool {
				out := map[string]bool{}
				for _, fact := range readConsentAPI(t).Scopes {
					if fact.Tool == "antigravity" {
						out[fact.Scope] = fact.Detected
					}
				}
				return out
			}
			got := offered()
			if tc.dir == "" {
				if len(got) != 0 {
					t.Fatalf("offered %v on a home without a conversation folder", got)
				}
				return
			}
			if !got[consent.ScopeAntigravityLocalHistory] || got[consent.ScopeAntigravityRuntimeUsage] {
				t.Fatalf("offered %v", got)
			}
			// The tool-level lists and grants are quota permissions.
			if apiTools(readConsentAPI(t).Tools)["antigravity"].Detected {
				t.Fatal("listed for the tool-level grant")
			}
			code, out, _ := consentRun([]string{"consent", "grant", "--json", "--base", "://invalid"}, apiRequest(t, 1, 0, []string{"antigravity"}, nil, nil))
			if code == 0 || !strings.Contains(out, "unknown_tool") {
				t.Fatal("tool-level grant admitted", code, out)
			}
			code, out, _ = consentRun([]string{"connect", "--detected", "--json"}, "")
			var preview struct{ Tools []consentChoice }
			if code != 0 || json.Unmarshal([]byte(out), &preview) != nil {
				t.Fatal(code, out)
			}
			for _, x := range preview.Tools {
				if x.Tool == "antigravity" {
					t.Fatal("offered by connect --detected")
				}
			}

			code, out, _ = consentRun([]string{"consent", "grant", "--json", "--base", "://invalid"}, apiRequest(t, 2, 0, []string{consent.ScopeAntigravityLocalHistory}, nil, nil))
			if code != 0 {
				t.Fatal(code, out)
			}
			state, err := consent.Load(consent.Path())
			if err != nil {
				t.Fatal(err)
			}
			if !state.AllowsScope(consent.ScopeAntigravityLocalHistory, consent.Automatic) {
				t.Fatal("history not allowed")
			}
			if state.AllowsScope(consent.ScopeAntigravityRuntimeUsage, consent.Automatic) {
				t.Fatal("allowing history admitted the quota reader")
			}
		})
	}
}
