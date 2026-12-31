// SPDX-License-Identifier: MIT
package cleanreset

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"syscall"

	"github.com/modelplan/modelplan/cli/internal/profile"
)

// refreshLock is held by the detached refresh worker for its whole life (cmd/modelplan/native_refresh.go).
const refreshLock = "native-refresh.lock"

// dataLocks are the locks in the data folder's observed folder that a client can take without the
// reader lock (#2927). A reset holds each of them while it removes the data they guard, and keeps
// their files: clients find a lock by its path, so a removed file would let a client that has it open
// and a client that recreates it hold "the" lock at the same time. They carry no data, only how often
// a reset has cleared it (package resetmark). Every other lock there is taken under the reader lock.
var dataLocks = []string{
	refreshLock,
	"pace-warning.lock.flock",      // history.ClaimPaceWarnings
	"effort-suggestion.lock.flock", // history.ClaimEffortSuggestion, SetEffortSuggestion
	"advice.json.lock",             // advise.State.Save
	"advice-save-error.lock.flock", // the record of a failed advice save
	"reminder-reads.json.flock",    // quota.UpdateReminderReads
	"perf.flock",                   // project labels and the import's marks (package speed)
}

func observedDir(data string) string { return filepath.Join(data, "observed") }

// keptDataLock: name is one of dataLocks in dir. As with consent's locks, only a plain file is one.
func keptDataLock(dir, name string) bool {
	return slices.Contains(dataLocks, name) && plain(filepath.Join(dir, name), fs.FileMode.IsRegular)
}

func plain(path string, is func(fs.FileMode) bool) bool {
	info, err := os.Lstat(path)
	return err == nil && is(info.Mode())
}

func absent(path string) bool {
	_, err := os.Lstat(path)
	return errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ENOTDIR)
}

// onlyDataLocks: entry name of the data folder is the observed folder with nothing but kept locks,
// which is what a reset leaves.
func onlyDataLocks(data, name string) bool {
	dir := filepath.Join(data, name)
	if dir != observedDir(data) || !plain(dir, fs.FileMode.IsDir) {
		return false
	}
	entries, err := os.ReadDir(dir)
	return err == nil && len(entries) > 0 && !slices.ContainsFunc(entries, func(e os.DirEntry) bool { return !keptDataLock(dir, e.Name()) })
}

// clearData removes what the data folder holds, except the locks lockAll holds.
func (i Item) clearData() error {
	if !plain(i.Path, fs.FileMode.IsDir) {
		return remove(i.Path)
	}
	dir := observedDir(i.Path)
	err := removeEntries(i.Path, func(name string) bool {
		return name != filepath.Base(dir) && (!i.shared || knownCacheEntry(name))
	})
	return errors.Join(err, removeEntries(dir, func(name string) bool { return !keptDataLock(dir, name) }))
}

// lockAll keeps every writer of ModelPlan's state out. The refresh lock comes first, because its
// holder may still need the reader lock to finish; the others are taken inside a capture, so they
// come after the reader lock. All waits are bounded, and nothing is held after a failed one.
func (p Plan) lockAll() (_ func(), err error) {
	var held []func()
	release := func() {
		for _, unlock := range slices.Backward(held) {
			unlock()
		}
	}
	defer func() {
		if err != nil {
			release()
		}
	}()
	dir, err := p.lockedDir()
	if err != nil {
		return nil, err
	}
	var files []*os.File
	take := func(name string) error {
		path := filepath.Join(dir, name)
		// A link or folder with a lock's name is not the lock: it goes, and is never opened.
		if !absent(path) && !plain(path, fs.FileMode.IsRegular) {
			if err := remove(path); err != nil {
				return err
			}
		}
		f, unlock, err := lockFileWait(path)
		if err != nil {
			if name == refreshLock {
				return fmt.Errorf("a background refresh is still running; try again in a few minutes: %w", err)
			}
			return fmt.Errorf("%s: %w", path, err)
		}
		held, files = append(held, unlock), append(files, f)
		return nil
	}
	// A linked observed folder is unlinked, not entered. That is a removal, so it waits for the readers.
	entered := dir != "" && (absent(dir) || plain(dir, fs.FileMode.IsDir))
	names := dataLocks
	if entered {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return nil, err
		}
		if absent(filepath.Join(dir, refreshLock)) || plain(filepath.Join(dir, refreshLock), fs.FileMode.IsRegular) {
			if err := take(refreshLock); err != nil {
				return nil, err
			}
			names = names[1:]
		}
	}
	unlock, err := lockClients()
	if err != nil {
		return nil, err
	}
	held = append(held, unlock)
	if dir == "" {
		return release, nil
	}
	if !entered {
		if err := remove(dir); err != nil {
			return nil, err
		}
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return nil, err
		}
	}
	for _, name := range names {
		if err := take(name); err != nil {
			return nil, err
		}
	}
	if err := p.stillComplete(); err != nil {
		return nil, err
	}
	// Before the first removal, so a client that gives up waiting already sees the reset, and again
	// before the locks are free, for a client that began to wait during the removal.
	for _, f := range files {
		if err := clearMark(f); err != nil {
			return nil, err
		}
	}
	return func() {
		for _, f := range files {
			_ = clearMark(f) // it worked on the same open file above
		}
		release()
	}, nil
}

// lockedDir is the folder with dataLocks, or "" when there is no data folder to guard: as with the
// settings, the reset does not create one.
func (p Plan) lockedDir() (string, error) {
	if n := slices.IndexFunc(p.Items, func(i Item) bool { return i.Kind == LocalData }); n >= 0 {
		if !plain(p.Items[n].Path, fs.FileMode.IsDir) {
			return "", nil
		}
		return observedDir(p.Items[n].Path), nil
	}
	data, err := profile.CacheDir()
	if err != nil {
		return "", err
	}
	if data, err = filepath.Abs(data); err != nil {
		return "", err
	}
	if !plain(data, fs.FileMode.IsDir) || !plain(observedDir(data), fs.FileMode.IsDir) {
		return "", nil
	}
	return observedDir(data), nil
}

// stillComplete: a writer that finished after the list was made may have saved the first local data.
// It was not named, so it is not removed, and the reset must not report done beside it.
func (p Plan) stillComplete() error {
	if slices.ContainsFunc(p.Items, func(i Item) bool { return i.Kind == LocalData }) {
		return nil
	}
	now, err := New()
	if err != nil {
		return err
	}
	if n := slices.IndexFunc(now.Items, func(i Item) bool { return i.Kind == LocalData }); n >= 0 {
		return fmt.Errorf("%s: ModelPlan saved new data after the list was made; nothing was removed. Run the reset again", now.Items[n].Path)
	}
	return nil
}

// clearMark records in a held lock file that the data it guards was cleared (resetmark.Count).
func clearMark(f *os.File) error {
	info, err := f.Stat()
	if err != nil {
		return err
	}
	return f.Truncate(info.Size() + 1)
}
