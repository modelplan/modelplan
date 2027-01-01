// Package history keeps, on this machine only, how much of each usage window the user ended up
// using and under which configuration (model, effort, Fast) the points were spent. It is the
// basis for suggesting a default effort from the user's own past cycles; nothing in it leaves
// the machine. It holds no prompts, projects, tokens or session ids: only window meters and the
// harness's model and effort, which the quota snapshot already holds.
//
// The ledger is <cache>/observed/cycles.json; the pace ledger, pace.json (pace.go), is kept from
// the same readings beside it. MODELPLAN_HISTORY=off stops both; deleting a file clears it.
package history

import (
	"encoding/json"
	"errors"
	"math"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// Ledger is the history exposed to callers.
type Ledger struct {
	SchemaVersion int     `json:"schemaVersion"`
	Cycles        []Cycle `json:"cycles"`

	// Newer: the file on disk is of a newer schema than this build knows. It is read as empty and never written over.
	Newer bool `json:"-"`
}

// Only the on-disk ledger includes the account reference.
type ledgerFile struct {
	SchemaVersion int           `json:"schemaVersion"`
	Cycles        []storedCycle `json:"cycles"`
}

type storedCycle struct {
	Cycle
	SubscriptionRef string    `json:"subscriptionRef,omitempty"`
	LastObservedAt  time.Time `json:"lastObservedAt,omitzero"`
}

// Cycle is one window from one reset to the next, as observed here.
type Cycle struct {
	Source        string    `json:"source"` // claude-code | codex
	Plan          string    `json:"plan,omitempty"`
	Limit         string    `json:"limit,omitempty"`
	Kind          string    `json:"kind"`
	WindowMinutes int       `json:"windowMinutes,omitempty"`
	ResetsAt      time.Time `json:"resetsAt"`
	// FirstAt/FirstUsed: the first reading of this cycle here; points used before it are
	// unattributed (the cycle started before we watched, or on another machine).
	FirstAt   time.Time `json:"firstAt"`
	FirstUsed float64   `json:"firstUsed"`
	// LastAt/LastUsed: the latest reading that moved the meter; LastUsed is the cycle's use so far,
	// its final use once ResetsAt has passed.
	LastAt   time.Time `json:"lastAt"`
	LastUsed float64   `json:"lastUsed"`
	HitLimit bool      `json:"hitLimit,omitempty"`
	// Spent: the points of each rise, attributed to the configuration of the reading that saw it.
	Spent []Share `json:"spent,omitempty"`
	// Feeds: the provenance of the readings written into this cycle (quota.Window.Provenance), so a
	// scoped Forget finds what that scope produced (AUD-01). Empty: written before it was kept.
	Feeds []string `json:"feeds,omitempty"`

	subscriptionRef string
	lastObservedAt  time.Time
}

// Share is the points one configuration spent in a cycle.
type Share struct {
	Model  string  `json:"model,omitempty"`  // as the harness reports it; "" when unknown
	Effort string  `json:"effort,omitempty"` // "" = the harness default
	Fast   bool    `json:"fast,omitempty"`
	Points float64 `json:"points"`
}

// Done: the cycle's reset has passed, so LastUsed is its final use.
func (c Cycle) Done(now time.Time) bool { return !c.ResetsAt.After(now) }

// SameAccount compares the identity used to match cycles without exposing the reference.
func (c Cycle) SameAccount(other Cycle) bool {
	return c.Source == other.Source && c.subscriptionRef == other.subscriptionRef
}

// ObservedAt includes a switch back to an unchanged meter. Older files only
// record the last reading that moved it.
func (c Cycle) ObservedAt() time.Time {
	if c.lastObservedAt.IsZero() {
		return c.LastAt
	}
	return c.lastObservedAt
}

// PastQuotaWeeks summarises one subscription, plan and weekly window. AverageLeft
// is absent when no week lasted.
type PastQuotaWeeks struct {
	State       string
	Counted     int
	RanOut      int
	Lasted      int
	AverageLeft *int
}

// PastQuotaWeeks uses the same newest closed cycles as the Deck. Open cycles
// and older boundaries can reveal a reset inside a week without being counted.
func (g PaceGroup) PastQuotaWeeks(limit int) PastQuotaWeeks {
	result := PastQuotaWeeks{State: "unavailable"}
	if g.Kind != "weekly" || g.Plan == "" || g.Plan == "unknown" || g.Status == "off" || g.Status == "unavailable" {
		return result
	}
	var totalLeft float64
	for i, c := range g.Cycles {
		if !c.Closed {
			continue
		}
		if limit <= 0 {
			break
		}
		limit--
		if !g.countableWeek(i) {
			continue
		}
		result.Counted++
		left := 100 - c.LastUsed
		if math.Round(left) == 0 {
			result.RanOut++
		} else {
			result.Lasted++
			totalLeft += left
		}
	}
	if result.Lasted > 0 {
		average := int(math.Round(totalLeft / float64(result.Lasted)))
		result.AverageLeft = &average
	}
	switch {
	case result.Counted < 3:
		result.State = "insufficient"
	case result.RanOut == 0:
		result.State = "none_ran_out"
	case result.Lasted == 0:
		result.State = "all_ran_out"
	default:
		result.State = "some_ran_out"
	}
	return result
}

func (g PaceGroup) countableWeek(i int) bool {
	c := g.Cycles[i]
	if c.HadDrop || c.Drops > 0 || c.Readings < 1 || c.LastObservedAt.IsZero() ||
		math.IsNaN(c.LastUsed) || c.LastUsed < 0 || c.LastUsed > 100 || c.LastObservedAt.Before(c.FirstObservedAt) {
		return false
	}
	untilReset := c.ResetsAt.Sub(c.LastObservedAt)
	if untilReset < 0 || untilReset > GapLimit(g.Kind) {
		return false
	}
	// A new window observed before this reset supersedes the old boundary.
	if i > 0 && !g.Cycles[i-1].FirstObservedAt.IsZero() && g.Cycles[i-1].FirstObservedAt.Before(c.ResetsAt) {
		return false
	}
	// A reset inside the nominal week cuts it short. Allow the same two
	// minutes of reset jitter as PaceLedger.find.
	const week = 7 * 24 * time.Hour
	return i+1 == len(g.Cycles) || c.ResetsAt.Sub(g.Cycles[i+1].ResetsAt) >= week-2*time.Minute
}

const (
	keepFiveHour = 28 * 24 * time.Hour
	keepLonger   = 84 * 24 * time.Hour
	maxCycles    = 600
)

// Path is the ledger file.
func Path(cache string) string { return filepath.Join(cache, "observed", "cycles.json") }

// Off: the user turned recording off.
func Off() bool { return os.Getenv("MODELPLAN_HISTORY") == "off" }

// Load returns quota history admitted for the current reader scopes.
func Load(cache string) Ledger { return LoadAdmitted(cache, consent.Capture()) }

// LoadAdmitted is Load under the caller's admission, for a caller that checks that same admission
// again right before it prints (consent.BuildStable).
func LoadAdmitted(cache string, admission consent.Admission) Ledger {
	l, _ := load(cache)
	withdrawn := withdrawnHistoryUnder(Path(cache), l.feedKeys(), admission)
	l.Cycles = slices.DeleteFunc(l.Cycles, func(c Cycle) bool {
		return withdrawn(c.feedKey(), c.Feeds)
	})
	return l
}

// load reads the entire ledger for a writer. A withdrawal hides history;
// only a scoped Forget erases it.
func load(cache string) (Ledger, error) {
	l := Ledger{SchemaVersion: 1}
	path := Path(cache)
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return l, nil
	}
	if err != nil {
		return l, err
	}
	if !info.Mode().IsRegular() || info.Size() > 1<<20 {
		return l, errors.New("unusable cycle ledger")
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return l, err
	}
	if len(b) > 1<<20 {
		return l, errors.New("cycle ledger too large")
	}
	var on ledgerFile
	if err := json.Unmarshal(b, &on); err != nil {
		return l, err
	}
	if on.SchemaVersion > 1 {
		l.Newer = true
		return l, nil
	}
	if on.SchemaVersion != 1 {
		return l, errors.New("unsupported cycle ledger schema")
	}
	for _, row := range on.Cycles {
		row.Cycle.subscriptionRef = row.SubscriptionRef
		row.Cycle.lastObservedAt = row.LastObservedAt
		l.Cycles = append(l.Cycles, row.Cycle)
	}
	return l, nil
}

