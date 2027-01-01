// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

func TestMP09ThirdNativeReadKeepsOtherProviders(t *testing.T) {
	h := newB121(t)
	previous := h.t0.Add(-time.Hour)
	want := nativeCacheEntry{
		Provider: "minimax", Status: "ok", ObservedAt: previous,
		Windows: []Window{{Kind: "weekly", UsedPercent: ptr(float64(41)), ObservedAt: previous}},
	}
	b, err := json.Marshal(nativeSnap{SchemaVersion: 1, ObservedAt: previous, Providers: []nativeCacheEntry{want}})
	if err != nil {
		t.Fatal(err)
	}
	if err := writeAtomic(h.nativePath(), b); err != nil {
		t.Fatal(err)
	}

	read := readKeptNativeSnapshot
	t.Cleanup(func() { readKeptNativeSnapshot = read })
	attempts := 0
	readKeptNativeSnapshot = func(path string, max int64) ([]byte, string) {
		if path == h.nativePath() {
			attempts++
			if attempts <= 2 {
				return nil, "unreadable"
			}
		}
		return read(path, max)
	}

	if err := ExecuteScopeRefresh(context.Background(), h.paths(), consent.ScopeZaiAccountUsageAPIKey, h.t0); err != nil {
		t.Fatal(err)
	}
	got := loadNative(h.cache)
	if attempts != 3 || got == nil || len(got.Providers) != 2 || got.Providers[0].Provider != "minimax" ||
		!got.Providers[0].ObservedAt.Equal(previous) || len(got.Providers[0].Windows) != 1 ||
		got.Providers[0].Windows[0].UsedPercent == nil || *got.Providers[0].Windows[0].UsedPercent != 41 {
		t.Fatalf("third read lost a cached provider outside the refresh scope: attempts=%d snapshot=%+v", attempts, got)
	}
}
