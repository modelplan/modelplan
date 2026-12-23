// SPDX-License-Identifier: MIT
//go:build linux

package toolcli

import (
	"bytes"
	"os"
	"strconv"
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

// readEnviron reads the environment of process pid. Inside execve it reads empty: the new program
// has its memory before the kernel has recorded the environment there, and Start returns in that
// time (issue #2754). So an empty read is repeated until the kernel records the program's code
// address, which it does after the environment, or until the deadline. A process without memory (a
// kernel thread, a zombie) is not waited for.
func readEnviron(pid string, deadline time.Time) ([]byte, error) {
	for loaded := false; ; time.Sleep(time.Millisecond) {
		env, err := os.ReadFile("/proc/" + pid + "/environ")
		if err != nil || len(env) > 0 || loaded || time.Now().After(deadline) {
			return env, err
		}
		stat, err := os.ReadFile("/proc/" + pid + "/stat")
		if err != nil {
			return nil, err
		}
		// proc(5) fields 23 (vsize) and 26 (startcode), counted from field 3 after the name.
		f := bytes.Fields(stat[bytes.LastIndexByte(stat, ')')+1:])
		if len(f) < 24 || string(f[20]) == "0" {
			return env, nil
		}
		loaded = string(f[23]) != "0" // read once more: the exec may have ended between the two reads
	}
}
