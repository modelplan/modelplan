//go:build darwin || linux

// SPDX-License-Identifier: MIT
package cleanreset

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/advise"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detach"
	"github.com/modelplan/modelplan/cli/internal/history"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// resetData resets a profile with settings and data; during runs after the data was removed, while
// the reset still holds its locks. It returns the data folder.
func resetData(t *testing.T, before, during func(cache string)) string {
	t.Helper()
	h := home(t)
	old := goos
	goos = "darwin" // for the step between the data and the end of the reset
	t.Cleanup(func() { goos = old })
	cache := filepath.Join(h, dataDir(t, h))
	put(t, cache, "state.json")
	put(t, cache, "observed", "cycles.json")
	put(t, h, "Library", "Preferences", "ai.modelplan.app.plist")
	if before != nil {
		before(cache)
	}
	plan, err := New()
	if err != nil {
		t.Fatal(err)
	}
	ran := false
	if _, err := plan.Apply(func(string) error {
		ran = true
		if exists(filepath.Join(cache, "state.json")) {
			t.Error("the data is still there: this step no longer runs after its removal")
		}
		during(cache)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if !ran {
		t.Fatal("the step inside the reset did not run")
	}
	return cache
}

func names(dir string) (all []string) {
	_ = filepath.WalkDir(dir, func(path string, d os.DirEntry, _ error) error {
		if d != nil && !d.IsDir() {
			all = append(all, filepath.Base(path))
		}
		return nil
	})
	return all
}

func TestPaceNoticeDuringTheReset(t *testing.T) {
	now := time.Now()
	cache := resetData(t, nil, func(cache string) {
		if history.ClaimPaceWarning(cache, "claude|weekly", now.Add(time.Hour), now) {
			t.Error("a pace notice was claimed during the reset")
		}
	})
	if !clearedData(cache) {
		t.Errorf("left %v", names(cache))
	}
	if !history.ClaimPaceWarning(cache, "claude|weekly", now.Add(time.Hour), now) {
		t.Error("no pace notice can be claimed after the reset")
	}
}

func TestEffortNoticeDuringTheReset(t *testing.T) {
	cache := resetData(t, nil, func(cache string) {
		if history.SetEffortSuggestion(cache, "off", time.Now()) == nil {
			t.Error("the effort notice state was saved during the reset")
		}
	})
	if !clearedData(cache) {
		t.Errorf("left %v", names(cache))
	}
	if err := history.SetEffortSuggestion(cache, "off", time.Now()); err != nil {
		t.Errorf("after the reset: %v", err)
	}
}

// The advice state is loaded without the lock, and its save waits for it.
func TestAdviceStateLoadedBeforeTheReset(t *testing.T) {
	now := time.Now()
	state := func(cache, key string) *advise.State {
		s := advise.Load(cache)
		s.Once(key, now)
		return s
	}
	var waiting, late *advise.State
	saved := make(chan error, 1)
	cache := resetData(t, func(cache string) {
		if err := state(cache, "first").Save(cache, now); err != nil {
			t.Fatal(err)
		}
		waiting, late = state(cache, "waiting"), state(cache, "late")
	}, func(cache string) {
		go func() { saved <- waiting.Save(cache, now) }()
		time.Sleep(100 * time.Millisecond)
	})
	if err := <-saved; err != nil {
		t.Errorf("the waiting save: %v", err)
	}
	if err := late.Save(cache, now); err != nil {
		t.Errorf("the late save: %v", err)
	}
	if !clearedData(cache) {
		t.Errorf("left %v", names(cache))
	}
	if err := state(cache, "new").Save(cache, now); err != nil || len(advise.Load(cache).Seen) != 1 {
		t.Errorf("a state loaded after the reset: %v, %v", err, advise.Load(cache).Seen)
	}
}

// perf.flock guards the project labels and the marks of an import, whose writer waits for it.
func TestProjectLabelLockWaiterDuringTheReset(t *testing.T) {
	marked := make(chan error, 1)
	cache := resetData(t, nil, func(cache string) {
		if speed.ClearProjectLabels(cache) == nil {
			t.Error("the project labels' lock was free during the reset")
		}
		go func() { marked <- speed.MarkAutoRequested(cache, time.Now()) }()
		time.Sleep(200 * time.Millisecond)
	})
	if err := <-marked; err == nil {
		t.Error("a writer that waited through the reset was let in")
	}
	if !clearedData(cache) {
		t.Errorf("left %v", names(cache))
	}
	if err := speed.ClearProjectLabels(cache); err != nil {
		t.Errorf("after the reset: %v", err)
	}
}

func TestNoBackgroundRefreshStartsDuringTheReset(t *testing.T) {
	cache := resetData(t, nil, func(cache string) {
		if detach.StartLocked(filepath.Join(cache, "observed", "native-refresh.lock"), "-test.run=^$") == nil {
			t.Error("a background refresh started during the reset")
		}
	})
	if !clearedData(cache) {
		t.Errorf("left %v", names(cache))
	}
}

// The record of a failed advice save has its own lock, since the state's lock is what it reports on.
func TestAdviceErrorRecordLockIsHeld(t *testing.T) {
	resetData(t, nil, func(cache string) {
		if unlock, ok := consent.TryCacheLock(filepath.Join(cache, "observed", "advice-save-error.lock")); ok {
			unlock()
			t.Error("the record's lock was free during the reset")
		}
	})
}

// A client that holds one of the locks stops the reset before the first removal; afterwards the lock
// is still the same file, so nobody can hold a second one beside a client that has it open.
func TestHeldDataLockStopsTheReset(t *testing.T) {
	for _, name := range dataLocks {
		t.Run(name, func(t *testing.T) {
			// Apply takes the profile's reader lock even for a data-only plan.
			// Give each case its own settings folder so only its data lock can block it.
			h := home(t)
			if err := os.MkdirAll(filepath.Dir(consent.Path()), 0o700); err != nil {
				t.Fatal(err)
			}
			data := filepath.Join(h, dataDir(t, h))
			state, lock := put(t, data, "state.json"), filepath.Join(data, "observed", name)
			if err := os.MkdirAll(filepath.Dir(lock), 0o700); err != nil {
				t.Fatal(err)
			}
			_, unlock, err := lockFile(lock)
			if err != nil {
				t.Fatal(err)
			}
			before, err := os.Stat(lock)
			if err != nil {
				t.Fatal(err)
			}
			plan := Plan{Items: []Item{{Kind: LocalData, Path: data}}}
			if removed, err := plan.Apply(nil); !errors.Is(err, consent.ErrBusy) || len(removed) != 0 || !exists(state) {
				t.Errorf("removed %v, %v", removed, err)
			}
			unlock()
			if _, err := plan.Apply(nil); err != nil {
				t.Fatal(err)
			}
			if after, err := os.Stat(lock); err != nil || !os.SameFile(before, after) {
				t.Errorf("not the same lock file after the reset: %v", err)
			}
			if !clearedData(data) {
				t.Errorf("left %v", names(data))
			}
		})
	}
}

// Data that was first saved after the list was made was not named: it stays, and so does the rest.
func TestNewDataAfterTheList(t *testing.T) {
	h := home(t)
	cache := filepath.Join(h, dataDir(t, h))
	put(t, cache, "state.json")
	apply(t)
	settings := put(t, h, ".config", "modelplan", "consent.json")
	plan, err := New()
	if err != nil || len(plan.Items) != 1 {
		t.Fatalf("%+v %v", plan, err)
	}
	if !history.ClaimPaceWarning(cache, "claude|weekly", time.Now().Add(time.Hour), time.Now()) {
		t.Fatal("the notice was not claimed")
	}
	if removed, err := plan.Apply(nil); err == nil || len(removed) != 0 || !exists(settings) {
		t.Errorf("removed %v, %v", removed, err)
	}
	apply(t)
	if !clearedData(cache) || exists(settings) {
		t.Errorf("left %v", names(cache))
	}
}

// A link with a lock's name is unlinked; its target is neither locked nor changed.
func TestLinkedDataLock(t *testing.T) {
	h := home(t)
	outside := put(t, h, "outside")
	cache := filepath.Join(h, dataDir(t, h))
	for _, name := range dataLocks {
		link(t, outside, filepath.Join(cache, "observed", name))
	}
	apply(t)
	if b, err := os.ReadFile(outside); err != nil || string(b) != "x" {
		t.Errorf("the target was changed: %q %v", b, err)
	}
	if !clearedData(cache) {
		t.Errorf("left %v", names(cache))
	}
}