// Observe adds the harness windows of a report to the ledger, and to the pace ledger beside it. A
// rise since the cycle's last reading is attributed to the configuration in use now. When
// another process holds the ledger the reading is skipped: the next one counts the same rise,
// since it starts from LastUsed.
func Observe(cache string, r quota.Report, now time.Time) error {
	if Off() {
		return nil
	}
	return errors.Join(observe(cache, r, now), observePace(cache, r, now))
}

func observe(cache string, r quota.Report, now time.Time) error {
	unlock, ok := lockNamed(cache, "cycles.lock")
	if !ok {
		return nil
	}
	defer unlock()
	l, err := load(cache)
	if err != nil {
		return err
	}
	if l.Newer {
		return nil // a newer build's ledger: not ours to overwrite
	}
	side, sideOK := loadFeeds(Path(cache))
	keys := l.feedKeys()
	for i := range l.Cycles {
		c := &l.Cycles[i]
		if len(c.Feeds) == 0 { // stripped by an older build's rewrite (A01), or never kept
			c.Feeds = quota.MatchLedgerFeed(side, keys, keys[i])
		}
	}
	changed := false
	for i := range r.Accounts {
		a := &r.Accounts[i]
		if a.Source != "claude-code" && a.Source != "codex" {
			continue
		}
		for _, w := range a.Windows {
			changed = l.add(a, w) || changed
		}
	}
	if !changed {
		return nil
	}
	l.prune(now)
	on := ledgerFile{SchemaVersion: l.SchemaVersion}
	var feeds []quota.LedgerFeed
	for _, c := range l.Cycles {
		on.Cycles = append(on.Cycles, storedCycle{Cycle: c, SubscriptionRef: c.subscriptionRef, LastObservedAt: c.lastObservedAt})
		feeds = appendFeed(feeds, c.feedKey(), c.Feeds)
	}
	b, _ := json.MarshalIndent(on, "", " ")
	return errors.Join(writeFeeds(Path(cache), sideOK, feeds), write(Path(cache), append(b, '\n')))
}

