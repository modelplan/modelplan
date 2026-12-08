// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"os"
	"testing"
	"time"
)

// lcClearGenerations rewrites the cache as a CLI before #1356 wrote it: no ReadingGeneration.
func lcClearGenerations(t *testing.T, cache string) {
	t.Helper()
	s := loadNative(cache)
	if s == nil {
		t.Fatal("no native cache")
	}
	for i := range s.Providers {
		s.Providers[i].ReadingGeneration = ""
	}
	b, _ := json.Marshal(s)
	if err := os.WriteFile(nativePath(cache), b, 0o600); err != nil {
		t.Fatal(err)
	}
}

// macrevb-1356-6: a reading cached before the generation was recorded keeps D507 retention on the
// first failure after the upgrade when its key is the verified same key and its admission stands. A
// changed key, a changed consent or a keyless runtime reading (no way to verify its generation) does not.
func TestReview1356UpgradeKeepsSameKeyReadingOnFailure(t *testing.T) {
	for _, id := range []string{"zai", "minimax", "opencodego"} {
		for _, change := range []string{"none", "key", "consent"} {
			t.Run(id+"/"+change, func(t *testing.T) {
				d, observe, refresh := lcKeyed(t, id)
				cache := lcCacheOfDriver(t, observe)
				lcClearGenerations(t, cache)
				if o := observe(2 * time.Minute); o.account == nil {
					t.Fatalf("control: the upgraded cache is not shown before the failure (%+v)", o.sources)
				}
				switch change {
				case "key":
					t.Setenv(nativeReaders[id].KeyEnv, "synthetic-key-b-"+id)
				case "consent":
					productionConsent(t, id, false)
					productionConsent(t, id, true)
				}
				d.fault(lcHTTP5xx)
				refresh(10 * time.Minute)
				o := observe(11 * time.Minute)
				if change == "none" && (o.account == nil || !o.account.retained) {
					t.Fatalf("same key after the upgrade: the stale reading is not kept (%+v)", o.sources)
				}
				if change != "none" && o.account != nil {
					t.Fatalf("%s changed: the upgraded reading is still shown (%+v)", change, o.sources)
				}
			})
		}
	}
	t.Run("antigravity/no generation", func(t *testing.T) {
		d := lcAntigravityFlags("")(t)
		cache := t.TempDir()
		observe := func(m time.Duration) lcObserve {
			return lcObserveAt(lcPaths(cache), "antigravity", d.source, d.at.Add(m))
		}
		if err := d.refresh(lcPaths(cache), d.at); err != nil {
			t.Fatal(err)
		}
		lcClearGenerations(t, cache)
		d.fault(lcHTTP5xx)
		lcElapse()
		_ = d.refresh(lcPaths(cache), d.at.Add(10*time.Minute))
		if o := observe(11 * time.Minute); o.account != nil {
			t.Fatalf("an unverifiable runtime reading came back after the failure (%+v)", o.sources)
		}
	})
}
