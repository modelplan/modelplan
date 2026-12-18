package speed

import (
	"sort"
	"time"

	"github.com/modelplan/modelplan/cli/internal/tokenacct"
)

// A04: a source read from a database records each request's time and tokens only as day sums, so a price that depends
// on the request's time (DeepSeek's published off-peak hours, D543) could not be applied to OpenCode usage: the day
// and hour rows were priced by Aggregate, which knows no time. The row now also keeps, for the requests whose input,
// cache-read and cache-write tokens were all reported, their sums per half hour of the request's end (UTC, so the
// slots line up with the published windows whatever the time zone). Costs prices each slot at its own time and the
// rest of the row, from before slots or with unreported kinds, as before. Nothing but counts is kept.

// slotSeconds is the length of one CostSlot.
const slotSeconds = 30 * 60

// CostSlot is the classified tokens of one row in a half hour, with one price provider when known.
type CostSlot struct {
	At int64 `json:"at"` // unix seconds of the slot's start
	// Hour: the local hour (as the hourly rows name it) the requests ended in. A slot is UTC and the hour local, so in a
	// zone whose offset is not whole hours one slot can end in two hours; they are kept apart so the hourly view subtracts
	// each request from the hour the hourly row put it in (MP-06). Empty on a slot saved before it was kept.
	Hour       string `json:"hr,omitempty"`
	Provider   string `json:"provider,omitempty"`
	Input      int64  `json:"in"`
	CacheRead  int64  `json:"cr"`
	CacheWrite int64  `json:"cw"`
	Output     int64  `json:"out"` // output including reasoning, as the row counts it
}

func (s CostSlot) buckets() tokenacct.Buckets {
	b := tokenacct.Buckets{Input: s.Input, CacheRead: s.CacheRead, CacheWrite: s.CacheWrite, Output: s.Output}
	b.Total = b.Sum()
	return b
}

// slotted: whether a source's rows keep slots. OpenCode is the one database source with a model (DeepSeek) priced by time.
func slotted(source string) bool { return source == "opencode" }

func slotOf(q request) (CostSlot, bool) {
	if !q.slot || q.end.IsZero() || q.InputTokens == nil || q.CacheReadTokens == nil || q.CacheWriteTokens == nil || *q.InputTokens < 0 || *q.CacheReadTokens < 0 || *q.CacheWriteTokens < 0 {
		return CostSlot{}, false
	}
	at := q.end.Unix() / slotSeconds * slotSeconds
	return CostSlot{At: at, Hour: localHour(q.end), Provider: q.priceProvider, Input: *q.InputTokens, CacheRead: *q.CacheReadTokens, CacheWrite: *q.CacheWriteTokens, Output: max(q.out, 0)}, true
}

func (r *PerfRow) addSlot(q request) {
	s, ok := slotOf(q)
	if !ok {
		return
	}
	r.mergeSlot(s)
}

func (r *PerfRow) mergeSlot(s CostSlot) {
	for i := range r.Slots {
		x := &r.Slots[i]
		if x.At == s.At && x.Hour == s.Hour && x.Provider == s.Provider {
			x.Input, x.CacheRead, x.CacheWrite, x.Output = sat(x.Input, s.Input), sat(x.CacheRead, s.CacheRead), sat(x.CacheWrite, s.CacheWrite), sat(x.Output, s.Output)
			return
		}
	}
	r.Slots = append(r.Slots, s)
	sort.Slice(r.Slots, func(i, j int) bool {
		if r.Slots[i].At != r.Slots[j].At {
			return r.Slots[i].At < r.Slots[j].At
		}
		if r.Slots[i].Hour != r.Slots[j].Hour {
			return r.Slots[i].Hour < r.Slots[j].Hour
		}
		return r.Slots[i].Provider < r.Slots[j].Provider
	})
}

// subSlot takes one request out of its slot (perf_uncount.go); a slot that cannot cover it is left as it is.
func (r *PerfRow) subSlot(q request) {
	s, ok := slotOf(q)
	if !ok {
		return
	}
	for _, hour := range []string{s.Hour, ""} { // "": the request was counted before slots kept their hour
		if r.takeSlot(s, hour) {
			return
		}
	}
}

func (r *PerfRow) takeSlot(s CostSlot, hour string) bool {
	for i := range r.Slots {
		x := &r.Slots[i]
		if x.At != s.At || x.Hour != hour || x.Provider != s.Provider || x.Input < s.Input || x.CacheRead < s.CacheRead || x.CacheWrite < s.CacheWrite || x.Output < s.Output {
			continue
		}
		x.Input, x.CacheRead, x.CacheWrite, x.Output = x.Input-s.Input, x.CacheRead-s.CacheRead, x.CacheWrite-s.CacheWrite, x.Output-s.Output
		if x.Input == 0 && x.CacheRead == 0 && x.CacheWrite == 0 && x.Output == 0 {
			r.Slots = append(r.Slots[:i], r.Slots[i+1:]...)
		}
		return true
	}
	return false
}

// hourlessSlots: the slots as sums per half hour and provider, whatever local hour their requests ended in.
func hourlessSlots(slots []CostSlot) []CostSlot {
	var r PerfRow
	for _, s := range slots {
		s.Hour = ""
		r.mergeSlot(s)
	}
	return r.Slots
}

// slotsSum: the buckets of all the row's slots.
func slotsSum(slots []CostSlot) tokenacct.Buckets {
	var b tokenacct.Buckets
	for _, s := range slots {
		b.Input, b.CacheRead, b.CacheWrite, b.Output = sat(b.Input, s.Input), sat(b.CacheRead, s.CacheRead), sat(b.CacheWrite, s.CacheWrite), sat(b.Output, s.Output)
	}
	b.Total = b.Sum()
	return b
}

// without: b less what the slots hold; false when b holds less than the slots (a figure the ledger changed since), in which
// case the slots are all of it and nothing is priced twice.
func without(b, s tokenacct.Buckets) (tokenacct.Buckets, bool) {
	out := b.Output + b.Reasoning
	if b.Input < s.Input || b.CacheRead < s.CacheRead || b.CacheWrite < s.CacheWrite || out < s.Output {
		return b, false
	}
	r := tokenacct.Buckets{Input: b.Input - s.Input, CacheRead: b.CacheRead - s.CacheRead, CacheWrite: b.CacheWrite - s.CacheWrite, Output: out - s.Output}
	r.Total = r.Sum()
	return r, true
}

// slotTime is the instant a slot is priced at: its start. The published windows are whole half hours.
func slotTime(s CostSlot) time.Time { return time.Unix(s.At, 0).UTC() }

// Legacy slots can span two saved hours. Use their offset-bearing timestamps as
// evidence, without interpreting a slot in the machine's current timezone. If
// two saved hours overlap the slot, its tokens cannot be split between them.
func legacySlotHour(at time.Time, saved []Hourly) string {
	end := at.Add(slotSeconds * time.Second)
	var hour string
	for _, h := range saved {
		start, err := time.Parse(time.RFC3339, h.Hour)
		if err != nil || !start.Before(end) || !start.Add(time.Hour).After(at) {
			continue
		}
		if hour != "" && h.Hour != hour {
			return ""
		}
		hour = h.Hour
	}
	return hour
}
