// SPDX-License-Identifier: MIT
// Package aihotfallback reads public Codex reset reports from the AIhot API while the
// ModelPlan publication is stale or failing (D559).
//
// Privacy: the request is a plain anonymous GET from this machine to aihot.news. It carries
// no credentials, cookies, identifiers or user data, only a generic User-Agent. It is made
// only when the publication is stale or the last sync failed, at most once per MinInterval,
// never offline, and its result is kept in memory only.
package aihotfallback

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/netproxy"
	"github.com/modelplan/modelplan/cli/internal/publication"
	"github.com/modelplan/modelplan/cli/internal/store"
)

const (
	// DefaultBase hosts AIhot's public, anonymous reset feeds (no key).
	DefaultBase = "https://aihot.news"
	// StaleAfter is how old the newest successful publication check may be before the fallback is used.
	StaleAfter = 2 * time.Hour
	// MinInterval is the least time between two requests; MaxBackoff caps the failure backoff.
	MinInterval = 15 * time.Minute
	MaxBackoff  = 2 * time.Hour
	timeout     = 10 * time.Second
	maxBytes    = 1 << 20
	maxEvents   = 100
	// maxRetryAfterSeconds is the largest whole-second delay representable by time.Duration.
	maxRetryAfterSeconds = math.MaxInt64 / int64(time.Second)
)

// Stale reports whether the publication state calls for the fallback: the newest successful
// check is older than StaleAfter, or the last sync failed.
func Stale(st store.State, now time.Time) bool {
	if st.LastError != "" || st.Failures > 0 {
		return true
	}
	last := st.CheckedAt
	if last.IsZero() {
		last = st.VerifiedAt
	}
	return !last.IsZero() && now.Sub(last) > StaleAfter
}

// Needed reports whether reset events call for the fallback: the engine has no usable
// publication (the cache could not be loaded or verified, whatever the state's timestamps
// say: macrev2-1484-3), or the publication is stale or its last sync failed.
// A cache that holds nothing yet, with no sync outcome recorded (a fresh install before its
// first sync), waits for that first sync: its failure records LastError, which calls for the
// fallback, and its success makes the request unnecessary.
func Needed(d *digest.Digest, st store.State, loadErr error, now time.Time) bool {
	if errors.Is(loadErr, publication.ErrNoData) && neverSynced(st) {
		return false
	}
	return loadErr != nil || d == nil || Stale(st, now)
}

// OwnState is the part of the cached publication state that belongs to the publication source
// this app is configured for (base). The shared state also carries another source's last failure
// in the displayed LastError (publication mergeState): that diagnostic never counts against this
// source, whose own failures are always recorded in Failures as well (A09).
func OwnState(st store.State, base string) store.State {
	if st.Base == "" { // a state written before sources were named: it is this source's
		st.Sources, st.OtherBase, st.OtherAttemptAt, st.OtherNextCheckAt, st.OtherFailures = nil, "", time.Time{}, time.Time{}, 0
		return st
	}
	own := publication.StateFor(st, base)
	if st.Base == publication.NormalizeBase(base) {
		own.LastError = ""
	}
	return own
}

// StaleAt is the first instant Stale turns true by age alone for a state that is not already
// stale by failure; ok is false when no such instant exists.
func StaleAt(st store.State) (time.Time, bool) {
	if st.LastError != "" || st.Failures > 0 {
		return time.Time{}, false
	}
	last := st.CheckedAt
	if last.IsZero() {
		last = st.VerifiedAt
	}
	if last.IsZero() {
		return time.Time{}, false
	}
	return last.Add(StaleAfter + time.Nanosecond), true
}

// WakeAt is the next instant an idle engine needs a view built for the fallback. It asks the
// same question as the fetch (Needed, including a publication that failed to load or verify):
// when the fallback is needed now, the feeds' own next request deadline (nextDue) decides;
// otherwise the instant the publication ages into staleness (StaleAt).
func WakeAt(d *digest.Digest, st store.State, loadErr error, now time.Time, nextDue func() (time.Time, bool)) (time.Time, bool) {
	if Needed(d, st, loadErr, now) {
		return nextDue()
	}
	return StaleAt(st)
}

func neverSynced(st store.State) bool {
	return st.PublicationID == "" && st.ComponentHash == "" && st.CheckedAt.IsZero() && st.VerifiedAt.IsZero() &&
		st.LastAttemptAt.IsZero() && st.LastError == "" && st.Failures == 0
}

// Feed is one AIhot reset feed and the ModelPlan provider and tool row it feeds.
type Feed struct {
	Path     string // under the base URL, e.g. /api/v1/codex-resets/recent
	Provider string // the provider id the publication record carries
	Row      string // the tool row that shows the event: only fetched when the user has it
	Page     string // AIhot's public page, the canonical link when an event carries none
}

