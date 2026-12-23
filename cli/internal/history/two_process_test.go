// SPDX-License-Identifier: MIT
package history

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"os/exec"
	"runtime"
	"slices"
	"strconv"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

const childCache, childSource, childUsed, childHold = "HISTORY_TEST_CACHE", "HISTORY_TEST_SOURCE", "HISTORY_TEST_USED", "HISTORY_TEST_HOLD"

// childLocks keeps the holder's unlock closures, and with them the lock files, reachable until the
// process ends: a collected file would be closed and its lock released while the owner lives.
var childLocks []func()

// TestLedgerChildProcess is the second process of TestTwoProcessesShareTheLedgers. It either holds
// both ledger locks until it is killed, or records one reading.
func TestLedgerChildProcess(t *testing.T) {
	cache := os.Getenv(childCache)
	if cache == "" {
		return
	}
	if os.Getenv(childHold) != "" {
		for _, name := range []string{"cycles.lock", "pace.lock"} {
			unlock, ok := lockNamed(cache, name)
			if !ok {
				t.Fatal("child could not take", name)
			}
			childLocks = append(childLocks, unlock)
		}
		runtime.GC() // an unreachable lock file would be closed here
		fmt.Println("locked")
		_, _ = io.Copy(io.Discard, os.Stdin)
		return
	}
	used, err := strconv.ParseFloat(os.Getenv(childUsed), 64)
	if err != nil {
		t.Fatal(err)
	}
	record(t, cache, os.Getenv(childSource), used)
}

// record retries until the reading is in both ledgers: a busy ledger skips a reading by design.
func record(t *testing.T, cache, source string, used float64) {
	deadline := time.Now().Add(10 * time.Second)
	for {
		if err := Observe(cache, reading(source, "synthetic", "", "", used, now, now.Add(time.Hour)), now); err != nil {
			t.Error(err)
			return
		}
		cycles, _ := load(cache)
		pace, _ := loadPace(cache)
		if slices.ContainsFunc(cycles.Cycles, func(c Cycle) bool { return c.Source == source && c.LastUsed == used }) &&
			slices.ContainsFunc(pace.Cycles, func(c PaceCycle) bool { return c.Source == source && c.LastUsed == used }) {
			return
		}
		if time.Now().After(deadline) {
			t.Error("reading was never recorded", source, used)
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestTwoProcessesShareTheLedgers(t *testing.T) {
	t.Setenv("MODELPLAN_HISTORY", "")
	child := func(env ...string) *exec.Cmd {
		cmd := exec.Command(os.Args[0], "-test.run=^TestLedgerChildProcess$")
		cmd.Env = append(os.Environ(), env...)
		return cmd
	}
	check := func(t *testing.T, cache string, want map[string]float64) {
		t.Helper()
		cycles, err := load(cache)
		if err != nil {
			t.Fatal(err)
		}
		pace, ok := loadPace(cache)
		if !ok {
			t.Fatal("unusable pace ledger")
		}
		got, paced := map[string]float64{}, map[string]float64{}
		for _, c := range cycles.Cycles {
			got[c.Source] += c.LastUsed
		}
		for _, c := range pace.Cycles {
			paced[c.Source] += c.LastUsed
		}
		if len(cycles.Cycles) != len(want) || len(pace.Cycles) != len(want) || fmt.Sprint(got) != fmt.Sprint(want) || fmt.Sprint(paced) != fmt.Sprint(want) {
			t.Fatalf("cycles %d %v, pace %d %v, want %v", len(cycles.Cycles), got, len(pace.Cycles), paced, want)
		}
	}
	for _, tc := range []struct {
		name, childSource string
		childUsed         float64
		want              map[string]float64
	}{
		{"distinct readings", "claude-code", 30, map[string]float64{"claude-code": 30, "codex": 20}},
		{"duplicate readings", "codex", 20, map[string]float64{"codex": 20}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cache := t.TempDir()
			other := child(childCache+"="+cache, childSource+"="+tc.childSource, childUsed+"="+fmt.Sprint(tc.childUsed))
			if err := other.Start(); err != nil {
				t.Fatal(err)
			}
			record(t, cache, "codex", 20)
			if err := other.Wait(); err != nil {
				t.Fatal(err)
			}
			check(t, cache, tc.want)
		})
	}
	t.Run("owner death", func(t *testing.T) {
		cache := t.TempDir()
		holder := child(childCache+"="+cache, childHold+"=1")
		in, err := holder.StdinPipe()
		if err != nil {
			t.Fatal(err)
		}
		defer in.Close()
		out, err := holder.StdoutPipe()
		if err != nil {
			t.Fatal(err)
		}
		if err := holder.Start(); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			_ = holder.Process.Kill()
			_ = holder.Wait()
		})
		if line, err := bufio.NewReader(out).ReadString('\n'); err != nil || line != "locked\n" {
			t.Fatalf("child did not take the locks: %q %v", line, err)
		}
		if unlock, ok := consent.TryCacheLock(cache + "/observed/cycles.lock"); ok {
			unlock()
			t.Fatal("took a live owner's lock")
		}
		if err := Observe(cache, reading("codex", "synthetic", "", "", 20, now, now.Add(time.Hour)), now); err != nil {
			t.Fatal(err)
		}
		check(t, cache, map[string]float64{})
		if err := holder.Process.Kill(); err != nil {
			t.Fatal(err)
		}
		_ = holder.Wait()
		record(t, cache, "codex", 20)
		check(t, cache, map[string]float64{"codex": 20})
	})
}
