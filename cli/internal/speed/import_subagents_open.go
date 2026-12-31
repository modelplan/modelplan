// SPDX-License-Identifier: MIT
package speed

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"time"
)

// While an import could not read every Claude Code log, its count of subagents' usage is open: the next
// import settles it over all logs. A log that was read can be gone by then, and an imported row is only a
// sum. So the records read so far are kept beside the ledger until the count is settled, and with them
// the sums they gave: the next import takes out exactly those and counts all records again, once each.

// openSubagentsVersion: 1 stored the paths of transcripts instead of their keys.
const openSubagentsVersion = 2

// openSubagents is import-subagents.json.gz: hashes, times, models and token counts, as the accounting.
type openSubagents struct {
	Version int         `json:"version"`
	ID      string      `json:"id"` // names the import whose span holds it (Span.SubagentsOpen)
	Epoch   *GrantEpoch `json:"epoch"`
	// Ranges: the time whose count is open. Rows of other times stay as they are.
	Ranges []openRange `json:"ranges"`
	Rows   []PerfRow   `json:"rows"` // what the records gave the imported rows
	// Kept: days that keep what an import without these records saved.
	Kept  []string               `json:"kept,omitempty"`
	Files map[string]openRecords `json:"files"` // by file key
}

type openRange struct {
	From    time.Time `json:"from"`
	Through time.Time `json:"through"`
}

type openRecords struct {
	Transcript string        `json:"transcript,omitempty"` // a subagent's log: the file key of its session's transcript
	Records    []usageRecord `json:"records"`
}

func openSubagentsPath(cache string) string {
	return filepath.Join(cache, "observed", "import-subagents.json.gz")
}

// loadOpenSubagents returns the open count that span c names, nil when there is none that is usable.
func loadOpenSubagents(cache string, c Span) *openSubagents {
	if c.SubagentsOpen == "" {
		return nil
	}
	f, err := os.Open(openSubagentsPath(cache))
	if err != nil {
		return nil
	}
	defer f.Close()
	z, err := gzip.NewReader(f)
	if err != nil {
		return nil
	}
	defer z.Close()
	var o openSubagents
	b, err := io.ReadAll(io.LimitReader(z, accountingMax+1))
	if err != nil || len(b) > accountingMax || json.Unmarshal(b, &o) != nil || o.Version != openSubagentsVersion || o.ID != c.SubagentsOpen || !sameEpoch(o.Epoch, c.Epoch) {
		return nil
	}
	return &o
}

