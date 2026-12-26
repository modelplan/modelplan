// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// unrelatedGrant commits a consent change that leaves the tool under test allowed: every read in flight is
// thrown away, and the next one is admitted again.
func unrelatedGrant(t *testing.T) { d529Set(t, []string{consent.ScopeKiroRuntimeUsage}, nil) }

// discardedReadCases (#3134): only a reading that was thrown away gives its wait back.
var discardedReadCases = []struct {
	name   string
	status int
	change bool // consent changes while the request is under way
	again  bool // the next read goes at once
}{
	{"discarded answer", http.StatusOK, true, true},
	{"discarded 429", http.StatusTooManyRequests, true, false},
	{"discarded server error", http.StatusInternalServerError, true, false},
	{"published answer", http.StatusOK, false, false},
	{"published 429", http.StatusTooManyRequests, false, false},
	{"published server error", http.StatusInternalServerError, false, false},
}

func wantReads(t *testing.T, got int, again bool) {
	t.Helper()
	want := 1
	if again {
		want = 2
	}
	if got != want {
		t.Fatalf("%d reads after the retry, want %d", got, want)
	}
}

func TestConsentChangeInsideCodexSignInRead(t *testing.T) {
	for _, c := range discardedReadCases {
		t.Run(c.name, func(t *testing.T) {
			home, srv, bin, _ := codexOAuthFixture(t)
			now := time.Now()
			writeCodexAuth(t, home, codexSignedIn(t, now.Add(time.Hour)))
			srv.status = c.status
			var changed atomic.Bool
			srv.onRequest = func(string) {
				if c.change && !changed.Swap(true) {
					unrelatedGrant(t)
				}
			}
			cache := t.TempDir()
			_ = RefreshCodexAccount(context.Background(), cache, bin, now)
			if len(srv.usage()) != 1 || changed.Load() != c.change {
				t.Fatalf("first read: %d requests, consent changed %v", len(srv.usage()), changed.Load())
			}
			if s := loadAccount(cache); (s != nil) == c.change {
				t.Fatalf("recorded reading %+v, consent changed %v", s, c.change)
			}
			_ = RefreshCodexAccount(context.Background(), cache, bin, now.Add(time.Second))
			wantReads(t, len(srv.usage()), c.again)
			if s := loadAccount(cache); c.again && (s == nil || s.Status != "ok") {
				t.Fatalf("the read after the change left no reading: %+v", s)
			}
		})
	}
}

// The runtime is started and waiting for an answer when consent changes, as on a first grant. A tool that is
// revoked meanwhile stays unread, whatever its reservation says.
func TestConsentChangeInsideCodexRuntimeRead(t *testing.T) {
	for _, revoke := range []bool{false, true} {
		t.Run("revoked="+strconv.FormatBool(revoke), func(t *testing.T) {
			isolateHome(t)
			grantCodexRuntime(t)
			answer, _ := fakeCodex(t, acctResponse)
			dir := t.TempDir()
			bin, started, release := filepath.Join(dir, "codex"), filepath.Join(dir, "started"), filepath.Join(dir, "release")
			script := "#!/bin/sh\necho start >> '" + started + "'\nwhile [ ! -e '" + release + "' ]; do sleep 0.02; done\nexec '" + answer + "' \"$@\"\n"
			if err := os.WriteFile(bin, []byte(script), 0o700); err != nil {
				t.Fatal(err)
			}
			cache := t.TempDir()
			done := make(chan error, 1)
			go func() { done <- RefreshCodexAccount(context.Background(), cache, bin, acctNow) }()
			for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(10 * time.Millisecond) {
				if _, err := os.Stat(started); err == nil {
					break
				}
				if time.Now().After(deadline) {
					t.Fatal("the runtime never started")
				}
			}
			if revoke {
				d529Set(t, nil, []string{consent.ScopeCodexRuntimeUsage})
			} else {
				unrelatedGrant(t)
			}
			if err := os.WriteFile(release, nil, 0o600); err != nil {
				t.Fatal(err)
			}
			if err := <-done; err == nil || loadAccount(cache) != nil {
				t.Fatalf("a reading of the old consent was kept: %v", err)
			}
			before, err := os.ReadFile(started)
			if err != nil {
				t.Fatal(err)
			}
			err = RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(time.Second))
			after, readErr := os.ReadFile(started)
			if readErr != nil {
				t.Fatal(readErr)
			}
			if revoke {
				if err == nil || len(after) != len(before) {
					t.Fatalf("a revoked tool was read: %v", err)
				}
				return
			}
			if s := loadAccount(cache); err != nil || s == nil || s.Status != "ok" {
				t.Fatalf("the read after the change did not go at once: %v %+v", err, s)
			}
		})
	}
}

