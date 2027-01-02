// SPDX-License-Identifier: MIT
package cleanreset

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/history"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/store"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

func home(t *testing.T) string {
	t.Helper()
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_CACHE", "")
	h, _ := os.UserHomeDir()
	return h
}

// dataDir is the default data folder of this system, relative to home (~/Library/Caches on macOS).
func dataDir(t *testing.T, h string) string {
	t.Helper()
	base, err := os.UserCacheDir()
	if err != nil {
		t.Fatal(err)
	}
	rel, err := filepath.Rel(h, filepath.Join(base, "modelplan"))
	if err != nil || strings.HasPrefix(rel, "..") {
		t.Fatalf("the data folder is outside the test home: %s", base)
	}
	return rel
}

func put(t *testing.T, parts ...string) string {
	t.Helper()
	path := filepath.Join(parts...)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func link(t *testing.T, target, path string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, path); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
}

func exists(path string) bool { _, err := os.Lstat(path); return err == nil }

// clearedData: the data folder is gone, or holds only the lock files a reset keeps there.
func clearedData(dir string) bool {
	entries, _ := os.ReadDir(dir)
	return len(entries) == 0 || len(entries) == 1 && onlyDataLocks(dir, entries[0].Name())
}

// cleared: dir holds nothing but consent's lock files, or is gone.
func cleared(dir string) bool {
	entries, _ := os.ReadDir(dir)
	return !slices.ContainsFunc(entries, func(e os.DirEntry) bool {
		return e.Name() != "consent.json.lock" && e.Name() != "consent.json.readers.lock"
	})
}

func apply(t *testing.T) {
	t.Helper()
	plan, err := New()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := plan.Apply(nil); err != nil {
		t.Fatal(err)
	}
}

// A link inside ModelPlan's folders is unlinked; its target and the target's files stay.
func TestLinksInsideAreNotFollowed(t *testing.T) {
	h := home(t)
	outside := put(t, h, "outside", "deep", "file")
	single := put(t, h, "outside", "credentials.json")
	put(t, h, ".config", "modelplan", "consent.json")
	link(t, filepath.Join(h, "outside"), filepath.Join(h, ".config", "modelplan", "claude-code"))
	link(t, filepath.Join(h, "outside"), filepath.Join(h, dataDir(t, h), "observed"))
	link(t, single, filepath.Join(h, dataDir(t, h), "nested", "state.json"))
	apply(t)
	if !cleared(filepath.Join(h, ".config", "modelplan")) || !clearedData(filepath.Join(h, dataDir(t, h))) {
		t.Error("ModelPlan's folders are still there")
	}
	if !exists(outside) || !exists(single) {
		t.Error("a link was followed out of ModelPlan's state")
	}
}

// A place that is itself a link refuses the whole reset, also when it became one after the list.
func TestLinkedPlaceRefusesBeforeAnyRemoval(t *testing.T) {
	for _, place := range []string{".config/modelplan", "", ".cache/modelplan-codex"} {
		h := home(t)
		if place == "" {
			place = dataDir(t, h)
		}
		settings := put(t, h, ".config", "modelplan", "consent.json")
		put(t, h, dataDir(t, h), "state.json")
		put(t, h, ".cache", "modelplan-codex", "hook-ran")
		plan, err := New()
		if err != nil {
			t.Fatal(err)
		}
		moved := filepath.Join(h, "moved")
		if err := os.Rename(filepath.Join(h, place), moved); err != nil {
			t.Fatal(err)
		}
		link(t, moved, filepath.Join(h, place))
		if _, err := New(); !errors.Is(err, ErrLink) {
			t.Errorf("%s: listing: %v", place, err)
		}
		if removed, err := plan.Apply(nil); !errors.Is(err, ErrLink) || len(removed) != 0 {
			t.Errorf("%s: removed %v, %v", place, removed, err)
		}
		if entries, _ := os.ReadDir(moved); len(entries) != 1 || !exists(settings) {
			t.Errorf("%s: something was removed", place)
		}
	}
}

