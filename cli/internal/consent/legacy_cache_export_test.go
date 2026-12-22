// SPDX-License-Identifier: MIT
package consent

import "testing"

// Test the history and cleanup callers with a deterministic process census.
func SetLegacyCacheQuiescenceForTest(t testing.TB, check func() bool) {
	t.Helper()
	previous := legacyCacheQuiescent
	legacyCacheQuiescent = check
	t.Cleanup(func() { legacyCacheQuiescent = previous })
}
