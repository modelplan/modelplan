// Package publication implements the read protocol in clients/README.md:
// pointer (short TTL, ETag) → immutable manifest → immutable content-addressed component,
// each verified by sha256 before the local cache switches.
package publication

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/netproxy"
	"github.com/modelplan/modelplan/cli/internal/store"
)

const (
	DefaultBase = "https://modelplan.ai"
	// MinCheckInterval bounds how often interactive commands re-check the pointer.
	MinCheckInterval = 10 * time.Minute
	// PendingResetCheckInterval replaces MinCheckInterval while the current publication holds a
	// reset announcement that has not finished (D530). It stays above the 30 s pointer TTL.
	PendingResetCheckInterval = 3 * time.Minute
	// MinForceInterval is the least time between forced refreshes (Refresh, `modelplan sync`) per machine.
	MinForceInterval = 30 * time.Second
	// MaxFailureBackoff caps the delay after consecutive failed syncs; MaxRetryAfter caps a server Retry-After.
	MaxFailureBackoff = 30 * time.Minute
	MaxRetryAfter     = time.Hour
	maxCheckJitter    = time.Minute
	maxObjectBytes    = 250000    // pointer, manifest and any other object kind
	maxClientBytes    = 1_000_000 // the client component, raw and as the decoded size of its storage envelope
)

// forceIntervalDefault is what New sets; the package tests turn it off.
var forceIntervalDefault = MinForceInterval

var (
	ErrNoData = errors.New("no verified publication in the local cache; run `modelplan sync`")
	idRe      = regexp.MustCompile(`^[0-9a-f]{24}$`)
	hashRe    = regexp.MustCompile(`^[0-9a-f]{64}$`)
	// componentNameRe matches the reader's COMPONENT_NAME.
	componentNameRe = regexp.MustCompile(`^[a-z][a-z0-9-]{0,47}$`)
)

type Client struct {
	Base      string
	HTTP      *http.Client
	Store     *store.Store
	UserAgent string
	Now       func() time.Time
	// Jitter draws independent delays in [0, 60s]; tests may inject a source.
	Jitter func() time.Duration
	// ProxySource is netproxy's status source; it only tells a PAC failure from a plain network failure.
	ProxySource func() string
	// NoCheckDelay suppresses the pre-request delay for explicit user syncs.
	// The interval still applies unless Sync is forced.
	NoCheckDelay bool
	// ForceInterval is the least time between forced refreshes on this machine (MinForceInterval by default).
	ForceInterval time.Duration
	wait          func(context.Context, time.Duration) error
}

func New(base string, st *store.Store, version string) (*Client, error) {
	if base == "" {
		base = DefaultBase
	}
	u, err := url.Parse(base)
	if err != nil {
		return nil, errors.New("invalid publication base URL")
	}
	local := u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1"
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Scheme != "https" && !(u.Scheme == "http" && local)) {
		return nil, errors.New("publication base must be https (http only for localhost), without userinfo, query or fragment")
	}
	return &Client{
		Base:          strings.TrimRight(base, "/"),
		HTTP:          &http.Client{Timeout: 20 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return errors.New("publication redirects refused") }},
		Store:         st,
		UserAgent:     "modelplan-cli/" + version,
		Now:           time.Now,
		ForceInterval: forceIntervalDefault,
		Jitter:        func() time.Duration { return time.Duration(rand.Int64N(int64(maxCheckJitter) + 1)) },
		ProxySource:   func() string { return netproxy.Default.Status().Source },
		wait:          waitForCheck,
	}, nil
}

// NormalizeBase is the base a Client built from base would use (the default when empty, no trailing slash).
func NormalizeBase(base string) string {
	if base == "" {
		base = DefaultBase
	}
	return strings.TrimRight(base, "/")
}

