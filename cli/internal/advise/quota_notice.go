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
	Pace    bool      `json:"pace,omitempty"`  // the run-out notice was sent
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

// QuotaNotice is a fresh local fact: figures only, no step to take.
type QuotaNotice struct {
	Kind      string // low | reset | pace | wait
	Window    string
	Remaining float64
	ResetsIn  int
	// WindowMinutes: the window's length, so a notice can say how much of it is still to go.
	WindowMinutes int
	// Verdict (pace): surplus | on_track | tight, the account's level. Low notices are tight.
	Verdict string
	// Longer (wait): the longer window that is relaxed while this one refills.
	Longer string
	// RunsOutIn: minutes until the window runs out at the rate RateOver names, when that is
	// before its reset.
	RunsOutIn *int
	RateOver  string // day | recent
	// RatePerHour: the rate RateOver names, in points per hour, when it is known and not thin;
	// with it the notice can say what is left at the reset. Nil: no projection is made.
	RatePerHour *float64
	// LongerRemaining and LongerResetsIn (wait): the longer window's own figures, when it has a fresh reading.
	LongerRemaining *float64
	LongerResetsIn  int
	// Other: another connected plan with room, named beside a low notice (OtherPlan).
	Other *OtherPlan
}

// paceLevel is the account's level as the notice names it; exhausted and unknown have their own lines.
func paceLevel(a *quota.Account) string {
	return map[string]string{"spend": "surplus", "normal": "on_track", "conserve": "tight"}[a.Headroom]
}

// LevelNotice is the one line of the account's level for a thread that starts, whatever it was
// told before; it marks nothing. Nil when the deciding window has no fresh reading.
func LevelNotice(a *quota.Account, now time.Time) *QuotaNotice {
	if a == nil || (a.Source != "claude-code" && a.Source != "codex") || a.Stale {
		return nil
	}
	lvl := paceLevel(a)
	w, left := noticeWindow(a, a.Deciding, now)
	if lvl == "" || w == nil {
		return nil
	}
	n := &QuotaNotice{Kind: "pace", Verdict: lvl, Window: a.Deciding, Remaining: left, ResetsIn: *w.ResetsInMinutes, WindowMinutes: w.WindowMinutes}
	n.withRate(w, now)
	if out, _ := Runout(w, now); out != nil {
		n.RunsOutIn = out
	}
	return n
}

// Low notices fire once per threshold and cycle, for the lowest one reached.
var lowLevels = []int{5, 10, 20}

// A reset later by more than this starts a new cycle (an early reset included); computed reset
// times jitter by seconds.
const cycleJitter = 30 * time.Minute

func lowLevel(left float64) int {
	for _, l := range lowLevels {
		if left <= float64(l) {
			return l
		}
	}
	return 0
}

// Runout is when the window runs out before its reset: the weekly window at the last day's
// rate (a burst is not the week's pace), the 5-hour window at the recent rate (runsOutInMinutes).
// Unlike the user-only pace warning, the model's factual run-out notice intentionally has no
// 10-point lead requirement: #392 sends this notice whenever the forecast precedes reset.
func Runout(w *quota.Window, now time.Time) (*int, string) {
	var out *int
	var over string
	switch w.Kind {
	case "weekly":
		out, over = w.LastDayRunout(now), "day"
	case "five_hour":
		out, over = w.RunsOutInMinutes, "recent"
	}
	if out == nil {
		return nil, ""
	}
	return out, over
}

// NoticeRate is the rate Runout uses, whether or not it runs the window out: the weekly window's last
// day, the 5-hour window's recent rate. Nil when that rate is missing or rests on too small a rise.
func NoticeRate(w *quota.Window, now time.Time) (*float64, string) {
	var rate *float64
	var over string
	switch w.Kind {
	case "weekly":
		rate, over = w.LastDayRate(now), "day"
	case "five_hour":
		rate, over = w.RecentRate(), "recent"
	}
	if rate == nil || math.IsNaN(*rate) || math.IsInf(*rate, 0) || *rate < 0 {
		return nil, ""
	}
	return rate, over
}

// withRate fills the notice's rate for its window.
func (n *QuotaNotice) withRate(w *quota.Window, now time.Time) {
	n.RatePerHour, n.RateOver = NoticeRate(w, now)
}

// withLonger fills the figures of the longer window a wait names, when it has a fresh reading.
func (n *QuotaNotice) withLonger(a *quota.Account, now time.Time) {
	if lw, left := noticeWindow(a, n.Longer, now); lw != nil {
		n.LongerRemaining, n.LongerResetsIn = &left, *lw.ResetsInMinutes
	}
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
	return strings.Join([]string{a.Source, w.Kind, w.Limit}, "|")
}

// QuotaNotices emits, per window cycle and thread: a low notice for each threshold reached (20,
// 10, 5% left) and one when the recent rate runs the window out before its reset, in one line
// when both are due; else, when no window is tight, one surplus notice for a window resetting
// soon with a lot left (the brief's suggestion may then aim higher); and, after a
// cycle with a low notice, one reset notice. A reset needs a reading with a later reset boundary
// and more than half left; a rising percentage alone does not establish it.
func (s *State) QuotaNotices(thread string, a *quota.Account, now time.Time) []QuotaNotice {
	return s.quotaNotices(thread, a, now, false)
}

