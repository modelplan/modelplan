// SPDX-License-Identifier: MIT
package aihotfallback

import (
	"errors"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/store"
)

// A03: the wake deadline follows the same eligibility as the fetch. A recent, healthy state whose
// cached publication cannot be loaded or verified calls for the fallback, so the idle engine is
// woken at the feed's retry deadline, not at the publication's aging instant.
func TestWakeAtUsesTheFetchEligibility(t *testing.T) {
	fresh := store.State{CheckedAt: now0.Add(-time.Minute), VerifiedAt: now0.Add(-time.Minute)}
	retry := now0.Add(MinInterval)
	due := func() (time.Time, bool) { return retry, true }
	for name, c := range map[string]struct {
		d    *digest.Digest
		err  error
		want time.Time
	}{
		"usable":        {&digest.Digest{}, nil, fresh.CheckedAt.Add(StaleAfter + time.Nanosecond)},
		"cache missing": {nil, errors.New("publication: no verified data"), retry},
		"verify failed": {nil, errors.New("publication: verification failed"), retry},
		"no digest":     {nil, nil, retry},
	} {
		at, ok := WakeAt(c.d, fresh, c.err, now0, due)
		if !ok || !at.Equal(c.want) {
			t.Errorf("%s: WakeAt = %v %v, want %v", name, at, ok, c.want)
		}
		if needed := Needed(c.d, fresh, c.err, now0); needed != at.Equal(retry) {
			t.Errorf("%s: wake and fetch disagree: Needed = %v, wake at %v", name, needed, at)
		}
	}
}
