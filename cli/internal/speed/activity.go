// SPDX-License-Identifier: MIT
package speed

import (
	"bytes"
	"context"
	"encoding/json"
	"github.com/modelplan/modelplan/cli/internal/idlework"
	"io"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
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
	// turn is the hashed turn id (ZCode only), to remember the turn's start once it leaves the tail.
	turn string
}
type activityCache struct {
	modified time.Time
	size     int64
	verdicts []SessionActivity
}
type ActivityObserver struct {
	mu    sync.Mutex
	cache map[string]activityCache
	refs  map[string]string
	// starts: hashed ZCode turn id -> its turn.started time, while the turn still decides a verdict.
	starts map[string]time.Time
}

func NewActivityObserver() *ActivityObserver {
	return &ActivityObserver{cache: map[string]activityCache{}, refs: map[string]string{}, starts: map[string]time.Time{}}
}

// Observe never overlaps a previous scan. Its cache retains verdicts, not tails,
// content, configuration, turn IDs (a ZCode turn's is hashed) or credentials. Expiry is recomputed on hits.
func (o *ActivityObserver) Observe(ctx context.Context, logs []LiveLog, bindings []ActivityBinding, now time.Time) []SessionActivity {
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
	turns := map[string]time.Time{}
	out := []SessionActivity{}
	for i, log := range logs {
		if i >= maxLive || ctx.Err() != nil {
			break
		}
		fi, err := os.Lstat(log.Path)
		if err != nil || !fi.Mode().IsRegular() || fi.ModTime().Before(now.Add(-LiveWithin)) || fi.ModTime().After(now) {
			continue
		}
		seen[log.Path] = true
		cached, ok := o.cache[log.Path]
		if !ok || !cached.modified.Equal(fi.ModTime()) || cached.size != fi.Size() {
			verdicts, err := readActivityTail(log, fi, now)
			if err != nil {
				delete(o.cache, log.Path)
				continue
			}
			cached = activityCache{fi.ModTime(), fi.Size(), verdicts}
			o.cache[log.Path] = cached
		}
		for _, v := range cached.verdicts {
			if v.turn != "" {
				if v.StartedAt.IsZero() {
					v.StartedAt = o.starts[v.turn]
				}
				if !v.StartedAt.IsZero() {
					turns[v.turn] = v.StartedAt
				}
			}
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
	}
	for path := range o.cache {
		if !seen[path] {
			delete(o.cache, path)
		}
	}
	o.starts = turns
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

type activityLine struct {
	Interrupted  bool   `json:"-"`
	LocalCommand bool   `json:"-"`
	Type         string `json:"type"`
	Timestamp    string `json:"timestamp"`
	Event        string `json:"event"`
	Session      string `json:"sessionId"`
	Turn         string `json:"turnId"`
	Context      struct {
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
	case "zcode":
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
func readActivityTail(log LiveLog, fi os.FileInfo, now time.Time) ([]SessionActivity, error) {
	f, err := openLog(log.Path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil || !os.SameFile(fi, opened) {
		return nil, os.ErrInvalid
	}
	tail := int64(liveTail)
	if log.Source == "zcode" {
		tail = zcodeTail
	}
	offset := max(int64(0), fi.Size()-tail)
	if _, err = f.Seek(offset, io.SeekStart); err != nil {
		return nil, err
	}
	idlework.Open()
	b, err := io.ReadAll(io.LimitReader(f, tail))
	idlework.Read(len(b))
	if err != nil {
		return nil, err
	}
	defer clear(b)
	idlework.Decode()
	after, err := f.Stat()
	if err != nil || after.Size() != fi.Size() || !after.ModTime().Equal(fi.ModTime()) {
		return nil, os.ErrInvalid
	}
	if offset > 0 {
		if n := bytes.IndexByte(b, '\n'); n >= 0 {
			b = b[n+1:]
		} else {
			return nil, nil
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
		if phase == "" {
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
				zrecs = append(zrecs, zcodeTailRecord{turn: l.Turn, session: l.Session, phase: phase, at: at, started: l.Event == "turn.started"})
			}
			continue
		}
		v := SessionActivity{TurnActivity: turnActivity(phase, at), Source: log.Source, SessionKey: key}
		if !now.Before(v.ExpiresAt) {
			v.Phase = "finished"
		}
		old, exists := sessions[key]
		if !exists || old.Phase == "finished" && v.Phase != "finished" {
			sessions[key] = v
		}
		break // one record decides a Claude Code or Codex log
	}
	zcodeVerdicts(zrecs, sessions, now)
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
	return out, nil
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
	turn, session, phase string
	at                   time.Time
	started              bool
}

// zcodeVerdicts decides each ZCode turn from its newest record (records are newest first). A turn
// is keyed by its turn id alone, so a start with a session id and a completion without one (or the
// reverse) are the same turn (ZC-6); its session is any session id a record of it carries.
func zcodeVerdicts(records []zcodeTailRecord, sessions map[string]SessionActivity, now time.Time) {
	session := map[string]string{}
	start := map[string]time.Time{}
	for _, r := range records {
		if session[r.turn] == "" && r.session != "" {
			session[r.turn] = r.session
		}
		if r.started {
			start[r.turn] = r.at
		}
	}
	decided := map[string]bool{}
	for _, r := range records {
		if decided[r.turn] {
			continue
		}
		if len(decided) >= maxSessions {
			break
		}
		decided[r.turn] = true
		// Match the existing DB ledger's session correlation, not the shared log file. A turn no
		// record of which names a session is its own unit; it binds through the ZCode account.
		key := fileKey("zcode-turn:" + r.turn)
		if s := session[r.turn]; s != "" {
			key = fileKey("zcode:" + s)
		}
		v := SessionActivity{TurnActivity: turnActivity(r.phase, r.at), Source: "zcode", SessionKey: key, StartedAt: start[r.turn], turn: fileKey("zcode-turn:" + r.turn)}
		if !now.Before(v.ExpiresAt) {
			v.Phase = "finished"
		}
		old, exists := sessions[key]
		if !exists || old.Phase == "finished" && v.Phase != "finished" {
			sessions[key] = v
		}
	}
}
