// SPDX-License-Identifier: MIT
package speed

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
	"path/filepath"
	"time"

	"github.com/modelplan/modelplan/cli/internal/idlework"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// ClaudeEndpoint says where a Claude Code session's requests went. A session belongs to the
// signed-in account only when it ran on Claude's own endpoint: a gateway or another vendor behind a
// custom base URL is metered elsewhere (issue 3290, as the quota windows since 2806). It is never
// derived from a model's name.
type ClaudeEndpoint string

const (
	ClaudeEndpointUnknown ClaudeEndpoint = ""      // nothing says where it went
	ClaudeEndpointOwn     ClaudeEndpoint = "own"   // Claude's own
	ClaudeEndpointOther   ClaudeEndpoint = "other" // any other one
	// claudeEndpointUnrecorded is unknown, after looking: the log up to the cursor names no endpoint,
	// or a session was read with no evidence of its own.
	claudeEndpointUnrecorded ClaudeEndpoint = "unrecorded"
)

func (e ClaudeEndpoint) known() bool { return e == ClaudeEndpointOwn || e == ClaudeEndpointOther }

// and joins what two parts of one turn say: another endpoint anywhere decides, then a missing answer.
func (e ClaudeEndpoint) and(o ClaudeEndpoint) ClaudeEndpoint {
	switch {
	case e == ClaudeEndpointOther || o == ClaudeEndpointOther:
		return ClaudeEndpointOther
	case e == ClaudeEndpointOwn && o == ClaudeEndpointOwn:
		return ClaudeEndpointOwn
	}
	return ClaudeEndpointUnknown
}

var ccRoute = []byte(`"api-request-route"`)

type ccRouteAt struct {
	off      int64
	endpoint ClaudeEndpoint
}

// noteRoute reads the line newer Claude Code versions write before a turn (seen in 2.1.358):
// {"type":"api-request-route","provider":"anthropic",…}, or "customEndpoint" under a custom base URL.
// Only the provider is decoded.
func (p *claudeParser) noteRoute(off int64, b []byte) {
	if len(b) > 4<<10 || !bytes.Contains(b, ccRoute) {
		return
	}
	var e struct {
		Type     string `json:"type"`
		Provider string `json:"provider"`
	}
	if json.Unmarshal(b, &e) != nil || e.Type != "api-request-route" {
		return
	}
	switch e.Provider {
	case "":
		p.endpoint = ClaudeEndpointUnknown
	case "anthropic":
		p.endpoint = ClaudeEndpointOwn
	default:
		p.endpoint = ClaudeEndpointOther
	}
	p.routes = append(p.routes, ccRouteAt{off, p.endpoint})
}

// resume and carry keep the endpoint across reads: its line can lie before the cursor.
func (p *claudeParser) resume(c Cursor) {
	if c.Endpoint.known() {
		p.before = c.Endpoint
	}
	p.endpoint = p.before
}

func (p *claudeParser) carry(next *Cursor, commit int64) {
	at := p.before
	for _, r := range p.routes {
		if r.off < commit {
			at = r.endpoint
		}
	}
	if at == ClaudeEndpointUnknown {
		at = claudeEndpointUnrecorded
	}
	next.Endpoint = at
}

