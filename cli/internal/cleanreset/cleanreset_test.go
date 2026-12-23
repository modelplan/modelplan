// SPDX-License-Identifier: MIT
package cleanreset

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/consent"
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
	if exists(filepath.Join(h, ".config", "modelplan")) || exists(filepath.Join(h, dataDir(t, h))) {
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

// $MODELPLAN_CACHE may name any folder: foreign files refuse, and only known entries go.
func TestChosenDataFolder(t *testing.T) {
	h := home(t)
	chosen := filepath.Join(h, "chosen")
	t.Setenv("MODELPLAN_CACHE", chosen)
	put(t, chosen, "state.json")
	put(t, chosen, "observed", "cycles.json")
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
	if entries, _ := os.ReadDir(chosen); len(entries) != 1 || !exists(finder) || exists(settings) {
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
	var cleared []string
	if _, err := plan.Apply(func(p string) error { cleared = append(cleared, filepath.Base(p)); return nil }); err != nil {
		t.Fatal(err)
	}
	if want := []string{"ai.modelplan.app.plist", "org.modelplan.community.swift.scaffold.plist"}; !slices.Equal(cleared, want) {
		t.Errorf("cleared %v", cleared)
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
	if exists(filepath.Join(moved, "modelplan")) || !exists(filepath.Join(standard, "state.json")) {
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
	if exists(filepath.Join(root, "engine", "config")) || exists(filepath.Join(root, "engine", "cache")) || !exists(settings) {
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
	if exists(chosen) || exists(settings) || !exists(outside) || !exists(plan.OtherCache) {
		t.Error("the reset removed something else than it named")
	}
}