func TestChosenCacheAcceptsWriterOutput(t *testing.T) {
	cache := filepath.Join(home(t), "chosen")
	t.Setenv("MODELPLAN_CACHE", cache)
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	if err := st.PutCalendarRefusal([]byte("{}")); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(cache, "observed"), 0o700); err != nil {
		t.Fatal(err)
	}
	for _, ledger := range []string{history.Path(cache), history.PacePath(cache)} {
		if err := quota.WriteLedgerFeeds(quota.LedgerFeedsPath(ledger), []quota.LedgerFeed{{Readings: 1}}); err != nil {
			t.Fatal(err)
		}
	}
	// Interrupted writes and files left behind by earlier releases.
	const suffix = ".tmp-01234567-89ab-4def-8123-456789abcdef"
	hash := strings.Repeat("a", 64)
	for _, path := range []string{
		"desktop-notice-marks.json", ".desktop-notices-123", ".detected-tools-123",
		"state.json" + suffix, "objects/" + hash + ".json" + suffix,
		"releases/" + hash[:24] + "/manifest.json" + suffix,
		"observed/reader-attempts/claude-session.json", "observed/reader-attempts/minimax.json",
		"observed/deepseek-baseline.json", "observed/blackbox/ring.lock",
		"observed/readers/claude.json.lock", "observed/native.lock",
	} {
		put(t, cache, path)
	}
	foreign := put(t, cache, ".tmp-notes")
	if _, err := New(); !errors.Is(err, ErrForeign) || !exists(foreign) {
		t.Fatalf("foreign temporary file: %v", err)
	}
	if err := os.Remove(foreign); err != nil {
		t.Fatal(err)
	}
	apply(t)
	if !onlyDataLocks(cache, "observed") || exists(st.CalendarRefusalPath()) {
		t.Fatal("reset left writer output behind")
	}
}

// $MODELPLAN_CACHE may name any folder: foreign files refuse, and only known entries go.
func TestChosenDataFolder(t *testing.T) {
	h := home(t)
	chosen := filepath.Join(h, "chosen")
	t.Setenv("MODELPLAN_CACHE", chosen)
	put(t, chosen, "state.json")
	put(t, chosen, "observed", "cycles.json")
	hash := strings.Repeat("a", 64)
	put(t, chosen, "objects", hash+".json")
	put(t, chosen, "releases", hash[:24], "manifest.json")
	put(t, chosen, "releases", hash[:24], hash+".json")
	put(t, chosen, "diagnostics", "observe-decisions.json")
	// #4574: the app's running times and an interrupted write of them are ours too.
	put(t, chosen, "diagnostics", "app-runs.json")
	put(t, chosen, "diagnostics", ".speed-1234")
	put(t, chosen, "observed", "readers", "codex.json")
	put(t, chosen, "codexbar", "0.83.0", "CodexBarCLI")
	put(t, chosen, "read-schedule", "codex.read-before.json")
	put(t, chosen, "first-read", "codex.json")
	put(t, chosen, "reader-keys-v1.json")
	standard := put(t, h, dataDir(t, h), "state.json")
	settings := put(t, h, ".config", "modelplan", "consent.json")
	mine := put(t, chosen, "thesis.txt")
	if _, err := New(); !errors.Is(err, ErrForeign) || !strings.Contains(err.Error(), "thesis.txt") {
		t.Fatalf("foreign file: %v", err)
	}
	if err := os.Remove(mine); err != nil {
		t.Fatal(err)
	}
	finder := put(t, chosen, ".DS_Store")
	plan, err := New()
	if err != nil || !plan.HasSavedKeys() || plan.OtherCache != filepath.Dir(standard) {
		t.Fatalf("%+v %v", plan, err)
	}
	// A file that appears after the list was shown is not removed with it.
	mine = put(t, chosen, "thesis.txt")
	if _, err := plan.Apply(nil); !errors.Is(err, ErrForeign) || !exists(settings) || !exists(filepath.Join(chosen, "state.json")) {
		t.Fatalf("late foreign file: %v", err)
	}
	if err := os.Remove(mine); err != nil {
		t.Fatal(err)
	}
	apply(t)
	if entries, _ := os.ReadDir(chosen); len(entries) != 2 || !exists(finder) || !onlyDataLocks(chosen, "observed") || exists(settings) {
		t.Errorf("left %v", entries)
	}
	if !exists(standard) {
		t.Error("removed the data folder that is not in use")
	}
	t.Setenv("MODELPLAN_CACHE", h)
	if _, err := New(); !errors.Is(err, ErrForeign) {
		t.Errorf("the home folder as data folder: %v", err)
	}
}