// Feeds are the four reset feeds AIhot documents (https://aihot.news/openapi-v1.json).
// Antigravity's covers Gemini on Antigravity.
var Feeds = []Feed{
	{"/api/v1/codex-resets/recent", "openai", "codex", "https://aihot.news/codex-reset"},
	{"/api/v1/antigravity-resets/recent", "google", "antigravity", "https://aihot.news/antigravity-reset"},
	{"/api/v1/claude-resets/recent", "anthropic", "claude", "https://aihot.news/claude-reset"},
	{"/api/v1/grok-bot-resets/recent", "xai", "grok", "https://aihot.news/grok-bot-reset"},
}

// Blocked is how long every feed stays quiet after AIhot answers 566 or 567: its one-hour
// per-address block, sent without Retry-After.
const Blocked = time.Hour

// Fallback fetches in the background and serves the last result without blocking a view.
type Fallback struct {
	Base      string
	HTTP      *http.Client
	UserAgent string
	Now       func() time.Time
	// ObserveNetwork supplies the engine's observer for background requests.
	ObserveNetwork func(context.Context) context.Context
	// OnChange is called after a fetch changed the cached records.
	OnChange func()

	mu           sync.Mutex
	feeds        map[string]*feedState
	blockedUntil time.Time
}

type feedState struct {
	records  []json.RawMessage
	etag     string
	nextAt   time.Time
	failures int
	running  bool
	// inactive: the last Records call skipped this feed (the user has no such tool row), so its
	// deadline is not one the engine will act on (MP-09).
	inactive bool
}

func New(userAgent string) *Fallback {
	return &Fallback{
		Base:      DefaultBase,
		HTTP:      &http.Client{Timeout: timeout, CheckRedirect: func(*http.Request, []*http.Request) error { return errors.New("redirects refused") }},
		UserAgent: userAgent,
		Now:       time.Now,
		feeds:     map[string]*feedState{},
	}
}

// Records returns the cached publication-shaped records of the feeds whose tool row the user
// has (has reports that) while stale is true, and starts a background fetch for each such feed
// that is due. While the publication is fresh it returns nil and makes no request.
func (f *Fallback) Records(stale bool, has func(row string) bool) []json.RawMessage {
	if f == nil || !stale {
		return nil
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	now := f.Now()
	var out []json.RawMessage
	for _, feed := range Feeds {
		if has != nil && !has(feed.Row) {
			if s := f.feeds[feed.Path]; s != nil {
				s.inactive = true
			}
			continue
		}
		s := f.feeds[feed.Path]
		if s == nil {
			s = &feedState{}
			f.feeds[feed.Path] = s
		}
		s.inactive = false
		if !s.running && !now.Before(s.nextAt) && !now.Before(f.blockedUntil) {
			s.running = true
			go f.fetch(feed, s)
		}
		out = append(out, s.records...)
	}
	return out
}

// NextDue is when a stale engine next has a request to make, so an idle engine can be woken for
// it: the earliest nextAt (or block end) among the feeds the last Records call asked about (the
// same set it fetches for; a feed whose tool row is gone is skipped, MP-09). Before any feed was
// asked it is due at once (the zero time). ok is false while every active feed is in flight.
func (f *Fallback) NextDue() (at time.Time, ok bool) {
	if f == nil {
		return time.Time{}, false
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.feeds) == 0 {
		return time.Time{}, true
	}
	for _, s := range f.feeds {
		if s.running || s.inactive {
			continue
		}
		t := s.nextAt
		if f.blockedUntil.After(t) {
			t = f.blockedUntil
		}
		if !ok || t.Before(at) {
			at, ok = t, true
		}
	}
	return at, ok
}

func (f *Fallback) fetch(feed Feed, s *feedState) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	if f.ObserveNetwork != nil {
		ctx = f.ObserveNetwork(ctx)
	}
	defer cancel()
	f.mu.Lock()
	etag := ""
	if len(s.records) > 0 || s.etag != "" {
		etag = s.etag
	}
	f.mu.Unlock()
	res := f.get(ctx, feed, etag)
	now := f.Now()
	f.mu.Lock()
	changed := false
	switch {
	case res.err != nil:
		s.failures++
		// Our own exponential backoff is capped at MaxBackoff; AIhot's Retry-After is its stated
		// minimum and always wins, also beyond the cap (macrev2-1484-4).
		wait := max(min(MinInterval<<min(s.failures, 4), MaxBackoff), res.retryAfter)
		if res.block {
			// 566/567 block this address on every AIhot API path for an hour.
			f.blockedUntil = now.Add(Blocked)
			wait = Blocked
		}
		s.nextAt = now.Add(wait)
	default:
		s.failures = 0
		s.nextAt = now.Add(MinInterval)
		if !res.notModified {
			changed = string(mustJSON(res.records)) != string(mustJSON(s.records))
			s.records, s.etag = res.records, res.etag
		}
	}
	s.running = false
	cb := f.OnChange
	f.mu.Unlock()
	if changed && cb != nil {
		cb()
	}
}