// StateFor is the part of the cached state that applies to base: its own verified publication,
// pointer ETag, freshness, attempt spacing and backoff (all per source, AUD-01/AUD-03). A source
// with nothing recorded gets an empty state (what Sync itself compares against).
func StateFor(s store.State, base string) store.State {
	base = NormalizeBase(base)
	if s.Base == base {
		return ownOnly(s)
	}
	if o, ok := s.Sources[base]; ok {
		o.Base = base
		return ownOnly(o)
	}
	o := store.State{Base: base}
	if s.OtherBase == base { // written by an older client: this source's failed attempts beside another's publication
		o.LastAttemptAt, o.NextCheckAt, o.Failures = s.OtherAttemptAt, s.OtherNextCheckAt, s.OtherFailures
	}
	return o
}

// ownOnly drops what a state holds for other sources.
func ownOnly(s store.State) store.State {
	s.Sources = nil
	s.OtherBase, s.OtherAttemptAt, s.OtherNextCheckAt, s.OtherFailures = "", time.Time{}, time.Time{}, 0
	return s
}

// maxSources bounds how many sources the index remembers besides the displayed one.
const maxSources = 8

// mergeState records own (this client's source after an attempt) into cached. own becomes the
// displayed publication when it is already the displayed source, when nothing is displayed, or when
// it has just verified a publication new to it (switched); otherwise the displayed publication and
// every other source's state stay exactly as cached and own is kept beside them (AUD-01).
func mergeState(cached, own store.State, switched bool) store.State {
	sources := map[string]store.State{}
	if cached.OtherBase != "" { // fold in what an older client recorded
		sources[cached.OtherBase] = StateFor(cached, cached.OtherBase)
	}
	for k, v := range cached.Sources {
		sources[k] = ownOnly(v)
	}
	var out store.State
	if cached.Base == own.Base || cached.PublicationID == "" || switched {
		out = ownOnly(own)
		if cached.Base != own.Base && cached.Base != "" && (cached.PublicationID != "" || !cached.LastAttemptAt.IsZero()) {
			sources[cached.Base] = ownOnly(cached)
		}
	} else {
		out = ownOnly(cached)
		sources[own.Base] = ownOnly(own)
		if own.LastError != "" { // the last attempt failed: report it, as before, without touching the schedule
			out.LastError = own.LastError
		}
	}
	delete(sources, out.Base)
	for len(sources) > maxSources { // forget the source looked at least recently
		oldest := ""
		for k, v := range sources {
			if oldest == "" || v.LastAttemptAt.Before(sources[oldest].LastAttemptAt) {
				oldest = k
			}
		}
		delete(sources, oldest)
	}
	if len(sources) > 0 {
		out.Sources = sources
	}
	return out
}

// keepHashes is every client component the index still names, so pruning never removes another
// source's verified copy.
func keepHashes(s store.State) map[string]bool {
	keep := map[string]bool{}
	if s.ComponentHash != "" {
		keep[s.ComponentHash] = true
	}
	for _, o := range s.Sources {
		if o.ComponentHash != "" {
			keep[o.ComponentHash] = true
		}
	}
	return keep
}

// DisplayBase returns a URL suitable for display, without credentials, query or fragment.
func DisplayBase(base string) string {
	if base == "" {
		return ""
	}
	u, err := url.Parse(base)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return "[invalid URL]"
	}
	u.User = nil
	u.RawQuery = ""
	u.ForceQuery = false
	u.Fragment = ""
	u.RawFragment = ""
	return u.String()
}

type pointer struct {
	SchemaVersion int    `json:"schemaVersion"`
	PublicationID string `json:"publicationId"`
	ManifestHash  string `json:"manifestHash"`
}

type manifest struct {
	SchemaVersion     int                  `json:"schemaVersion"`
	PublicationID     string               `json:"publicationId"`
	PublishedAt       string               `json:"publishedAt"`
	ComparisonVersion string               `json:"comparisonVersion"`
	Methods           map[string]string    `json:"methods"`
	Components        map[string]component `json:"components"`
	identityCore      []byte
}

type component struct {
	SchemaVersion int    `json:"schemaVersion"`
	Hash          string `json:"hash"`
	Bytes         int64  `json:"bytes"`
}

type Result struct {
	PublicationID string
	Switched      bool // a new publication was verified and is now current
	NotModified   bool
	Skipped       bool // the next allowed pointer check is not due yet
}

// Sync refreshes the cache. On any failure the last verified publication stays current.
// minCheckOverride replaces MinCheckInterval; only a test build of the command sets it (see SetTestMinCheckInterval).
var minCheckOverride time.Duration

