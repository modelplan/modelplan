// SPDX-License-Identifier: MIT
package history

import (
	"bufio"
	"bytes"
	"os"
	"os/exec"
	"slices"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

func percentReading(a consent.Admission, ref string, at time.Time, used float64) PercentCycle {
	_, epoch, revoked, _ := a.ScopeGrant(consent.ScopeCodexLocalHistory)
	return PercentCycle{
		Source: "codex", SubscriptionRef: ref, Plan: "plus", StoreEpoch: epoch, Revoked: revoked,
		Feeds: []string{consent.ScopeCodexLocalHistory}, Kind: "five_hour", WindowMinutes: 300,
		ResetsAt: at.Add(2 * time.Hour), Points: []PercentPoint{{At: at.Unix(), Used: used}},
	}
}

func TestPercentStretches(t *testing.T) {
	for _, tt := range []struct {
		name     string
		mins     []int64
		used     []float64
		want     []int64
		breaks   []int64
		disputed []int64
	}{
		{"flat", []int64{0, 1, 2, 4, 5, 6, 7}, []float64{7, 7, 7, 7, 7, 7, 7}, []int64{0, 5, 7}, nil, nil},
		{"change", []int64{0, 1, 2, 3}, []float64{7, 7, 7, 8}, []int64{0, 2, 3}, nil, nil},
		{"gap", []int64{0, 1, 22, 23}, []float64{7, 7, 7, 7}, []int64{0, 1, 22, 23}, nil, nil},
		{"early refill", []int64{0, 2, 1, 3}, []float64{7, 2, 8, 4}, []int64{0, 1, 2, 3}, []int64{2}, nil},
		{"dispute", []int64{0, 1, 2, 1}, []float64{7, 8, 9, 10}, []int64{0, 1, 2}, []int64{1, 2}, []int64{1}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var c PercentCycle
			for i, m := range tt.mins {
				c.insert(PercentPoint{At: m * 60, Used: tt.used[i]})
			}
			var got, breaks, disputed []int64
			for _, p := range c.Points {
				got = append(got, p.At/60)
				if p.Break {
					breaks = append(breaks, p.At/60)
				}
				if p.Disputed {
					disputed = append(disputed, p.At/60)
				}
			}
			if !slices.Equal(got, tt.want) || !slices.Equal(breaks, tt.breaks) || !slices.Equal(disputed, tt.disputed) {
				t.Fatalf("minutes %v breaks %v disputed %v", got, breaks, disputed)
			}
		})
	}
}

func TestPercentRetention(t *testing.T) {
	a := grantPercent(t)
	for _, tt := range []struct {
		kind string
		keep time.Duration
	}{
		{"five_hour", paceKeepFiveHour},
		{"weekly", paceKeepLonger},
	} {
		t.Run(tt.kind, func(t *testing.T) {
			cache := t.TempDir()
			r := percentReading(a, "aaaaaaaaaaaaaaaa", now, 15)
			r.Kind = tt.kind
			if err := observePercent(cache, []PercentCycle{r}, now, nil); err != nil {
				t.Fatal(err)
			}
			end := r.ResetsAt.Add(tt.keep)
			if len(LoadPercent(cache, end, nil).Cycles) != 1 || len(LoadPercent(cache, end.Add(time.Second), nil).Cycles) != 0 {
				t.Fatal("retention boundary differs from pace")
			}
			next := percentReading(a, "bbbbbbbbbbbbbbbb", end.Add(time.Second), 20)
			if err := observePercent(cache, []PercentCycle{next}, end.Add(time.Second), nil); err != nil {
				t.Fatal(err)
			}
			l, err := loadPercent(cache)
			if err != nil || len(l.Cycles) != 1 || l.Cycles[0].SubscriptionRef != next.SubscriptionRef {
				t.Fatalf("expired cycle persisted: %+v %v", l, err)
			}
		})
	}
}

func TestPercentCompatibility(t *testing.T) {
	a := grantPercent(t)
	r := []PercentCycle{percentReading(a, "aaaaaaaaaaaaaaaa", now, 15)}
	for _, tt := range []struct {
		name string
		data string
	}{
		{"newer", `{"schemaVersion":2,"cycles":[],"future":true}`},
		{"older", `{"schemaVersion":0,"cycles":[]}`},
		{"incomplete", `{"schemaVersion":1,"cycles":[`},
	} {
		t.Run(tt.name, func(t *testing.T) {
			cache := t.TempDir()
			if err := observePercent(cache, r, now, nil); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(PercentPath(cache), []byte(tt.data), 0600); err != nil {
				t.Fatal(err)
			}
			if l := LoadPercent(cache, now, nil); len(l.Cycles) > 0 {
				t.Fatalf("untrusted file returned: %+v", l)
			}
			if err := observePercent(cache, r, now, nil); err == nil {
				t.Fatal("accepted unusable ledger")
			}
			b, err := os.ReadFile(PercentPath(cache))
			if err != nil || string(b) != tt.data {
				t.Fatalf("changed unreadable history: %s, %v", b, err)
			}
		})
	}
	t.Run("older build rewrites both ledgers", func(t *testing.T) {
		cache := t.TempDir()
		if err := observePercent(cache, r, now, nil); err != nil {
			t.Fatal(err)
		}
		b, err := os.ReadFile(PercentPath(cache))
		if err != nil {
			t.Fatal(err)
		}
		report := reading("codex", "synthetic", "", "", 40, now, now.Add(time.Hour))
		if err := observe(cache, report, now); err != nil {
			t.Fatal(err)
		}
		if err := observePace(cache, report, now); err != nil {
			t.Fatal(err)
		}
		got, err := os.ReadFile(PercentPath(cache))
		if err != nil || !bytes.Equal(b, got) {
			t.Fatalf("history changed: %s, %v", got, err)
		}
	})
}

