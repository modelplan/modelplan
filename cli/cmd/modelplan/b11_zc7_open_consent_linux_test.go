// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"golang.org/x/sys/unix"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/logindex"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/store"
)

// macrevb-1641-1. Invariant: no ZCode file is opened without a consent check at that moment. The production
// observer holds a permission captured before the user withdrew ZCode's local history; inotify witnesses every
// open of ZCode's CLI config and log. The provider-file route also compares the whole consent store before it names
// the account; the sign-in route has only this check.
func TestB11ZC7WithdrawnHistoryOpensNoZCodeFile(t *testing.T) {
	const glm = "https://api.z.ai/api/coding/paas/v4"
	for _, c := range []struct {
		name string
		warm bool // a sample before the withdrawal has read the config and the log
		// change runs after the warm sample, before the withdrawal.
		change func(config func(string, time.Duration), turn func(string, time.Duration))
	}{
		{"cold config", false, func(func(string, time.Duration), func(string, time.Duration)) {}},
		{"changed config", true, func(config func(string, time.Duration), _ func(string, time.Duration)) {
			config(glm+"/", 20*time.Second)
		}},
		{"changed log behind an unchanged config", true, func(_ func(string, time.Duration), turn func(string, time.Duration)) { turn("turn_2", 20*time.Second) }},
	} {
		for _, v := range []struct {
			route    string
			withdraw bool
		}{{"zcode.signin", false}, {"zcode.signin", true}, {"zcode.provider_file_key", false}, {"zcode.provider_file_key", true}} {
			withdraw := v.withdraw
			t.Run(fmt.Sprintf("%s/%s/withdrawn=%v", v.route, c.name, withdraw), func(t *testing.T) {
				base := time.Now().UTC().Add(time.Minute).Truncate(time.Second)
				home, cache, _ := b11RouteHome(t, v.route, "global", base)
				configPath, logPath := filepath.Join(home, ".zcode", "cli", "config.json"), filepath.Join(home, ".zcode", "cli", "log", "synthetic.jsonl")
				if err := os.MkdirAll(filepath.Dir(logPath), 0o700); err != nil {
					t.Fatal(err)
				}
				put := func(path, body string, when time.Duration) {
					t.Helper()
					if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
						t.Fatal(err)
					}
					if err := os.Chtimes(path, base.Add(when), base.Add(when)); err != nil {
						t.Fatal(err)
					}
				}
				config := func(endpoint string, when time.Duration) {
					put(configPath, fmt.Sprintf(`{"model":{"main":"glm/glm-5.4"},"provider":{"glm":{"options":{"baseURL":%q,"apiKey":"cli-config-canary"}}}}`, endpoint), when)
				}
				body := ""
				turn := func(id string, when time.Duration) {
					body += fmt.Sprintf(`{"timestamp":%q,"event":"turn.started","sessionId":"sess_1","turnId":%q}`, base.Add(when).Format(time.RFC3339Nano), id) + "\n"
					put(logPath, body, when)
				}
				config(glm, 0)
				turn("turn_1", 5*time.Second)
				tick := time.Now()
				observe := appActivityClock(cache, func() time.Time { tick = tick.Add(time.Hour); return tick }, nil)
				sample := func(a consent.Admission, when time.Duration) int {
					n := 0
					for _, v := range observe(context.Background(), a, logindex.Ticket{}, base.Add(when)) {
						if v.ToolID == "zai" && v.Phase != rows.ActivityPhaseFinished {
							n++
						}
					}
					return n
				}
				if c.warm && sample(consent.Capture(), 10*time.Second) != 1 {
					t.Fatal("setup: the turn does not light before the withdrawal")
				}
				c.change(config, turn)
				captured := consent.Capture() // the observer's pass begins here and pauses
				if withdraw {
					s, _ := consent.Current()
					if _, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "zc7-withdraw", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation,
						ConsentTextVersion: consent.TextVersion, Deny: []string{consent.ScopeZaiLocalHistory}}, consent.GrantHooks{}); err != nil {
						t.Fatal(err)
					}
				}
				opened := openWitness(t, configPath, logPath)
				lit := sample(captured, 25*time.Second)
				if withdraw {
					if got := opened(); len(got) != 0 {
						t.Fatalf("opened after the withdrawal: %v", got)
					}
					if lit != 0 {
						t.Fatal("activity of withdrawn history was reported")
					}
				} else if got := opened(); len(got) == 0 {
					t.Fatal("control: with the permission standing this sample opens a file, and the witness sees it")
				}
			})
		}
	}
}

