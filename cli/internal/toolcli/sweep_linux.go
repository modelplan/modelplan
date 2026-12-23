// SPDX-License-Identifier: MIT
//go:build linux

package toolcli

import (
	"bytes"
	"os"
	"strconv"
	"sync"
	"syscall"
	"time"
)

// execWait bounds how long one sweep waits for processes that are inside execve.
const execWait = time.Second

// killTagged kills every process of this user whose environment carries tag ("NAME=value").
// Other users' environments are unreadable, so only this user's processes are considered.
func killTagged(tag string) {
	needle := append([]byte(tag), 0)
	deadline := time.Now().Add(execWait)
	for pass := 0; pass < 3; pass++ {
		entries, err := os.ReadDir("/proc")
		if err != nil {
			return
		}
		found := false
		self := os.Getpid()
		for _, e := range entries {
			pid, err := strconv.Atoi(e.Name())
			if err != nil || pid <= 1 || pid == self {
				continue
			}
			env, err := readEnviron(e.Name(), deadline)
			if err != nil || !bytes.Contains(append([]byte{0}, env...), append([]byte{0}, needle...)) {
				continue
			}
			found = true
			_ = syscall.Kill(pid, syscall.SIGKILL)
		}
		if !found {
			return
		}
	}
}

// procFile reads a file under /proc; a variable so a test can force the order in which a slow exec
// answers the reads.
var procFile = os.ReadFile

// ownEnviron is the environment this process started with, as its children show it before their exec.
var ownEnviron = sync.OnceValue(func() []byte {
	env, _ := os.ReadFile("/proc/self/environ")
	return env
})

// forkNoExec is the kernel's PF_FORKNOEXEC in the flags of /proc/<pid>/stat: forked, no exec yet.
const forkNoExec = 0x40

// readEnviron reads the environment of process pid. Inside execve it reads empty: the new program
// has its memory before the kernel has recorded the environment there, and Start returns in that
// time (issue #2754). The kernel records the program's code and stack addresses after the
// environment, so an empty read counts only when the same two addresses are recorded both before and
// after it (issue #2824). One look at them is not enough: the next read may already be of another
// exec, and a code address of 1 means only that the kernel refused that look (proc(5)). Otherwise the
// read is repeated until the deadline. A process without memory (a kernel thread, a zombie) is not
// waited for.
//
// Before that, a child of this process still runs on this process's memory and shows this process's
// environment; Start can return in that time too (issue #2824). So our own environment, read from our
// own child, is no more final than an empty one, and not at all while the child has made no exec.
func readEnviron(pid string, deadline time.Time) ([]byte, error) {
	for before := ""; ; time.Sleep(time.Millisecond) {
		env, err := procFile("/proc/" + pid + "/environ")
		if err != nil || len(env) > 0 && !bytes.Equal(env, ownEnviron()) || time.Now().After(deadline) {
			return env, err
		}
		stat, err := procFile("/proc/" + pid + "/stat")
		if err != nil {
			return nil, err
		}
		// proc(5) fields 23 (vsize), 26 (startcode) and 28 (startstack), counted from field 3 after
		// the name.
		f := bytes.Fields(stat[bytes.LastIndexByte(stat, ')')+1:])
		if len(f) < 26 || string(f[20]) == "0" {
			return env, nil
		}
		if string(f[1]) == strconv.Itoa(os.Getpid()) { // field 4 (ppid)
			if flags, _ := strconv.ParseUint(string(f[6]), 10, 64); flags&forkNoExec != 0 { // field 9
				before = ""
				continue
			}
		} else if len(env) > 0 {
			return env, nil
		}
		image := ""
		if code := string(f[23]); code != "0" && code != "1" {
			image = code + " " + string(f[25])
		}
		if image != "" && image == before {
			return env, nil
		}
		before = image
	}
}
