package consent

import (
	"bufio"
	"context"
	"crypto/sha256"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestConsentTextsByVersion(t *testing.T) {
	// Keep earlier versions pinned. A wording change requires a new version and a new pair.
	type hashes struct{ en, zh string }
	pinned := map[int]hashes{
		// The initial pin covers the native-only wording after #2539.
		2: {
			en: "77b881c4ab4938ad91daad067d41f4fc9ec09852ec5ecf9cce5a0294d2aea35e",
			zh: "47c83621a107452d3607198251afb58afad9a928ac6ddda6ab4659383a10d73c",
		},
	}
	want, ok := pinned[TextVersion]
	if !ok {
		t.Fatalf("pin both consent texts for TextVersion %d", TextVersion)
	}
	if got := fmt.Sprintf("%x", sha256.Sum256([]byte(Text))); got != want.en {
		t.Errorf("Text changed at TextVersion %d: bump the version and pin both texts", TextVersion)
	}
	if got := fmt.Sprintf("%x", sha256.Sum256([]byte(TextZH))); got != want.zh {
		t.Errorf("TextZH changed at TextVersion %d: bump the version and pin both texts", TextVersion)
	}
}

func TestFirstRunKeepsLegacyAndPendingDecisions(t *testing.T) {
	for _, name := range []string{"legacy", "cleanup"} {
		t.Run(name, func(t *testing.T) {
			file := filepath.Join(t.TempDir(), "consent.json")
			if err := Change(file, func(s *State) error {
				if name == "legacy" {
					s.Tools["codex"] = Record{Allowed: true, ConsentTextVersion: TextVersion}
				} else {
					s.QueueDisconnectCleanup("codex")
				}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			before, err := Load(file)
			if err != nil {
				t.Fatal(err)
			}
			if err := PrepareFirstRun(file); err != nil {
				t.Fatal(err)
			}
			after, err := Load(file)
			if err != nil || after.Fence() != before.Fence() || after.RequireConsent ||
				(name == "legacy" && !after.Tools["codex"].Allowed) ||
				(name == "cleanup" && !after.disconnectCleanupPending("codex")) {
				t.Fatal(after, err)
			}
		})
	}
}

func TestConsentPersistencePrivacyAndDeny(t *testing.T) {
	for _, class := range []string{Credential, "keychain"} {
		if Empty().Allows("new-tool", class, Automatic) {
			t.Fatal("implicit import grant", class)
		}
	}
	file := filepath.Join(t.TempDir(), "shared", "consent.json")
	if err := Change(file, func(s *State) error {
		s.Privacy = Passive
		return Set(s, "claude", true, "native:claude-code", "native", time.Now())
	}); err != nil {
		t.Fatal(err)
	}
	if err := Deny(file, "claude", "keychain"); err != nil {
		t.Fatal(err)
	}
	if err := Change(file, func(s *State) error { return Set(s, "claude", false, "", "", time.Now()) }); err != nil {
		t.Fatal(err)
	}
	if err := Change(file, func(s *State) error { return Set(s, "claude", true, "native:claude-code", "native", time.Now()) }); err != nil {
		t.Fatal(err)
	}
	s, err := Load(file)
	if err != nil {
		t.Fatal(err)
	}
	if s.Generation != 4 || s.Tools["claude"].ConsentTextVersion != TextVersion || !s.Tools["claude"].DeniedSources["keychain"] {
		t.Fatal(s)
	}
	for _, v := range []struct{ env, mode string }{{"", Passive}, {"passive", Passive}, {"off", Off}, {"automatic", Passive}, {"invalid", Off}} {
		if s.Effective(v.env) != v.mode {
			t.Fatal(v)
		}
	}
	for _, class := range []string{Local, Runtime, ExplicitKey} {
		if !s.Allows("claude", class, Passive) {
			t.Fatal(class)
		}
	}
	for _, class := range []string{Credential, "keychain"} {
		if s.Allows("claude", class, Passive) {
			t.Fatal(class)
		}
	}
	if s.Allows("claude", "keychain", Automatic) {
		t.Fatal("Deny was cleared")
	}
	if s.Allows("claude", Local, Off) {
		t.Fatal("off admitted a reader")
	}
	fi, _ := os.Stat(file)
	if fi.Mode().Perm() != 0600 {
		t.Fatal(fi.Mode())
	}
}

func TestConsentMalformedAndLockFailClosed(t *testing.T) {
	file := filepath.Join(t.TempDir(), "consent.json")
	if err := os.WriteFile(file, []byte(`{"schemaVersion":99}`), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(file); err == nil {
		t.Fatal("accepted invalid state")
	}
	if err := Change(file, func(s *State) error { t.Fatal("modified invalid state"); return nil }); err == nil {
		t.Fatal("overwrote invalid state")
	}
	os.Remove(file)
	unlock, err := lockFile(file + ".lock")
	if err != nil {
		t.Fatal(err)
	}
	defer unlock()
	if err := Change(file, func(s *State) error { t.Fatal("ignored lock"); return nil }); err == nil {
		t.Fatal("ignored lock")
	}
}

func TestReaderLockChildProcess(t *testing.T) {
	if os.Getenv("MODELPLAN_TEST_READER_LOCK_CHILD") != "1" {
		return
	}
	unlock, err := ReaderLock()
	if err != nil {
		t.Fatal(err)
	}
	defer unlock()
	fmt.Println("locked")
	time.Sleep(time.Hour)
}

func TestKilledReaderReleasesKernelAdmission(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, "-test.run=^TestReaderLockChildProcess$")
	cmd.Env = append(os.Environ(), "MODELPLAN_TEST_READER_LOCK_CHILD=1")
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { cmd.Process.Kill(); cmd.Wait() }()
	scan := bufio.NewScanner(out)
	if !scan.Scan() || scan.Text() != "locked" {
		t.Fatal("child did not take lock")
	}
	path := Path() + ".readers.lock"
	inode, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-time.Hour)
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
	if _, err := ReaderLock(); err == nil {
		t.Fatal("aged live reader lock was stolen")
	}
	after, err := os.Stat(path)
	if err != nil || !os.SameFile(inode, after) {
		t.Fatal("reader lock inode changed", err)
	}
	if err := cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	cmd.Wait()
	unlock, err := ReaderLock()
	if err != nil {
		t.Fatal("killed reader left admission stuck", err)
	}
	unlock()
	after, err = os.Stat(path)
	if err != nil || !os.SameFile(inode, after) {
		t.Fatal("reader lock was not persistent", err)
	}
}
