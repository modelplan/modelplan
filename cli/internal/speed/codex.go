package speed

import (
	"encoding/json"
	"regexp"
	"time"
)

// Codex rollout lines start with their time, kind and (for events and items) payload type; only
// the lines timing needs are decoded further.
var cxHeader = regexp.MustCompile(`^\{"timestamp":"([^"]+)"(?:,"ordinal":\d+)?,"type":"(\w+)","payload":\{(?:"type":"(\w+)")?`)

// CodexThreadSettings carries the tier across turns. An omitted tier leaves it unchanged.
type CodexThreadSettings struct {
	ServiceTier *string `json:"service_tier"`
}

// A turn runs from task_started to task_complete (which carries its duration), under the model
// and effort of its turn_context. Each request starts at the turn's start, a user
// message or a tool output; its first token is the earliest reasoning or reply item that started
// after that; it ends with its token usage, the first usage record after the request started (Codex
// writes a usage record and a token_count notice for the same response).
type cxTurn struct {
	off   int64
	at    time.Time
	cfg   config
	reqs  []request
	out   int64
	skip  bool
	cwd   string
	start time.Time // the current request's
	first int64     // its first token, unix ms; 0 unknown
	used  bool      // its usage was counted
	base  *cxUsage  // the cumulative usage when the turn started
	tier  string    // service tier at the start, for replay of an unfinished turn
}

type codexParser struct {
	tier     string
	cur      *cxTurn
	cwd      string // the session's, from its session_meta
	thread   string // its thread id, from its session_meta
	done     []turn
	total    *cxUsage
	record   *cxUsage // the last usage record whose token_count notice has not been seen yet (G3-101)
	asked    request  // the newest recorded request under the configuration it ran on, whatever became of its turn
	probe    liveProbe
	liveOnly bool
}

// autoReviewModel is Codex's background auto-review thread. It is an internal reviewer id, not a model the
// user chose (the quota side's background() in quota/sources.go treats it the same way): it must never
// show as a live session or a named model.
const autoReviewModel = "codex-auto-review"

func autoReview(model string) bool { return model == autoReviewModel }

func newCodex() *codexParser { return &codexParser{} }

func codexSpeed(tier string) string {
	if CodexFast(tier) {
		return "fast"
	}
	return speedMode(clip(tier))
}