// SpendNotices are the low notices due when the thread is about to spawn subagents: the same
// thresholds and marks as QuotaNotices, so a level told on a prompt is not told again and the
// next prompt does not repeat what this one said. Reset and surplus lines wait for the prompt.
// At most MaxSpendWarnings per thread; past that nothing is marked either.
func (s *State) SpendNotices(thread string, a *quota.Account, now time.Time) []QuotaNotice {
	if !noticeAccount(thread, a) || s.Quotas[thread].Spend >= MaxSpendWarnings {
		return nil
	}
	out := s.quotaNotices(thread, a, now, true)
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

func (s *State) quotaNotices(thread string, a *quota.Account, now time.Time, lowOnly bool) []QuotaNotice {
	if !noticeAccount(thread, a) {
		return nil
	}
	q := s.Quotas[thread]
	var out []QuotaNotice
	marked := false
	for _, kind := range []string{"five_hour", "weekly"} {
		w, left := noticeWindow(a, kind, now)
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
			mark = QuotaMark{ResetAt: w.ResetsAt.UTC(), WasLow: mark.Level > 0 || mark.Pace}
		}
		n := QuotaNotice{Window: kind, Remaining: left, ResetsIn: *w.ResetsInMinutes, WindowMinutes: w.WindowMinutes}
		n.withRate(w, now)
		level := lowLevel(left)
		lower := level > 0 && (mark.Level == 0 || level < mark.Level)
		runout, over := Runout(w, now)
		lvl := paceLevel(a)
		deciding := kind == a.Deciding
		// A tight short window under a relaxed longer one is a wait for the refill, never a reason
		// to cut work.
		relaxedShort := w.Pace == "tight" && !deciding && (a.Headroom == "spend" || a.Headroom == "normal")
		switch {
		case lowOnly && relaxedShort:
		case (lower && (w.Pace == "tight" || w.Pace == "exhausted")) || runout != nil && !mark.Pace:
			n.Kind, n.RunsOutIn, n.Verdict = "low", runout, "tight"
			if runout != nil {
				n.RateOver = over
			}
			if relaxedShort {
				n.Kind, n.Longer = "wait", a.Deciding
				n.withLonger(a, now)
				mark.Tier = mark.told("wait")
			} else if deciding {
				mark.Tier = mark.told(lvl)
			}
			if lower && (w.Pace == "tight" || w.Pace == "exhausted") {
				mark.Level = level
			}
			mark.Pace = mark.Pace || runout != nil
		case lowOnly:
		case mark.WasLow && !mark.Recovered && mark.Level == 0 && !mark.Pace && left > 50:
			n.Kind, mark.Recovered = "reset", true
		case relaxedShort && !mark.hasTold("wait"):
			n.Kind, n.Longer, mark.Tier = "wait", a.Deciding, mark.told("wait")
			n.withLonger(a, now)
		case deciding && lvl != "" && !mark.hasTold(lvl) && !relaxedShort:
			n.Kind, n.Verdict, mark.Tier = "pace", lvl, mark.told(lvl)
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

// QuotaResend is the low or run-out notice sent to this thread that still holds, for a context
// that lost it (compacted or resumed): the window's current figures, the lowest share left
// first. It marks nothing. A wait stays a wait, and a window that is no longer tight resends nothing.
func (s *State) QuotaResend(thread string, a *quota.Account, now time.Time) *QuotaNotice {
	if !noticeAccount(thread, a) {
		return nil
	}
	var best *QuotaNotice
	for _, kind := range []string{"five_hour", "weekly"} {
		w, left := noticeWindow(a, kind, now)
		if w == nil {
			continue
		}
		mark, ok := s.Quotas[thread].Windows[noticeKey(a, w)]
		mark = mark.current()
		if !ok || w.ResetsAt.After(mark.ResetAt.Add(cycleJitter)) {
			continue
		}
		runout, over := Runout(w, now)
		if !(mark.Level > 0 && left <= float64(mark.Level)) && !(mark.Pace && runout != nil) && !mark.hasTold("wait") {
			continue
		}
		// Rebuilt from the window's pace now, as a fresh notice would be: a mark only says the
		// thread was told something, not that it still holds.
		n := &QuotaNotice{Window: kind, Remaining: left, ResetsIn: *w.ResetsInMinutes, WindowMinutes: w.WindowMinutes}
		n.withRate(w, now)
		switch {
		case w.Pace == "tight" && kind != a.Deciding && (a.Headroom == "spend" || a.Headroom == "normal"):
			n.Kind, n.Longer, n.RunsOutIn = "wait", a.Deciding, runout
			n.withLonger(a, now)
		case w.Pace == "tight" || w.Pace == "exhausted" || runout != nil:
			n.Kind, n.Verdict, n.RunsOutIn = "low", "tight", runout
			if runout != nil {
				n.RateOver = over
			}
		default:
			continue // no longer tight: the level line says where it stands now
		}
		if best == nil || left < best.Remaining {
			best = n
		}
	}
	return best
}