// A second discard inside the five-minute floor keeps its reservation: switching consent cannot cause a burst.
func TestSecondDiscardedCodexReadWaits(t *testing.T) {
	home, srv, bin, _ := codexOAuthFixture(t)
	now := time.Now()
	writeCodexAuth(t, home, codexSignedIn(t, now.Add(time.Hour)))
	flip := false
	srv.onRequest = func(string) {
		flip = !flip
		if flip {
			d529Set(t, []string{consent.ScopeKiroRuntimeUsage}, nil)
		} else {
			d529Set(t, nil, []string{consent.ScopeKiroRuntimeUsage})
		}
	}
	cache := t.TempDir()
	for i := range 4 {
		_ = RefreshCodexAccount(context.Background(), cache, bin, now.Add(time.Duration(i)*time.Second))
	}
	if got := len(srv.usage()); got != 2 {
		t.Fatalf("%d reads inside one floor, want 2", got)
	}
}

// The configured Z.ai read, on its own and inside the native round that production uses.
func TestConsentChangeInsideZaiConfigRead(t *testing.T) {
	routes := map[string]func(Paths, time.Time){
		"alone": func(p Paths, now time.Time) {
			collectZaiConfig(productionReaderContext(context.Background(), p, "zai"), nil, p.Cache, now)
		},
		"native round": func(p Paths, now time.Time) { _ = RefreshNative(context.Background(), p, now) },
		"native round, asked by the user": func(p Paths, now time.Time) {
			_ = RefreshNative(WithManualRefresh(context.Background()), p, now)
		},
	}
	for route, read := range routes {
		for _, c := range discardedReadCases {
			t.Run(route+"/"+c.name, func(t *testing.T) {
				_, cache := b15ZaiAdmitted(t)
				paths := func() Paths { return ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture()) }
				var requests atomic.Int32
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if requests.Add(1) == 1 && c.change {
						unrelatedGrant(t)
					}
					w.WriteHeader(c.status)
					_, _ = w.Write([]byte(zaiOKBody))
				}))
				defer server.Close()
				useClient(t, server, "api.z.ai")
				now := time.Now()
				read(paths(), now)
				if got := requests.Load(); got != 1 {
					t.Fatalf("first read: %d requests", got)
				}
				if s := loadZaiConfigState(cache); (s.Availability == "") != c.change {
					t.Fatalf("published state %+v, consent changed %v", s, c.change)
				}
				read(paths(), now.Add(time.Second))
				wantReads(t, int(requests.Load()), c.again)
				if s := loadZaiConfigState(cache); c.again && (s.Good == nil || s.Availability != "ok") {
					t.Fatalf("the read after the change left no reading: %+v", s)
				}
			})
		}
	}
}