func (p *codexParser) line(off, _ int64, b []byte) {
	head := b
	if len(head) > 512 {
		head = head[:512]
	}
	m := cxHeader.FindSubmatch(head)
	if m == nil {
		return
	}
	ts, err := time.Parse(time.RFC3339Nano, string(m[1]))
	if err != nil {
		return
	}
	kind, event := string(m[2]), string(m[3])
	t := p.cur
	switch {
	case event == "task_started" || event == "turn_started":
		p.cur = &cxTurn{off: off, at: ts, start: ts, cwd: p.cwd, base: p.total, tier: p.tier}
	case event == "thread_settings_applied":
		var c struct {
			Payload struct {
				Settings CodexThreadSettings `json:"thread_settings"`
			} `json:"payload"`
		}
		if json.Unmarshal(b, &c) == nil && c.Payload.Settings.ServiceTier != nil {
			p.tier = codexSpeed(*c.Payload.Settings.ServiceTier)
			// The first usage fixes the turn's speed. Later settings carry into the next turn.
			if t != nil && len(t.reqs) == 0 {
				t.cfg.speed = p.tier
			}
		}
	case kind == "session_meta":
		var c struct {
			Payload struct {
				Cwd string `json:"cwd"`
				ID  string `json:"id"`
			} `json:"payload"`
		}
		if json.Unmarshal(b, &c) == nil {
			p.cwd = c.Payload.Cwd
			if p.thread == "" && len(c.Payload.ID) <= 64 {
				p.thread = c.Payload.ID
			}
		}
	case t == nil:
		return
	case kind == "turn_context":
		var c struct {
			Payload struct {
				Model       string `json:"model"`
				Effort      string `json:"effort"`
				ServiceTier string `json:"service_tier"`
				Cwd         string `json:"cwd"`
				Mode        struct {
					Settings struct {
						Effort string `json:"reasoning_effort"`
					} `json:"settings"`
				} `json:"collaboration_mode"`
			} `json:"payload"`
		}
		if json.Unmarshal(b, &c) == nil {
			e := c.Payload.Effort
			if e == "" {
				e = c.Payload.Mode.Settings.Effort
			}
			tier := p.tier
			if c.Payload.ServiceTier != "" {
				tier = codexSpeed(c.Payload.ServiceTier)
			}
			t.cfg = config{clip(c.Payload.Model), clip(e), tier}
			t.skip = autoReview(c.Payload.Model)
			if c.Payload.Cwd != "" {
				t.cwd = c.Payload.Cwd
			}
		}
	case event == "user_message" || event == "function_call_output" || event == "custom_tool_call_output":
		t.start, t.first, t.used = ts, 0, false
	case event == "item_completed":
		var c struct {
			Payload struct {
				Item struct {
					Type string `json:"type"`
				} `json:"item"`
				StartedAtMs int64 `json:"started_at_ms"`
			} `json:"payload"`
		}
		if json.Unmarshal(b, &c) != nil || (c.Payload.Item.Type != "Reasoning" && c.Payload.Item.Type != "AgentMessage") {
			return
		}
		if s := c.Payload.StartedAtMs; s > 0 && s >= t.start.UnixMilli() && (t.first == 0 || s < t.first) && !t.used {
			t.first = s
		}
	case event == "token_count" || kind == "token_usage_record":
		var c struct {
			Payload struct {
				Info *struct {
					Last  *cxUsage `json:"last_token_usage"`
					Total *cxUsage `json:"total_token_usage"`
				} `json:"info"`
				Usage *cxUsage `json:"usage"`
			} `json:"payload"`
		}
		if json.Unmarshal(b, &c) != nil {
			return
		}
		var usage *cxUsage
		if c.Payload.Info != nil {
			usage = c.Payload.Info.Last
			if usage == nil {
				usage = usageDelta(c.Payload.Info.Total, p.total)
			}
			if c.Payload.Info.Total != nil {
				p.total = c.Payload.Info.Total
			}
		} else {
			usage = c.Payload.Usage
		}
		if usage == nil || usage.Output == nil || *usage.Output < 0 {
			return
		}
		// G3-101: Codex writes a usage record and then a token_count notice for the same
		// response, and a tool call's output can land between them. The notice is the
		// recorded response again, never a new request: counting it doubled the output
		// and added a request with no generation time, so too few requests had a rate.
		if kind == "token_usage_record" {
			p.record = usage
		} else if p.record != nil {
			recorded := p.record
			p.record = nil
			if sameUsage(recorded, usage) {
				if n := len(t.reqs); n > 0 && t.reqs[n-1].out == *usage.Output {
					t.reqs[n-1].TokenKinds.enrichCodex(usage.kinds())
				}
				return
			}
		}
		if t.used {
			// The token_count notice may add cache fields to the preceding usage record.
			if n := len(t.reqs); n > 0 && t.reqs[n-1].out == *usage.Output {
				t.reqs[n-1].TokenKinds.enrichCodex(usage.kinds())
			}
			return
		}
		out := *usage.Output
		r := request{TokenKinds: usage.kinds(), out: out, end: ts}
		if t.first > 0 {
			first := time.UnixMilli(t.first)
			if ts.After(first) {
				r.gen = ts.Sub(first)
			}
			if !first.Before(t.start) {
				r.ttft = first.Sub(t.start)
			}
		}
		t.reqs = append(t.reqs, r)
		t.out += out
		t.used = true
		p.asked = request{cfg: t.cfg, end: ts}
	case event == "task_complete" || event == "turn_complete":
		var c struct {
			Payload struct {
				DurationMs *int64           `json:"duration_ms"`
				Error      *json.RawMessage `json:"error"`
			} `json:"payload"`
		}
		p.cur = nil
		if json.Unmarshal(b, &c) != nil || (c.Payload.Error != nil && string(*c.Payload.Error) != "null") || (t.skip && !p.liveOnly) {
			return
		}
		dur := ts.Sub(t.at)
		if c.Payload.DurationMs != nil && *c.Payload.DurationMs > 0 {
			dur = time.Duration(*c.Payload.DurationMs) * time.Millisecond
		}
		all := make([]request, len(t.reqs))
		for i, r := range t.reqs {
			r.cfg = t.cfg
			all[i] = r
		}
		p.done = append(p.done, turn{cfg: t.cfg, at: t.at, dur: dur, out: t.out, reqs: t.reqs, all: all, cwd: t.cwd, np: nativeProject{Thread: p.thread}})
	case event == "turn_aborted":
		p.cur = nil
	}
}

func (p *codexParser) finish() ([]turn, int64) {
	p.probe = p.liveProbe()
	if p.cur != nil {
		return p.done, p.cur.off // read the unfinished turn again next time
	}
	return p.done, -1
}

// resume and carry keep the cumulative usage baseline across runs: a cumulative-only usage record
// appended after a read is measured from the total at the cursor, not dropped.
func (p *codexParser) resume(c Cursor) {
	p.total, p.tier = c.Total, c.CodexTier
}

func (p *codexParser) carry(next *Cursor, commit int64) {
	next.Total = p.total
	next.CodexTier = p.tier
	if p.cur != nil && commit == p.cur.off {
		next.CodexTier = p.cur.tier
		next.Total = p.cur.base // the unfinished turn is read again from its start
	}
}

func clip(s string) string {
	if len(s) > 96 {
		return ""
	}
	return s
}

// sameUsage: one response's usage, as the record and its token_count notice both give it.
func sameUsage(a, b *cxUsage) bool {
	same := func(x, y *int64) bool { return x == nil || y == nil || *x == *y }
	return a.Output != nil && b.Output != nil && *a.Output == *b.Output && same(a.Input, b.Input) && same(a.Cached, b.Cached)
}