func removeOpenSubagents(cache string) error {
	if err := os.Remove(openSubagentsPath(cache)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// removeOpenSubagentsWithPaths removes a file of version 1, which its first bytes tell. The caller holds
// perf.lock.
func removeOpenSubagentsWithPaths(cache string) error {
	f, err := os.Open(openSubagentsPath(cache))
	if err != nil {
		return nil // no such file; removal and clearing report one that cannot be removed
	}
	defer f.Close()
	const old = `{"version":1,`
	head := make([]byte, len(old))
	if z, err := gzip.NewReader(f); err != nil {
		return nil
	} else if _, err := io.ReadFull(z, head); err != nil || string(head) != old {
		return nil
	}
	return removeOpenSubagents(cache)
}

// saveOpenSubagents stores the open count and returns its ID, "" when it is too large to keep.
func (j *importJob) saveOpenSubagents(epoch *GrantEpoch, kept map[string]bool) (string, error) {
	o := openSubagents{Version: openSubagentsVersion, Epoch: epoch, Files: map[string]openRecords{}}
	for _, r := range j.subagentRanges() {
		o.Ranges = append(o.Ranges, openRange{r.lo, r.hi})
	}
	for _, r := range j.rows {
		if subagentImport(&r) {
			o.Rows = append(o.Rows, r)
		}
	}
	for d := range kept {
		o.Kept = append(o.Kept, d)
	}
	slices.Sort(o.Kept)
	// Nothing from before a clear is stored, nor what would no longer be known to repeat it.
	cleared := func(r *countedRecord) bool { return r.At.Before(j.cleared) }
	repeats := repeatsOfGone(pointers(j.copies), cleared)
	for i := range j.copies {
		if r := &j.copies[i]; !cleared(r) && !repeats[r] {
			l := o.Files[r.file]
			l.Transcript, l.Records = r.transcript, append(l.Records, r.usageRecord)
			o.Files[r.file] = l
		}
	}
	o.ID = usageHash(j.now.UnixNano(), "\x00", len(j.copies), "\x00", j.baseCoverage.SubagentsOpen)
	raw, err := json.Marshal(o)
	if err != nil {
		return "", err
	}
	if len(raw) > accountingMax {
		return "", removeOpenSubagents(j.cache)
	}
	var b bytes.Buffer
	z := gzip.NewWriter(&b)
	if _, err := z.Write(raw); err != nil {
		return "", err
	}
	if err := z.Close(); err != nil {
		return "", err
	}
	return o.ID, write(openSubagentsPath(j.cache), b.Bytes())
}

// addOpenCopies adds the kept records of the logs that this import did not read.
func (j *importJob) addOpenCopies() {
	if j.open == nil {
		return
	}
	for file, l := range j.open.Files {
		if j.copiesOf[file] {
			continue
		}
		for _, r := range l.Records {
			j.copies = append(j.copies, countedRecord{usageRecord: r, source: j.source, epoch: j.epoch, file: file, transcript: l.Transcript})
		}
	}
}

// settleSubagents takes out of the ledger the subagents' rows that this import counted again, and
// returns the days that keep their saved rows. from: the first whole day of the span.
func (j *importJob) settleSubagents(led *ImportLedger, epoch *GrantEpoch, from string) map[string]bool {
	mine := func(r *PerfRow) bool {
		return r.Source == j.source && subagentImport(r) && sameEpoch(r.GrantEpoch, epoch)
	}
	kept := map[string]bool{}
	if j.open != nil {
		for _, d := range j.open.Kept {
			kept[d] = true
		}
		for _, old := range j.open.Rows {
			if old.Day < from {
				continue
			}
			for i := range led.Rows {
				if r := &led.Rows[i]; mine(r) && r.Day == old.Day && r.Model == old.Model {
					r.takeUsage(old)
					break
				}
			}
		}
		led.Rows = slices.DeleteFunc(led.Rows, func(r PerfRow) bool { return mine(&r) && r.ObservedRequests <= 0 })
	}
	if j.reread || j.open == nil && len(j.subagentRescans) > 0 {
		// Saved rows without their records: a day with more requests than are found now has lost logs,
		// and its numbers are the better ones.
		if len(j.subagentRescans) > 0 {
			from = max(from, day(j.subagentRescans[0].lo))
		}
		saved, found := map[string]int{}, map[string]int{}
		for i := range led.Rows {
			if r := &led.Rows[i]; mine(r) {
				saved[r.Day] += r.ObservedRequests
			}
		}
		for i := range j.rows {
			if r := &j.rows[i]; subagentImport(r) {
				found[r.Day] += r.ObservedRequests
			}
		}
		for d, n := range saved {
			if n > found[d] && d >= from {
				kept[d] = true
			}
		}
		led.Rows = slices.DeleteFunc(led.Rows, func(r PerfRow) bool { return mine(&r) && r.Day >= from && !kept[r.Day] })
	}
	j.rows = slices.DeleteFunc(j.rows, func(r PerfRow) bool { return subagentImport(&r) && kept[r.Day] })
	return kept
}

// takeUsage undoes addUsage.
func (r *PerfRow) takeUsage(old PerfRow) {
	take := func(from **int64, n *int64) {
		if *from != nil && n != nil {
			left := max(**from-*n, 0)
			*from = &left
		}
	}
	take(&r.InputTokens, old.InputTokens)
	take(&r.CacheReadTokens, old.CacheReadTokens)
	take(&r.CacheWriteTokens, old.CacheWriteTokens)
	r.ObservedRequests -= old.ObservedRequests
	r.ObservedOutputTokens = max(r.ObservedOutputTokens-old.ObservedOutputTokens, 0)
}