func minCheck() time.Duration {
	if minCheckOverride > 0 {
		return minCheckOverride
	}
	return MinCheckInterval
}

// SetTestMinCheckInterval is called only from the command's modelplan_test_cadence test build.
func SetTestMinCheckInterval(d time.Duration) { minCheckOverride = d }

func (c *Client) Sync(ctx context.Context, force bool) (Result, error) {
	unlock, err := c.Store.Lock()
	if err != nil {
		return Result{}, err
	}
	defer unlock()

	cached, err := c.Store.State()
	if err != nil {
		return Result{}, err
	}
	// This source's own publication and schedule; what other sources recorded is left as it is.
	st := StateFor(cached, c.Base)
	displayed := cached.Base == st.Base
	now := c.Now()
	nextCheck := st.NextCheckAt
	if nextCheck.IsZero() { // caches written before interval jitter
		nextCheck = st.CheckedAt.Add(c.checkInterval(st, now))
	}
	if force && !st.LastAttemptAt.IsZero() && now.Sub(st.LastAttemptAt) < c.ForceInterval && !now.Before(st.LastAttemptAt) {
		// a forced refresh runs at most once per MinForceInterval per machine
		return Result{PublicationID: st.PublicationID, Skipped: true}, nil
	}
	if !force && (st.PublicationID != "" || st.Failures > 0) && now.Before(nextCheck) {
		return Result{PublicationID: st.PublicationID, Skipped: true}, nil
	}
	if !force && !c.NoCheckDelay && st.PublicationID != "" && !st.CheckedAt.IsZero() {
		delay := c.checkDelay(ctx, c.Jitter(), time.Now())
		if delay > 0 {
			if err := c.wait(ctx, delay); err != nil {
				return Result{}, err
			}
		}
	}
	now = c.Now()
	st.LastAttemptAt = now
	keepLegacyManifests(c.Store, cached)
	res, err := c.sync(ctx, &st, displayed, keepHashes(cached))
	if err != nil {
		// A failed source never costs another source's verified publication or schedule: its attempt
		// and backoff are recorded in its own state only (mergeState keeps the displayed one).
		st.LastError = Class(err, c.ProxySource())
		st.Failures++
		st.NextCheckAt = now.Add(c.failureWait(st, err, now))
		err = &syncError{st.LastError, err}
	} else {
		st.LastError = ""
		st.Failures = 0
		st.CheckedAt = now
		st.NextCheckAt = now.Add(c.checkInterval(st, now) + c.Jitter())
	}
	out := mergeState(cached, st, err == nil && res.Switched)
	// manifest.json holds the displayed source's manifest (what every other reader opens); state.json is
	// written last, so a reader never sees the new index before its manifest.
	if merr := showManifest(c.Store, out); err == nil && merr != nil {
		err = merr
	}
	if serr := c.Store.SaveState(out); err == nil {
		err = serr
	}
	return res, err
}

// readManifest returns the verified manifest a source's state names. The displayed source reads manifest.json,
// what every reader opens, so damage to it is reported (never hidden behind a copy); another source reads its own
// hash-addressed copy, else manifest.json (caches written before the copies) when that holds the same bytes.
func readManifest(s *store.Store, publicationID, manifestHash string, displayed bool) ([]byte, error) {
	paths := []string{s.ManifestPath(publicationID)}
	if !displayed {
		if !idRe.MatchString(publicationID) || !hashRe.MatchString(manifestHash) {
			return nil, errors.New("cache: manifest hash mismatch")
		}
		paths = []string{s.ManifestCopyPath(publicationID, manifestHash), s.ManifestPath(publicationID)}
	}
	for _, p := range paths {
		if mb, err := os.ReadFile(p); err == nil && sum(mb) == manifestHash {
			return mb, nil
		}
	}
	return nil, errors.New("cache: manifest hash mismatch")
}

