// SPDX-License-Identifier: MIT
package history

import (
	"cmp"
	"encoding/json"
	"errors"
	"math"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

// PercentLedger lives beside pace.json. Older writers may rewrite every field
// they know there, so keep both the points and their grant in a separate file.
type PercentLedger struct {
	SchemaVersion int            `json:"schemaVersion"`
	Cycles        []PercentCycle `json:"cycles"`
}

// PercentCycle belongs to one verified subscription, quota pool and feed.
// A second feed stays separate even if it reports an identical reset.
type PercentCycle struct {
	SubscriptionRef string         `json:"subscriptionRef"`
	Source          string         `json:"source"`
	Plan            string         `json:"plan,omitempty"`
	Pool            string         `json:"pool,omitempty"`
	Limit           string         `json:"limit,omitempty"`
	Kind            string         `json:"kind"`
	WindowMinutes   int            `json:"windowMinutes"`
	ResetsAt        time.Time      `json:"resetsAt"`
	Feeds           []string       `json:"feeds"`
	StoreEpoch      string         `json:"storeEpoch"`
	Revoked         uint64         `json:"revoked"`
	Points          []PercentPoint `json:"points"`
}

type PercentPoint struct {
	At       int64   `json:"t"` // Unix seconds
	Used     float64 `json:"u"`
	Break    bool    `json:"b,omitempty"` // do not connect to the preceding point
	Disputed bool    `json:"d,omitempty"`
}

func PercentPath(cache string) string {
	return filepath.Join(cache, "observed", quota.PercentLedgerFile)
}

const percentMaxFile = 4 << 20 // same bound as scoped Forget

func loadPercent(cache string) (PercentLedger, error) {
	path := PercentPath(cache)
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return PercentLedger{SchemaVersion: 1}, nil
	}
	if err != nil {
		return PercentLedger{}, err
	}
	if !info.Mode().IsRegular() || info.Size() > percentMaxFile {
		return PercentLedger{}, errors.New("unusable percentage history")
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return PercentLedger{}, err
	}
	var l PercentLedger
	if len(b) > percentMaxFile || json.Unmarshal(b, &l) != nil || l.SchemaVersion != 1 {
		return PercentLedger{}, errors.New("invalid or unsupported percentage history")
	}
	return l, nil
}

// LoadPercent filters on every read. In particular, a committed revocation
// takes effect even if its cleanup is still waiting for a writer.
func LoadPercent(cache string, now time.Time, hidden func(string) bool) PercentLedger {
	if Off() {
		return PercentLedger{}
	}
	return consent.BuildStable(func(a consent.Admission) PercentLedger {
		l, _ := loadPercent(cache)
		l.Cycles = slices.DeleteFunc(l.Cycles, func(c PercentCycle) bool {
			return c.expired(now) || !percentAdmitted(c, a, hidden) || !c.valid()
		})
		return l
	}, func(consent.Admission) PercentLedger { return PercentLedger{} })
}

func (c PercentCycle) expired(now time.Time) bool {
	keep := paceKeepLonger
	if c.Kind == "five_hour" {
		keep = paceKeepFiveHour
	}
	return now.Sub(c.ResetsAt) > keep
}

func (c PercentCycle) valid() bool {
	if c.SubscriptionRef == "" || len(c.Feeds) != 1 || c.WindowMinutes <= 0 || len(c.Points) == 0 {
		return false
	}
	var last int64
	for _, p := range c.Points {
		if p.At <= last || p.At > c.ResetsAt.Unix()+120 || p.At < c.ResetsAt.Unix()-int64(c.WindowMinutes)*60-120 ||
			math.IsNaN(p.Used) || p.Used < 0 || p.Used > 100 {
			return false
		}
		last = p.At
	}
	return true
}

// Matches tolerates clock jitter while keeping distinct windows separate.
func (c PercentCycle) Matches(r PercentCycle) bool {
	return c.SameMeter(r) && c.ResetsAt.Sub(r.ResetsAt).Abs() <= 2*time.Minute
}