// The provenance sidecar (quota.LedgerFeedsPath) keeps each row's feeds where builds before
// v0.5.83, which rewrite the ledger without them, cannot strip them (A01). It is written before the
// ledger: an entry describes a row only while the row ends at that entry's reading, so a write cut
// short in between leaves no entry that is wrong for its row.

// loadFeeds reads a ledger's sidecar; ok is false when it is there but cannot be used, and it is
// then neither trusted nor written over.
func loadFeeds(ledger string) (entries []quota.LedgerFeed, ok bool) {
	entries, status := quota.LoadLedgerFeeds(quota.LedgerFeedsPath(ledger))
	return entries, status == "" || status == "missing"
}

// withdrawnHistoryUnder reports whether a row of this ledger may hold readings of a scope that is not
// allowed now. It applies from the committed decision on, before any owed erase has run.
func withdrawnHistoryUnder(ledger string, rows []quota.LedgerFeed, admission consent.Admission) func(quota.LedgerFeed, []string) bool {
	withdrawn := withdrawnFeeds(admission)
	side, _ := loadFeeds(ledger)
	return func(row quota.LedgerFeed, feeds []string) bool {
		if matched := quota.MatchLedgerFeed(side, rows, row); matched != nil {
			feeds = matched
		}
		return withdrawn(row.Source, row.Last, row.ResetsAt, feeds)
	}
}