// keepLegacyManifests gives every manifest the index names its hash-addressed copy when it is still only in
// manifest.json (a cache written before the copies, or by an older client), so no later write to manifest.json can
// cost a source its verified manifest (macrevb-1515-2, legacy caches). Sync calls it under sync.lock before
// anything can rewrite manifest.json; a copy is written only for bytes that hash to the indexed value.
func keepLegacyManifests(s *store.Store, cached store.State) {
	states := []store.State{cached}
	for _, o := range cached.Sources {
		states = append(states, o)
	}
	for _, o := range states {
		if !idRe.MatchString(o.PublicationID) || !hashRe.MatchString(o.ManifestHash) {
			continue
		}
		if b, err := os.ReadFile(s.ManifestCopyPath(o.PublicationID, o.ManifestHash)); err == nil && sum(b) == o.ManifestHash {
			continue
		}
		if mb, err := os.ReadFile(s.ManifestPath(o.PublicationID)); err == nil && sum(mb) == o.ManifestHash {
			_ = s.PutManifestCopy(o.PublicationID, o.ManifestHash, mb)
		}
	}
}

// showManifest makes manifest.json hold the manifest of the displayed publication. Another source with the same
// publication ID keeps its own copy beside it.
func showManifest(s *store.Store, displayed store.State) error {
	if displayed.PublicationID == "" {
		return nil
	}
	if mb, err := os.ReadFile(s.ManifestPath(displayed.PublicationID)); err == nil && sum(mb) == displayed.ManifestHash {
		return nil
	}
	mb, err := readManifest(s, displayed.PublicationID, displayed.ManifestHash, false)
	if err != nil {
		return nil // nothing verified to show; Load reports the mismatch as before
	}
	return s.PutManifest(displayed.PublicationID, mb)
}

// checkInterval is the pointer check interval for a verified publication: PendingResetCheckInterval
// while the current publication has a pending reset announcement, otherwise the ordinary interval.
// A test cadence override always wins, and the result is never below the pointer TTL.
func (c *Client) checkInterval(st store.State, now time.Time) time.Duration {
	base := minCheck()
	if minCheckOverride > 0 || base <= PendingResetCheckInterval {
		return base
	}
	if ResetPending(c.Store, st, now) {
		return PendingResetCheckInterval
	}
	return base
}

// ResetPending checks the cached client component for a pending reset announcement.
func ResetPending(s *store.Store, st store.State, now time.Time) bool {
	if st.ComponentHash == "" {
		return false
	}
	b, err := s.Object(st.ComponentHash)
	if err != nil || sum(b) != st.ComponentHash {
		return false
	}
	// The same decode path as the digest: a schemaVersion 2 body carries its resets inside the record table.
	data, err := digest.ClientData(b)
	if err != nil {
		return false
	}
	var o struct {
		Resets []json.RawMessage `json:"resets"`
	}
	return json.Unmarshal(data, &o) == nil && HasPendingReset(o.Resets, now)
}

// failureWait is the delay before the next unforced check after n consecutive failures:
// min(MaxFailureBackoff, 1 min * 2^n) plus jitter, raised to a server Retry-After and to the
// pending-reset interval (a pending reset never shortens a backoff).
func (c *Client) failureWait(st store.State, err error, now time.Time) time.Duration {
	wait, n := MaxFailureBackoff, st.Failures
	if n < 6 {
		wait = min(MaxFailureBackoff, time.Minute<<n)
	}
	wait += c.Jitter()
	var se *statusError
	if errors.As(err, &se) && se.RetryAfter > 0 {
		wait = max(wait, min(se.RetryAfter, MaxRetryAfter))
	}
	if ResetPending(c.Store, st, now) {
		wait = max(wait, PendingResetCheckInterval)
	}
	return wait
}

// statusError is a non-200 response; RetryAfter is set for 429 and 503 when the server sent it.
type statusError struct {
	Path       string
	Code       int
	RetryAfter time.Duration
}

func (e *statusError) Error() string { return fmt.Sprintf("GET %s: HTTP %d", e.Path, e.Code) }

func parseRetryAfter(v string, now time.Time) time.Duration {
	v = strings.TrimSpace(v)
	if n, err := strconv.Atoi(v); err == nil && n > 0 {
		return time.Duration(n) * time.Second
	}
	if t, err := http.ParseTime(v); err == nil && t.After(now) {
		return t.Sub(now)
	}
	return 0
}