func TestPercentWriters(t *testing.T) {
	const child = "MODELPLAN_TEST_PERCENT_CACHE"
	record := func(cache, ref string) {
		c := percentReading(consent.Capture(), ref, now, 4)
		if err := observePercent(cache, []PercentCycle{c}, now, nil); err != nil {
			t.Fatal(err)
		}
	}
	if cache := os.Getenv(child); cache != "" {
		unlock, ok := lockNamed(cache, quota.PercentLedgerLock)
		if !ok {
			t.Fatal("child could not take percentage lock")
		}
		// Make the other writer encounter a busy lock on its first try.
		_, _ = os.Stdout.WriteString("locked\n")
		time.Sleep(50 * time.Millisecond)
		unlock()
		record(cache, "aaaaaaaaaaaaaaaa")
		return
	}
	grantPercent(t)
	for _, tt := range []struct {
		ref  string
		want int
	}{
		{"aaaaaaaaaaaaaaaa", 1},
		{"bbbbbbbbbbbbbbbb", 2},
	} {
		t.Run(tt.ref, func(t *testing.T) {
			cache := t.TempDir()
			cmd := exec.Command(os.Args[0], "-test.run=^TestPercentWriters$")
			cmd.Env = append(os.Environ(), child+"="+cache)
			out, err := cmd.StdoutPipe()
			if err != nil {
				t.Fatal(err)
			}
			cmd.Stderr = os.Stderr
			if err := cmd.Start(); err != nil {
				t.Fatal(err)
			}
			if line, err := bufio.NewReader(out).ReadString('\n'); err != nil || line != "locked\n" {
				t.Fatalf("child lock: %q %v", line, err)
			}
			record(cache, tt.ref)
			if err := cmd.Wait(); err != nil {
				t.Fatal(err)
			}
			l := LoadPercent(cache, now, nil)
			if len(l.Cycles) != tt.want {
				t.Fatalf("got %d cycles", len(l.Cycles))
			}
			for _, c := range l.Cycles {
				if len(c.Points) != 1 {
					t.Fatalf("points: %+v", c.Points)
				}
			}
		})
	}
}

func TestPercentCycleKey(t *testing.T) {
	for _, tt := range []struct {
		name   string
		change func(*PercentCycle)
		want   int
	}{
		{"jitter", func(c *PercentCycle) { c.ResetsAt = c.ResetsAt.Add(2 * time.Minute) }, 1},
		{"early reset", func(c *PercentCycle) { c.ResetsAt = c.ResetsAt.Add(-3 * time.Minute) }, 2},
		{"new reset", func(c *PercentCycle) { c.ResetsAt = c.ResetsAt.Add(3 * time.Minute) }, 2},
		{"another account", func(c *PercentCycle) { c.SubscriptionRef = "B" }, 2},
		{"pool", func(c *PercentCycle) { c.Pool = "reserve" }, 2},
		{"limit", func(c *PercentCycle) { c.Limit = "reserve" }, 2},
		{"plan", func(c *PercentCycle) { c.Plan = "pro" }, 2},
		{"length", func(c *PercentCycle) { c.WindowMinutes++ }, 2},
		{"source", func(c *PercentCycle) { c.Source = "claude-code" }, 2},
		{"window", func(c *PercentCycle) { c.Kind = "weekly" }, 2},
		{"scope", func(c *PercentCycle) { c.Feeds = []string{consent.ScopeCodexRuntimeUsage} }, 2},
		{"grant", func(c *PercentCycle) { c.Revoked++ }, 2},
		{"store", func(c *PercentCycle) { c.StoreEpoch = "new" }, 2},
	} {
		t.Run(tt.name, func(t *testing.T) {
			first := percentReading(consent.Admission{}, "A", now, 5)
			next := first
			next.Points = []PercentPoint{{At: now.Unix() + 60, Used: 6}}
			tt.change(&next)
			var l PercentLedger
			l.add(first)
			if !l.add(next) || len(l.Cycles) != tt.want {
				t.Fatalf("cycles: %+v", l.Cycles)
			}
		})
	}
}