// A wait the provider asked for outlives the discarded configured Z.ai reading, up to its end.
func TestDiscardedZaiConfigReadKeepsRetryAfter(t *testing.T) {
	_, cache := b15ZaiAdmitted(t)
	paths := func() Paths { return ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture()) }
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if requests.Add(1) == 1 {
			unrelatedGrant(t)
			w.Header().Set("Retry-After", "3600")
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		_, _ = w.Write([]byte(zaiOKBody))
	}))
	defer server.Close()
	useClient(t, server, "api.z.ai")
	now := time.Now()
	for _, check := range []struct {
		at   time.Duration
		want int32
	}{{0, 1}, {time.Second, 1}, {59 * time.Minute, 1}, {time.Hour, 2}} {
		_ = RefreshNative(context.Background(), paths(), now.Add(check.at))
		if got := requests.Load(); got != check.want {
			t.Fatalf("%d requests at +%v, want %d", got, check.at, check.want)
		}
	}
}

// The first request is already in the runtime. Release its answer only after
// the withdrawal commits, and record every subsequent write and launch.
func TestWithdrawalDuringRuntimeRead(t *testing.T) {
	for _, name := range []string{"copilot", "kiro", "kiro retry", "kiro blocked", "codex", "helper"} {
		t.Run(name, func(t *testing.T) {
			isolateHome(t)
			t.Setenv("MODELPLAN_READERS", "")
			provider := strings.Fields(name)[0]
			dir := t.TempDir()
			bin, log, release := filepath.Join(dir, "runtime"), filepath.Join(dir, "calls"), filepath.Join(dir, "release")
			script := "#!/bin/sh\n"
			if name == "helper" {
				provider = "cursor"
				script += fakeConfigMetadata(t)
			} else if name == "copilot" {
				script += `read -r header || exit 1
read -r blank || exit 1
length=$(printf '%s' "$header" | tr -cd '0-9')
dd bs=1 count="$length" of=/dev/null 2>/dev/null
`
			} else {
				script += "read -r first || exit 1\n"
			}
			script += "echo started >> '" + log + "'\n"
			if name == "helper" || name == "kiro blocked" {
				script += "(sleep 2; echo child >> '" + log + "') &\nwait\necho finished >> '" + log + "'\n"
			} else {
				script += "while [ ! -f '" + release + "' ]; do sleep 0.01; done\n"
				switch name {
				case "copilot":
					script += "printf '" + copilotFrame(`{"id":1,"result":{"protocolVersion":3}}`) + "'\n"
				case "kiro retry":
					script += "exit 2\n"
				default:
					script += "echo '{\"id\":1,\"result\":{}}'\n"
				}
				script += "if read -r next; then echo request >> '" + log + "'; fi\n"
			}
			if err := os.WriteFile(bin, []byte(script), 0700); err != nil {
				t.Fatal(err)
			}
			productionConsent(t, provider, true)
			p := nativePaths(t)
			if name == "codex" {
				grantCodexRuntime(t)
			} else if name != "helper" {
				t.Setenv("MODELPLAN_"+strings.ToUpper(provider), bin)
				if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: provider, Backend: BackendNative, Enabled: true}); err != nil {
					t.Fatal(err)
				}
			}
			ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			done := make(chan struct{})
			go func() {
				defer close(done)
				switch name {
				case "codex":
					_ = RefreshCodexAccount(ctx, p.Cache, bin, acctNow)
				case "helper":
					_, _ = runCodexBar(ctx, bin, provider, "browser-session")
				default:
					_ = RefreshNativeProviders(ctx, p, time.Now(), []string{provider})
				}
			}()
			for {
				if _, err := os.Stat(log); err == nil {
					break
				}
				select {
				case <-done:
					t.Fatal("runtime ended before the first request")
				case <-ctx.Done():
					t.Fatal("runtime did not start")
				case <-time.After(5 * time.Millisecond):
				}
			}
			productionConsent(t, provider, false)
			if err := os.WriteFile(release, nil, 0600); err != nil {
				t.Fatal(err)
			}
			<-done
			if got, err := os.ReadFile(log); err != nil || string(got) != "started\n" {
				t.Fatalf("after withdrawal: %q (%v)", got, err)
			}
		})
	}
}
