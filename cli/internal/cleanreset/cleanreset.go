// SPDX-License-Identifier: MIT

// Package cleanreset returns the profile in force to its first-run state (#2846). New lists every
// place that holds ModelPlan's own state, with what is in it, and changes nothing; Apply removes
// exactly those places.
//
// Rules:
//   - Only places ModelPlan itself writes are listed. Tool data (~/.claude, ~/.codex …), the
//     ModelPlan programs and the plugins are never listed.
//   - A place that is itself a symbolic link refuses the whole reset before anything is removed.
//     A link found inside a place is unlinked; what it points to is never opened or removed.
//   - $MODELPLAN_CACHE can name any folder, so there only entries ModelPlan is known to write are
//     removed, and a folder that holds anything else refuses the reset.
//   - The consent store goes first, under the reader lock, so no reader can save a reading into a
//     half-reset profile, and an interrupted reset leaves no permission behind.
//   - A lock file that a client can hold without the reader lock is held and stays (datalocks.go).
package cleanreset

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/historysource"
	"github.com/modelplan/modelplan/cli/internal/profile"
	"github.com/modelplan/modelplan/cli/internal/providerdesc"
)

// Kind is the stable name of a place.
type Kind string

const (
	Settings     Kind = "settings"
	LocalData    Kind = "local_data"
	NodeSetting  Kind = "node_setting"
	ClaudePlugin Kind = "claude_plugin_state"
	CodexPlugin  Kind = "codex_plugin_state"
	AppSettings  Kind = "app_settings"
	AppLogs      Kind = "app_logs"
	AppCache     Kind = "app_cache"
	AppDefaults  Kind = "app_preferences"
)

// Item is one existing place a reset removes. Contents are its top-level names.
type Item struct {
	Kind     Kind     `json:"kind"`
	Path     string   `json:"path"`
	Contents []string `json:"contents,omitempty"`
	Files    int      `json:"files"`
	Bytes    int64    `json:"bytes"`

	// shared: the folder was chosen by the user, so only known entries go.
	shared bool
}

// Plan is what a reset would remove, in order.
type Plan struct {
	Items []Item
	// OtherCache is the default data folder when $MODELPLAN_CACHE selects another one. It is not
	// part of the profile in force, so it is reported and left alone.
	OtherCache string
}

var (
	ErrLink    = errors.New("is a symbolic link; nothing was removed. Remove the link, or point ModelPlan at the real folder")
	ErrForeign = errors.New("holds files ModelPlan does not write; nothing was removed")
)

// BundleIDs are the Mac app's identifiers: the current one and the one from before the rename
// (LegacyAppNotice.swift). Both apps share the settings folder.
var BundleIDs = []string{"ai.modelplan.app", "org.modelplan.community.swift.scaffold"}

// Only these directories can contain ModelPlan data. A file name never admits a subtree.
var cacheDirs = []string{"objects", "releases", "diagnostics", "first-read", "read-schedule", "codexbar", "observed"}
var cacheFiles = []string{
	"state.json", "sync.lock", "detected-tools.json", "reader-keys-v1.json",
	"calendar-refusal.json", "desktop-notice-marks.json",
}

