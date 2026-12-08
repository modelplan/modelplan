// SPDX-License-Identifier: MIT
package netproxy

import (
	"net/http"
	"os"
	"os/exec"
	"strings"
	"testing"
)

// The helper process is this test binary: it prints how the standard Go selector routes each URL under the
// environment it was started with, which is what a Go tool probe does.
func TestMain(m *testing.M) {
	if os.Getenv("NETPROXY_CHILD_SELECTOR") == "1" {
		for _, target := range os.Args[1:] {
			req, _ := http.NewRequest(http.MethodGet, target, nil)
			u, err := http.ProxyFromEnvironment(req)
			switch {
			case err != nil:
				os.Stdout.WriteString(target + " error\n")
			case u == nil:
				os.Stdout.WriteString(target + " direct\n")
			default:
				os.Stdout.WriteString(target + " proxy\n")
			}
		}
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func childRoutes(t *testing.T, env []string, targets ...string) map[string]string {
	t.Helper()
	cmd := exec.Command(os.Args[0], targets...)
	cmd.Env = append(append([]string(nil), env...), "NETPROXY_CHILD_SELECTOR=1")
	out, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	routes := map[string]string{}
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		target, route, _ := strings.Cut(line, " ")
		routes[target] = route
	}
	return routes
}

func TestChildSelectorFollowsTheSystemExceptions(t *testing.T) {
	env := resolver(nil, fixture(t, "scutil-child.txt")).ChildEnv([]string{"PATH=/usr/bin"})
	routes := childRoutes(t, env, "https://intranet.example.com/", "https://a.intranet.example.com/", "https://printer.local/",
		"http://169.254.1.2/", "http://127.0.0.1:9/", "https://api.example.org/")
	want := map[string]string{"https://intranet.example.com/": "direct", "https://a.intranet.example.com/": "direct", "https://printer.local/": "direct",
		"http://169.254.1.2/": "direct", "http://127.0.0.1:9/": "direct", "https://api.example.org/": "proxy"}
	for target, route := range want {
		if routes[target] != route {
			t.Fatalf("%s: child routes %q, want %q (env %v)", target, routes[target], route, env)
		}
	}
}

func TestChildSelectorKeepsAnInheritedBypass(t *testing.T) {
	env := resolver(nil, fixture(t, "scutil-child.txt")).ChildEnv([]string{"NO_PROXY=internal.corp"})
	routes := childRoutes(t, env, "https://internal.corp/", "https://api.example.org/")
	if routes["https://internal.corp/"] != "direct" || routes["https://api.example.org/"] != "proxy" {
		t.Fatalf("routes: %v", routes)
	}
}

// What a variable cannot say is not exported, so no destination the app reaches directly goes through the proxy.
func TestChildEnvDeclinesWhatItCannotRepresent(t *testing.T) {
	cases := map[string]string{
		"simple hostnames excluded": fixture(t, "scutil-manual.txt"),
		"pac with manual":           strings.Replace(fixture(t, "scutil-child.txt"), "ProxyAutoConfigEnable : 0", "ProxyAutoConfigEnable : 1", 1),
		"discovery with manual":     strings.Replace(fixture(t, "scutil-child.txt"), "ProxyAutoDiscoveryEnable : 0", "ProxyAutoDiscoveryEnable : 1", 1),
		"wildcard in the middle":    strings.Replace(fixture(t, "scutil-child.txt"), "intranet.example.com", "in*.example.com", 1),
		"broken block":              strings.Replace(fixture(t, "scutil-child.txt"), "169.254/16", "169.254/99", 1),
	}
	for name, text := range cases {
		in := []string{"PATH=/usr/bin"}
		if got := resolver(nil, text).ChildEnv(in); strings.Join(got, "\n") != "PATH=/usr/bin" {
			t.Fatalf("%s: environment changed: %v", name, got)
		}
	}
}

func envValue(env []string, key string) string {
	for i := len(env) - 1; i >= 0; i-- {
		if k, v, ok := strings.Cut(env[i], "="); ok && k == key {
			return v
		}
	}
	return ""
}

func TestChildEnvAddsTheSystemProxyWhenNoProxyVariableIsSet(t *testing.T) {
	r := resolver(nil, fixture(t, "scutil-child.txt"))
	got := r.ChildEnv([]string{"PATH=/usr/bin", "HOME=/Users/x"})
	if envValue(got, "HTTP_PROXY") != "http://127.0.0.1:7890" || envValue(got, "HTTPS_PROXY") != "http://proxy.example.com:7891" {
		t.Fatalf("proxy variables: %v", got)
	}
	no := strings.Split(envValue(got, "NO_PROXY"), ",")
	for _, want := range []string{"localhost", "127.0.0.1", "::1", ".local", "169.254.0.0/16", "intranet.example.com"} {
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
	r := resolver(nil, fixture(t, "scutil-child.txt"))
	for _, entry := range []string{"HTTPS_PROXY=http://corp:1", "https_proxy=http://corp:1", "ALL_PROXY=socks5://corp:2", "HTTP_PROXY=http://corp:3"} {
		in := []string{"PATH=/usr/bin", entry}
		got := r.ChildEnv(in)
		if strings.Join(got, "\n") != strings.Join(in, "\n") {
			t.Fatalf("%s: environment changed: %v", entry, got)
		}
	}
}

func TestChildEnvMergesAnInheritedNoProxy(t *testing.T) {
	r := resolver(nil, fixture(t, "scutil-child.txt"))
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
	resolver(nil, fixture(t, "scutil-child.txt")).ChildEnv(in)
	if len(in) != 1 || in[:2][1] != "" {
		t.Fatalf("input mutated: %v", in[:2])
	}
}
