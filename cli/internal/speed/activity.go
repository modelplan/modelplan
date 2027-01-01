// SPDX-License-Identifier: MIT
package speed

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/modelplan/modelplan/cli/internal/confine"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/idlework"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// TurnActivity is independent of token/rate eligibility. RecordAt is the original
// event time; only the explicitly marked fallback uses the file's write time.
type TurnActivity struct {
	Phase     string    `json:"phase"`
	RecordAt  time.Time `json:"recordAt"`
	ExpiresAt time.Time `json:"expiresAt"`
}

// ActivityBinding is an existing per-session ledger association, never a source
// default. Key is private correlation material and is not emitted on the wire.
type ActivityBinding struct {
	Source, Key, SubscriptionRef string
	SessionRef                   string
	Verified                     bool
	NotBefore                    time.Time
}
type SessionActivity struct {
	TurnActivity
	Source, SessionKey, SessionRef, SubscriptionRef string
	// StartedAt (ZCode only): when the deciding turn started, from its turn.started record, in the tail
	// or seen there by this observer before. Zero when neither: a later record of the turn is no start.
	// A binding that began later than this, or an unknown start, never takes the turn (b11-owner-4
	// ZC-1, ZC-5).
	StartedAt time.Time
	// SubagentAt is the active child's write time. RecordAt still gates the parent binding.
	SubagentAt      *time.Time
	claudeTurnEnded bool
}
type activityCache struct {
	modified time.Time
	size     int64
	verdicts []SessionActivity
	turns    []zcodeTurn // ZCode: the tail's turns, decided together with the other logs'
}
type ActivityObserver struct {
	mu    sync.Mutex
	cache map[string]activityCache
	refs  map[string]string
	// turns: the start and end of each ZCode turn seen in a log so far, while a log still names it.
	turns []zcodeTurn
}

func NewActivityObserver() *ActivityObserver {
	return &ActivityObserver{cache: map[string]activityCache{}, refs: map[string]string{}}
}

// Observe never overlaps a previous scan. Its cache retains verdicts, not tails,
// content, configuration, turn IDs (a ZCode turn's is hashed) or credentials. Expiry is recomputed on hits.
func (o *ActivityObserver) Observe(ctx context.Context, logs []LiveLog, bindings []ActivityBinding, now time.Time) []SessionActivity {
	return o.ObserveAdmitted(ctx, func() bool { return true }, logs, bindings, now, nil)
}

