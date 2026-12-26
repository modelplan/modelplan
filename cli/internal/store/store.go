// Package store owns the shared local cache described in clients/README.md.
// Every write is temp-file + rename; state.json is written last so a reader
// sees either the previous or the next publication, never a mix.
package store

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"

	"github.com/modelplan/modelplan/cli/internal/profile"
)

// State is the cache's index. It only ever names a fully verified publication.
type State struct {
	Base          string    `json:"base"`
	PublicationID string    `json:"publicationId,omitempty"`
	ManifestHash  string    `json:"manifestHash,omitempty"`
	PublishedAt   string    `json:"publishedAt,omitempty"`
	Component     string    `json:"component,omitempty"` // which component the digest was built from: "client" or "models"
	ComponentHash string    `json:"componentHash,omitempty"`
	ETag          string    `json:"etag,omitempty"`          // of current.json
	CheckedAt     time.Time `json:"checkedAt,omitempty"`     // last successful pointer check
	NextCheckAt   time.Time `json:"nextCheckAt,omitempty"`   // persisted interval plus jitter
	VerifiedAt    time.Time `json:"verifiedAt,omitempty"`    // last time a publication was verified and switched
	LastAttemptAt time.Time `json:"lastAttemptAt,omitempty"` // last sync attempt, successful or not
	LastError     string    `json:"lastError,omitempty"`
	Failures      int       `json:"failures,omitempty"` // consecutive failed syncs; reset on success (drives the backoff)

	// A failed attempt at a source other than Base must not cost Base's verified publication or its own
	// schedule, so its timing is kept apart here (one source at a time) and applies only to OtherBase.
	OtherBase        string    `json:"otherBase,omitempty"`
	OtherAttemptAt   time.Time `json:"otherAttemptAt,omitempty"`
	OtherNextCheckAt time.Time `json:"otherNextCheckAt,omitempty"`
	OtherFailures    int       `json:"otherFailures,omitempty"`

	// Sources keeps every other source's own verified publication and polling state (its pointer ETag,
	// freshness deadline, attempts and backoff), keyed by normalized base, so two healthy sources that
	// share this cache (the app on one base, a hook on another) never reset each other's schedule
	// (AUD-01). An entry never holds Sources or the Other* fields itself. It replaces Other*, which
	// older clients wrote and which are read once and folded in.
	Sources map[string]State `json:"sources,omitempty"`
}

// LastError values: fixed classes, so a saved error can never carry a path, URL or proxy address.
const (
	LastErrorProxyInvalid     = "proxy-invalid"
	LastErrorProxyAuth        = "proxy-auth-required"
	LastErrorProxyUnreachable = "proxy-unreachable"
	LastErrorPAC              = "pac-unsupported"
	LastErrorNetwork          = "network-unreachable"
	LastErrorTimeout          = "network-timeout"
	LastErrorHTTP             = "http-error"
	LastErrorSync             = "sync-failed"
)

// CleanLastError is the read side: a cache written by an older version may hold free text.
func CleanLastError(saved string) string {
	switch saved {
	case "", LastErrorProxyInvalid, LastErrorProxyAuth, LastErrorProxyUnreachable, LastErrorPAC, LastErrorNetwork, LastErrorTimeout, LastErrorHTTP, LastErrorSync:
		return saved
	}
	return LastErrorSync
}

type Store struct{ Dir string }

// Open uses the profile cache folder (profile.CacheDir: the fresh-profile root, else
// $MODELPLAN_CACHE, else the user cache folder/modelplan) and creates it.
func Open() (*Store, error) {
	s, err := Locate()
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Join(s.Dir, "objects"), 0o755); err != nil {
		return nil, err
	}
	return s, nil
}

// Locate is Open without creating anything, for readers that must not write.
func Locate() (*Store, error) {
	dir, err := profile.CacheDir()
	if err != nil {
		return nil, err
	}
	return &Store{Dir: dir}, nil
}

func (s *Store) statePath() string { return filepath.Join(s.Dir, "state.json") }

// StatePath is where State is kept (WP-17: the engine watches it to know the cache changed).
func (s *Store) StatePath() string { return s.statePath() }

