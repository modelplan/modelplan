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
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/modelplan/modelplan/cli/internal/store"
)

const (
	// DefaultURL is AIhot's recent Codex reset events (public, anonymous, no key).
	DefaultURL = "https://aihot.news/api/v1/codex-resets/recent"
	// StaleAfter is how old the newest successful publication check may be before the fallback is used.
	StaleAfter = 2 * time.Hour
	// MinInterval is the least time between two requests; MaxBackoff caps the failure backoff.
	MinInterval = 15 * time.Minute
	MaxBackoff  = 2 * time.Hour
	timeout     = 10 * time.Second
	maxBytes    = 1 << 20
	maxEvents   = 100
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

// Fallback fetches in the background and serves the last result without blocking a view.
type Fallback struct {
	URL       string
	HTTP      *http.Client
	UserAgent string
	Now       func() time.Time
	// OnChange is called after a fetch changed the cached records.
	OnChange func()

	mu       sync.Mutex
	records  []json.RawMessage
	nextAt   time.Time
	failures int
	running  bool
}

func New(userAgent string) *Fallback {
	return &Fallback{
		URL:       DefaultURL,
		HTTP:      &http.Client{Timeout: timeout, CheckRedirect: func(*http.Request, []*http.Request) error { return errors.New("redirects refused") }},
		UserAgent: userAgent,
		Now:       time.Now,
	}
}

// Records returns the cached publication-shaped records while stale is true and starts a
// background fetch when one is due. While the publication is fresh it returns nil and makes no request.
func (f *Fallback) Records(stale bool) []json.RawMessage {
	if f == nil || !stale {
		return nil
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.running && !f.Now().Before(f.nextAt) {
		f.running = true
		go f.fetch()
	}
	return f.records
}

func (f *Fallback) fetch() {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	records, retryAfter, err := f.get(ctx)
	now := f.Now()
	f.mu.Lock()
	changed := false
	if err != nil {
		f.failures++
		wait := MinInterval << min(f.failures, 4)
		wait = min(max(wait, retryAfter), MaxBackoff)
		f.nextAt = now.Add(wait)
	} else {
		f.failures = 0
		f.nextAt = now.Add(MinInterval)
		changed = string(mustJSON(records)) != string(mustJSON(f.records))
		f.records = records
	}
	f.running = false
	cb := f.OnChange
	f.mu.Unlock()
	if changed && cb != nil {
		cb()
	}
}

func mustJSON(v any) []byte { b, _ := json.Marshal(v); return b }

func (f *Fallback) get(ctx context.Context) ([]json.RawMessage, time.Duration, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, f.URL, nil)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("User-Agent", f.UserAgent)
	req.Header.Set("Accept", "application/json")
	resp, err := f.HTTP.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		var wait time.Duration
		if s, err := strconv.Atoi(resp.Header.Get("Retry-After")); err == nil && s > 0 {
			wait = time.Duration(s) * time.Second
		}
		return nil, wait, errors.New("aihot status " + strconv.Itoa(resp.StatusCode))
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil || len(b) > maxBytes {
		return nil, 0, errors.New("aihot response unreadable or too large")
	}
	records, err := Records(b)
	return records, 0, err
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

// Records maps an AIhot reset response to the publication record shape the projection reads.
// Only the Codex (openai) events of the two kinds the publication also carries are mapped; a
// malformed event is skipped, a malformed document is an error.
func Records(body []byte) ([]json.RawMessage, error) {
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
		rec := map[string]any{"id": e.ID, "provider": "openai", "publishedAt": e.CreatedAt, "observationUrl": "https://aihot.news/codex-reset", "scope": nil}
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
		if e.Schedule != nil {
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