// Reset records on the wire carry the producer's statuses: "upstream-announced" until AIhot
// confirms, then "upstream-confirmed" (b8-owner-62: an earlier version matched only the
// invented "announced"/"upstream", so no real announcement ever shortened the interval).
const (
	statusAnnounced = "upstream-announced"
	statusConfirmed = "upstream-confirmed"
	// awaitingConfirmation keeps an announcement pending after its window ends, until the
	// confirmation arrives; the same 24 h the reset projector keeps it "awaiting confirmation".
	awaitingConfirmation = 24 * time.Hour
	// undatedPending bounds an announcement without a schedule (the projector's 48 h).
	undatedPending = 48 * time.Hour
)

// HasPendingReset reports whether a published announcement is still waiting for its reset or its
// confirmation: an "upstream-announced" record (or the legacy "announced") not confirmed by
// another record, until 24 h after its window ends, or 48 h after publication when it has no
// schedule. A malformed entry is ignored.
func HasPendingReset(resets []json.RawMessage, now time.Time) bool {
	type record struct {
		ID          string    `json:"id"`
		Status      string    `json:"status"`
		Confirms    string    `json:"confirms"`
		PublishedAt time.Time `json:"publishedAt"`
		Schedule    *struct {
			Precision string    `json:"precision"`
			From      time.Time `json:"from"`
			Through   time.Time `json:"through"`
		} `json:"schedule"`
	}
	var announced []record
	confirmed := map[string]bool{}
	for _, raw := range resets {
		var r record
		if json.Unmarshal(raw, &r) != nil {
			continue
		}
		switch r.Status {
		case statusConfirmed:
			if r.Confirms != "" {
				confirmed[r.Confirms] = true
			}
		case statusAnnounced, "announced":
			announced = append(announced, r)
		}
	}
	for _, r := range announced {
		if (r.ID != "" && confirmed[r.ID]) || (!r.PublishedAt.IsZero() && r.PublishedAt.After(now)) {
			continue
		}
		var until time.Time
		if r.Schedule != nil {
			end := r.Schedule.Through
			if end.IsZero() {
				end = r.Schedule.From
			}
			if !end.IsZero() {
				// A date-only marker denotes the whole final calendar day (resetevents.scheduleEnd), so the
				// awaiting-confirmation day starts when that day ends, not at its midnight marker.
				if r.Schedule.Precision == "date" {
					end = end.AddDate(0, 0, 1)
				}
				until = end.Add(awaitingConfirmation)
			}
		} else if !r.PublishedAt.IsZero() {
			until = r.PublishedAt.Add(undatedPending)
		}
		if !until.IsZero() && !now.After(until) {
			return true
		}
	}
	return false
}

// Reserve the existing HTTP timeout for each possible request (pointer, manifest,
// component). Short caller deadlines and unbounded HTTP clients skip the delay.
func (c *Client) checkDelay(ctx context.Context, delay time.Duration, now time.Time) time.Duration {
	if deadline, ok := ctx.Deadline(); ok {
		if c.HTTP.Timeout <= 0 {
			return 0
		}
		available := deadline.Sub(now) - 3*c.HTTP.Timeout
		if available <= 0 {
			return 0
		}
		if delay > available {
			return available
		}
	}
	return delay
}

