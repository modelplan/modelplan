// SPDX-License-Identifier: MIT

// Package blackbox is the reader black box (D692): an opt-in, local record of each refresh round of a
// quota reader, so a bad card can be traced to the round that produced it. One round is one line: a
// short id, the route, the trigger, the skip reason or HTTP statuses, the duration, the window count of
// the attempt, the cache decision and the card state that follows. Every word comes from a fixed
// vocabulary checked when the line is written; anything else becomes "other".
//
// When a round looks wrong (an empty answer, a parse failure, a window count that changed since the last
// good read) the line also carries the SHAPE of the response read before parsing: allow-listed key names,
// value types, null and empty arrays, number types and reset-time offsets. Never a value, a credential,
// an account or plan id, an email or raw text (shape.go). A non-JSON body is its kind and length only.
//
// Nothing is recorded unless the owner turned the black box on (Enable); the lines stay on this Mac in
// <cache>/observed/blackbox, at most 7 days and 5 MB (ring.go), and leave it only through the diagnostics
// export after a preview the owner has seen (preview.go).
//
// Method followed (no code copied) from Pulse ResponseLog.swift and ConnectionDiagnostic.swift
// (qunqin24/Pulse@637e08d): a per-check collector carried by the task (here the context), requests recorded at the one
// HTTP helper every reader uses, and a fixed allow-list report instead of redacting a dump. Deviations: we
// keep shapes, not redacted bodies, and we write them to disk under the owner's switch.
package blackbox

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"sync"
	"time"
)

// Trigger says who started a round.
const (
	TriggerAuto    = "auto"
	TriggerManual  = "manual"
	TriggerDesktop = "desktop"
)

var (
	providers = set("zai", "codex", "claude", "antigravity", "kiro", "copilot")
	routes    = set("saved-login", "pasted-key", "provider-file", "detected-key", "oauth", "app-server", "loopback", "cli", "acp", "stdio", "none")
	triggers  = set(TriggerAuto, TriggerManual, TriggerDesktop)
	skips     = set("not_due", "busy", "consent", "too_soon", "route_moved", "key_changed", "off", "reader_gate")
	caches    = set("replaced", "kept_last_good", "cleared", "unchanged", "dropped", "none")
	whys      = set("definite_failure", "key_changed", "no_previous", "failure_kept", "fresh_read", "reset")
	cards     = set("fresh", "stale", "no_usage_windows", "unreadable", "none")
	anomalies = set("empty", "parse", "window_change", "baseline")
	labels    = set("zai.quota_limit", "codex.usage", "codex.reset_credits", "codex.rpc_rate_limits", "claude.usage", "antigravity.quota", "kiro.usage", "copilot.quota")
)

func set(words ...string) map[string]bool {
	m := map[string]bool{}
	for _, w := range words {
		m[w] = true
	}
	return m
}

var (
	vocabMu sync.RWMutex
	codes   = map[string]bool{}
)

// SetCodes registers the reader error vocabulary (quota.readerErrorCodes). The black box cannot import
// the reader package, so the reader hands its list over at start-up; a code outside it is written "other".
func SetCodes(list []string) {
	vocabMu.Lock()
	defer vocabMu.Unlock()
	for _, c := range list {
		codes[c] = true
	}
}

func word(v string, allowed map[string]bool) string {
	if v == "" || allowed[v] {
		return v
	}
	return "other"
}

func code(v string) string {
	vocabMu.RLock()
	defer vocabMu.RUnlock()
	return word(v, codes)
}

// Response is one answer seen during a round.
type Response struct {
	FieldTypes map[string]uint8 `json:"fieldTypes,omitempty"`
	OutOfRange bool             `json:"outOfRange,omitempty"`
	Label      string           `json:"label"`
	Status     int              `json:"status"` // HTTP status; 0 for a runtime (RPC) answer
	Bytes      int              `json:"bytes"`
	Shape      json.RawMessage  `json:"shape,omitempty"` // only on an anomaly line
}

// Record is one line of the black box.
type Record struct {
	V           int        `json:"v"`
	ID          string     `json:"id"`
	At          time.Time  `json:"at"`
	Provider    string     `json:"provider"`
	Route       string     `json:"route,omitempty"`
	Trigger     string     `json:"trigger"`
	Skip        string     `json:"skip,omitempty"`
	HTTP        []int      `json:"http,omitempty"`
	MS          int64      `json:"ms"`
	Code        string     `json:"code,omitempty"`
	Empty       bool       `json:"empty,omitempty"`
	Windows     *int       `json:"windows,omitempty"` // this attempt, before any kept reading
	Cache       string     `json:"cache,omitempty"`
	CacheWhy    string     `json:"cacheWhy,omitempty"`
	Card        string     `json:"card,omitempty"`
	CardWindows int        `json:"cardWindows"`
	Anomaly     string     `json:"anomaly,omitempty"`
	Responses   []Response `json:"responses,omitempty"`
}