// recallEndpoint looks, once per log, at the part an earlier version read without keeping the
// endpoint, or that a first read of a long log leaves out. A session already filed under an account
// whose turns there ran elsewhere is taken off it.
func (l *PerfLedger) recallEndpoint(path string, p *claudeParser, now time.Time) bool {
	key := fileKey(path)
	c, seen := l.Files[key]
	if seen && (c.Endpoint != ClaudeEndpointUnknown || c.Offset == 0) {
		return false
	}
	fh, err := openLog(path)
	if err != nil {
		return false
	}
	defer fh.Close()
	idlework.Open()
	fi, err := fh.Stat()
	if err != nil || !fi.Mode().IsRegular() {
		return false
	}
	end := c.Offset
	if !seen {
		end = fi.Size() - maxScan
	}
	if end <= 0 || end > fi.Size() {
		return false
	}
	start := max(0, end-maxScan)
	old := newClaude(now)
	idlework.Decode()
	r := bufio.NewReaderSize(idlework.Reader(io.NewSectionReader(fh, start, end-start)), 256<<10)
	for off := start; ; {
		b, n, err := readLine(r)
		if err != nil {
			break
		}
		if b != nil {
			old.line(off, off+n, b)
		}
		off += n
	}
	p.before = old.endpoint
	if !seen {
		return false // the read that follows leaves the first cursor
	}
	done, _ := old.finish()
	for _, t := range done {
		if t.endpoint != ClaudeEndpointOther {
			continue
		}
		for i := range l.Sessions {
			if s := &l.Sessions[i]; s.Key == key && s.Source == toolid.ClaudeCodeSource {
				l.disown(s, ClaudeEndpointOther)
			}
		}
		break
	}
	if c.Endpoint = old.endpoint; !c.Endpoint.known() {
		c.Endpoint = claudeEndpointUnrecorded
	}
	l.Files[key] = c
	return true
}

// turnEndpoint is where a turn ran: what its log records, else what the caller saw. Every other
// tool's sessions are bound by their own rules.
func (l *PerfLedger) turnEndpoint(source string, t turn) ClaudeEndpoint {
	if source != toolid.ClaudeCodeSource {
		return ClaudeEndpointOwn
	}
	if t.endpoint.known() {
		return t.endpoint
	}
	return l.endpoint
}

// disown files a session under no account for good, because not all of it is known to have run on
// Claude's own endpoint.
func (l *PerfLedger) disown(s *PerfSession, e ClaudeEndpoint) {
	if e != ClaudeEndpointOther {
		e = claudeEndpointUnrecorded
	}
	// Today needs the endpoint even when an earlier turn already ruled out an account.
	if s.Endpoint != ClaudeEndpointOther {
		s.Endpoint = e
	}
	if s.Unbound {
		return
	}
	s.BindingReason = ""
	l.unbind(s)
}

// liveEndpoint is where a session in progress runs: its log's tail, else what the last read left in
// the cursor (a subagent's log: its session's), else what the caller saw.
func (l *PerfLedger) liveEndpoint(log LiveLog, tail ClaudeEndpoint) ClaudeEndpoint {
	if tail.known() {
		return tail
	}
	if e := l.Files[fileKey(log.Path)].Endpoint; e.known() {
		return e
	}
	if log.Sidechain {
		if e := l.Files[fileKey(ClaudeSessionLog(log))].Endpoint; e.known() {
			return e
		}
	}
	return log.Endpoint
}

// ClaudeSessionLog is the transcript of the session a log belongs to: itself, or for a subagent's
// <session>/subagents/<agent>.jsonl the <session>.jsonl beside that directory.
func ClaudeSessionLog(log LiveLog) string {
	if !log.Sidechain {
		return log.Path
	}
	return filepath.Dir(filepath.Dir(log.Path)) + filepath.Ext(log.Path)
}

// OffEndpointToday reports whether some of source's work today is not known to have run on the
// tool's own endpoint. Then the source's totals are not one account's, and own holds what the
// sessions filed under ref used.
func (v PerfView) OffEndpointToday(source, ref string) (own TokenSums, off bool) {
	today := day(v.Now)
	for _, s := range v.Ledger.Sessions {
		if s.Source != source || s.Endpoint == ClaudeEndpointUnknown {
			continue
		}
		for _, d := range s.Days {
			off = off || d.Day == today
		}
	}
	for _, r := range v.Ledger.Live {
		off = off || r.Source == source && r.Endpoint != ClaudeEndpointUnknown && day(r.LastAt) == today
	}
	if !off {
		return own, false
	}
	own.Complete = true
	for _, b := range v.withoutReadImports().usageWindow(today, nil, nil, 1, nil).Bindings {
		if b.Source == source && b.SubscriptionRef == ref {
			own.merge(b.Tokens)
		}
	}
	return own, true
}
