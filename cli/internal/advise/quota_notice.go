package advise

import (
	"math"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/quota"
)

// QuotaSession keeps factual model notices beside the brief state, with the same lifetime.
// Only reset boundaries and sent flags are stored, never quota percentages.
type QuotaSession struct {
	At      time.Time            `json:"at"`
	Windows map[string]QuotaMark `json:"windows"`
	// Spend: how many spend warnings (a low notice when the thread spawns subagents) went out.
	Spend int `json:"spend,omitempty"`
}

// MaxSpendWarnings caps the spend warnings per thread; the prompt's own notices are not counted.
const MaxSpendWarnings = 3

// QuotaMark is what one thread was told about one window cycle (ResetAt names the cycle).
type QuotaMark struct {
	ResetAt time.Time `json:"resetAt"`
	Level   int       `json:"level,omitempty"` // the lowest threshold sent: 20, 10 or 5
	Pace    bool      `json:"pace,omitempty"`  // the 5-hour run-out notice was sent
	Fast    bool      `json:"fast,omitempty"`  // the weekly "too fast" notice was sent
	Near    bool      `json:"near,omitempty"`  // the weekly "nearly out" notice was sent
	Out     bool      `json:"out,omitempty"`   // the used-up notice was sent
	Surplus bool      `json:"surplus,omitempty"`
	// Tier: the pace levels the thread was told for this cycle, comma-separated (surplus,
	// on_track, tight, wait); each level goes out once per window cycle.
	Tier string `json:"tier,omitempty"`
	// WasLow: the previous cycle had a low or run-out notice, so its reset is worth a line.
	WasLow    bool `json:"wasLow,omitempty"`
	Recovered bool `json:"recovered,omitempty"`
	// LowResetAt: CLI 0.5.49 and earlier marked one low line (below 15%) per thread, with the
	// reset of its cycle; read once into ResetAt and the 20% level so it is not repeated.
	LowResetAt time.Time `json:"lowResetAt,omitempty"`
}

// hasTold: the thread was told this pace level in this cycle.
func (m QuotaMark) hasTold(level string) bool {
	for _, t := range strings.Split(m.Tier, ",") {
		if t == level {
			return true
		}
	}
	return false
}

// told is Tier with level added.
func (m QuotaMark) told(level string) string {
	if level == "" || m.hasTold(level) {
		return m.Tier
	}
	if m.Tier == "" {
		return level
	}
	return m.Tier + "," + level
}

// current is the mark in this schema.
func (m QuotaMark) current() QuotaMark {
	if !m.ResetAt.IsZero() || m.LowResetAt.IsZero() {
		return m
	}
	if m.Recovered {
		return QuotaMark{ResetAt: m.LowResetAt} // that cycle's reset line went out already
	}
	return QuotaMark{ResetAt: m.LowResetAt, Level: 20, Tier: "tight"}
}

// QuotaNotice is a fresh local fact. Kind is "out" (used up now), "runout" (the 5-hour window
// runs out well before its reset at the recent rate), "fast" (the weekly window's used share is
// at least twice the even share of the days begun) or "near" (the weekly window has little left
// and more than a day to go).
type QuotaNotice struct {
	Kind     string
	Window   string // five_hour | weekly
	ResetsIn int    // minutes to the reset
	// RunsOutIn: minutes until the window is used up (the recent rate for runout, the average
	// pace so far for fast and near; nil when nothing is used yet).
	RunsOutIn *int
	// Weekly facts (Kind fast or near): the share used, the days begun of the window's days,
	// and the even share of those days.
	Used, EvenShare      float64
	DaysBegun, DaysTotal int
}

// Low notices no longer exist: a window that lasts to its reset, however little is left, says
// nothing, and so does one whose pace is unknown (no usable rate, stale or missing reading).
// A reset later by more than this starts a new cycle (an early reset included); computed reset
// times jitter by seconds.
const cycleJitter = 30 * time.Minute