func waitForCheck(ctx context.Context, delay time.Duration) error {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func (c *Client) sync(ctx context.Context, st *store.State, displayed bool, keep map[string]bool) (Result, error) {
	// The unchanged-publication shortcuts below hold only while this source's cached copy still
	// verifies; a missing or damaged object is fetched again through the full verification path.
	etag, cacheOK := "", false
	if st.PublicationID != "" {
		_, err := loadOwn(c.Store, *st, displayed)
		cacheOK = err == nil
	}
	if cacheOK {
		etag = st.ETag
	}
	body, newTag, status, err := c.get(ctx, "/publications/current.json", etag)
	if err != nil {
		return Result{}, err
	}
	if status == http.StatusNotModified {
		if _, err := loadOwn(c.Store, *st, displayed); err != nil {
			return Result{}, err
		}
		c.syncCachedCalendar(ctx, *st, displayed)
		return Result{PublicationID: st.PublicationID, NotModified: true}, nil
	}
	var p pointer
	if err := json.Unmarshal(body, &p); err != nil {
		return Result{}, fmt.Errorf("pointer: %w", err)
	}
	if p.SchemaVersion != 1 || !idRe.MatchString(p.PublicationID) || !hashRe.MatchString(p.ManifestHash) {
		return Result{}, errors.New("pointer: unsupported schema or malformed ids")
	}
	if cacheOK && p.PublicationID == st.PublicationID && p.ManifestHash == st.ManifestHash {
		if _, err := loadOwn(c.Store, *st, displayed); err != nil {
			return Result{}, err
		}
		st.ETag = newTag
		c.syncCachedCalendar(ctx, *st, displayed)
		return Result{PublicationID: p.PublicationID, NotModified: true}, nil
	}

	mb, _, _, err := c.get(ctx, "/publications/releases/"+p.PublicationID+"/manifest.json", "")
	if err != nil {
		return Result{}, err
	}
	if sum(mb) != p.ManifestHash {
		return Result{}, errors.New("manifest: hash mismatch")
	}
	var m manifest
	if err := json.Unmarshal(mb, &m); err != nil {
		return Result{}, fmt.Errorf("manifest: %w", err)
	}
	if m.SchemaVersion != 1 || m.PublicationID != p.PublicationID {
		return Result{}, errors.New("manifest: unsupported schema or publication mismatch")
	}

	name := digest.ComponentClient
	comp, ok := m.Components[name]
	if !ok || (comp.SchemaVersion != 1 && comp.SchemaVersion != 2) || !hashRe.MatchString(comp.Hash) || comp.Bytes < 2 || comp.Bytes > maxClientBytes {
		return Result{}, errors.New("manifest: no supported client component")
	}
	ob, err := c.Store.Object(comp.Hash)
	if err != nil || sum(ob) != comp.Hash {
		ob, _, _, err = c.getLimit(ctx, "/publications/objects/"+comp.Hash+".json", "", maxClientBytes)
		if err != nil {
			return Result{}, err
		}
		if sum(ob) != comp.Hash || (comp.Bytes > 0 && int64(len(ob)) != comp.Bytes) {
			return Result{}, fmt.Errorf("%s: hash or size mismatch", name)
		}
	}
	if err := verify(m, ob); err != nil { // never switch to something we cannot read
		return Result{}, fmt.Errorf("%s: %w", name, err)
	}
	if err := c.Store.PutObject(comp.Hash, ob); err != nil {
		return Result{}, err
	}
	// Kept by hash: manifest.json is rewritten only for the displayed source, after mergeState (macrevb-1515-2).
	if err := c.Store.PutManifestCopy(p.PublicationID, p.ManifestHash, mb); err != nil {
		return Result{}, err
	}
	prev := st.ComponentHash
	st.PublicationID, st.ManifestHash, st.PublishedAt = p.PublicationID, p.ManifestHash, m.PublishedAt
	st.Component, st.ComponentHash, st.ETag = name, comp.Hash, newTag
	st.VerifiedAt = c.Now()
	keep[comp.Hash], keep[prev] = true, true
	c.syncCalendar(ctx, m, keep)
	c.Store.Prune(keep)
	return Result{PublicationID: p.PublicationID, Switched: true}, nil
}

// LoadFor returns base's own verified publication and state (StateFor), whichever source is displayed: what a
// scheduler for base decides its cadence on (macrevb-1515-3).
func LoadFor(s *store.Store, base string) (*digest.Digest, store.State, error) {
	cached, err := s.State()
	own := StateFor(cached, base)
	if err != nil {
		return nil, own, err
	}
	d, err := loadOwn(s, own, cached.Base == own.Base)
	return d, own, err
}

// Load returns the digest of the current verified publication without touching the network.
func Load(s *store.Store) (*digest.Digest, store.State, error) {
	st, err := s.State()
	if err != nil {
		return nil, st, err
	}
	d, err := loadState(s, st)
	return d, st, err
}

// LoadOwn verifies and parses the publication that one source's state names (see StateFor); displayed says
// whether that source is the displayed one.
func LoadOwn(s *store.Store, st store.State, displayed bool) (*digest.Digest, error) {
	return loadOwn(s, st, displayed)
}

// loadState verifies and parses the displayed publication that st names.
func loadState(s *store.Store, st store.State) (*digest.Digest, error) { return loadOwn(s, st, true) }

func loadOwn(s *store.Store, st store.State, displayed bool) (*digest.Digest, error) {
	if st.ComponentHash == "" {
		return nil, ErrNoData
	}
	b, err := s.Object(st.ComponentHash)
	if err != nil {
		return nil, ErrNoData
	}
	mb, err := readManifest(s, st.PublicationID, st.ManifestHash, displayed)
	if err != nil {
		return nil, err
	}
	var m manifest
	if err = json.Unmarshal(mb, &m); err != nil {
		return nil, err
	}
	if m.PublicationID != st.PublicationID {
		return nil, errors.New("cache: publication mismatch")
	}
	if st.Component != digest.ComponentClient || st.ComponentHash != m.Components[digest.ComponentClient].Hash {
		return nil, errors.New("cache: client component mismatch")
	}
	if err = verify(m, b); err != nil {
		return nil, err
	}
	d, err := digest.Parse(st.Component, b)
	if err != nil {
		return nil, err
	}
	d.PublicationID, d.PublishedAt = m.PublicationID, m.PublishedAt
	d.CheckedAt = st.CheckedAt
	return d, nil
}

func (c *Client) get(ctx context.Context, path, etag string) ([]byte, string, int, error) {
	return c.getLimit(ctx, path, etag, maxObjectBytes)
}

func (c *Client) getLimit(ctx context.Context, path, etag string, budget int64) ([]byte, string, int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.Base+path, nil)
	if err != nil {
		return nil, "", 0, errors.New("invalid publication request")
	}
	req.Header.Set("User-Agent", c.UserAgent)
	req.Header.Set("Accept", "application/json")
	if etag != "" {
		req.Header.Set("If-None-Match", etag)
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, "", 0, ctx.Err()
		}
		return nil, "", 0, classifyRequest(err)
	}
	netproxy.ObserveResponse(ctx, resp)
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotModified {
		return nil, etag, resp.StatusCode, nil
	}
	if resp.StatusCode != http.StatusOK {
		se := &statusError{Path: path, Code: resp.StatusCode}
		if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode == http.StatusServiceUnavailable {
			se.RetryAfter = parseRetryAfter(resp.Header.Get("Retry-After"), c.Now())
		}
		return nil, "", resp.StatusCode, se
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, budget+1))
	if err != nil {
		if ctx.Err() != nil {
			return nil, "", 0, ctx.Err()
		}
		return nil, "", 0, classifyRequest(err) // a dropped transfer is a network failure; the cause is not kept
	}
	if int64(len(b)) > budget {
		return nil, "", 0, fmt.Errorf("GET %s: %w", path, errResponseTooLarge)
	}
	if strings.HasPrefix(path, "/publications/objects/") {
		b, err = decodeStorageLimit(b, budget)
		if err != nil {
			return nil, "", 0, err
		}
	}
	return b, resp.Header.Get("ETag"), resp.StatusCode, nil
}

