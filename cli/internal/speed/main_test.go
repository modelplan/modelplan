package speed

import (
	"os"
	"path/filepath"
	"testing"
)

// TestMain gives the package's tests a private, empty HOME. Without it a test that does not set its
// own HOME reads the developer's real ~/.config/modelplan/consent.json, whose grant time becomes the
// ledgers' recording start and silently drops every fixture turn dated before it (locally only: CI
// has no consent file).
func TestMain(m *testing.M) {
	home, err := os.MkdirTemp("", "speed-test-home-")
	if err != nil {
		panic(err)
	}
	os.Setenv("HOME", home)
	// A private temp base whose own .git is a regular file that is not a gitdir pointer: the project
	// resolver's upward search for a checkout stops there ("no usable checkout"), so a stray .git
	// directory in /tmp or $TMPDIR (a dev box has them) never turns every t.TempDir into a repository
	// labelled with the temp folder's name.
	tmp, err := os.MkdirTemp("", "speed-test-tmp-")
	if err != nil {
		panic(err)
	}
	if err := os.WriteFile(filepath.Join(tmp, ".git"), []byte("not a checkout\n"), 0o600); err != nil {
		panic(err)
	}
	os.Setenv("TMPDIR", tmp)
	os.Setenv("XDG_CONFIG_HOME", "")
	os.Unsetenv("MODELPLAN_READERS")
	code := m.Run()
	os.RemoveAll(home)
	os.RemoveAll(tmp)
	os.Exit(code)
}
