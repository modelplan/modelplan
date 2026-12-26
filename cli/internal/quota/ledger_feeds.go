// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"errors"
	"os"
	"slices"
	"strings"
	"time"
)

// A01 (2026-12-10 audit): builds before v0.5.83 read cycles.json and pace.json into typed records
// without a feeds field and rewrite the whole file whenever any reading changes it, so an unrelated
// reading there strips the provenance a newer build wrote inline, and a scoped Forget would then
// treat the stripped rows as untracked. Each ledger therefore also keeps its rows' provenance in a
// sidecar those builds never open (cycles-feeds.json, pace-feeds.json), written under the ledger's
// own lock file.
//
// An entry counts for a row only while the row still ends at the reading the entry was written
// for: its lastAt or lastObservedAt and its meter (lastUsed, and pace's readings count). A row's
// feeds change only when a reading advances that meter, so an entry is never wrong for its row; a
// later reading by an older build, which records no provenance, leaves the row without a matching
// entry and so untracked again.
//
// Those builds also strip a pace row's subscriptionRef (#3428), so a row without one is matched on
// the rest of its identity and meter. Two accounts' rows can then read the same: provenance that
// differs between them is given to neither (MatchLedgerFeed).

// LedgerFeed is one sidecar entry: a ledger row's identity, its last reading and its feeds.
type LedgerFeed struct {
	Source          string    `json:"source"`
	Plan            string    `json:"plan,omitempty"`
	Limit           string    `json:"limit,omitempty"`
	Kind            string    `json:"kind"`
	WindowMinutes   int       `json:"windowMinutes,omitempty"`
	ResetsAt        time.Time `json:"resetsAt"`
	Last            time.Time `json:"last"`
	SubscriptionRef string    `json:"subscriptionRef,omitempty"`
	// Used and Readings: the row's meter at that reading (lastUsed; pace's readings count). An
	// older build's advance always changes them, also when its second-truncated time equals Last
	// (macrev2-1665-1: it compares the untruncated reading time).
	Used     float64  `json:"used"`
	Readings int      `json:"readings,omitempty"`
	Feeds    []string `json:"feeds"`
}

type ledgerFeedsDoc struct {
	SchemaVersion int          `json:"schemaVersion"`
	Cycles        []LedgerFeed `json:"cycles"`
}

const ledgerFeedsMax = 4 << 20

// LedgerFeedsPath is the provenance sidecar of a quota-history ledger (cycles.json ->
// cycles-feeds.json).
func LedgerFeedsPath(ledger string) string {
	return strings.TrimSuffix(ledger, ".json") + "-feeds.json"
}

// LoadLedgerFeeds reads a sidecar. status: "" read, "missing", "unreadable" (a read that failed
// and may succeed later) or "invalid" (there but of a shape or schema this build cannot use).
func LoadLedgerFeeds(path string) ([]LedgerFeed, string) {
	b, status := readHistoryLedger(path, ledgerFeedsMax)
	switch status {
	case "":
	case "missing", "unreadable":
		return nil, status
	default:
		return nil, "invalid"
	}
	var doc ledgerFeedsDoc
	if json.Unmarshal(b, &doc) != nil || doc.SchemaVersion != 1 {
		return nil, "invalid"
	}
	return doc.Cycles, ""
}

// MatchLedgerFeed is the feeds recorded for the row of this identity that ends at last; nil when
// none is. rows are all rows of the row's ledger.
//
// A row with a subscriptionRef takes only that subscription's entry. One without may be any
// subscription's, stripped by an older build, so its feeds are known only when every entry it can
// be names the same ones. More such rows than entries means that build moved one row onto another's
// reading; no entry tells which, so none counts.
func MatchLedgerFeed(entries, rows []LedgerFeed, row LedgerFeed) []string {
	var feeds []string
	left := 0
	for _, e := range entries {
		if len(e.Feeds) == 0 || !e.sameReading(row) || (row.SubscriptionRef != "" && e.SubscriptionRef != row.SubscriptionRef) {
			continue
		}
		named := append([]string(nil), e.Feeds...)
		if row.SubscriptionRef != "" {
			return named
		}
		slices.Sort(named)
		if feeds != nil && !slices.Equal(feeds, named) {
			return nil
		}
		feeds = named
		left++
	}
	if feeds == nil {
		return nil
	}
	for _, r := range rows {
		if r.SubscriptionRef == "" && r.sameReading(row) {
			left--
		}
	}
	if left < 0 {
		return nil
	}
	return feeds
}

// sameReading: both have one identity and end at one reading, whatever their subscription.
func (e LedgerFeed) sameReading(row LedgerFeed) bool {
	return e.Source == row.Source && e.Plan == row.Plan && e.Limit == row.Limit && e.Kind == row.Kind &&
		e.WindowMinutes == row.WindowMinutes && e.ResetsAt.Equal(row.ResetsAt) && e.Last.Equal(row.Last) &&
		e.Used == row.Used && e.Readings == row.Readings
}

// WriteLedgerFeeds replaces a sidecar with entries; none removes it.
func WriteLedgerFeeds(path string, entries []LedgerFeed) error {
	if len(entries) == 0 {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return nil
	}
	b, err := json.Marshal(ledgerFeedsDoc{SchemaVersion: 1, Cycles: entries})
	if err != nil {
		return err
	}
	return writeAtomic(path, append(b, '\n'))
}

// ledgerRowFeed is a raw ledger row's identity and last reading (lastKey), for MatchLedgerFeed.
func ledgerRowFeed(row map[string]json.RawMessage, lastKey string) (LedgerFeed, bool) {
	var id LedgerFeed
	ok := json.Unmarshal(row["source"], &id.Source) == nil && json.Unmarshal(row["kind"], &id.Kind) == nil &&
		json.Unmarshal(row["resetsAt"], &id.ResetsAt) == nil && json.Unmarshal(row[lastKey], &id.Last) == nil
	for key, dst := range map[string]any{"subscriptionRef": &id.SubscriptionRef, "plan": &id.Plan, "limit": &id.Limit, "windowMinutes": &id.WindowMinutes, "lastUsed": &id.Used, "readings": &id.Readings} {
		if raw := row[key]; raw != nil && json.Unmarshal(raw, dst) != nil {
			ok = false
		}
	}
	return id, ok
}