var (
	errResponseTooLarge = errors.New("response too large")
	errStorageBudget    = errors.New("client: storage size budget")
)

func sum(b []byte) string {
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

func canonical(v any) []byte {
	raw, _ := json.Marshal(v)
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var normalized any
	_ = dec.Decode(&normalized)
	v = normalized
	var b bytes.Buffer
	e := json.NewEncoder(&b)
	e.SetEscapeHTML(false)
	_ = e.Encode(v)
	return bytes.TrimSuffix(b.Bytes(), []byte("\n"))
}
func verify(m manifest, ob []byte) error {
	if m.SchemaVersion != 1 || len(m.Components) < 8 || len(m.Components) > 32 || m.Methods["index"] != "unified-v03-estimator-0.1.0-internal" || m.Methods["recommendation"] != "balanced-coding-absolute-v4" {
		return errors.New("manifest: incompatible graph")
	}
	for _, name := range []string{"methods", "registry", "models", "plans", "rules", "news", "calendar", "client"} {
		r, ok := m.Components[name]
		if !ok || (r.SchemaVersion != 1 && r.SchemaVersion != 2) || !hashRe.MatchString(r.Hash) || r.Bytes < 2 || r.Bytes > 50000000 {
			return errors.New("manifest: invalid references")
		}
	}
	// Kinds this CLI does not read (for example page-sized slices) are allowed; only their references are checked.
	for name, r := range m.Components {
		if !componentNameRe.MatchString(name) {
			return errors.New("manifest: invalid component name")
		}
		if (r.SchemaVersion != 1 && r.SchemaVersion != 2) || !hashRe.MatchString(r.Hash) || r.Bytes < 2 || r.Bytes > 50000000 {
			return errors.New("manifest: invalid optional reference")
		}
	}
	if manifestIdentity(m) != m.PublicationID {
		return errors.New("manifest: identity mismatch")
	}
	r := m.Components["client"]
	if len(ob) > maxClientBytes || int64(len(ob)) != r.Bytes || sum(ob) != r.Hash {
		return errors.New("client: hash or size mismatch")
	}
	var c struct {
		SchemaVersion int               `json:"schemaVersion"`
		Dependencies  map[string]string `json:"dependencies"`
	}
	if err := json.Unmarshal(ob, &c); err != nil {
		return err
	}
	if c.SchemaVersion != r.SchemaVersion { // 1: plain data; 2: record-packed data (digest.Parse expands it)
		return errors.New("client: schema version differs from manifest")
	}
	if len(c.Dependencies) != 4 {
		return errors.New("client: incompatible dependencies")
	}
	for _, name := range []string{"models", "registry", "rules", "calendar"} {
		if c.Dependencies[name] != m.Components[name].Hash {
			return errors.New("client: dependency mismatch")
		}
	}
	_, err := digest.Parse(digest.ComponentClient, ob)
	return err
}
func decodeStorage(b []byte) ([]byte, error) {
	return decodeStorageLimit(b, maxObjectBytes)
}

func decodeStorageLimit(b []byte, budget int64) ([]byte, error) {
	if !bytes.HasPrefix(b, []byte{'M', 'P', 'G', 'Z', '1', 0}) {
		return b, nil
	}
	if len(b) <= 10 {
		return nil, errors.New("client: corrupt storage envelope")
	}
	length := int(binary.BigEndian.Uint32(b[6:10]))
	if length < 4096 || int64(length) > budget {
		return nil, errStorageBudget
	}
	r, err := gzip.NewReader(bytes.NewReader(b[10:]))
	if err != nil {
		return nil, err
	}
	defer r.Close()
	out, err := io.ReadAll(io.LimitReader(r, int64(length)+1))
	if err != nil || len(out) != length {
		return nil, errors.New("client: corrupt compressed body")
	}
	return out, nil
}

func manifestIdentity(m manifest) string { return sum(m.identityCore)[:24] }

// The producer hashes JSON.stringify insertion order, not a sorted-map canonicalization.
// Preserve the raw methods/components subobjects while reconstructing its fixed core order.
type identityCore struct {
	SchemaVersion     json.RawMessage `json:"schemaVersion"`
	ComparisonVersion json.RawMessage `json:"comparisonVersion"`
	Methods           json.RawMessage `json:"methods"`
	Components        json.RawMessage `json:"components"`
}

func orderedJSON(v any) []byte {
	var b bytes.Buffer
	e := json.NewEncoder(&b)
	e.SetEscapeHTML(false)
	_ = e.Encode(v)
	return bytes.TrimSuffix(b.Bytes(), []byte("\n"))
}
func (m *manifest) UnmarshalJSON(b []byte) error {
	type alias manifest
	var a alias
	if err := json.Unmarshal(b, &a); err != nil {
		return err
	}
	var core identityCore
	if err := json.Unmarshal(b, &core); err != nil {
		return err
	}
	*m = manifest(a)
	m.identityCore = orderedJSON(core)
	return nil
}