func mustJSON(v any) []byte { b, _ := json.Marshal(v); return b }

type result struct {
	records     []json.RawMessage
	etag        string
	retryAfter  time.Duration
	notModified bool
	block       bool
	err         error
}

func (f *Fallback) get(ctx context.Context, feed Feed, etag string) result {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, f.Base+feed.Path, nil)
	if err != nil {
		return result{err: err}
	}
	req.Header.Set("User-Agent", f.UserAgent)
	req.Header.Set("Accept", "application/json")
	if etag != "" {
		req.Header.Set("If-None-Match", etag)
	}
	resp, err := f.HTTP.Do(req)
	if err != nil {
		return result{err: err}
	}
	netproxy.ObserveResponse(ctx, resp)
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusNotModified:
		return result{notModified: true}
	case 566, 567:
		return result{block: true, err: errors.New("aihot blocked this address for an hour")}
	default:
		var wait time.Duration
		if s, err := strconv.ParseInt(resp.Header.Get("Retry-After"), 10, 64); err == nil && s > 0 {
			wait = time.Duration(min(s, maxRetryAfterSeconds)) * time.Second
		}
		return result{retryAfter: wait, err: errors.New("aihot status " + strconv.Itoa(resp.StatusCode))}
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil || len(b) > maxBytes {
		return result{err: errors.New("aihot response unreadable or too large")}
	}
	records, err := Records(b, feed)
	return result{records: records, etag: resp.Header.Get("ETag"), err: err}
}

type aihotEvent struct {
	ID          string     `json:"id"`
	Type        string     `json:"type"`
	Status      string     `json:"status"`
	CreatedAt   time.Time  `json:"createdAt"`
	ConfirmedAt *time.Time `json:"confirmedAt"`
	WithdrawnAt *time.Time `json:"withdrawnAt"`
	URL         string     `json:"url"`
	Schedule    *struct {
		Precision string    `json:"precision"`
		From      time.Time `json:"from"`
		Through   time.Time `json:"through"`
	} `json:"schedule"`
	Posts []struct {
		URL string `json:"url"`
	} `json:"posts"`
}

// Records maps an AIhot reset response of one feed to the publication record shape the
// projection reads, keeping AIhot's canonical event page and the original post links (the
// projection admits them as the aihot and original links). Only events of the two kinds the publication also carries are mapped; a
// malformed event is skipped, a malformed document is an error.
func Records(body []byte, feed Feed) ([]json.RawMessage, error) {
	var doc struct {
		SchemaVersion int               `json:"schemaVersion"`
		Events        []json.RawMessage `json:"events"`
	}
	if err := json.Unmarshal(body, &doc); err != nil || doc.SchemaVersion != 1 || len(doc.Events) > maxEvents*4 {
		return nil, errors.New("aihot response not understood")
	}
	out := []json.RawMessage{}
	for _, raw := range doc.Events {
		var e aihotEvent
		if json.Unmarshal(raw, &e) != nil || e.ID == "" || e.WithdrawnAt != nil || e.CreatedAt.IsZero() {
			continue
		}
		page := e.URL
		if page == "" {
			page = feed.Page
		}
		rec := map[string]any{"id": e.ID, "provider": feed.Provider, "publishedAt": e.CreatedAt, "observationUrl": page, "scope": nil}
		switch {
		case e.Type == "reset_credit":
			rec["eventType"] = "reset_credit_issued"
		case e.Type == "direct_reset" && e.Status == "announced":
			rec["eventType"] = "direct_reset_announced"
		case e.Type == "direct_reset" && e.Status == "confirmed":
			rec["eventType"] = "direct_reset_reported_complete"
		default:
			continue
		}
		switch e.Status {
		case "announced":
			rec["status"] = "upstream-announced"
		case "confirmed":
			rec["status"] = "upstream-confirmed"
			if e.ConfirmedAt != nil {
				rec["confirmedAt"] = e.ConfirmedAt
			}
		default:
			continue
		}
		if e.Schedule != nil && !e.Schedule.From.IsZero() && !e.Schedule.Through.IsZero() {
			rec["schedule"] = map[string]any{"precision": e.Schedule.Precision, "from": e.Schedule.From, "through": e.Schedule.Through}
		}
		if n := len(e.Posts); n > 0 {
			rec["url"] = e.Posts[n-1].URL // the earliest post: the original X status
		}
		b, err := json.Marshal(rec)
		if err != nil {
			continue
		}
		out = append(out, b)
		if len(out) == maxEvents {
			break
		}
	}
	return out, nil
}