// Round collects one refresh round. Every method is safe on a nil *Round, which is what From returns
// while the black box is off, so call sites need no checks.
type Round struct {
	mu        sync.Mutex
	cache     string
	session   string // the enable session that owns this round (D692-4)
	started   time.Time
	rec       Record
	shapes    []json.RawMessage
	parse     bool // the reader could not use the answer it recorded
	committed bool // the reading was published under unchanged consent (D692-3)
	done      bool
}

type roundKey struct{}
type triggerKey struct{}

// WithTrigger marks who started the refresh carried by ctx (the app-server planner sets it).
func WithTrigger(ctx context.Context, trigger string) context.Context {
	return context.WithValue(ctx, triggerKey{}, trigger)
}

// TriggerOf is the trigger set by WithTrigger, or fallback.
func TriggerOf(ctx context.Context, fallback string) string {
	if t, ok := ctx.Value(triggerKey{}).(string); ok && t != "" {
		return t
	}
	return fallback
}

// now is the wall clock; tests replace it.
var now = time.Now

// Begin starts a round for provider when the black box is on, else returns nil. The round rides on the
// returned context, so the HTTP helper below the reader can add its responses.
func Begin(ctx context.Context, cache, provider, trigger string) (context.Context, *Round) {
	if cache == "" {
		return ctx, nil
	}
	session := Session(cache)
	if session == "" {
		return ctx, nil
	}
	r := &Round{cache: cache, session: session, started: now()}
	r.rec = Record{V: 1, ID: shortID(), At: r.started.UTC().Truncate(time.Second), Provider: provider, Trigger: trigger}
	return context.WithValue(ctx, roundKey{}, r), r
}

// From returns the round carried by ctx, or nil.
func From(ctx context.Context) *Round {
	if ctx == nil {
		return nil
	}
	r, _ := ctx.Value(roundKey{}).(*Round)
	return r
}

func shortID() string {
	var b [4]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "00000000"
	}
	return hex.EncodeToString(b[:])
}

// Route sets the route the round read through.
func (r *Round) Route(route string) {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.rec.Route = route
	r.mu.Unlock()
}

// Skip records why nothing was asked in this round.
func (r *Round) Skip(reason string) {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.rec.Skip = reason
	r.mu.Unlock()
}

// Response records one answer: its status, its size and, computed now from the bytes read before any
// parsing, its shape. The bytes themselves are never kept. status 0 is a runtime (RPC) answer.
func (r *Round) Response(label string, status int, contentType string, body []byte) {
	if r == nil {
		return
	}
	var signals healthSignals
	shape := responseShape(label, contentType, body, now(), &signals)
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.rec.Responses) >= 4 {
		return
	}
	if status != 0 {
		r.rec.HTTP = append(r.rec.HTTP, status)
	}
	r.rec.Responses = append(r.rec.Responses, Response{Label: label, Status: status, Bytes: len(body), FieldTypes: signals.Types, OutOfRange: signals.OutOfRange})
	r.shapes = append(r.shapes, shape)
}

// Status records an HTTP status with no body read (a refusal or an error status).
func (r *Round) Status(status int) {
	if r == nil {
		return
	}
	r.mu.Lock()
	if len(r.rec.HTTP) < 8 {
		r.rec.HTTP = append(r.rec.HTTP, status)
	}
	r.mu.Unlock()
}

// ParseFailure marks the recorded answer as one the reader could not use (a runtime error that quoted
// the usage body), so the line keeps its shape.
func (r *Round) ParseFailure() {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.parse = true
	r.mu.Unlock()
}

// Commit marks the round's reading as published. The caller calls it inside the consent publication
// (under the consent lock, after the fence check), so only a round whose reading was kept under unchanged
// consent keeps its answers (D692-3).
func (r *Round) Commit() {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.committed = true
	r.mu.Unlock()
}