// ObserveAdmitted asks admit, the live consent check, immediately before it opens a log (a new or
// changed one, or one whose last read failed). When admit refuses, the sample says nothing (macrevb-1641-1).
func (o *ActivityObserver) ObserveAdmitted(ctx context.Context, admit func() bool, logs []LiveLog, bindings []ActivityBinding, now time.Time, allowZCode func(time.Time, string) bool) []SessionActivity {
	if !o.mu.TryLock() {
		return nil
	}
	defer o.mu.Unlock()
	owned := map[string]string{}
	knownRefs := map[string]string{}
	starts := map[string]time.Time{}
	ambiguous := map[string]bool{}
	for _, b := range bindings {
		if !b.Verified {
			continue
		}
		key := b.Source + "\x00" + b.Key
		if b.NotBefore.After(starts[key]) {
			starts[key] = b.NotBefore
		}
		if b.SessionRef != "" {
			knownRefs[key] = b.SessionRef
		}
		if b.SubscriptionRef == "" {
			continue
		}
		if old := owned[key]; old != "" && old != b.SubscriptionRef {
			ambiguous[key] = true
		}
		owned[key] = b.SubscriptionRef
	}
	seen := map[string]bool{}
	verdicts := []SessionActivity{}
	turns := []zcodeTurn{}
	unread := false
	remaining := maxLive
	out := []SessionActivity{}
	for i, log := range logs {
		if i >= maxLive || ctx.Err() != nil {
			break
		}
		fi, err := os.Lstat(log.Path)
		if err != nil || !fi.Mode().IsRegular() || fi.ModTime().After(now) {
			continue
		}
		oldParent := fi.ModTime().Before(now.Add(-LiveWithin))
		if oldParent && !log.activityChild {
			continue
		}
		seen[log.Path] = true
		cached, admitted := o.activityFor(log, fi, now, admit)
		if !admitted {
			return nil
		}
		if cached == nil {
			unread = unread || log.Source == "zcode"
			continue
		}
		for _, v := range cached.verdicts {
			// A child can start or finish without changing the parent's cache key.
			if v.claudeTurnEnded && remaining > 0 && claudeSubagentOf(log.Source, log.Path) == "" {
				if !o.claudeSubagentActivity(log.Path, fi.ModTime(), now, admit, seen, &remaining, &v) {
					return nil
				}
			}
			if !oldParent || v.SubagentAt != nil {
				verdicts = append(verdicts, v)
			}
		}
		turns = append(turns, cached.turns...)
	}
	zcode, remembered := zcodeVerdicts(turns, o.turns, unread, now, allowZCode)
	o.turns = remembered
	for _, v := range append(verdicts, zcode...) {
		key := v.Source + "\x00" + v.SessionKey
		if !ambiguous[key] && !v.RecordAt.Before(starts[key]) {
			v.SubscriptionRef = owned[key]
			v.SessionRef = knownRefs[key]
		}
		if v.SessionRef == "" {
			if o.refs[key] == "" {
				if len(o.refs) >= maxSessions {
					continue
				}
				o.refs[key] = newRef()
			}
			v.SessionRef = o.refs[key]
		}
		if !now.Before(v.ExpiresAt) {
			v.Phase = "finished"
		}
		out = append(out, v)
	}
	for path := range o.cache {
		if !seen[path] {
			delete(o.cache, path)
		}
	}
	active := map[string]bool{}
	for _, v := range out {
		active[v.Source+"\x00"+v.SessionKey] = true
	}
	for key := range o.refs {
		if !active[key] {
			delete(o.refs, key)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Source+out[i].SessionKey < out[j].Source+out[j].SessionKey })
	return out
}

// Only these exceptional prefix checks inspect content. They neither decode nor retain arbitrary
// text: at most the length of a fixed marker is decoded and compared. Other JSON
// content/arguments/output fields are skipped by the typed decoder. JSON-escaped prefixes are accepted too.
type interrupted bool

// jsonStringPrefix decodes at most n characters from the start of a JSON string value.
func jsonStringPrefix(b []byte, n int) (string, bool) {
	if len(b) == 0 || b[0] != '"' {
		return "", false
	}
	var prefix strings.Builder
	for i := 1; i < len(b) && prefix.Len() < n; {
		if b[i] == '"' {
			break
		}
		if b[i] != '\\' {
			prefix.WriteByte(b[i])
			i++
			continue
		}
		k := 2
		if i+1 < len(b) && b[i+1] == 'u' {
			k = 6
		}
		if i+k > len(b) {
			break
		}
		var unit string
		if json.Unmarshal(append(append([]byte{'"'}, b[i:i+k]...), '"'), &unit) != nil {
			break
		}
		prefix.WriteString(unit)
		i += k
	}
	return prefix.String(), true
}

func (v *interrupted) UnmarshalJSON(b []byte) error {
	const marker = "[Request interrupted by user"
	if prefix, ok := jsonStringPrefix(b, len(marker)); ok {
		*v = interrupted(strings.HasPrefix(prefix, marker))
	} else if len(b) > 0 && b[0] == '[' {
		var blocks []struct {
			Text interrupted `json:"text"`
		}
		if json.Unmarshal(b, &blocks) == nil {
			for _, block := range blocks {
				if block.Text {
					*v = true
				}
			}
		}
	}
	return nil
}