// A reader that is committing a reading keeps the profile whole.
func TestBusyReaderRemovesNothing(t *testing.T) {
	h := home(t)
	settings, data := put(t, h, ".config", "modelplan", "consent.json"), put(t, h, dataDir(t, h), "state.json")
	unlock, err := consent.ReaderLock()
	if err != nil {
		t.Fatal(err)
	}
	defer unlock()
	plan, err := New()
	if err != nil {
		t.Fatal(err)
	}
	if removed, err := plan.Apply(nil); !errors.Is(err, consent.ErrBusy) || len(removed) != 0 || !exists(settings) || !exists(data) {
		t.Errorf("removed %v, %v", removed, err)
	}
}

// A reset keeps the identity of consent's lock files. A reader that waits through the reset is
// admitted only when everything is gone, and while it holds the lock no second reader gets one
// from a recreated file.
func TestLockFilesKeepTheirIdentity(t *testing.T) {
	h := home(t)
	old := goos
	goos = "darwin"
	defer func() { goos = old }()
	config := filepath.Join(h, ".config", "modelplan")
	settings, data := put(t, config, "consent.json"), put(t, h, dataDir(t, h), "state.json")
	put(t, h, "Library", "Preferences", "ai.modelplan.app.plist")
	locks := []string{put(t, config, "consent.json.lock"), put(t, config, "consent.json.readers.lock")}
	before := make([]os.FileInfo, len(locks))
	for n, lock := range locks {
		info, err := os.Stat(lock)
		if err != nil {
			t.Fatal(err)
		}
		before[n] = info
	}
	plan, err := New()
	if err != nil {
		t.Fatal(err)
	}
	if got := plan.Items[0].Contents; !slices.Equal(got, []string{"consent.json"}) {
		t.Errorf("the list names %v", got)
	}

	type admission struct {
		unlock func()
		err    error
		left   bool
	}
	admitted := make(chan admission, 1)
	if _, err := plan.Apply(func(string) error { // called in the middle of the removal
		if _, err := consent.ReaderLock(); !errors.Is(err, consent.ErrBusy) {
			t.Errorf("a reader was admitted during the reset: %v", err)
		}
		go func() {
			deadline := time.Now().Add(10 * time.Second)
			for {
				unlock, err := consent.ReaderLock()
				if err == nil || time.Now().After(deadline) {
					admitted <- admission{unlock, err, exists(settings) || exists(data)}
					return
				}
			}
		}()
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	reader := <-admitted
	if reader.err != nil {
		t.Fatal(reader.err)
	}
	defer reader.unlock()
	if reader.left {
		t.Error("the waiting reader was admitted before the removal finished")
	}
	if unlock, err := consent.ReaderLock(); err == nil {
		unlock()
		t.Error("two readers hold the reader lock at the same time")
	}
	for n, lock := range locks {
		if info, err := os.Stat(lock); err != nil || !os.SameFile(before[n], info) {
			t.Errorf("%s is not the same file after the reset: %v", filepath.Base(lock), err)
		}
	}
	if !cleared(config) {
		t.Error("settings were left")
	}
}

// grantedState writes a real store that allows reading Claude's local logs.
func grantedState(t *testing.T) string {
	t.Helper()
	if err := consent.Transaction(consent.Path(), func(s *consent.State) error {
		return consent.Set(s, "claude", true, "claude", "native", time.Now())
	}, nil); err != nil {
		t.Fatal(err)
	}
	return consent.Path()
}

// A permission change that loaded the old state before the reset cannot write it back afterwards.
func TestConsentChangeCannotOutliveTheReset(t *testing.T) {
	home(t)
	file := grantedState(t)
	plan, err := New()
	if err != nil {
		t.Fatal(err)
	}
	loaded, release, changed, reset := make(chan struct{}), make(chan struct{}), make(chan error, 1), make(chan error, 1)
	go func() {
		changed <- consent.Transaction(file, func(s *consent.State) error {
			if len(s.Tools) == 0 {
				return errors.New("the transaction did not load the old permissions")
			}
			close(loaded)
			<-release
			return nil
		}, nil)
	}()
	select {
	case <-loaded:
	case err := <-changed:
		t.Fatal(err)
	}
	go func() { _, err := plan.Apply(nil); reset <- err }()
	select {
	case err := <-reset:
		t.Errorf("the reset finished beside an open permission change: %v", err)
		close(release)
	case <-time.After(300 * time.Millisecond):
		close(release)
		if err := <-reset; err != nil {
			t.Error(err)
		}
	}
	if err := <-changed; err != nil {
		t.Error(err)
	}
	if exists(file) {
		t.Error("the old permissions came back after the reset")
	}
}

// A permission change that never ends stops the reset before the first removal, and one asked for
// during the reset starts from the first-run state.
func TestConsentChangeAroundTheReset(t *testing.T) {
	h := home(t)
	old := goos
	goos = "darwin"
	defer func() { goos = old }()
	file := grantedState(t)
	put(t, h, "Library", "Preferences", "ai.modelplan.app.plist")
	plan, err := New()
	if err != nil {
		t.Fatal(err)
	}
	_, unlock, err := lockFile(file + ".lock")
	if err != nil {
		t.Fatal(err)
	}
	removed, err := plan.Apply(nil)
	if !errors.Is(err, consent.ErrBusy) || len(removed) != 0 || !exists(file) {
		t.Errorf("beside a permission change: removed %v, %v", removed, err)
	}
	unlock()
	if unlock, err := consent.ReaderLock(); err != nil {
		t.Errorf("the refused reset kept the reader lock: %v", err)
	} else {
		unlock()
	}

	inherited := make(chan int, 1)
	if _, err := plan.Apply(func(string) error { // called in the middle of the removal
		if err := consent.Change(file, func(*consent.State) error { return nil }); err == nil {
			t.Error("a permission changed during the reset")
		}
		go func() {
			count := -1
			_ = consent.Transaction(file, func(s *consent.State) error { count = len(s.Tools); return consent.ErrUnchanged }, nil)
			inherited <- count
		}()
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if n := <-inherited; n != 0 {
		t.Errorf("a permission change after the reset found %d old tools", n)
	}
}

// A capture takes the reader lock, then the consent lock. The reset uses the same order, so it does
// not hold what the capture needs next while it waits for the capture to end.
func TestLockOrderIsTheCapturesOrder(t *testing.T) {
	home(t)
	file := grantedState(t)
	plan, err := New()
	if err != nil {
		t.Fatal(err)
	}
	state, err := consent.Load(file)
	if err != nil {
		t.Fatal(err)
	}
	unlock, err := consent.ReaderLock()
	if err != nil {
		t.Fatal(err)
	}
	reset := make(chan error, 1)
	go func() { _, err := plan.Apply(nil); reset <- err }()
	time.Sleep(200 * time.Millisecond)
	if err := consent.Publish(state.Fence(), func() error { return nil }); err != nil {
		t.Errorf("the waiting reset blocks a capture that is saving: %v", err)
	}
	unlock()
	if err := <-reset; err != nil || exists(file) {
		t.Errorf("the reset after the capture: %v", err)
	}
}

// What an earlier reset left (the lock files) is nothing to remove, but still keeps readers out
// while data is removed.
func TestOnlyLockFilesLeft(t *testing.T) {
	h := home(t)
	config := filepath.Join(h, ".config", "modelplan")
	put(t, config, "consent.json.readers.lock")
	if plan, err := New(); err != nil || len(plan.Items) != 0 {
		t.Fatalf("%+v %v", plan, err)
	}
	data := put(t, h, dataDir(t, h), "state.json")
	plan, err := New()
	if err != nil || len(plan.Items) != 1 {
		t.Fatalf("%+v %v", plan, err)
	}
	unlock, err := consent.ReaderLock()
	if err != nil {
		t.Fatal(err)
	}
	removed, err := plan.Apply(nil)
	unlock()
	if !errors.Is(err, consent.ErrBusy) || len(removed) != 0 || !exists(data) {
		t.Errorf("beside a reader: removed %v, %v", removed, err)
	}
	apply(t)
	if exists(data) || !exists(filepath.Join(config, "consent.json.readers.lock")) {
		t.Error("reset must clear the data and keep the reader lock")
	}
}

func TestChosenDataFolderRefusesForeignContents(t *testing.T) {
	for _, path := range []string{
		"releases/0123456789abcdef01234567/archive.zip", "releases/manifest.json",
		"objects/notes.json", "diagnostics/notes.json", "observed/notes.json",
		"observed/readers/notes.json", "codexbar/1.2.3/archive.zip",
		"read-schedule/notes.json", "first-read/notes.json", "state.json/notes.txt",
		"observed/history-claude-other.lock.flock", "observed/history-claude-projection.lock.flock.bak",
		"observed/history-qwen.lock.flock", "observed/history-opencodego.lock.flock",
	} {
		t.Run(path, func(t *testing.T) {
			h := home(t)
			cache := filepath.Join(h, "chosen")
			t.Setenv("MODELPLAN_CACHE", cache)
			settings := put(t, h, ".config", "modelplan", "consent.json")
			state := put(t, cache, "detected-tools.json")
			plan, err := New()
			if err != nil {
				t.Fatal(err)
			}
			foreign := put(t, cache, path)
			if _, err := New(); !errors.Is(err, ErrForeign) {
				t.Errorf("preview: %v", err)
			}
			if removed, err := plan.Apply(nil); !errors.Is(err, ErrForeign) || len(removed) != 0 {
				t.Errorf("reset removed %v: %v", removed, err)
			}
			if !exists(settings) || !exists(state) || !exists(foreign) {
				t.Error("reset removed files from a refused profile")
			}
		})
	}
}

func TestLinkedConsentLocksRefuseReset(t *testing.T) {
	for _, suffix := range []string{".lock", ".readers.lock"} {
		for _, kind := range []string{"dangling", "existing"} {
			t.Run(suffix+"/"+kind, func(t *testing.T) {
				h := home(t)
				data := put(t, h, dataDir(t, h), "state.json")
				settings := put(t, h, ".config", "modelplan", "consent.json")
				plan, err := New()
				if err != nil {
					t.Fatal(err)
				}
				target := filepath.Join(h, "outside")
				if kind == "existing" {
					// A followed link would contend with this lock and report busy.
					_, unlock, err := lockFile(target)
					if err != nil {
						t.Fatal(err)
					}
					defer unlock()
				}
				path := settings + suffix
				link(t, target, path)
				if _, err := New(); !errors.Is(err, ErrLink) || !strings.Contains(err.Error(), path) {
					t.Errorf("preview: %v", err)
				}
				if removed, err := plan.Apply(nil); !errors.Is(err, ErrLink) || len(removed) != 0 {
					t.Errorf("reset removed %v: %v", removed, err)
				}
				// Exercise the open itself, as if the link appeared after inspection.
				if unlock, err := lockClients(); !errors.Is(err, ErrLink) {
					if unlock != nil {
						unlock()
					}
					t.Errorf("locking: %v", err)
				}
				if !exists(settings) || !exists(data) || !exists(path) || exists(target) != (kind == "existing") {
					t.Error("reset changed the profile or the link target")
				}
			})
		}
	}
}

// The Mac app's places, and only those that carry ModelPlan's name or identifiers.
func TestMacAppPlaces(t *testing.T) {
	h := home(t)
	old := goos
	goos = "darwin"
	defer func() { goos = old }()
	library := filepath.Join(h, "Library")
	var gone, kept []string
	for _, f := range []string{"Application Support/ModelPlan/settings.json", "Application Support/ModelPlan/Native/settings-v1.json", "Logs/ModelPlan/engine.log",
		"Caches/ai.modelplan.app/x", "Preferences/ai.modelplan.app.plist", "Preferences/org.modelplan.community.swift.scaffold.plist"} {
		gone = append(gone, put(t, library, f))
	}
	for _, f := range []string{"Application Support/Cursor/state.vscdb", "Preferences/com.example.plist", "Caches/com.example/x", "Keychains/login.keychain-db"} {
		kept = append(kept, put(t, library, f))
	}
	plan, err := New()
	if err != nil {
		t.Fatal(err)
	}
	var emptied []string
	if _, err := plan.Apply(func(p string) error { emptied = append(emptied, filepath.Base(p)); return nil }); err != nil {
		t.Fatal(err)
	}
	if want := []string{"ai.modelplan.app.plist", "org.modelplan.community.swift.scaffold.plist"}; !slices.Equal(emptied, want) {
		t.Errorf("cleared %v", emptied)
	}
	for _, f := range gone {
		if exists(f) {
			t.Errorf("left %s", f)
		}
	}
	for _, f := range kept {
		if !exists(f) {
			t.Errorf("removed %s", f)
		}
	}
}

func TestSeparateNodeSetting(t *testing.T) {
	h := home(t)
	x := filepath.Join(h, "xdg")
	t.Setenv("XDG_CONFIG_HOME", x)
	pin, other := put(t, x, "modelplan", "runtime.json"), put(t, x, "other", "runtime.json")
	apply(t)
	if exists(pin) || !exists(other) {
		t.Error("the Node setting was not removed alone")
	}
}

// The exact places, in order, for each way a profile can be selected. A place added, lost or
// moved to another folder fails here.
func TestExactPlacesOfEachProfile(t *testing.T) {
	h := home(t)
	old := goos
	defer func() { goos = old }()
	root, chosen, moved, xdg := t.TempDir(), filepath.Join(h, "chosen"), filepath.Join(h, "moved-cache"), filepath.Join(h, "xdg")
	standard := filepath.Join(h, dataDir(t, h))
	library := filepath.Join(h, "Library")
	settings, plugins := filepath.Join(h, ".config", "modelplan"), []string{
		"claude_plugin_state " + filepath.Join(h, ".cache", "modelplan-claude-code"),
		"codex_plugin_state " + filepath.Join(h, ".cache", "modelplan-codex")}
	mac := []string{
		"app_settings " + filepath.Join(library, "Application Support", "ModelPlan"),
		"app_logs " + filepath.Join(library, "Logs", "ModelPlan"),
		"app_cache " + filepath.Join(library, "Caches", "ai.modelplan.app"),
		"app_preferences " + filepath.Join(library, "Preferences", "ai.modelplan.app.plist"),
		"app_cache " + filepath.Join(library, "Caches", "org.modelplan.community.swift.scaffold"),
		"app_preferences " + filepath.Join(library, "Preferences", "org.modelplan.community.swift.scaffold.plist")}
	inRoot := []string{
		"settings " + filepath.Join(root, "engine", "config"),
		"local_data " + filepath.Join(root, "engine", "cache"),
		"app_settings " + filepath.Join(root, "app", "Application Support", "ModelPlan"),
		"app_logs " + filepath.Join(root, "app", "Logs", "ModelPlan"),
		"app_cache " + filepath.Join(root, "app", "Caches")}
	put(t, standard, "state.json")

	for _, tc := range []struct {
		name, goos string
		env        map[string]string
		want       []string
		other      string
		shared     bool
	}{
		{"default", "linux", nil, slices.Concat([]string{"settings " + settings, "local_data " + standard}, plugins), "", false},
		{"default with the Mac app", "darwin", nil, slices.Concat([]string{"settings " + settings, "local_data " + standard}, plugins, mac), "", false},
		{"chosen data folder", "linux", map[string]string{"MODELPLAN_CACHE": chosen}, slices.Concat([]string{"settings " + settings, "local_data " + chosen}, plugins), standard, true},
		{"default folder named explicitly", "linux", map[string]string{"MODELPLAN_CACHE": standard}, slices.Concat([]string{"settings " + settings, "local_data " + standard}, plugins), "", false},
		{"separate config home", "linux", map[string]string{"XDG_CONFIG_HOME": xdg}, slices.Concat([]string{"settings " + settings, "local_data " + standard, "node_setting " + filepath.Join(xdg, "modelplan", "runtime.json")}, plugins), "", false},
		{"profile root", "darwin", map[string]string{"MODELPLAN_PROFILE_ROOT": root, "MODELPLAN_CACHE": chosen, "XDG_CONFIG_HOME": xdg}, inRoot, "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			goos = tc.goos
			for k, v := range tc.env {
				t.Setenv(k, v)
			}
			items, other, err := places(h)
			if err != nil {
				t.Fatal(err)
			}
			got := []string{}
			for _, i := range items {
				got = append(got, string(i.Kind)+" "+i.Path)
				if i.shared != (tc.shared && i.Kind == LocalData) {
					t.Errorf("%s: shared = %v", i.Path, i.shared)
				}
			}
			if !slices.Equal(got, tc.want) || other != tc.other {
				t.Errorf("places:\n%s\nwant:\n%s\nother data folder %q, want %q", strings.Join(got, "\n"), strings.Join(tc.want, "\n"), other, tc.other)
			}
		})
	}

	// Where the system lets the user cache folder move, the default data folder moves with it.
	t.Setenv("XDG_CACHE_HOME", moved)
	if dataDir(t, h) != "moved-cache/modelplan" {
		return
	}
	put(t, moved, "modelplan", "state.json")
	goos = "linux"
	apply(t)
	if !clearedData(filepath.Join(moved, "modelplan")) || !exists(filepath.Join(standard, "state.json")) {
		t.Error("the reset did not follow the user cache folder")
	}
}

// Switching the profile between two resets: each removes its own profile only, and a data folder
// that is a link is refused in one profile without affecting the other.
func TestResetAfterAChangedProfile(t *testing.T) {
	h := home(t)
	outside := put(t, h, "outside", "state.json")
	link(t, filepath.Dir(outside), filepath.Join(h, dataDir(t, h)))
	settings := put(t, h, ".config", "modelplan", "consent.json")
	if _, err := New(); !errors.Is(err, ErrLink) {
		t.Fatalf("linked default data folder: %v", err)
	}

	root := t.TempDir()
	put(t, root, "engine", "config", "consent.json")
	put(t, root, "engine", "cache", "state.json")
	t.Setenv("MODELPLAN_PROFILE_ROOT", root)
	apply(t)
	if !cleared(filepath.Join(root, "engine", "config")) || !clearedData(filepath.Join(root, "engine", "cache")) || !exists(settings) {
		t.Fatal("the reset did not stay in the selected profile")
	}
	link(t, filepath.Dir(outside), filepath.Join(root, "engine", "cache"))
	if _, err := New(); err == nil {
		t.Error("a linked store in the profile root was accepted")
	}
	if err := os.Unsetenv("MODELPLAN_PROFILE_ROOT"); err != nil { // t.Setenv restores it
		t.Fatal(err)
	}

	// The linked default folder is not in use here: it is named as kept and not entered.
	chosen := filepath.Join(h, "chosen")
	put(t, chosen, "state.json")
	t.Setenv("MODELPLAN_CACHE", chosen)
	plan, err := New()
	if err != nil || plan.OtherCache != filepath.Join(h, dataDir(t, h)) {
		t.Fatalf("%+v %v", plan, err)
	}
	apply(t)
	if !clearedData(chosen) || exists(settings) || !exists(outside) || !exists(plan.OtherCache) {
		t.Error("the reset removed something else than it named")
	}
}

// What ModelPlan's own writers leave in a chosen data folder does not stop its reset.
func TestChosenDataFolderAcceptsItsOwnRecords(t *testing.T) {
	for name, write := range map[string]func(*testing.T, string){
		"a pasted key and the record of its provider": func(t *testing.T, cache string) {
			if err := quota.SetManualKey(cache, "zai", "synthetic-key", "global"); err != nil {
				t.Fatal(err)
			}
		},
		"acknowledged reminders": func(t *testing.T, cache string) {
			store, err := consent.EnsureStore(consent.Path())
			if err != nil {
				t.Fatal(err)
			}
			err = quota.UpdateReminderReads(cache, store.Fence(), func([]quota.ReminderRead) []quota.ReminderRead {
				return []quota.ReminderRead{{Tool: "codex", Ref: "0123456789abcdef", Window: "weekly", Severity: "critical"}}
			})
			if err != nil {
				t.Fatal(err)
			}
		},
		"the local history of Claude's sessions": func(t *testing.T, cache string) {
			access := localusage.HistoryAccess{Allowed: true, ProfileRef: strings.Repeat("b", 64), Key: []byte(strings.Repeat("k", 32))}
			keep := func(_ context.Context, s localusage.ProjectionState, _ localusage.ProjectionBatch) (localusage.ProjectionState, error) {
				return s, nil
			}
			localusage.RefreshProjection(context.Background(), "claude", t.TempDir(), cache, access, time.Now(), keep)
			for _, pattern := range []string{"history-claude-projection-gate-v1.json", "history-v1-claude-projection-*.json"} {
				if written, _ := filepath.Glob(filepath.Join(cache, "observed", pattern)); len(written) != 1 {
					t.Fatalf("the reader did not write %s", pattern)
				}
			}
			put(t, cache, "observed", "history-claude-projection.lock") // left by a stopped refresh
		},
		"local history locks": func(t *testing.T, cache string) {
			for _, name := range []string{"history-amp.lock.flock", "history-antigravity.lock.flock",
				"history-opencode.lock.flock", "qwen-usage.lock.flock"} {
				put(t, cache, "observed", name)
			}
		},
		// The installer unpacks every file of the helper's archive (quota/codexbar_test.go).
		"the helper's version file": func(t *testing.T, cache string) {
			put(t, cache, "codexbar", "0.83.0", "CodexBarCLI")
			put(t, cache, "codexbar", "0.83.0", "VERSION")
		},
	} {
		t.Run(name, func(t *testing.T) {
			h := home(t)
			cache := filepath.Join(h, "chosen")
			t.Setenv("MODELPLAN_CACHE", cache)
			write(t, cache)
			for _, other := range []string{
				"codexbar/VERSION", "codexbar/0.83.0/VERSION.txt", "observed/manual-key-providers.json.bak",
				"observed/history-claude-other.lock", "observed/history-v1-claude-projection-notes.json",
				"observed/reminder-reads.json.bak", "observed/reminder-reads.json.flock.bak",
			} {
				path := put(t, cache, other)
				if _, err := New(); !errors.Is(err, ErrForeign) || !exists(path) {
					t.Fatalf("%s: %v", other, err)
				}
				if err := os.Remove(path); err != nil {
					t.Fatal(err)
				}
			}
			apply(t)
			if !clearedData(cache) {
				t.Error("the data folder was not cleared")
			}
		})
	}
}