func withdrawnFeeds(admission consent.Admission) func(string, time.Time, time.Time, []string) bool {
	allowed := map[string]bool{}
	for _, scope := range []string{consent.ScopeCodexLocalHistory, consent.ScopeCodexRuntimeUsage, consent.ScopeCodexAccountUsageSavedLogin} {
		allowed[scope], _, _, _ = admission.ScopeGrant(scope)
	}
	claude, _, _, _ := admission.ScopeGrant(consent.ScopeClaudeLocalHistory)
	claudeLogin, _, _, _ := admission.ScopeGrant(consent.ScopeClaudeAccountUsageSavedLogin)
	return func(source string, last, reset time.Time, feeds []string) bool {
		switch source {
		case toolid.Codex:
			return quota.CodexHistoryWithdrawn(last, reset, feeds, func(scope string) bool {
				return !allowed[scope]
			})
		case toolid.ClaudeCodeSource:
			return !claude && quota.ClaudeHistoryMayContainLocal(feeds) ||
				!claudeLogin && quota.ClaudeHistoryMayContainSavedLogin(feeds)
		}
		return false
	}
}

func (c Cycle) feedKey() quota.LedgerFeed {
	key := feedKey(c.Source, c.Plan, c.Limit, c.Kind, c.WindowMinutes, c.ResetsAt, c.LastAt, c.LastUsed, 0)
	key.SubscriptionRef = c.subscriptionRef
	return key
}

func (l Ledger) feedKeys() []quota.LedgerFeed {
	keys := make([]quota.LedgerFeed, len(l.Cycles))
	for i, c := range l.Cycles {
		keys[i] = c.feedKey()
	}
	return keys
}

func feedKey(source, plan, limit, kind string, windowMinutes int, resetsAt, last time.Time, used float64, readings int) quota.LedgerFeed {
	return quota.LedgerFeed{Source: source, Plan: plan, Limit: limit, Kind: kind, WindowMinutes: windowMinutes, ResetsAt: resetsAt, Last: last, Used: used, Readings: readings}
}

func appendFeed(entries []quota.LedgerFeed, key quota.LedgerFeed, feeds []string) []quota.LedgerFeed {
	if len(feeds) == 0 {
		return entries
	}
	key.Feeds = append([]string(nil), feeds...)
	return append(entries, key)
}

func writeFeeds(ledger string, ok bool, entries []quota.LedgerFeed) error {
	if !ok {
		return nil
	}
	return quota.WriteLedgerFeeds(quota.LedgerFeedsPath(ledger), entries)
}

func (l *Ledger) add(a *quota.Account, w quota.Window) bool {
	if w.UsedPercent == nil || w.ResetsAt == nil || w.ObservedAt.IsZero() || w.Kind == "unknown" || w.Kind == "spend" || !w.ResetsAt.After(w.ObservedAt) {
		return false
	}
	used := *w.UsedPercent
	at := w.ObservedAt.UTC().Truncate(time.Second)
	// Keep extra precision only where two accounts can compete for the running line.
	var observed time.Time
	if w.Kind == "five_hour" && !w.ObservedAt.Equal(at) {
		observed = w.ObservedAt.UTC()
	}
	ref := verifiedSubscriptionRef(a)
	c := l.find(a, w, ref)
	if c == nil {
		l.Cycles = append(l.Cycles, Cycle{subscriptionRef: ref, lastObservedAt: observed, Source: a.Source, Plan: a.Plan, Limit: w.Limit, Kind: w.Kind, WindowMinutes: w.WindowMinutes, ResetsAt: w.ResetsAt.UTC(),
			FirstAt: at, FirstUsed: used, LastAt: at, LastUsed: used, HitLimit: used >= 100,
			Feeds: []string{w.Provenance()}})
		return true
	}
	// The account claim depends on this feed even when the meter adds no spending.
	claimed := c.subscriptionRef == "" && ref != ""
	if claimed {
		c.subscriptionRef = ref
		c.Feeds = addFeed(c.Feeds, w.Provenance())
	}
	if !w.ObservedAt.After(c.ObservedAt()) || used < c.LastUsed {
		return claimed
	}
	if used == c.LastUsed {
		// A competing reading can arrive later with an older timestamp.
		// Keep the observation and its feed without moving the spending baseline.
		if c.Kind != "five_hour" {
			return claimed
		}
		c.Feeds = addFeed(c.Feeds, w.Provenance())
		c.lastObservedAt = w.ObservedAt.UTC()
		return true
	}
	c.Feeds = addFeed(c.Feeds, w.Provenance())
	c.spend(config(a), used-c.LastUsed)
	c.lastObservedAt = observed
	c.LastAt, c.LastUsed = at, used
	c.HitLimit = c.HitLimit || used >= 100
	return true
}