// localCommand reads Claude Code's local slash-command markers (D507 item 11; Token Monitor@282dbc6
// src/shared/providers/claude/sessionMetadata.js:215-300): the meta caveat written before a command
// that runs in the client, and the command's output. Only a plain-string content is a marker.
type localCommand struct{ caveat, output bool }

func (v *localCommand) UnmarshalJSON(b []byte) error {
	const lead = 64 // leading whitespace allowed before the marker
	prefix, ok := jsonStringPrefix(b, lead+len("<local-command-caveat>"))
	if !ok {
		return nil
	}
	prefix = strings.TrimLeft(prefix, " \t\r\n")
	v.caveat = strings.HasPrefix(prefix, "<local-command-caveat>")
	v.output = strings.HasPrefix(prefix, "<local-command-stdout>") || strings.HasPrefix(prefix, "<local-command-stderr>")
	return nil
}

// claudeUser is a Claude Code user record as far as activity needs it.
type claudeUser struct {
	Meta    bool `json:"isMeta"`
	Compact bool `json:"isCompactSummary"`
	Message struct {
		Content interrupted  `json:"content"`
		Local   localCommand `json:"-"`
	} `json:"message"`
}

func decodeClaudeUser(line []byte) (claudeUser, bool) {
	var u claudeUser
	if json.Unmarshal(line, &u) != nil {
		return u, false
	}
	var local struct {
		Message struct {
			Content localCommand `json:"content"`
		} `json:"message"`
	}
	if json.Unmarshal(line, &local) != nil {
		return u, false
	}
	u.Message.Local = local.Message.Content
	return u, true
}

// activityMessage is Claude's message object. ZCode's log records carry "message" as a plain
// string; a typed object field made the decoder reject every real ZCode line (b8-owner-28).
type activityMessage struct {
	Stop *string
}

func (m *activityMessage) UnmarshalJSON(b []byte) error {
	var o struct {
		Stop *string `json:"stop_reason"`
	}
	if len(b) > 0 && b[0] == '{' && json.Unmarshal(b, &o) == nil {
		m.Stop = o.Stop
	}
	return nil
}

type zcodeRequestIdentity struct {
	BaseURL    string `json:"baseURL"`
	ProviderID string `json:"providerId"`
	ModelID    string `json:"modelId"`
}

func (r zcodeRequestIdentity) storefront() string {
	if strings.TrimSpace(r.BaseURL) != "" {
		if storefront := ZCodeStorefrontForURL(r.BaseURL); storefront != "" {
			return storefront
		}
		return "other"
	}
	return zcodeRequestStorefront(r.ProviderID, r.ModelID)
}

type activityLine struct {
	zcodeRequestIdentity
	Interrupted  bool   `json:"-"`
	LocalCommand bool   `json:"-"`
	Type         string `json:"type"`
	Timestamp    string `json:"timestamp"`
	Event        string `json:"event"`
	Session      string `json:"sessionId"`
	Turn         string `json:"turnId"`
	Context      struct {
		zcodeRequestIdentity
		Session string `json:"sessionId"`
		Turn    string `json:"turnId"`
	} `json:"context"`
	Message activityMessage `json:"message"`
	Payload struct {
		Type string `json:"type"`
	} `json:"payload"`
}

func activityPhase(l activityLine, source string) string {
	switch source {
	case "claude-code":
		if l.Type == "user" {
			if l.Interrupted || l.LocalCommand {
				return "finished"
			}
			return "model"
		}
		if l.Type == "assistant" {
			if l.Message.Stop == nil {
				return "model"
			}
			if *l.Message.Stop == "tool_use" {
				return "tool"
			}
			return "finished"
		}
	case "codex":
		switch l.Payload.Type {
		case "task_complete", "turn_aborted":
			return "finished"
		case "task_started":
			return "model"
		case "function_call", "custom_tool_call", "local_shell_call", "web_search_call", "tool_search_call":
			return "tool"
		}
		// Pulse@e66568f AgentActivity.swift verdict(in:provider:) .codex: a tool's result hands the move back.
		if strings.HasSuffix(l.Payload.Type, "_call_output") || l.Payload.Type == "tool_search_output" {
			return "model"
		}
	case toolid.ZCodeSource:
		switch l.Event {
		case "turn.started", "model.started", "model.request.started":
			return "model"
		case "tool.call.started":
			return "tool"
		case "tool.call.completed", "tool.call.failed", "model.request.completed", "model.request.failed":
			return "model"
		case "turn.completed", "turn.failed", "turn.aborted", "turn.cancelled":
			return "finished"
		}
	}
	return ""
}