// SameMeter keeps the grant boundary even when looking back across resets.
func (c PercentCycle) SameMeter(r PercentCycle) bool {
	return c.SubscriptionRef == r.SubscriptionRef && c.Source == r.Source && c.Plan == r.Plan &&
		c.Pool == r.Pool && c.Limit == r.Limit && c.Kind == r.Kind && c.WindowMinutes == r.WindowMinutes &&
		c.StoreEpoch == r.StoreEpoch && c.Revoked == r.Revoked && slices.Equal(c.Feeds, r.Feeds)
}

// The caller holds the reader and consent publication locks. Take the ledger
// lock shared with Forget before re-reading the latest file and admission.
func observePercent(cache string, readings []PercentCycle, now time.Time, hidden func(string) bool) error {
	if Off() || len(readings) == 0 {
		return nil
	}
	deadline := time.Now().Add(time.Second)
	unlock, ok := lockNamed(cache, quota.PercentLedgerLock)
	for !ok {
		if time.Now().After(deadline) {
			return consent.ErrBusy
		}
		time.Sleep(5 * time.Millisecond)
		unlock, ok = lockNamed(cache, quota.PercentLedgerLock)
	}
	defer unlock()
	a := consent.Capture()
	l, err := loadPercent(cache)
	if err != nil {
		return err
	}
	changed := false
	for _, r := range readings {
		if len(r.Points) == 1 && r.valid() && !r.expired(now) && percentAdmitted(r, a, hidden) {
			changed = l.add(r) || changed
		}
	}
	count := len(l.Cycles)
	l.Cycles = slices.DeleteFunc(l.Cycles, func(c PercentCycle) bool { return c.expired(now) })
	if !changed && count == len(l.Cycles) {
		return nil
	}
	slices.SortStableFunc(l.Cycles, func(x, y PercentCycle) int { return x.ResetsAt.Compare(y.ResetsAt) })
	if len(l.Cycles) > maxCycles {
		l.Cycles = l.Cycles[len(l.Cycles)-maxCycles:]
	}
	b, err := json.Marshal(l)
	if err != nil {
		return err
	}
	// Discard whole oldest cycles if unusually many meters or changes
	// would make the next read (including Forget) reject the file.
	if len(b) >= percentMaxFile {
		for size := len(b); size >= percentMaxFile && len(l.Cycles) > 0; {
			oldest, err := json.Marshal(l.Cycles[0])
			if err != nil {
				return err
			}
			size -= len(oldest)
			l.Cycles = l.Cycles[1:]
		}
		b, err = json.Marshal(l)
		if err != nil {
			return err
		}
	}
	return write(PercentPath(cache), append(b, '\n'))
}

func (l *PercentLedger) add(r PercentCycle) bool {
	for i := range l.Cycles {
		c := &l.Cycles[i]
		if c.Matches(r) {
			return c.insert(r.Points[0])
		}
	}
	l.Cycles = append(l.Cycles, r)
	return true
}

// Two processes can finish out of time order. Mark conflicting readings
// at the same instant as disputed instead of picking a winner.
func (c *PercentCycle) insert(p PercentPoint) bool {
	i, found := slices.BinarySearchFunc(c.Points, p.At, func(q PercentPoint, at int64) int {
		return cmp.Compare(q.At, at)
	})
	if found {
		old := &c.Points[i]
		if old.Disputed || (!p.Disputed && old.Used == p.Used) {
			return false
		}
		old.Disputed = true
	} else {
		c.Points = slices.Insert(c.Points, i, p)
	}
	// Keep the first and latest point of each plateau, including the
	// endpoints of a gap. Never create a new gap by thinning.
	kept := c.Points[:0]
	for i, cur := range c.Points {
		if len(kept) > 0 {
			prev := kept[len(kept)-1]
			cur.Break = prev.Disputed || cur.Disputed || cur.Used < prev.Used
			if !cur.Break && i+1 < len(c.Points) && cur.Used == prev.Used && cur.At-prev.At < 5*60 {
				next := c.Points[i+1]
				if !next.Disputed && next.Used == cur.Used && next.At-prev.At <= 20*60 {
					continue
				}
			}
		}
		kept = append(kept, cur)
	}
	c.Points = kept
	return true
}
