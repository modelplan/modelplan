package speed

import (
	"os"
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
	os.Setenv("XDG_CONFIG_HOME", "")
	os.Unsetenv("MODELPLAN_READERS")
	code := m.Run()
	os.RemoveAll(home)
	os.Exit(code)
}