// claudeCaveatBefore: the message record before this one is the meta caveat of a local command
// (a caveat covers only the next message record).
func claudeCaveatBefore(lines [][]byte) bool {
	for i := len(lines) - 1; i >= 0; i-- {
		var head struct {
			Type string `json:"type"`
		}
		if json.Unmarshal(lines[i], &head) != nil || head.Type != "user" && head.Type != "assistant" {
			continue
		}
		if head.Type != "user" {
			return false
		}
		u, ok := decodeClaudeUser(lines[i])
		return ok && u.Meta && u.Message.Local.caveat
	}
	return false
}

func turnActivity(phase string, at time.Time) TurnActivity {
	grace := 90 * time.Second
	if phase == "tool" {
		grace = LiveWithin
	}
	if phase == "fallback" {
		grace = 30 * time.Second
	}
	if phase == "finished" {
		grace = LiveWithin
	}
	return TurnActivity{phase, at, at.Add(grace)}
}

// activityFor shares the same cache and live consent check for selected logs and
// subagents. A failed read is retried next time. Withdrawal cancels the sample.
func (o *ActivityObserver) activityFor(log LiveLog, fi os.FileInfo, now time.Time, admit func() bool) (*activityCache, bool) {
	cached, ok := o.cache[log.Path]
	if ok && cached.modified.Equal(fi.ModTime()) && cached.size == fi.Size() {
		return &cached, true
	}
	if !admit() {
		return nil, false
	}
	tail, turns, err := readActivityTail(log, fi, now)
	if err != nil {
		delete(o.cache, log.Path)
		return nil, true
	}
	cached = activityCache{fi.ModTime(), fi.Size(), tail, turns}
	o.cache[log.Path] = cached
	return &cached, true
}

