// SPDX-License-Identifier: MIT
//go:build linux

package toolcli

import (
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// Issue #2754: Start returns while the new program is still inside execve, where its environment
// reads empty. A sweep at that moment, as a cancel makes, must still find and stop it.
func TestSweepStopsAWorkerStillInExec(t *testing.T) {
	// The kernel walks the argument list inside that window, so a long one (sleep adds up its
	// arguments, so zeros change nothing) holds the worker there until the sweep reaches it.
	args := []string{"60"}
	for i := 0; i < 100_000; i++ {
		args = append(args, "0")
	}
	for i := 0; i < 20; i++ {
		tag := runTag + "=exec-window-" + strconv.Itoa(os.Getpid()) + "-" + strconv.Itoa(i)
		w := exec.Command("/bin/sleep", args...)
		w.Env = []string{tag}
		w.SysProcAttr = &syscall.SysProcAttr{Setsid: true} // detached, as a daemonizing launcher starts it
		if err := w.Start(); err != nil {
			t.Fatal(err)
		}
		killTagged(tag)
		waitDead(t, w.Process.Pid)
		_ = w.Wait()
	}
}

// Issue #2824: one look at the recorded code address does not make the next empty read final. The
// reads are answered in the order a slow exec can give them.
func TestEmptyReadIsNotTrustedAfterOneLook(t *testing.T) {
	stat := func(code, stack string, own ...string) string {
		f := make([]string, 50)
		for i := range f {
			f[i] = "0"
		}
		f[20], f[23], f[25] = "4096", code, stack // fields 23, 26 and 28
		if len(own) > 0 {
			f[1], f[6] = strconv.Itoa(os.Getpid()), own[0] // fields 4 and 9: our own child, its flags
		}
		return "7 (sleep) " + strings.Join(f, " ")
	}
	const env = "TAG=1\x00"
	parent := string(ownEnviron())
	if parent == "" {
		t.Fatal("this process has no environment to show")
	}
	for name, reads := range map[string][]string{
		// The kernel refused the first look and printed 1 for the code address.
		"refused look": {"", stat("1", "0"), "", stat("0", "0"), env},
		// The first program finished its exec and started another before the next read.
		"second exec": {"", stat("4096", "900"), "", stat("0", "0"), env},
		"other image": {"", stat("4096", "900"), "", stat("4096", "700"), env},
		// Our own child has not begun its exec: it shows this process's environment and addresses.
		"before exec": {parent, stat("65536", "900", "4194368"), parent, stat("65536", "900", "4194368"), env},
		// The exec ends between the two reads, so the environment read before it is out of date.
		"exec after the read": {parent, stat("4096", "700", "4194304"), env},
	} {
		t.Run(name, func(t *testing.T) {
			old := procFile
			t.Cleanup(func() { procFile = old })
			next := 0
			procFile = func(string) ([]byte, error) {
				r := reads[min(next, len(reads)-1)]
				next++
				return []byte(r), nil
			}
			got, err := readEnviron("7", time.Now().Add(time.Minute))
			if err != nil || string(got) != env {
				t.Fatalf("environ %q after %d reads, %v", got, next, err)
			}
		})
	}
}

// A process that really has an empty environment is not taken for one inside execve and waited for.
func TestEmptyEnvironmentIsNotWaitedFor(t *testing.T) {
	w := exec.Command("/bin/sleep", "60")
	w.Env = []string{}
	if err := w.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = w.Process.Kill(); _ = w.Wait() })
	start := time.Now()
	env, err := readEnviron(strconv.Itoa(w.Process.Pid), start.Add(time.Minute))
	if err != nil || len(env) != 0 {
		t.Fatalf("environ %q, %v", env, err)
	}
	if took := time.Since(start); took > 10*time.Second {
		t.Fatalf("waited %s for an empty environment", took)
	}
}
