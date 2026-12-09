package quota

import (
	"github.com/modelplan/modelplan/cli/internal/testenv"
	"testing"
)

func isolateHome(t *testing.T) {
	t.Helper()
	testenv.IsolateHome(t)
	// No test may start a real agy found on the developer's machine (D628 asks agy on any refresh).
	old := antigravityAgyLookup
	antigravityAgyLookup = func() string { return "" }
	t.Cleanup(func() { antigravityAgyLookup = old })
}
