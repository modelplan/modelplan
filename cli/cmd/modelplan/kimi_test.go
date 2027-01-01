package main

import (
	"bytes"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

func TestKimiFirstRunKeyRoute(t *testing.T) {
	const name = "KIMI_CODE_API_KEY"
	for _, tc := range []struct {
		label, value, want string
	}{
		{"unset", "", ""},
		{"blank", "  ", ""},
		{"present", "synthetic-key", name},
	} {
		t.Run(tc.label, func(t *testing.T) {
			home := consentAPIHome(t)
			if err := os.MkdirAll(filepath.Join(home, ".kimi-code"), 0700); err != nil {
				t.Fatal(err)
			}
			t.Setenv(name, tc.value)
			if tc.label == "unset" {
				if err := os.Unsetenv(name); err != nil {
					t.Fatal(err)
				}
			}
			scopes := []string{consent.ScopeKimiLocalHistory, consent.ScopeKimiAccountUsageSavedLogin, consent.ScopeKimiAccountUsageAPIKey}
			request := apiRequest(t, 1, 0, scopes, nil, nil)
			if code, out, stderr := consentRun([]string{"consent", "grant", "--json"}, request); code != 0 {
				t.Fatal(code, out, stderr)
			}
			state, err := consent.Load(consent.Path())
			if err != nil {
				t.Fatal(err)
			}
			for _, scope := range scopes {
				if !state.AllowsScope(scope, consent.Automatic) {
					t.Fatalf("missing permission for %s", scope)
				}
			}
			if key := state.Scopes[consent.ScopeKimiAccountUsageAPIKey].KeyEnv; key != tc.want {
				t.Fatalf("key scope recorded %q, want %q", key, tc.want)
			}
			if key := state.Tools[toolid.Kimi].KeyEnv; key != tc.want {
				t.Fatalf("tool recorded %q, want %q", key, tc.want)
			}
		})
	}
}

func TestKimiConnectionConsentAndDisclosures(t *testing.T) {
	isolateHome(t)
	t.Setenv("KIMI_CODE_API_KEY", "")
	t.Setenv("SYNTHETIC_KIMI_KEY", "")
	old := startDetached
	defer func() { startDetached = old }()
	startDetached = func(...string) error { t.Fatal("offline connection started process"); return nil }
	var out bytes.Buffer
	if code := run([]string{"connect", "kimi", "--offline", "--region", "international", "--key-env", "SYNTHETIC_KIMI_KEY", "--lang", "en"}, strings.NewReader("yes\n"), &out, &out); code != 0 {
		t.Fatal(code, out.String())
	}
	for _, want := range []string{"SYNTHETIC_KIMI_KEY", "https://api.kimi.ai", "Undocumented", "No key was read or request sent", "docs/kimi-code-quota.md"} {
		if !strings.Contains(out.String(), want) {
			t.Fatalf("missing %s: %s", want, out.String())
		}
	}
	t.Setenv("SYNTHETIC_KIMI_KEY", "synthetic-secret-must-not-print")
	out.Reset()
	if code := run([]string{"connections", "--json", "--offline"}, nil, &out, &out); code != 0 {
		t.Fatal(code, out.String())
	}
	if strings.Contains(out.String(), "synthetic-secret-must-not-print") || !strings.Contains(out.String(), "endpointNotice") {
		t.Fatal(out.String())
	}
	if code := run([]string{"connect", "kimi", "--backend", "unsupported", "--offline"}, nil, io.Discard, io.Discard); code != exitUsage {
		t.Fatal("credential backend accepted", code)
	}
	if code := run([]string{"disconnect", "kimi", "--offline"}, nil, io.Discard, io.Discard); code != 0 {
		t.Fatal(code)
	}
}