// readActivityTail returns the raw verdict before expiry, or the turns of ZCode's shared log.
func readActivityTail(log LiveLog, fi os.FileInfo, now time.Time) ([]SessionActivity, []zcodeTurn, error) {
	f, err := openLog(log.Path)
	if err != nil {
		return nil, nil, err
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil || !os.SameFile(fi, opened) {
		return nil, nil, os.ErrInvalid
	}
	tail := int64(liveTail)
	if log.Source == "zcode" {
		tail = zcodeTail
	}
	offset := max(int64(0), fi.Size()-tail)
	if _, err = f.Seek(offset, io.SeekStart); err != nil {
		return nil, nil, err
	}
	idlework.Open()
	b, err := io.ReadAll(io.LimitReader(f, tail))
	idlework.Read(len(b))
	if err != nil {
		return nil, nil, err
	}
	defer clear(b)
	idlework.Decode()
	after, err := f.Stat()
	if err != nil || after.Size() != fi.Size() || !after.ModTime().Equal(fi.ModTime()) {
		return nil, nil, os.ErrInvalid
	}
	if offset > 0 {
		if n := bytes.IndexByte(b, '\n'); n >= 0 {
			b = b[n+1:]
		} else {
			return nil, nil, nil
		}
	}
	lines := bytes.Split(b, []byte{'\n'})
	sessions := map[string]SessionActivity{}
	recognized := false
	var zrecs []zcodeTailRecord // newest first
	for i := len(lines) - 1; i >= 0; i-- {
		var l activityLine
		if json.Unmarshal(lines[i], &l) != nil {
			continue
		}
		if log.Source == "claude-code" && l.Type == "user" {
			user, ok := decodeClaudeUser(lines[i])
			// A meta record (a caveat, a skill's injected text) and a compaction's summary are not
			// prompts: an older record decides (D507 item 11).
			if !ok || user.Meta || user.Compact {
				continue
			}
			l.Interrupted = bool(user.Message.Content)
			// A local command's output, or the command its caveat introduces, gets no model answer.
			l.LocalCommand = user.Message.Local.output || claudeCaveatBefore(lines[:i])
		}
		if l.Session == "" {
			l.Session = l.Context.Session
		}
		if l.Turn == "" {
			l.Turn = l.Context.Turn
		}
		phase := activityPhase(l, log.Source)
		if phase == "" && !(log.Source == "zcode" && l.Event == "model.sdk.stream.completed") {
			continue
		}
		recognized = true
		at, err := time.Parse(time.RFC3339Nano, l.Timestamp)
		if err != nil || at.After(now) {
			if log.Source != "zcode" {
				break
			}
			continue
		}
		key := fileKey(log.Path)
		if log.Source == "zcode" {
			// Pulse@fd98328 AgentActivity.swift:497: a turn id is all a lifecycle record needs; a
			// session id is optional on any record of the turn (b11-owner-4, ZC-6). Decided below,
			// once every record of the tail is known.
			if l.Turn != "" {
				// Model request records can name an endpoint or provider even when the lifecycle
				// start only names the turn. Retain the classified storefront, never the URL.
				identity := l.zcodeRequestIdentity
				if identity.BaseURL == "" && identity.ProviderID == "" && identity.ModelID == "" {
					identity = l.Context.zcodeRequestIdentity
				}
				zrecs = append(zrecs, zcodeTailRecord{turn: l.Turn, session: l.Session, phase: phase, at: at,
					started: l.Event == "turn.started", storefront: identity.storefront()})
			}
			continue
		}
		v := SessionActivity{TurnActivity: turnActivity(phase, at), Source: log.Source, SessionKey: key}
		v.claudeTurnEnded = log.Source == toolid.ClaudeCodeSource && l.Type == "assistant" && phase == "finished"
		old, exists := sessions[key]
		if !exists || old.Phase == "finished" && v.Phase != "finished" {
			sessions[key] = v
		}
		break // one record decides a Claude Code or Codex log
	}
	// ZCode writes process heartbeats to this same log while idle. Only a
	// timestamped turn lifecycle can make it active.
	if !recognized && log.Source != "zcode" {
		key := fileKey(log.Path)
		sessions[key] = SessionActivity{TurnActivity: turnActivity("fallback", fi.ModTime()), Source: log.Source, SessionKey: key}
	}
	out := []SessionActivity{}
	for _, v := range sessions {
		out = append(out, v)
	}
	return out, zcodeTurns(zrecs), nil
}

// TokenMonitor@b8252c95 sessionLive.js RUNNING_WINDOW_MS. The parent keeps its
// original record time for binding, even when the child's write extends activity.
const claudeSubagentWindow = 10 * time.Minute

// claudeSubagentActivity returns false only on withdrawal. Bound directory entries
// across the sample, including non-logs, and read at most one liveTail per candidate.
func (o *ActivityObserver) claudeSubagentActivity(parent string, written, now time.Time, admit func() bool, seen map[string]bool, remaining *int, v *SessionActivity) bool {
	if !strings.HasSuffix(parent, ".jsonl") {
		return true
	}
	session := strings.TrimSuffix(parent, ".jsonl")
	dir := filepath.Join(session, "subagents")
	for _, root := range HistoryRoots() {
		rel, ok := confine.Within(root, dir)
		if !ok || filepath.Base(root) != "projects" {
			continue
		}
		if !admit() {
			return false
		}
		if !checkedLogParents(dir, root, map[string]bool{}) {
			return true
		}
		if info, err := os.Lstat(dir); err != nil || !info.IsDir() {
			return true
		}
		r, err := os.OpenRoot(root)
		if err != nil {
			return true
		}
		defer r.Close()
		d, err := r.Open(rel)
		if err != nil {
			return true
		}
		defer d.Close()
		if !admit() {
			return false
		}
		entries, _ := d.ReadDir(min(*remaining, 16))
		*remaining -= len(entries)
		idlework.Entries(len(entries))
		for _, entry := range entries {
			if !entry.Type().IsRegular() || !strings.HasSuffix(entry.Name(), ".jsonl") {
				continue
			}
			fi, err := entry.Info()
			if err != nil || !fi.ModTime().After(written) || !fi.ModTime().After(v.RecordAt) || !recentClaudeSubagent(fi.ModTime(), now) {
				continue
			}
			path := filepath.Join(dir, entry.Name())
			seen[path] = true
			child := LiveLog{Path: path, Source: v.Source, Sidechain: true}
			cached, admitted := o.activityFor(child, fi, now, admit)
			if !admitted {
				return false
			}
			if cached == nil || len(cached.verdicts) != 1 {
				continue
			}
			phase := cached.verdicts[0].Phase
			if phase != "model" && phase != "tool" {
				continue
			}
			if !admit() {
				return false
			}
			if !claudeSubagentFinished(path) {
				v.Phase = phase
				written = fi.ModTime()
				v.SubagentAt = &written
				v.ExpiresAt = written.Add(claudeSubagentWindow)
			}
		}
		return true
	}
	return true
}

func recentClaudeSubagent(written, now time.Time) bool {
	return !written.After(now) && now.Sub(written) < claudeSubagentWindow
}

// TokenMonitor sessionMetadata.js subagentWorkingAfter treats absent or unreadable
// metadata as inconclusive. Only a bounded, explicit completion overrides the tail.
func claudeSubagentFinished(path string) bool {
	meta := strings.TrimSuffix(path, ".jsonl") + ".meta.json"
	fi, err := os.Lstat(meta)
	if err != nil || !fi.Mode().IsRegular() || fi.Size() > 16<<10 {
		return false
	}
	f, err := openLog(meta)
	if err != nil {
		return false
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil || !os.SameFile(fi, opened) {
		return false
	}
	idlework.Open()
	b, err := io.ReadAll(io.LimitReader(f, 16<<10))
	idlework.Read(len(b))
	defer clear(b)
	var state struct {
		Finished bool `json:"finished"`
	}
	return err == nil && json.Unmarshal(b, &state) == nil && state.Finished
}

// ExistingActivityBindings deliberately excludes Live's historical source-level
// fallback. Only the per-session observation ledger supplies provenance.
func ExistingActivityBindings(cache string, admission consent.Admission) []ActivityBinding {
	l, ok := loadPerf(cache)
	if !ok {
		return nil
	}
	l = (PerfView{Ledger: l, OK: true}).Admitted(admission).Ledger
	out := []ActivityBinding{}
	for _, s := range l.Sessions {
		out = append(out, ActivityBinding{Source: s.Source, Key: s.Key, SubscriptionRef: s.SubscriptionRef,
			SessionRef: s.Ref, Verified: true, NotBefore: grantStart(admission, s.Source)})
	}
	// A session joins Sessions when its first turn completes, so a first turn in flight is only
	// in Live. Its reference is the one account signed in to that tool, or none when several are.
	for _, r := range l.Live {
		out = append(out, ActivityBinding{Source: r.Source, Key: r.Key, SubscriptionRef: r.SubscriptionRef,
			SessionRef: r.Ref, Verified: true, NotBefore: grantStart(admission, r.Source)})
	}
	return out
}

// zcodeTailRecord is one ZCode lifecycle record of the tail, in memory only.
type zcodeTailRecord struct {
	turn, session, phase, storefront string
	at                               time.Time
	started                          bool
}

// zcodeTurn is what one log's tail, or the observer's memory of earlier tails, says of one ZCode turn.
// Ids are hashed. session is "" when the records it came from name none.
type zcodeTurn struct {
	turn, session string
	// phase and at: the newest record that does not end the turn; none (zero) in the memory.
	phase string
	at    time.Time
	// first and last turn.started, and the newest record that ended the turn.
	started, restarted, ended time.Time
	read                      bool // a log names the turn in this sample
	// namedEnded and anonEnded split ended by who reported it: a record that carried a session id, and
	// one that carried none. Only zcodeVerdicts fills them; the memory keeps the two apart, so a
	// sessionless completion is never remembered as one session's own (macrevb-1641-2).
	namedEnded, anonEnded time.Time
	// Keep evidence from sessionless records separate for the same reason as completions.
	storefront, anonStorefront string
}

func mergeZCodeStorefront(a, b string) string {
	switch {
	case a == "":
		return b
	case b == "" || a == b:
		return a
	default:
		return "other"
	}
}

func (t *zcodeTurn) add(o zcodeTurn) {
	if o.at.After(t.at) {
		t.phase, t.at = o.phase, o.at
	}
	if !o.started.IsZero() && (t.started.IsZero() || o.started.Before(t.started)) {
		t.started = o.started
	}
	if o.restarted.After(t.restarted) {
		t.restarted = o.restarted
	}
	if o.ended.After(t.ended) {
		t.ended = o.ended
	}
	if o.namedEnded.After(t.namedEnded) {
		t.namedEnded = o.namedEnded
	}
	if o.anonEnded.After(t.anonEnded) {
		t.anonEnded = o.anonEnded
	}
	t.storefront = mergeZCodeStorefront(t.storefront, o.storefront)
	t.anonStorefront = mergeZCodeStorefront(t.anonStorefront, o.anonStorefront)
	t.read = t.read || o.read
}

// activity is the turn's verdict (Pulse@fd98328 AgentActivity.swift zcodeReading): a completion settles its
// turn whatever else the log says of it, unless the same turn was started again after it.
func (t *zcodeTurn) activity(now time.Time) TurnActivity {
	if !t.ended.IsZero() && !t.restarted.After(t.ended) {
		return turnActivity("finished", t.ended)
	}
	v := turnActivity(t.phase, t.at)
	if !now.Before(v.ExpiresAt) {
		v.Phase = "finished"
	}
	return v
}

// zcodeTurns reduces a tail's records (newest first) to its turns, at most maxSessions of the newest.
func zcodeTurns(records []zcodeTailRecord) []zcodeTurn {
	out := []zcodeTurn{}
	index := map[[2]string]int{}
	for _, r := range records {
		id := [2]string{r.turn, r.session}
		i, ok := index[id]
		if !ok {
			if len(out) >= maxSessions {
				continue
			}
			i = len(out)
			index[id] = i
			t := zcodeTurn{turn: fileKey("zcode-turn:" + r.turn), read: true}
			if r.session != "" {
				// The existing DB ledger's session correlation, not the shared log file.
				t.session = fileKey("zcode:" + r.session)
			}
			out = append(out, t)
		}
		fact := zcodeTurn{storefront: r.storefront}
		if r.phase == "finished" {
			fact.ended = r.at
		} else if r.phase != "" {
			fact.phase, fact.at = r.phase, r.at
			if r.started {
				fact.started, fact.restarted = r.at, r.at
			}
		}
		out[i].add(fact)
	}
	return out
}

// zcodeVerdicts decides ZCode's turns over all its logs together: ZCode starts a new log every day and
// may rotate one, so a turn's start and its completion can be in different files (macrevb-1641-2). Pulse
// pairs them inside one file only. A turn is keyed by its turn id alone, so a start with a session id and
// a completion without one (or the reverse) are the same turn (ZC-6). A turn id that records give to
// different sessions is ambiguous: each session then keeps its own turn, and a record that names no
// session settles none of them. An unknown start stays unknown, so the turn binds to no account.
//
// known is what earlier samples saw of these turns: a start or a completion that has since left the
// tail still counts. It is dropped with the last log that names the turn, unless a log could not be
// read in this sample (unread).
func zcodeVerdicts(read, known []zcodeTurn, unread bool, now time.Time, allow func(time.Time, string) bool) (verdicts []SessionActivity, remember []zcodeTurn) {
	facts := append(append([]zcodeTurn{}, read...), known...)
	session, ambiguous := map[string]string{}, map[string]bool{}
	for _, f := range facts {
		if f.session == "" {
			continue
		}
		if s := session[f.turn]; s != "" && s != f.session {
			ambiguous[f.turn] = true
		}
		session[f.turn] = f.session
	}
	index := map[[2]string]int{}
	turns := []zcodeTurn{}
	for _, f := range facts {
		named := f.session != ""
		if !ambiguous[f.turn] {
			f.session = session[f.turn]
		} else if !named {
			continue
		}
		if named {
			f.namedEnded = f.ended
		} else {
			f.anonEnded = f.ended
			f.anonStorefront, f.storefront = f.storefront, ""
		}
		id := [2]string{f.turn, f.session}
		if i, ok := index[id]; ok {
			turns[i].add(f)
			continue
		}
		index[id] = len(turns)
		turns = append(turns, f)
	}
	sort.SliceStable(turns, func(i, j int) bool { return turns[i].newest().After(turns[j].newest()) })
	sessions := map[string]int{}
	// The memory holds at most maxSessions turns, and a turn that is still live always has a place:
	// settled turns fill what the live ones leave, newest first. A sessionless completion kept apart
	// costs a second entry, not a second turn, so it cannot crowd a live turn out.
	keep := map[int]bool{}
	live := 0
	for i, t := range turns {
		if (t.read || unread) && t.activity(now).Phase != "finished" && live < maxSessions {
			keep[i] = true
			live++
		}
	}
	for i, t := range turns {
		if live >= maxSessions {
			break
		}
		if (t.read || unread) && !keep[i] {
			keep[i] = true
			live++
		}
	}
	for i, t := range turns {
		if !keep[i] {
			continue
		}
		if t.session != "" {
			if !t.anonEnded.IsZero() || t.anonStorefront != "" {
				remember = append(remember, zcodeTurn{turn: t.turn, ended: t.anonEnded, storefront: t.anonStorefront})
			}
			remember = append(remember, zcodeTurn{turn: t.turn, session: t.session, started: t.started, restarted: t.restarted,
				ended: t.namedEnded, storefront: t.storefront})
		} else {
			remember = append(remember, zcodeTurn{turn: t.turn, started: t.started, restarted: t.restarted,
				ended: t.ended, storefront: t.anonStorefront})
		}
		if !t.read || t.at.IsZero() && t.ended.IsZero() || allow != nil && !allow(t.started, mergeZCodeStorefront(t.storefront, t.anonStorefront)) {
			continue
		}
		// A turn no record of which names a session is its own unit; it binds through the ZCode account.
		key := t.session
		if key == "" {
			key = t.turn
		}
		v := SessionActivity{TurnActivity: t.activity(now), Source: "zcode", SessionKey: key, StartedAt: t.started}
		i, exists := sessions[key]
		if !exists {
			sessions[key] = len(verdicts)
			verdicts = append(verdicts, v)
		} else if verdicts[i].Phase == "finished" && v.Phase != "finished" {
			verdicts[i] = v
		}
	}
	return verdicts, remember
}

func (t *zcodeTurn) newest() time.Time {
	if t.ended.After(t.at) {
		return t.ended
	}
	return t.at
}