// Committed reports Commit.
func (r *Round) Committed() bool {
	if r == nil {
		return false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.committed
}

// Discard drops everything the round learned from the provider (statuses, answers, shapes, result,
// decisions) and keeps a skip line with reason. Used when consent changed before the reading was
// published: such a round leaves no response metadata and no baseline.
func (r *Round) Discard(reason string) {
	if r == nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.done {
		return
	}
	keep := r.rec
	r.rec = Record{V: 1, ID: keep.ID, At: keep.At, Provider: keep.Provider, Route: keep.Route, Trigger: keep.Trigger, Skip: reason}
	r.shapes, r.parse, r.committed = nil, false, false
}

// Asked reports whether any answer (an HTTP status or a runtime answer) was seen in this round.
func (r *Round) Asked() bool {
	if r == nil {
		return false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.rec.HTTP) > 0 || len(r.rec.Responses) > 0
}

// Result records the attempt: its reader error code ("" when it read), whether the answer held no
// usable window, and the window count it produced before any kept reading was put back.
func (r *Round) Result(code string, empty bool, windows int) {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.rec.Code, r.rec.Empty = code, empty || r.rec.Empty
	w := windows
	r.rec.Windows = &w
	r.mu.Unlock()
}

// MarkEmpty records a structurally valid windowless answer before fallback or cache reconciliation.
func (r *Round) MarkEmpty() {
	if r == nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.rec.Empty = true
}

// Cache records what happened to the last good reading and why.
func (r *Round) Cache(decision, why string) {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.rec.Cache, r.rec.CacheWhy = decision, why
	r.mu.Unlock()
}

// Card records what the published entry shows after this round.
func (r *Round) Card(state string, windows int) {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.rec.Card, r.rec.CardWindows = state, windows
	r.mu.Unlock()
}

// Finish writes the round once. A write failure is ignored: the black box never fails a read.
func (r *Round) Finish() {
	if r == nil {
		return
	}
	r.mu.Lock()
	if r.done {
		r.mu.Unlock()
		return
	}
	r.done = true
	r.rec.MS = now().Sub(r.started).Milliseconds()
	rec := r.rec
	rec.Responses = append([]Response(nil), r.rec.Responses...)
	shapes := append([]json.RawMessage(nil), r.shapes...)
	parse := r.parse
	r.mu.Unlock()
	if Session(r.cache) != r.session {
		return // turned off (and maybe on again) while the round ran: it belongs to a deleted session
	}
	rec.Anomaly = anomaly(r.cache, r.session, rec, parse)
	if rec.Anomaly != "" {
		for i := range rec.Responses {
			if i < len(shapes) {
				rec.Responses[i].Shape = shapes[i]
			}
		}
	}
	_ = appendRecord(r.cache, r.session, sanitize(rec), now())
}

// anomaly decides whether this line keeps the response shapes. The last good window count per provider
// and route lives in last.json next to the ring; the first good read after the switch is turned on is
// kept as a baseline shape for fixtures.
func anomaly(cache, session string, rec Record, parse bool) string {
	if rec.Skip != "" || len(rec.Responses) == 0 {
		return ""
	}
	switch {
	case parse || rec.Code == "parse_error" || rec.Code == "schema_changed":
		return "parse"
	case rec.Empty || rec.Code == "" && rec.Windows != nil && *rec.Windows == 0:
		return "empty"
	}
	if rec.Code != "" || rec.Windows == nil {
		return ""
	}
	key := rec.Provider + "/" + rec.Route
	last, had := lastWindows(cache, key)
	rememberWindows(cache, session, key, *rec.Windows)
	switch {
	case !had:
		return "baseline"
	case last != *rec.Windows:
		return "window_change"
	}
	return ""
}

// sanitize forces every word onto its vocabulary, so a caller mistake cannot write free text.
func sanitize(rec Record) Record {
	rec.V = 1
	if !hexID.MatchString(rec.ID) {
		rec.ID = "00000000"
	}
	rec.Provider = word(rec.Provider, providers)
	rec.Route = word(rec.Route, routes)
	rec.Trigger = word(rec.Trigger, triggers)
	if rec.Trigger == "" {
		rec.Trigger = TriggerAuto
	}
	rec.Skip = word(rec.Skip, skips)
	rec.Code = code(rec.Code)
	rec.Cache = word(rec.Cache, caches)
	if rec.CacheWhy != "" && !whys[rec.CacheWhy] {
		rec.CacheWhy = code(rec.CacheWhy)
	}
	rec.Card = word(rec.Card, cards)
	rec.Anomaly = word(rec.Anomaly, anomalies)
	if len(rec.HTTP) > 8 {
		rec.HTTP = rec.HTTP[:8]
	}
	for i, s := range rec.HTTP {
		if s < 100 || s > 599 {
			rec.HTTP[i] = 0
		}
	}
	out := rec.Responses[:0:0]
	for _, resp := range rec.Responses {
		resp.Label = word(resp.Label, labels)
		p, known := profiles[resp.Label]
		resp.OutOfRange = known && resp.OutOfRange
		if len(resp.FieldTypes) != 0 {
			fields := make(map[string]uint8)
			for k, mask := range resp.FieldTypes {
				if hasKey(p, k) && mask != 0 && mask&^allFieldTypes == 0 {
					fields[k] = mask
				}
			}
			resp.FieldTypes = fields
		}
		if resp.Shape != nil {
			// Canonical re-encoding: a duplicate member or a non-canonical spelling never survives (D692-2).
			if c, ok := canonicalShape(resp.Shape); ok && ShapeSafe(c) && ValidShape(resp.Label, c) {
				resp.Shape = c
			} else {
				resp.Shape = json.RawMessage(`{"$withheld":"guard"}`)
			}
		}
		out = append(out, resp)
	}
	rec.Responses = out
	return rec
}
