// SPDX-License-Identifier: MIT
//go:build linux

package toolcli

import (
	"os"
	"os/exec"
	"strconv"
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
