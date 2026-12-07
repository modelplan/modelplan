// SPDX-License-Identifier: MIT
package netproxy

import (
	"strings"
	"testing"
)

func envValue(env []string, key string) string {
	for i := len(env) - 1; i >= 0; i-- {
		if k, v, ok := strings.Cut(env[i], "="); ok && k == key {
			return v
		}
	}
	return ""
}

func TestChildEnvAddsTheSystemProxyWhenNoProxyVariableIsSet(t *testing.T) {
	r := resolver(nil, fixture(t, "scutil-manual.txt"))
	got := r.ChildEnv([]string{"PATH=/usr/bin", "HOME=/Users/x"})
	if envValue(got, "HTTP_PROXY") != "http://127.0.0.1:7890" || envValue(got, "HTTPS_PROXY") != "http://proxy.example.com:7891" {
		t.Fatalf("proxy variables: %v", got)
	}
	no := strings.Split(envValue(got, "NO_PROXY"), ",")
	for _, want := range []string{"localhost", "127.0.0.1", "::1", ".local", "169.254/16", "intranet.example.com"} {
		found := false
		for _, n := range no {
			found = found || n == want
		}
		if !found {
			t.Fatalf("NO_PROXY misses %q: %v", want, no)
		}
	}
	if envValue(got, "PATH") != "/usr/bin" || envValue(got, "HOME") != "/Users/x" {
		t.Fatalf("other variables changed: %v", got)
	}
	if strings.Contains(strings.Join(got, " "), "fixture-user") {
		t.Fatal("a proxy user name reached the child")
	}
}

func TestChildEnvKeepsAnInheritedProxyUntouched(t *testing.T) {
	r := resolver(nil, fixture(t, "scutil-manual.txt"))
	for _, entry := range []string{"HTTPS_PROXY=http://corp:1", "https_proxy=http://corp:1", "ALL_PROXY=socks5://corp:2", "HTTP_PROXY=http://corp:3"} {
		in := []string{"PATH=/usr/bin", entry}
		got := r.ChildEnv(in)
		if strings.Join(got, "\n") != strings.Join(in, "\n") {
			t.Fatalf("%s: environment changed: %v", entry, got)
		}
	}
}

func TestChildEnvMergesAnInheritedNoProxy(t *testing.T) {
	r := resolver(nil, fixture(t, "scutil-manual.txt"))
	got := r.ChildEnv([]string{"NO_PROXY=internal.corp"})
	no := envValue(got, "NO_PROXY")
	if !strings.HasPrefix(no, "internal.corp,") || !strings.Contains(no, ".local") {
		t.Fatalf("NO_PROXY: %q", no)
	}
	if envValue(got, "HTTPS_PROXY") == "" {
		t.Fatalf("system proxy not added: %v", got)
	}
}

func TestChildEnvDoesNothingWithoutAUsableSystemProxy(t *testing.T) {
	for _, name := range []string{"scutil-off.txt", "scutil-pac.txt"} {
		in := []string{"PATH=/usr/bin"}
		got := resolver(nil, fixture(t, name)).ChildEnv(in)
		if strings.Join(got, "\n") != "PATH=/usr/bin" {
			t.Fatalf("%s: %v", name, got)
		}
	}
	if got := resolver(nil, "").ChildEnv([]string{"A=1"}); len(got) != 1 {
		t.Fatalf("no system proxy: %v", got)
	}
}

func TestChildEnvDoesNotModifyItsInput(t *testing.T) {
	in := make([]string, 1, 8)
	in[0] = "PATH=/usr/bin"
	resolver(nil, fixture(t, "scutil-manual.txt")).ChildEnv(in)
	if len(in) != 1 || in[:2][1] != "" {
		t.Fatalf("input mutated: %v", in[:2])
	}
}
