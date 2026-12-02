package speed

import (
	"os"
	"testing"
)

// TestMain gives every test in the package a private HOME and config root, so the developer's consent file is never read.
//
// Guard: a fixture here is dated (2026-10-17) while the consent store records the real moment a
// grant was made. A developer machine that granted local-history reading after that date made
// Ledger.add drop every fixture turn as "started before the grant", so tests failed locally but
// not in clean CI. No test may depend on the wall-clock distance to a fixed date, or on the
// developer's own consent file. Tests that need a grant call grantLocalHistory.
func TestMain(m *testing.M) {
	home, err := os.MkdirTemp("", "speed-test-home")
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