// Runout is when the 5-hour window runs out at the recent rate, only when half is used and that
// is at least an hour before its reset. The weekly window has no run-out rule of its own: it is
// judged by WeeklyFacts (too fast against the even share of the days begun, or nearly out).
func Runout(w *quota.Window, now time.Time) (*int, string) {
	if w.Kind != "five_hour" {
		return nil, ""
	}
	out := w.FiveHourRunout(now)
	if out == nil {
		return nil, ""
	}
	return out, "recent"
}

// noticeWindow: a fresh reading of kind in the prompting harness's own pool, else nil.
func noticeWindow(a *quota.Account, kind string, now time.Time) (*quota.Window, float64) {
	w := windowNow(a, kind)
	if w == nil || w.RemainingPercent == nil || w.ResetsInMinutes == nil || w.ResetsAt == nil ||
		w.UnknownReason != "" || w.ObservedAt.IsZero() || w.ObservedAt.After(now) ||
		now.Sub(w.ObservedAt) > time.Hour || !w.ResetsAt.After(now) {
		return nil, 0
	}
	left := *w.RemainingPercent
	if math.IsNaN(left) || math.IsInf(left, 0) || left < 0 || left > 100 {
		return nil, 0
	}
	return w, left
}

func noticeAccount(thread string, a *quota.Account) bool {
	return thread != "" && a != nil && (a.Source == "claude-code" || a.Source == "codex") && !a.Stale
}

func noticeKey(a *quota.Account, w *quota.Window) string {
	return strings.Join([]string{a.Source, a.Plan, w.Kind, w.Limit}, "|")
}

// QuotaNotices emits, per window cycle and thread, at most one line per window, and only when
// the window cannot last to its reset: one when the recent rate (the last day for the weekly
// window, the last few dozen minutes for the 5-hour one) uses it up before the reset, whatever
// is left, and one when it is already used up. A window that lasts, or whose pace is unknown,
// gets nothing.
func (s *State) QuotaNotices(thread string, a *quota.Account, now time.Time) []QuotaNotice {
	return s.quotaNotices(thread, a, now)
}

// SpendNotices are the notices due when the thread is about to spawn subagents: the same rule
// and marks as QuotaNotices, so a line told on a prompt is not told again and the next prompt
// does not repeat what this one said. At most MaxSpendWarnings per thread; past that nothing
// is marked either.
func (s *State) SpendNotices(thread string, a *quota.Account, now time.Time) []QuotaNotice {
	if !noticeAccount(thread, a) || s.Quotas[thread].Spend >= MaxSpendWarnings {
		return nil
	}
	out := s.quotaNotices(thread, a, now)
	if len(out) > 0 {
		q := s.Quotas[thread]
		q.Spend++
		s.Quotas[thread] = q
		s.changed = true
	}
	return out
}

// ClaimSpendNotices decides and records the spend warnings in one step under the state lock:
// Claude Code runs the hooks of spawns started together in parallel, and each must see what
// the others claimed. When the lock stays busy for wait, or the record cannot be written,
// nothing is said, so a warning is never repeated.
func ClaimSpendNotices(cache, thread string, a *quota.Account, now time.Time, wait time.Duration) []QuotaNotice {
	if !noticeAccount(thread, a) {
		return nil
	}
	if wait < 0 {
		wait = 0
	} else if wait > stateLockWait {
		wait = stateLockWait
	}
	if os.MkdirAll(filepath.Dir(path(cache)), 0o700) != nil {
		return nil
	}
	unlock, err := lockState(path(cache), wait)
	if err != nil {
		return nil
	}
	defer unlock()
	s := Load(cache)
	out := s.SpendNotices(thread, a, now)
	if !s.changed {
		return out
	}
	if s.saveLocked(cache, now) != nil {
		return nil
	}
	return out
}