// Go uses os.CreateTemp. The Codex disk adapter appends a UUID to the destination.
var rootTemp = regexp.MustCompile(`^\.(tmp|keys|detected-tools|desktop-notices)-[0-9]+$`)
var nodeTemp = regexp.MustCompile(`\.tmp-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

func knownCacheEntry(name string) bool {
	return slices.Contains(cacheDirs, name) || slices.Contains(cacheFiles, name) ||
		rootTemp.MatchString(name) || nodeTemp.ReplaceAllString(name, "") == "state.json"
}

// Publication IDs and hashes have the shapes checked by publication/sync.go.
// Interrupted atomic writes leave a decimal suffix from os.CreateTemp.
var (
	publicationDir = regexp.MustCompile(`^releases/[0-9a-f]{24}$`)
	objectFile     = regexp.MustCompile(`^[0-9a-f]{64}\.json$`)
	helperDir      = regexp.MustCompile(`^codexbar/([0-9]+\.[0-9]+\.[0-9]+|\.fetch-[0-9]+)$`)
	temporaryFile  = regexp.MustCompile(`^\.tmp-[0-9]+$`)
	cacheTools     = providerdesc.All().Providers
)

var observedFiles = []string{
	"cycles-feeds.json", "pace-feeds.json",
	// Older builds left marker files before the switch to persistent flock files.
	"native.lock", "codexbar.lock", "codex-account.lock", "subscriptions.lock",
	"pace.lock", "cycles.lock", "speed.lock", "perf.lock",
	"pace-warning.lock", "effort-suggestion.lock", "advice-save-error.lock",
	"deepseek-baseline.json",
	"cycles.json", "pace.json", "pace-warning.json", "effort-suggestion.json", "advice.json", "advice-save-error.json",
	"speed.json", "perf.json", "imported.json", "daily-long.json", "cleared.json", "accounting.json.gz", "import-subagents.json.gz",
	"project-key", "project-worktrees.json", "project-roots.json", "manual-key-generations.json",
	"native.json", "codexbar.json", "codex-account.json", "codex-cli.json", "claude-code.json", "subscriptions.json",
	"manual-key-providers.json", "reminder-reads.json",
	"observe-decisions.json", "zcode-login.json", "zcode-provider-keyless.json", "zai-deferred.json",
	"zai-refused-keys.json", "x-subscription-attempt.json", "amp-v1.json", "antigravity-v1.json",
	"copilot-v1.json", "kimi-attempt-v1.json", "zai-config-v1.json", "qwen-usage-gate-v1.json",
	"amp.lock", "antigravity.lock", "copilot.lock", "zai.lock", "qwen-usage.lock", "blackbox.lock",
	"native.lock.flock", "codexbar.lock.flock", "codex-account.lock.flock", "subscriptions.lock.flock",
	"pace.lock.flock", "cycles.lock.flock", "speed.flock",
	"qwen-usage.lock.flock", "history-opencode.lock.flock",
}

var observedVariable = regexp.MustCompile(`^(qwen-usage-v1-[0-9a-f]{64}\.json|\.(tmp|cycles|speed|advice|advice-error|history|qwen-usage|keys)-[0-9]+)$`)
var blackboxFile = regexp.MustCompile(`^(enabled|last\.json|daily-health\.json|rounds-[0-9]{8}\.jsonl|preview-[0-9a-f]{16}\.json|\.tmp-[0-9]+)$`)
var diagnosticsTemp = regexp.MustCompile(`^\.(tmp-observe|speed)-[0-9]+$`)
var keychainTemp = regexp.MustCompile(`^\.keychain-state-[0-9]+$`)

func knownCachePath(path string, mode fs.FileMode) bool {
	path = filepath.ToSlash(path)
	if mode.IsDir() {
		switch path {
		case "observed/readers", "observed/reader-attempts", "observed/keychain", "observed/blackbox":
			return true
		}
		return slices.Contains(cacheDirs, path) || publicationDir.MatchString(path) || helperDir.MatchString(path)
	}
	if !mode.IsRegular() {
		return false
	}
	dir, name := filepath.ToSlash(filepath.Dir(path)), filepath.Base(path)
	switch dir {
	case ".":
		return knownCacheEntry(name) && !slices.Contains(cacheDirs, name)
	case "objects":
		return objectFile.MatchString(nodeTemp.ReplaceAllString(name, "")) || temporaryFile.MatchString(name)
	case "diagnostics":
		return name == "observe-decisions.json" || name == "app-runs.json" || diagnosticsTemp.MatchString(name)
	case "codexbar":
		return name == "fetch-result" || temporaryFile.MatchString(name)
	case "observed/keychain":
		return name == "claude-code.json" || name == "claude-code.json.lock" || keychainTemp.MatchString(name)
	case "observed/blackbox":
		return name == "ring.lock" || blackboxFile.MatchString(name)
	case "observed":
		// Claude's session history has a name of its own (localusage/projection.go).
		if slices.Contains(dataLocks, name) || slices.Contains(observedFiles, name) || observedVariable.MatchString(name) || historyRecord("claude-projection", name) {
			return true
		}
	case "first-read", "read-schedule", "observed/readers", "observed/reader-attempts":
		if temporaryFile.MatchString(name) {
			return true
		}
	default:
		if publicationDir.MatchString(dir) {
			dest := nodeTemp.ReplaceAllString(name, "")
			return dest == "manifest.json" || objectFile.MatchString(dest) || temporaryFile.MatchString(name)
		}
		return helperDir.MatchString(dir) && (name == "CodexBarCLI" || name == "VERSION")
	}
	return knownToolFile(dir, name)
}

func knownToolFile(dir, name string) bool {
	if dir == "observed/reader-attempts" && name == "claude-session.json" {
		return true
	}
	for _, tool := range cacheTools {
		id := tool.ID
		switch dir {
		case "first-read", "observed/reader-attempts":
			if name == id+".json" {
				return true
			}
		case "read-schedule":
			if name == id+".json" || name == id+".read-before.json" {
				return true
			}
		case "observed/readers":
			if name == id+".json" || name == id+".json.lock" || name == id+".json.lock.flock" {
				return true
			}
		case "observed":
			if historyRecord(id, name) {
				return true
			}
		}
	}
	return false
}

// historyRecord: the gate, lock and checkpoint of one local history reader (localusage).
func historyRecord(tool, name string) bool {
	if name == "history-"+tool+".lock.flock" {
		// Qwen and OpenCode have their own lock names in observedFiles.
		spec, ok := historysource.Lookup(tool)
		return tool == "claude-projection" || ok && spec.Storage == "counts" && tool != "qwen"
	}
	hash, checkpoint := strings.CutPrefix(name, "history-v1-"+tool+"-")
	return name == "history-"+tool+"-gate-v1.json" || name == "history-"+tool+".lock" || checkpoint && objectFile.MatchString(hash)
}

func consentLock(name string) bool {
	base := filepath.Base(consent.Path())
	return name == base+".lock" || name == base+".readers.lock"
}

// lockClients keeps readers and every change of a permission out while a reset removes: a consent
// transaction loads consent.json, then writes it whole, so one that overlapped a reset would bring the
// erased permissions back. The order is the one a capture uses (consent.LocalWriteUnder): the reader
// lock, then the consent lock. Both waits are bounded, and nothing is held after a failed one.
// Without a settings folder there is no permission to erase and no lock to share, and the reset does
// not create one.
func lockClients() (func(), error) {
	dir := filepath.Dir(consent.Path())
	info, err := os.Lstat(dir)
	if errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ENOTDIR) {
		return func() {}, nil
	}
	if err != nil {
		return nil, err
	}
	if info.Mode()&fs.ModeSymlink != 0 {
		return nil, fmt.Errorf("%s %w", dir, ErrLink)
	}
	unlockReaders, err := consent.ReaderLockWait()
	if err != nil {
		return nil, lockError(consent.Path()+".readers.lock", err)
	}
	_, unlockConsent, err := lockFileWait(consent.Path() + ".lock")
	if err != nil {
		unlockReaders()
		return nil, lockError(consent.Path()+".lock", err)
	}
	return func() { unlockConsent(); unlockReaders() }, nil
}

// A lock can be replaced after inspection. O_NOFOLLOW also protects the open itself.
func lockError(path string, err error) error {
	if errors.Is(err, syscall.ELOOP) || plain(path, func(mode fs.FileMode) bool { return mode&fs.ModeSymlink != 0 }) {
		return fmt.Errorf("%s %w", path, ErrLink)
	}
	return err
}

// lockFileWait waits as long as a consent transaction does.
func lockFileWait(path string) (*os.File, func(), error) {
	deadline := time.Now().Add(2 * time.Second)
	for {
		f, unlock, err := lockFile(path)
		if err == nil || !errors.Is(err, consent.ErrBusy) || time.Now().After(deadline) {
			return f, unlock, err
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// goos is a test seam for the Mac app's places.
var goos = runtime.GOOS

func places(home string) (items []Item, otherCache string, err error) {
	cache, err := profile.CacheDir()
	if err != nil {
		return nil, "", err
	}
	if cache, err = filepath.Abs(cache); err != nil {
		return nil, "", err
	}
	config := profile.ConfigDir(home)
	items = []Item{{Kind: Settings, Path: config}}
	if root := profile.Root(); root != "" {
		app := filepath.Join(root, "app")
		return append(items,
			Item{Kind: LocalData, Path: cache},
			Item{Kind: AppSettings, Path: filepath.Join(app, "Application Support", "ModelPlan")},
			Item{Kind: AppLogs, Path: filepath.Join(app, "Logs", "ModelPlan")},
			Item{Kind: AppCache, Path: filepath.Join(app, "Caches")}), "", nil
	}
	data := Item{Kind: LocalData, Path: cache}
	if os.Getenv("MODELPLAN_CACHE") != "" {
		standard, standardErr := profile.DefaultCacheDir()
		if standardErr != nil || standard != cache {
			data.shared = true
			if standardErr == nil {
				if _, err := os.Lstat(standard); err == nil {
					otherCache = standard
				}
			}
		}
	}
	items = append(items, data)
	// The former Codex plugin launcher stored its Node setting under $XDG_CONFIG_HOME.
	if x := os.Getenv("XDG_CONFIG_HOME"); filepath.IsAbs(x) && filepath.Join(x, "modelplan") != config {
		items = append(items, Item{Kind: NodeSetting, Path: filepath.Join(x, "modelplan", "runtime.json")})
	}
	items = append(items,
		Item{Kind: ClaudePlugin, Path: filepath.Join(home, ".cache", "modelplan-claude-code")},
		Item{Kind: CodexPlugin, Path: filepath.Join(home, ".cache", "modelplan-codex")})
	if goos == "darwin" {
		library := filepath.Join(home, "Library")
		items = append(items,
			Item{Kind: AppSettings, Path: filepath.Join(library, "Application Support", "ModelPlan")},
			Item{Kind: AppLogs, Path: filepath.Join(library, "Logs", "ModelPlan")})
		for _, id := range BundleIDs {
			items = append(items,
				Item{Kind: AppCache, Path: filepath.Join(library, "Caches", id)},
				Item{Kind: AppDefaults, Path: filepath.Join(library, "Preferences", id+".plist")})
		}
	}
	return items, otherCache, nil
}

// New lists what a reset of the profile in force would remove. It writes nothing. An unusable place
// (a link, or a chosen folder with foreign files) is an error: a reset is all or nothing.
func New() (Plan, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return Plan{}, err
	}
	if !filepath.IsAbs(home) {
		return Plan{}, errors.New("the home folder is not an absolute path")
	}
	all, other, err := places(home)
	if err != nil {
		return Plan{}, err
	}
	plan := Plan{Items: []Item{}, OtherCache: other}
	for _, item := range all {
		exists, err := item.inspect()
		if err != nil {
			return Plan{}, err
		}
		if exists {
			plan.Items = append(plan.Items, item)
		}
	}
	return plan, nil
}

// inspect fills in the contents. It reports whether there is anything to remove.
func (i *Item) inspect() (bool, error) {
	// The Node setting's folder is ModelPlan's too, so a link there also leads out of its state.
	if i.Kind == NodeSetting {
		if info, err := os.Lstat(filepath.Dir(i.Path)); err == nil && info.Mode()&fs.ModeSymlink != 0 {
			return false, fmt.Errorf("%s %w", filepath.Dir(i.Path), ErrLink)
		}
	}
	info, err := os.Lstat(i.Path)
	// A missing place, or one below a file, has nothing to remove.
	if errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ENOTDIR) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if info.Mode()&fs.ModeSymlink != 0 {
		return false, fmt.Errorf("%s %w", i.Path, ErrLink)
	}
	if !info.IsDir() {
		if i.shared {
			return false, fmt.Errorf("%s %w", i.Path, ErrForeign)
		}
		i.Files, i.Bytes = 1, info.Size()
		return true, nil
	}
	entries, err := os.ReadDir(i.Path)
	if err != nil {
		return false, err
	}
	var foreign []string
	kept := false
	for _, e := range entries {
		switch {
		case i.Kind == Settings && consentLock(e.Name()):
			path := filepath.Join(i.Path, e.Name())
			info, err := os.Lstat(path)
			if err != nil {
				return false, err
			}
			if info.Mode()&fs.ModeSymlink != 0 {
				return false, fmt.Errorf("%s %w", path, ErrLink)
			}
			if !info.Mode().IsRegular() {
				return false, fmt.Errorf("%s %w", path, ErrForeign)
			}
		case i.Kind == LocalData && onlyDataLocks(i.Path, e.Name()):
			kept = true
		case !i.shared || knownCacheEntry(e.Name()):
			i.Contents = append(i.Contents, e.Name())
		case e.Name() != ".DS_Store": // Finder's own file: neither ours nor a sign of someone's data
			foreign = append(foreign, e.Name())
		}
	}
	if len(foreign) > 0 {
		return false, fmt.Errorf("%s %w: %s", i.Path, ErrForeign, strings.Join(foreign, ", "))
	}
	for _, name := range i.Contents {
		// WalkDir never follows a link.
		err := filepath.WalkDir(filepath.Join(i.Path, name), func(path string, d fs.DirEntry, err error) error {
			if err != nil {
				if i.shared {
					return err
				}
				return nil
			}
			if i.shared {
				rel, err := filepath.Rel(i.Path, path)
				if err != nil {
					return err
				}
				if !knownCachePath(rel, d.Type()) {
					return fmt.Errorf("%s %w", path, ErrForeign)
				}
			}
			if d.IsDir() || i.Kind == LocalData && filepath.Dir(path) == observedDir(i.Path) && keptDataLock(filepath.Dir(path), d.Name()) {
				return nil
			}
			i.Files++
			if info, err := d.Info(); err == nil && info.Mode().IsRegular() {
				i.Bytes += info.Size()
			}
			return nil
		})
		if err != nil {
			return false, err
		}
	}
	return !i.shared && i.Kind != Settings && !kept || len(i.Contents) > 0, nil
}

// HasSavedKeys: the plan removes the file of API keys the user pasted into ModelPlan. On macOS the
// signed app may have moved the keys themselves to its Keychain items, which a reset leaves.
func (p Plan) HasSavedKeys() bool {
	return slices.ContainsFunc(p.Items, func(i Item) bool {
		return i.Kind == LocalData && slices.Contains(i.Contents, "reader-keys-v1.json")
	})
}

// KeychainRecord is what the engine's own key file says about keys the Mac app holds.
type KeychainRecord int

const (
	KeychainNoRecord   KeychainRecord = iota // no file, or no entry that points to the Keychain
	KeychainRecorded                         // at least one pasted key was moved to, or saved in, the Keychain
	KeychainUnreadable                       // there is a file, but it does not tell
)

// KeychainRecord reads reader-keys-v1.json, where the engine marks a key that the app holds with
// "keychain" and no key (quota/manualkey_keychain.go). It never asks the Keychain. The file goes with
// the reset, so ask before Apply. A provider this build does not know counts too.
func (p Plan) KeychainRecord() KeychainRecord {
	n := slices.IndexFunc(p.Items, func(i Item) bool { return i.Kind == LocalData })
	if n < 0 {
		return KeychainNoRecord
	}
	path := filepath.Join(p.Items[n].Path, "reader-keys-v1.json")
	info, err := os.Lstat(path)
	if errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ENOTDIR) {
		return KeychainNoRecord
	}
	if err != nil || !info.Mode().IsRegular() || info.Size() > 64<<10 {
		return KeychainUnreadable
	}
	b, err := os.ReadFile(path)
	var file struct {
		SchemaVersion int `json:"schemaVersion"`
		Providers     map[string]struct {
			Key      string `json:"key"`
			Keychain bool   `json:"keychain"`
		} `json:"providers"`
	}
	if err != nil || json.Unmarshal(b, &file) != nil || file.SchemaVersion != 1 {
		return KeychainUnreadable
	}
	for _, entry := range file.Providers {
		if entry.Keychain && entry.Key == "" {
			return KeychainRecorded
		}
	}
	return KeychainNoRecord
}

// clearDefaults empties a preferences file through macOS's preferences service, which would
// otherwise keep serving (and may write back) the values of a file that was only deleted.
type clearDefaults func(plist string) error

// Apply removes the plan's items and nothing else. It returns the paths that were cleared; the
// settings folder itself stays, with consent's lock files, and so does the data folder with the lock
// files of datalocks.go. On an error the rest is still there and
// the reset can be run again.
func (p Plan) Apply(clear clearDefaults) (removed []string, err error) {
	items := slices.Clone(p.Items)
	// Check every place again before the first removal: the user may have taken a while to answer.
	for _, item := range items {
		if _, err := item.inspect(); err != nil {
			return nil, err
		}
	}
	var failed []error
	done := func(item Item, err error) {
		if err != nil {
			failed = append(failed, fmt.Errorf("%s: %w", item.Path, err))
			return
		}
		removed = append(removed, item.Path)
	}
	// Held until the last removal, so a waiting reader, permission change or notice finds the
	// finished first-run profile.
	unlock, err := p.lockAll()
	if err != nil {
		return nil, err
	}
	defer unlock()
	settings := slices.IndexFunc(items, func(i Item) bool { return i.Kind == Settings })
	clearSettings := func() error {
		dir := items[settings].Path
		return removeEntries(dir, func(name string) bool { return !consentLock(name) })
	}
	if settings >= 0 {
		// consent.json first: without it nothing is permitted to read.
		dir := items[settings].Path
		err := removeEntries(dir, func(name string) bool { return name == "consent.json" })
		if err == nil {
			err = clearSettings()
		}
		if err != nil {
			return nil, fmt.Errorf("%s: %w", dir, err)
		}
	}
	for n, item := range items {
		if n == settings {
			continue
		}
		switch {
		case item.Kind == LocalData:
			done(item, item.clearData())
		case item.Kind == AppDefaults && clear != nil:
			if err := clear(item.Path); err != nil {
				done(item, err)
				continue
			}
			done(item, remove(item.Path))
		default:
			done(item, remove(item.Path))
		}
	}
	if n := slices.IndexFunc(items, func(i Item) bool { return i.Kind == LocalData }); n >= 0 {
		if err := items[n].clearData(); err != nil { // again: a publication sync takes none of the locks
			failed = append(failed, fmt.Errorf("%s: %w", items[n].Path, err))
		}
	}
	if settings >= 0 {
		done(items[settings], clearSettings()) // again: a client may have written a setting meanwhile
	}
	return removed, errors.Join(failed...)
}

// remove deletes path itself, anchored to its parent's descriptor.
func remove(path string) error {
	parent, err := os.OpenRoot(filepath.Dir(path))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer parent.Close()
	return removeIn(parent, filepath.Base(path))
}

// removeEntries deletes the entries of dir that match, and keeps dir.
func removeEntries(dir string, match func(string) bool) error {
	parent, err := os.OpenRoot(filepath.Dir(dir))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer parent.Close()
	root, err := openDir(parent, filepath.Base(dir))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer root.Close()
	return emptyDir(root, match)
}

// openDir opens name only if the folder that was opened is the one that stands at name, not
// something a link there leads to.
func openDir(parent *os.Root, name string) (*os.Root, error) {
	before, err := parent.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !before.IsDir() {
		return nil, ErrLink
	}
	root, err := parent.OpenRoot(name)
	if err != nil {
		return nil, err
	}
	opened, err := root.Stat(".")
	if err != nil || !os.SameFile(before, opened) {
		root.Close()
		return nil, errors.Join(ErrLink, err)
	}
	return root, nil
}

func emptyDir(root *os.Root, match func(string) bool) error {
	dir, err := root.Open(".")
	if err != nil {
		return err
	}
	names, err := dir.Readdirnames(-1)
	dir.Close()
	if err != nil {
		return err
	}
	var failed []error
	for _, name := range names {
		if match == nil || match(name) {
			failed = append(failed, removeIn(root, name))
		}
	}
	return errors.Join(failed...)
}

// removeIn deletes one entry of parent. A link is unlinked, never followed. A status line or hook
// can write a file while its folder is being emptied, so a folder gets a few passes.
func removeIn(parent *os.Root, name string) error {
	info, err := parent.Lstat(name)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	for pass := 0; info.IsDir() && pass < 3; pass++ {
		root, err := openDir(parent, name)
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		err = emptyDir(root, nil)
		root.Close()
		if err != nil {
			return err
		}
		if err = parent.Remove(name); err == nil || errors.Is(err, fs.ErrNotExist) {
			return nil
		}
	}
	if err := parent.Remove(name); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}
