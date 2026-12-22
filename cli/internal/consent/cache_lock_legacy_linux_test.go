// SPDX-License-Identifier: MIT
package consent

import (
	"bufio"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"testing"
)

func TestLegacyProcessCensusFindsRenamedWriter(t *testing.T) {
	// Build the old protocol fixture as a normal ModelPlan module executable,
	// under a name unrelated to ModelPlan. This exercises executable identity,
	// not a mocked PID or a name match.
	executable := filepath.Join(t.TempDir(), "renamed-writer")
	build := exec.Command("go", "build", "-o", executable, "./testdata/legacywriter")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build fixture: %v\n%s", err, out)
	}
	marker := filepath.Join(t.TempDir(), "cycles.lock")
	child := exec.Command(executable, marker)
	input, err := child.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	defer input.Close()
	output, err := child.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := child.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if child.ProcessState == nil {
			_ = child.Process.Kill()
			_ = child.Wait()
		}
	}()
	line, err := bufio.NewReader(output).ReadString('\n')
	if err != nil || line != "locked\n" {
		t.Fatalf("legacy writer did not take marker: %q %v", line, err)
	}
	// Simulate an upgrade removing the running executable from disk.
	if err := os.Remove(executable); err != nil {
		t.Fatal(err)
	}
	if legacyExecutableClear(filepath.Join("/proc", strconv.Itoa(child.Process.Pid), "exe")) || legacyWritersQuiescent() {
		t.Fatal("live renamed/deleted legacy writer appeared quiescent")
	}
	before, err := os.Stat(marker)
	if err != nil {
		t.Fatal(err)
	}
	if unlock, ok := TryCacheLock(marker); ok {
		unlock()
		t.Fatal("took over a live legacy owner")
	}
	after, err := os.Stat(marker)
	if err != nil || !os.SameFile(before, after) || !before.ModTime().Equal(after.ModTime()) {
		t.Fatal("live legacy marker changed", err)
	}
	if err := child.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = child.Wait()
	// A different uninspectable or ModelPlan process on the host is a genuine
	// reason for refusing reclamation. The deterministic caller cases exercise
	// the successful recovery path independent of the host's other processes.
	if !legacyWritersQuiescent() {
		t.Log("other processes prevent proving quiescence")
		return
	}
	unlock, ok := TryCacheLock(marker)
	if !ok {
		t.Fatal("dead legacy writer still blocked the cache")
	}
	unlock()
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatal("compatibility marker was not released", err)
	}
}