// State returns the zero State when nothing has been synced yet.
func (s *Store) State() (State, error) {
	var st State
	b, err := os.ReadFile(s.statePath())
	if errors.Is(err, os.ErrNotExist) {
		return st, nil
	}
	if err != nil {
		return st, err
	}
	return st, json.Unmarshal(b, &st)
}

func (s *Store) SaveState(st State) error {
	b, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	return writeAtomic(s.statePath(), b)
}

func (s *Store) ObjectPath(hash string) string {
	return filepath.Join(s.Dir, "objects", hash+".json")
}

func (s *Store) ManifestPath(publicationID string) string {
	return filepath.Join(s.Dir, "releases", publicationID, "manifest.json")
}

// Object returns a cached, already verified object.
func (s *Store) Object(hash string) ([]byte, error) { return os.ReadFile(s.ObjectPath(hash)) }

// PutObject stores bytes whose hash the caller has verified. Objects are immutable.
func (s *Store) PutObject(hash string, b []byte) error {
	p := s.ObjectPath(hash)
	if existing, err := os.ReadFile(p); err == nil && bytes.Equal(existing, b) {
		return nil
	}
	return writeAtomic(p, b)
}

// CalendarRefusalPath holds why the last sync refused the optional calendar.
func (s *Store) CalendarRefusalPath() string { return filepath.Join(s.Dir, "calendar-refusal.json") }

// PutCalendarRefusal writes that note; nil removes it.
func (s *Store) PutCalendarRefusal(b []byte) error {
	if b == nil {
		if err := os.Remove(s.CalendarRefusalPath()); !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return nil
	}
	return writeAtomic(s.CalendarRefusalPath(), b)
}

// ManifestCopyPath is one source's verified manifest, kept by its hash beside manifest.json: two sources can
// publish the same publication ID with different manifest bytes (macrevb-1515-2), and manifest.json holds only
// the displayed one.
func (s *Store) ManifestCopyPath(publicationID, manifestHash string) string {
	return filepath.Join(s.Dir, "releases", publicationID, manifestHash+".json")
}

// PutManifestCopy stores manifest bytes whose hash the caller has verified. Copies are immutable.
func (s *Store) PutManifestCopy(publicationID, manifestHash string, b []byte) error {
	p := s.ManifestCopyPath(publicationID, manifestHash)
	if existing, err := os.ReadFile(p); err == nil && bytes.Equal(existing, b) {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return err
	}
	return writeAtomic(p, b)
}

func (s *Store) PutManifest(publicationID string, b []byte) error {
	p := s.ManifestPath(publicationID)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return err
	}
	return writeAtomic(p, b)
}

func writeAtomic(path string, b []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	if _, err = f.Write(b); err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(tmp, path)
	}
	if err != nil {
		os.Remove(tmp)
	}
	return err
}

// ErrBusy means another client holds sync.lock.
var ErrBusy = errors.New("another sync is running")

const lockStale = 2 * time.Minute

// Lock takes sync.lock with O_EXCL; a lock older than two minutes is treated as abandoned.
func (s *Store) Lock() (unlock func(), err error) {
	p := filepath.Join(s.Dir, "sync.lock")
	for attempt := 0; attempt < 2; attempt++ {
		f, err := os.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
		if err == nil {
			f.Close()
			return func() { os.Remove(p) }, nil
		}
		if !errors.Is(err, os.ErrExist) {
			return nil, err
		}
		if fi, serr := os.Stat(p); serr == nil && time.Since(fi.ModTime()) > lockStale {
			os.Remove(p)
			continue
		}
		return nil, ErrBusy
	}
	return nil, ErrBusy
}

// Prune keeps objects referenced by the kept manifests and anything touched in the last 14 days.
func (s *Store) Prune(keep map[string]bool) {
	entries, err := os.ReadDir(filepath.Join(s.Dir, "objects"))
	if err != nil {
		return
	}
	for _, e := range entries {
		name := e.Name()
		if len(name) < 6 || keep[name[:len(name)-5]] {
			continue
		}
		if fi, err := e.Info(); err == nil && time.Since(fi.ModTime()) > 14*24*time.Hour {
			os.Remove(filepath.Join(s.Dir, "objects", name))
		}
	}
}
