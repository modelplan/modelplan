// SPDX-License-Identifier: MIT
package quota

import (
	"sync"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// holdCacheLock holds a cache writer's lock as another writer would, until the returned release
// runs or the test ends.
func holdCacheLock(t *testing.T, path string) func() {
	t.Helper()
	unlock, ok := consent.TryCacheLock(path)
	if !ok {
		t.Fatal("could not hold the cache lock", path)
	}
	release := sync.OnceFunc(unlock)
	t.Cleanup(release)
	return release
}