// Prefer an exact account match over a legacy cycle for the same window.
func (l *Ledger) find(a *quota.Account, w quota.Window, ref string) *Cycle {
	var unmarked *Cycle
	for i := range l.Cycles {
		c := &l.Cycles[i]
		d := c.ResetsAt.Sub(*w.ResetsAt)
		if c.Source != a.Source || c.Plan != a.Plan || c.Limit != w.Limit || c.Kind != w.Kind ||
			c.WindowMinutes != w.WindowMinutes || d >= 2*time.Minute || d <= -2*time.Minute {
			continue
		}
		if c.subscriptionRef == ref {
			return c
		}
		if c.subscriptionRef == "" && unmarked == nil {
			unmarked = c
		}
	}
	return unmarked
}

// addFeed records one more reading's provenance. A cycle begun before provenance was kept stays
// marked unknown, since its earlier readings cannot be told apart.
func addFeed(feeds []string, feed string) []string {
	if len(feeds) == 0 {
		feeds = []string{quota.ProvenanceUnknown}
	}
	for _, f := range feeds {
		if f == feed {
			return feeds
		}
	}
	return append(feeds, feed)
}

func config(a *quota.Account) Share {
	h := a.Harness
	if h == nil {
		return Share{}
	}
	return Share{Model: h.Model, Effort: h.Effort, Fast: h.IsFast()}
}

func (c *Cycle) spend(s Share, points float64) {
	for i := range c.Spent {
		x := &c.Spent[i]
		if x.Model == s.Model && x.Effort == s.Effort && x.Fast == s.Fast {
			x.Points = round1(x.Points + points)
			return
		}
	}
	s.Points = round1(points)
	c.Spent = append(c.Spent, s)
}

func round1(v float64) float64 {
	if v < 0 {
		return -round1(-v)
	}
	return float64(int64(v*10+0.5)) / 10
}

func (l *Ledger) prune(now time.Time) {
	kept := l.Cycles[:0]
	for _, c := range l.Cycles {
		keep := keepLonger
		if c.Kind == "five_hour" {
			keep = keepFiveHour
		}
		if now.Sub(c.ResetsAt) <= keep {
			kept = append(kept, c)
		}
	}
	sort.SliceStable(kept, func(i, j int) bool { return kept[i].ResetsAt.Before(kept[j].ResetsAt) })
	if len(kept) > maxCycles {
		kept = kept[len(kept)-maxCycles:]
	}
	l.Cycles = kept
}

func lockNamed(cache, name string) (func(), bool) {
	return consent.TryCacheLock(filepath.Join(cache, "observed", name))
}

func write(p string, b []byte) error {
	f, err := os.CreateTemp(filepath.Dir(p), ".cycles-*")
	if err != nil {
		return err
	}
	_, err = f.Write(b)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Chmod(f.Name(), 0o600)
	}
	if err == nil {
		err = os.Rename(f.Name(), p)
	}
	if err != nil {
		os.Remove(f.Name())
	}
	return err
}
