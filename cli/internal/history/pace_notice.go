// SPDX-License-Identifier: MIT
package history

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// ClaimPaceWarning reserves one user notice per tool/window across concurrent
// hooks and status lines. Only a hashed event key and its expiry stay on disk;
// no quota reading, configuration or session identifier is stored here.
func ClaimPaceWarning(cache, key string, reset, now time.Time) bool {
	return ClaimPaceWarnings(cache, []string{key}, []time.Time{reset}, now)[0]
}

// ClaimPaceWarnings claims several keys in one step under the same lock, so
// the callers racing for one window cycle see all of its notices claimed by the
// first of them. The result says which keys were newly claimed by this call.
func ClaimPaceWarnings(cache string, keys []string, resets []time.Time, now time.Time) []bool {
	claimed := make([]bool, len(keys))
	if Off() || len(keys) == 0 || len(keys) != len(resets) {
		return claimed
	}
	unlock, ok := lockNamed(cache, "pace-warning.lock")
	if !ok {
		return claimed
	}
	defer unlock()
	state := struct {
		SchemaVersion int                  `json:"schemaVersion"`
		Windows       map[string]time.Time `json:"windows"`
	}{SchemaVersion: 1, Windows: map[string]time.Time{}}
	path := filepath.Join(cache, "observed", "pace-warning.json")
	f, err := os.Open(path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return claimed
	}
	if err == nil {
		b, readErr := io.ReadAll(io.LimitReader(f, (64<<10)+1))
		_ = f.Close()
		if readErr != nil || len(b) > 64<<10 || json.Unmarshal(b, &state) != nil || state.SchemaVersion != 1 || state.Windows == nil {
			return claimed
		}
	}
	for k, expiry := range state.Windows {
		if !expiry.Add(2 * time.Minute).After(now) {
			delete(state.Windows, k)
		}
	}
	// The reset supplied by a reader may jitter within the same cycle. Hash
	// the tool/window scope and compare its last claimed reset using the same
	// two-minute tolerance as quota history, rather than bucketing timestamps.
	changed := false
	for n, key := range keys {
		reset := resets[n]
		if key == "" || !reset.After(now) {
			continue
		}
		scope := key
		if i := strings.LastIndex(key, "|"); i >= 0 {
			if _, err := time.Parse(time.RFC3339, key[i+1:]); err == nil {
				scope = key[:i]
			}
		}
		sum := sha256.Sum256([]byte(scope))
		id := hex.EncodeToString(sum[:])
		if previous, shown := state.Windows[id]; shown {
			if delta := reset.Sub(previous); delta > -2*time.Minute && delta < 2*time.Minute {
				continue
			}
		} else if len(state.Windows) >= 512 {
			continue
		}
		state.Windows[id] = reset.UTC()
		claimed[n], changed = true, true
	}
	if !changed {
		return claimed
	}
	b, err := json.Marshal(state)
	if err != nil || write(path, b) != nil {
		return make([]bool, len(keys))
	}
	return claimed
}