func (s *State) quotaNotices(thread string, a *quota.Account, now time.Time) []QuotaNotice {
	if !noticeAccount(thread, a) {
		return nil
	}
	q := s.Quotas[thread]
	var out []QuotaNotice
	marked := false
	for _, kind := range []string{"five_hour", "weekly"} {
		w, _ := noticeWindow(a, kind, now)
		if w == nil {
			continue
		}
		key := noticeKey(a, w)
		mark, seen := q.Windows[key]
		mark = mark.current()
		before := mark
		if !seen {
			mark = QuotaMark{ResetAt: w.ResetsAt.UTC()}
		} else if w.ResetsAt.After(mark.ResetAt.Add(cycleJitter)) {
			mark = QuotaMark{ResetAt: w.ResetsAt.UTC()}
		}
		n := QuotaNotice{Window: kind, ResetsIn: *w.ResetsInMinutes}
		runout, _ := Runout(w, now)
		switch {
		case w.Pace == "exhausted": // the evaluator's state, not the display-rounded remainder (99.96% used rounds to 0 left)
			if !mark.Out {
				n.Kind, mark.Out = "out", true
			}
		case kind == "five_hour":
			if runout != nil && !mark.Pace {
				n.Kind, n.RunsOutIn, mark.Pace = "runout", runout, true
			}
		default:
			if f, ok := w.WeeklyFacts(now); ok {
				fast, near := f.TooFast(), f.NearlyOut()
				switch {
				case fast && !mark.Fast:
					n.Kind, mark.Fast = "fast", true
					mark.Near = mark.Near || near // one line says both
				case near && !mark.Near:
					n.Kind, mark.Near = "near", true
				}
				if n.Kind != "" {
					n.weekly(f)
				}
			}
		}
		if n.Kind != "" {
			out = append(out, n)
		}
		// A thread that was told nothing about a window keeps no mark for it.
		if n.Kind != "" || seen && mark != before {
			if q.Windows == nil {
				q.Windows = map[string]QuotaMark{}
			}
			q.Windows[key] = mark
			marked = true
		}
	}
	if marked || !q.At.IsZero() && now.Sub(q.At) > 24*time.Hour {
		if s.Quotas == nil {
			s.Quotas = map[string]QuotaSession{}
		}
		q.At = now.UTC()
		s.Quotas[thread] = q
		s.changed = true
	}
	return out
}

// QuotaResend is the run-out or used-up notice sent to this thread that still holds, for a
// context that lost it (compacted or resumed): each window's current facts. It marks nothing.
// A window that now lasts to its reset resends nothing.
func (s *State) QuotaResend(thread string, a *quota.Account, now time.Time) []QuotaNotice {
	if !noticeAccount(thread, a) {
		return nil
	}
	var out []QuotaNotice
	for _, kind := range []string{"five_hour", "weekly"} {
		w, _ := noticeWindow(a, kind, now)
		if w == nil {
			continue
		}
		mark, ok := s.Quotas[thread].Windows[noticeKey(a, w)]
		mark = mark.current()
		if !ok || w.ResetsAt.After(mark.ResetAt.Add(cycleJitter)) {
			continue
		}
		// Rebuilt from the window as it is now: a mark only says the thread was told something,
		// not that it still holds.
		n := QuotaNotice{Window: kind, ResetsIn: *w.ResetsInMinutes}
		runout, _ := Runout(w, now)
		f, weekly := w.WeeklyFacts(now)
		switch {
		case mark.Out && w.Pace == "exhausted":
			n.Kind = "out"
		case mark.Pace && runout != nil:
			n.Kind, n.RunsOutIn = "runout", runout
		case mark.Fast && weekly && f.TooFast():
			n.Kind = "fast"
			n.weekly(f)
		case mark.Near && weekly && f.NearlyOut():
			n.Kind = "near"
			n.weekly(f)
		default:
			continue
		}
		out = append(out, n)
	}
	return out
}

// weekly fills the notice's weekly facts.
func (n *QuotaNotice) weekly(f quota.WeeklyFacts) {
	n.Used, n.EvenShare, n.DaysBegun, n.DaysTotal, n.RunsOutIn = f.Used, f.EvenShare, f.DaysBegun, f.DaysTotal, f.RunsOutIn
}
