// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

// #2883, #4485: compare the recorded Claude decisions, including defaults and legacy profiles.
func TestClaudeConsentAgreesAcrossConsentDoctorAndAppServer(t *testing.T) {
	const login, history = consent.ScopeClaudeAccountUsageSavedLogin, consent.ScopeClaudeLocalHistory
	type change struct{ allow, deny []string }
	for _, tc := range []struct {
		name            string
		changes         []change
		legacy          string // a schema-one store, as an older profile left it
		login, history  string // consent --json and app-server
		wantLogin, want string // doctor: claude, claude:history and claude:session
	}{
		{name: "on by default", login: "unset", history: "unset", wantLogin: "none", want: "none"},
		{name: "history only", changes: []change{{allow: []string{history}}}, login: "unset", history: "allowed", wantLogin: "none", want: "granted"},
		{name: "login only", changes: []change{{allow: []string{login}}}, login: "allowed", history: "unset", wantLogin: "granted", want: "none"},
		{name: "both", changes: []change{{allow: []string{history, login}}}, login: "allowed", history: "allowed", wantLogin: "granted", want: "granted"},
		{name: "login revoked", changes: []change{{allow: []string{history, login}}, {deny: []string{login}}}, login: "denied", history: "allowed", wantLogin: "denied", want: "granted"},
		{name: "history revoked", changes: []change{{allow: []string{history, login}}, {deny: []string{history}}}, login: "allowed", history: "denied", wantLogin: "granted", want: "denied"},
		// A refused tool stays refused in doctor, although its login scope has no record of its own.
		{name: "tool refused", changes: []change{{deny: []string{"claude"}}}, login: "unset", history: "denied", wantLogin: "denied", want: "denied"},
		// A grant without route metadata never covered the saved login.
		{name: "legacy profile", legacy: `{"schemaVersion":1,"generation":1,"privacy":"automatic","tools":{"claude":{"allowed":true,"consentTextVersion":2,"at":"2026-10-20T00:00:00Z"}}}`,
			login: "unset", history: "allowed", wantLogin: "none", want: "granted"},
		{name: "legacy native login", legacy: `{"schemaVersion":1,"generation":1,"privacy":"automatic","tools":{"claude":{"allowed":true,"consentTextVersion":2,"backend":"native","readerId":"native:claude","at":"2026-10-20T00:00:00Z"}}}`,
			login: "allowed", history: "allowed", wantLogin: "granted", want: "granted"},
		{name: "outdated text", legacy: `{"schemaVersion":1,"generation":1,"privacy":"automatic","tools":{"claude":{"allowed":true,"consentTextVersion":1,"at":"2026-10-20T00:00:00Z"}}}`,
			login: "unset", history: "allowed", wantLogin: "none", want: "none"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			home := consentFixtureHome(t)
			t.Setenv("MODELPLAN_NATIVE", "")
			t.Setenv("MODELPLAN_HISTORY", "")
			if err := os.WriteFile(filepath.Join(home, ".claude", ".credentials.json"), []byte("{}"), 0600); err != nil {
				t.Fatal(err)
			}
			if tc.legacy != "" {
				if err := os.MkdirAll(filepath.Dir(consent.Path()), 0700); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(consent.Path(), []byte(tc.legacy), 0600); err != nil {
					t.Fatal(err)
				}
			}
			// Only grants need an epoch. Let consent --json read a fresh home or migrate
			// the original profile before the app-server opens the store.
			for i, c := range tc.changes {
				s, err := consent.EnsureStore(consent.Path())
				if err != nil {
					t.Fatal(err)
				}
				// A denial answers cleanup_pending with a failing exit code; the decision is committed.
				consentRun([]string{"consent", "grant", "--json", "--base", "://invalid"}, apiRequest(t, i+1, s.Generation, c.allow, c.deny, nil))
			}

			states := map[string]string{}
			for _, fact := range readConsentAPI(t).Scopes {
				states[fact.Scope] = fact.State
			}
			if states[login] != tc.login || states[history] != tc.history {
				t.Fatalf("consent --json: login=%q history=%q, want %q %q", states[login], states[history], tc.login, tc.history)
			}

			engine, err := appserver.NewSharedBackend(appserver.SharedConfig{
				Detect: func() detect.Report {
					return detect.Report{Tools: []detect.Tool{{Entry: detect.Entry{ProviderID: "claude", Preferred: "native", ReaderID: "native:claude"}, Detected: true}}}
				},
				Paths:   func(a consent.Admission) quota.Paths { return quota.Paths{Admission: &a} },
				Cleanup: func(string, bool, consent.EraseGuard) error { return nil },
			})
			if err != nil {
				t.Fatal(err)
			}
			view, err := engine.Get(context.Background())
			if err != nil {
				t.Fatal(err)
			}
			served := map[string]string{}
			for _, fact := range view.Consent.Scopes {
				served[fact.Scope] = string(fact.State)
			}
			if served[login] != tc.login || served[history] != tc.history {
				t.Fatalf("app-server: login=%q history=%q, want %q %q", served[login], served[history], tc.login, tc.history)
			}

			code, out, stderr := consentRun([]string{"doctor", "readers", "--json", "--base", "://invalid"}, "")
			var report struct {
				Readers []quota.ReaderDiagnostic `json:"readers"`
			}
			if code != 0 || json.Unmarshal([]byte(out), &report) != nil {
				t.Fatal(code, out, stderr)
			}
			got := map[string]string{}
			for _, r := range report.Readers {
				got[r.Provider] = r.Consent
			}
			if got["claude"] != tc.wantLogin || got["claude:history"] != tc.want || got["claude:session"] != tc.want {
				t.Fatalf("doctor: claude=%q history=%q session=%q, want %q %q", got["claude"], got["claude:history"], got["claude:session"], tc.wantLogin, tc.want)
			}
		})
	}
}