func TestZCodeObserversOpenNoCredentials(t *testing.T) {
	base := time.Now().UTC().Add(time.Minute)
	home, cache, put := b11RouteHome(t, "zcode.signin", "global", base)
	at := base.Add(time.Second)
	log := filepath.Join(home, ".zcode", "cli", "log", "offline.jsonl")
	put(log, fmt.Sprintf(
		`{"timestamp":%q,"event":"turn.started","sessionId":"offline","turnId":"turn"}`+"\n", base.Format(time.RFC3339Nano)))
	if err := os.Chtimes(log, base, base); err != nil {
		t.Fatal(err)
	}
	ingest := observeForApp(&store.Store{Dir: cache})
	sample := func(wantLit bool) {
		t.Helper()
		admission := consent.Capture()
		dir := quota.ZCodeLoginDir(home)
		paths := []string{filepath.Join(dir, "setting.json"), filepath.Join(dir, "config.json"), filepath.Join(dir, "credentials.json")}
		if _, err := os.Lstat(quota.ManualKeyPath(cache)); err == nil {
			paths = append(paths, quota.ManualKeyPath(cache))
		}
		opened := openWitness(t, paths...)
		ingest(at)
		activity := appActivity(cache)(context.Background(), admission, logindex.Ticket{}, at)
		if paths := opened(); len(paths) != 0 {
			t.Errorf("ZCode observers opened credentials: %v", paths)
		}
		lit := len(activity) == 1 && activity[0].ToolID == "zai" && activity[0].SubscriptionRef == b11Ref
		if lit != wantLit || !wantLit && len(activity) != 0 {
			t.Errorf("activity = %+v, want verified ZCode activity = %v", activity, wantLit)
		}
	}
	sample(true)

	// An unrelated key in the shared file must not block a verified sign-in once quota selection
	// classifies that revision. Before then the observers have no evidence about the pasted Z.ai key.
	put(quota.ManualKeyPath(cache), `{"schemaVersion":1,"providers":{"opencodego":{"key":"synthetic-go-key"}}}`)
	sample(false)
	quota.ProductionPathsWithAdmission(cache, version, consent.Capture())
	sample(true)

	put(quota.ManualKeyPath(cache), `{"schemaVersion":1,"providers":{"zai":{"key":"synthetic-zai-key","region":"global"}}}`)
	sample(false)
	quota.ProductionPathsWithAdmission(cache, version, consent.Capture())
	sample(false)

	if err := os.Remove(quota.ManualKeyPath(cache)); err != nil {
		t.Fatal(err)
	}
	sample(true)
}

// openWitness returns the watched files opened since the call.
func openWitness(t *testing.T, paths ...string) func() []string {
	t.Helper()
	fd, err := unix.InotifyInit1(unix.IN_NONBLOCK | unix.IN_CLOEXEC)
	if err != nil {
		t.Skip(err)
	}
	t.Cleanup(func() { _ = unix.Close(fd) })
	names := map[int32]string{}
	for _, p := range paths {
		wd, err := unix.InotifyAddWatch(fd, p, unix.IN_OPEN)
		if err != nil {
			t.Fatal(err)
		}
		names[int32(wd)] = filepath.Base(p)
	}
	return func() (opened []string) {
		buf := make([]byte, 64<<10)
		n, err := unix.Read(fd, buf)
		if err != nil {
			return nil
		}
		// Watches on files carry no name: every event is one fixed-size header.
		for i := 0; i+unix.SizeofInotifyEvent <= n; i += unix.SizeofInotifyEvent {
			opened = append(opened, names[int32(buf[i])|int32(buf[i+1])<<8|int32(buf[i+2])<<16|int32(buf[i+3])<<24])
		}
		return opened
	}
}
