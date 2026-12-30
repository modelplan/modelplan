// SPDX-License-Identifier: MIT
package speed

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// Claude Code writes the requests of a subagent to <session>/subagents/agent-<id>.jsonl beside the
// session's transcript <session>.jsonl (#4282). They are spent like any other request, so every usage
// total counts them: by the account of the session that started the subagent and by their own model.
// They are no turns of the user, so the timing rows, the sessions and the speed figures leave them out;
// history by model, day and hour takes them from the response accounting and from here.

// claudeSubagentOf returns the transcript of the session that a subagent's log belongs to, "" for any
// other log. Workflow runs write their logs into folders below subagents.
func claudeSubagentOf(source, path string) string {
	if source != toolid.ClaudeCodeSource {
		return ""
	}
	sep := string(filepath.Separator)
	root := strings.LastIndex(path, sep+"projects"+sep) + 1 // a home can lie below a folder of that name
	at := strings.Index(path[root:], sep+"subagents"+sep)
	if at < 0 || root == 0 && filepath.Base(filepath.Dir(path)) != "subagents" {
		return ""
	}
	if root == 0 {
		return filepath.Dir(filepath.Dir(path)) + filepath.Ext(path)
	}
	return path[:root+at] + filepath.Ext(path)
}

// ClaudeSessionOf returns the transcript of the session that a Claude Code subagent's log belongs to,
// "" for any other log.
func ClaudeSessionOf(path string) string { return claudeSubagentOf(toolid.ClaudeCodeSource, path) }

// maxSubagentLogs bounds the logs of one session that one observation looks at, the newest first.
const maxSubagentLogs = 512

// claudeSubagentLogs lists the logs of the subagents that a transcript's session started, as far as
// they can hold usage that is still kept. It follows no link; the open checks the path again.
func claudeSubagentLogs(transcript string, now time.Time) []string {
	session := strings.TrimSuffix(transcript, filepath.Ext(transcript))
	root := filepath.Join(session, "subagents")
	for _, dir := range []string{session, root} {
		if fi, err := os.Lstat(dir); err != nil || !fi.IsDir() {
			return nil
		}
	}
	type log struct {
		path string
		at   time.Time
	}
	var logs []log
	from, visited := dayStart(now.AddDate(0, 0, -35)), 0
	_ = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if visited++; visited > maxImportFiles {
			return fs.SkipAll
		}
		if err != nil || !d.Type().IsRegular() || filepath.Ext(path) != ".jsonl" {
			return nil
		}
		if fi, err := d.Info(); err == nil && !fi.ModTime().Before(from) {
			logs = append(logs, log{path, fi.ModTime()})
		}
		return nil
	})
	slices.SortFunc(logs, func(a, b log) int {
		if c := b.at.Compare(a.at); c != 0 {
			return c
		}
		return strings.Compare(a.path, b.path)
	})
	paths := make([]string, 0, min(len(logs), maxSubagentLogs))
	for _, l := range logs[:min(len(logs), maxSubagentLogs)] {
		paths = append(paths, l.path)
	}
	return paths
}

// withoutRepeats keeps one record of each response of a log. Claude Code writes a line per content block
// with the same usage, and a session can start hundreds of subagents. The last one stays: it shows that
// the response was complete no earlier than any copy (completeResponses). The records without a request ID
// of a main session stay: their times tie them to a request.
func withoutRepeats(records []usageRecord) []usageRecord {
	type response struct {
		key                 string
		prompt              promptCounts
		sidechain, progress bool
	}
	out, at := make([]usageRecord, 0, len(records)), map[response]int{}
	for _, r := range records {
		c := countedRecord{usageRecord: r}
		k := response{r.Key, c.prompt(), r.Sidechain, r.Progress}
		if i, ok := at[k]; !ok || r.Message == "" || r.Requestless && !r.Sidechain {
			at[k] = len(out)
			out = append(out, r)
		} else if old := out[i]; r.Sum() > old.Sum() || r.Sum() == old.Sum() && !r.At.Before(old.At) {
			out[i] = r
		}
	}
	return out
}

// withoutGone leaves out of a subagent's records those that repeat a response of its session's
// transcript which the accounting does not keep.
func withoutGone(records, transcript []usageRecord, kept func(usageRecord) bool) []usageRecord {
	all := make([]countedRecord, 0, len(records)+len(transcript))
	for _, r := range records {
		all = append(all, countedRecord{usageRecord: r, transcript: "agent"})
	}
	for _, r := range transcript {
		if !r.Sidechain {
			all = append(all, countedRecord{usageRecord: r})
		}
	}
	repeats := repeatsOfGone(pointers(all), func(r *countedRecord) bool { return r.transcript == "" && !kept(r.usageRecord) })
	if len(repeats) == 0 {
		return records
	}
	out := make([]usageRecord, 0, len(records))
	for i, r := range records {
		if !repeats[&all[i]] {
			out = append(out, r)
		}
	}
	return out
}

func pointers(records []countedRecord) []*countedRecord {
	out := make([]*countedRecord, len(records))
	for i := range records {
		out[i] = &records[i]
	}
	return out
}

// leavingOriginals adds a log's main records that leave the accounting to gone. A caller that replaces the
// log's entry keeps them this way until dropRepeats has run.
func (f usageFile) leavingOriginals(gone []countedRecord, source string, epoch *GrantEpoch, leaving func(usageRecord) bool) []countedRecord {
	if source != toolid.ClaudeCodeSource || f.Source != source || !sameEpoch(f.Epoch, epoch) {
		return gone
	}
	for _, r := range f.Records {
		if !r.Sidechain && leaving(r) {
			gone = append(gone, countedRecord{usageRecord: r, epoch: f.Epoch})
		}
	}
	return gone
}

// dropRepeats takes the side records that repeat a leaving main record out of a source's logs, and
// reports whether there were any. replaced: the leavingOriginals of entries replaced before this call.
func (l accountingLedger) dropRepeats(source string, epoch *GrantEpoch, leaving func(usageRecord) bool, replaced []countedRecord) bool {
	if source != toolid.ClaudeCodeSource {
		return false
	}
	all, any := slices.Clone(replaced), len(replaced) > 0
	for key, f := range l.Files {
		if f.Source != source || !sameEpoch(f.Epoch, epoch) {
			continue
		}
		for _, r := range f.Records {
			any = any || !r.Sidechain && leaving(r)
			all = append(all, countedRecord{usageRecord: r, epoch: f.Epoch, file: key})
		}
	}
	if !any {
		return false
	}
	repeats := repeatsOfGone(pointers(all), func(r *countedRecord) bool { return leaving(r.usageRecord) })
	drop := map[string]map[usageRecord]bool{}
	for r := range repeats {
		if drop[r.file] == nil {
			drop[r.file] = map[usageRecord]bool{}
		}
		drop[r.file][r.usageRecord] = true
	}
	for key, records := range drop {
		f := l.Files[key]
		f.Records = slices.DeleteFunc(f.Records, func(r usageRecord) bool { return records[r] })
		l.Files[key] = f
	}
	return len(drop) > 0
}

// Catching up after an update. The observers read a subagent's log while it or its session is in use.
// Logs that were written before the update, since recording began, are read once in the background;
// what is older comes from the history import (planSubagentRescan).

const (
	catchUpLogs  = 64
	catchUpBytes = 64 << 20
	catchUpTries = 2
)

var subagentCatchUp = struct {
	sync.Mutex
	done  map[string]bool // by cache folder
	tries map[string]int  // by cache folder and log
}{done: map[string]bool{}, tries: map[string]int{}}

// CatchUpSubagents reads the next batch of Claude Code logs that the ledger owes a read for subagents'
// usage: the subagents' logs it never read, and the transcripts stored before records said which of them
// are progress copies. It reports whether it read any. The caller holds the consent fence.
func CatchUpSubagents(cache, claudeHome string, now time.Time) (bool, error) {
	subagentCatchUp.Lock()
	defer subagentCatchUp.Unlock()
	if subagentCatchUp.done[cache] || Off() || !filepath.IsAbs(claudeHome) {
		return false, nil
	}
	perf, ok := loadPerf(cache)
	if !ok || perf.Since.IsZero() {
		return false, nil // nothing was recorded yet: no update to catch up after
	}
	l, ok := loadAccounting(cache)
	if !ok {
		return false, nil
	}
	if l.Subagents {
		subagentCatchUp.done[cache] = true
		return false, nil
	}
	since := dayStart(perf.Since)
	if kept := dayStart(now.AddDate(0, 0, -35)); kept.After(since) {
		since = kept
	}
	epoch := currentEpoch(consent.Capture(), toolid.ClaudeCodeSource)
	job := importJob{source: toolid.ClaudeCodeSource, root: &ImportRoot{Dir: claudeHome}, dirs: []string{"projects"}, now: now,
		walkAdmission: func() error {
			if epoch == nil || !sameEpoch(epoch, currentEpoch(consent.Capture(), toolid.ClaudeCodeSource)) {
				return errGrantWithdrawn
			}
			return nil
		}}
	logs, complete := job.walk(context.Background(), since)
	if err := job.walkAdmission(); err != nil {
		return false, err
	}
	var batch []string
	var bytes int64
	for _, path := range logs {
		f, known := l.Files[fileKey(path)]
		read := known && f.LiveObserved && f.Copies && sameEpoch(f.Epoch, epoch)
		if read || !(known && f.LiveObserved) && claudeSubagentOf(toolid.ClaudeCodeSource, path) == "" {
			continue
		}
		fi, err := os.Lstat(path)
		if err != nil || subagentCatchUp.tries[cache+"\x00"+path] == catchUpTries {
			continue
		}
		if len(batch) > 0 && (len(batch) == catchUpLogs || bytes+fi.Size() > catchUpBytes) {
			break
		}
		batch, bytes = append(batch, path), bytes+fi.Size()
	}
	if len(batch) > 0 {
		for _, path := range batch {
			subagentCatchUp.tries[cache+"\x00"+path]++
		}
		return true, observeAccounting(cache, toolid.ClaudeCodeSource, "", batch, now)
	}
	subagentCatchUp.done[cache], subagentCatchUp.tries = true, map[string]int{}
	if !complete || len(l.Files) == 0 {
		return false, nil
	}
	unlock, ok := lock(cache, "perf.lock")
	if !ok {
		subagentCatchUp.done[cache] = false
		return false, nil
	}
	defer unlock()
	if l, ok = loadAccounting(cache); !ok {
		return false, nil
	}
	l.Subagents = true
	return false, saveAccounting(cache, l)
}

// EligibilityNone marks imported rows of subagents' usage: no sample in them was timed. Rows of
// different validity rules never merge, so an import can replace these alone.
const EligibilityNone = "none"

func subagentImport(r *PerfRow) bool {
	return r.Origin == OriginImport && r.Eligibility == EligibilityNone
}

// subagentResponses are the live responses that no timing row holds. Those from before the live ledger's
// start are the import's, as the turns of that time are.
func (v PerfView) subagentResponses() []SessionResponse {
	if !v.OK {
		return nil
	}
	var out []SessionResponse
	for _, responses := range v.Ledger.UsageSessions {
		for _, r := range responses {
			if r.untimed && !r.At.Before(v.Ledger.Since) && !r.At.After(v.Now) {
				out = append(out, r)
			}
		}
	}
	return out
}

// subagentUsageRows sums responses by day and model, as rows that hold no timing.
func subagentUsageRows(responses []SessionResponse) []PerfRow {
	type key struct {
		day, model string
		epoch      GrantEpoch
	}
	at := map[key]int{}
	var rows []PerfRow
	for _, q := range responses {
		k := key{day(q.At), q.Model, bindingDayEpoch(q.GrantEpoch)}
		i, ok := at[k]
		if !ok {
			i = len(rows)
			at[k] = i
			rows = append(rows, PerfRow{GrantEpoch: q.GrantEpoch, Day: k.day, Source: q.Source, Model: q.Model, EffortStatus: "unreported",
				Parser: ParserClaude, Eligibility: EligibilityNone})
		}
		rows[i].addUsage(PerfRow{TokenKinds: timingKinds(q.Buckets), ObservedRequests: 1, ObservedOutputTokens: q.Buckets.Output + q.Buckets.Reasoning})
		rows[i].seen(q.At)
	}
	slices.SortFunc(rows, func(a, b PerfRow) int { return strings.Compare(a.Day+"\x00"+a.Model, b.Day+"\x00"+b.Model) })
	return rows
}

// timingKinds are the kinds a timing row records: the parts only.
func timingKinds(b usageBuckets) TokenKinds {
	return TokenKinds{InputTokens: &b.Input, CacheReadTokens: &b.CacheRead, CacheWriteTokens: &b.CacheWrite}
}

// historyRows are the ledger's rows with the subagents' usage, live and imported: what history by model
// and by tool counts.
func (v PerfView) historyRows() []PerfRow {
	extra := append(subagentUsageRows(v.subagentResponses()), v.Ledger.subagentImports...)
	if len(extra) == 0 {
		return v.Ledger.Rows
	}
	return append(slices.Clip(v.Ledger.Rows), extra...)
}

// subagentDays are the subagents' live sums per day and model: from the accounting while it keeps the
// day, then from daily-long.json.
func (v PerfView) subagentDays(from string) []Daily {
	days := rollup(subagentUsageRows(v.subagentResponses()), from)
	if !v.longUsable() {
		return days
	}
	kept := map[string]bool{}
	for _, d := range days {
		kept[d.Day] = true
	}
	for _, d := range v.Long.Subagents {
		if d.Day >= from && !kept[d.Day] {
			days = append(days, d)
		}
	}
	return days
}

// addDaily adds days to the sums of the same day, source and model.
func addDaily(sums, days []Daily) []Daily {
	at := make(map[[3]string]int, len(sums))
	for i, d := range sums {
		at[[3]string{d.Day, d.Source, d.Model}] = i
	}
	for _, d := range days {
		k := [3]string{d.Day, d.Source, d.Model}
		i, ok := at[k]
		if !ok {
			at[k] = len(sums)
			sums = append(sums, d)
			continue
		}
		x := &sums[i]
		x.TokenKinds.add(d.TokenKinds, x.ObservedRequests == 0)
		x.ObservedRequests += d.ObservedRequests
		x.ObservedOutputTokens = sat(x.ObservedOutputTokens, d.ObservedOutputTokens)
	}
	return sums
}

// withSubagentHours adds the subagents' usage to the hours of the ledger.
func (v PerfView) withSubagentHours() []Hourly {
	responses := v.subagentResponses()
	if len(responses) == 0 {
		return v.Ledger.Hourly
	}
	type key struct {
		hour, source, model string
		epoch               GrantEpoch
	}
	hours, at := slices.Clone(v.Ledger.Hourly), map[key]int{}
	for i, h := range hours {
		at[key{h.Hour, h.Source, h.Model, bindingDayEpoch(h.GrantEpoch)}] = i
	}
	for _, q := range responses {
		k := key{localHour(q.At), q.Source, q.Model, bindingDayEpoch(q.GrantEpoch)}
		i, ok := at[k]
		if !ok {
			i = len(hours)
			at[k] = i
			hours = append(hours, Hourly{GrantEpoch: q.GrantEpoch, Hour: k.hour, Source: q.Source, Model: q.Model})
		}
		h := &hours[i]
		h.TokenKinds.add(timingKinds(q.Buckets), h.ObservedRequests == 0)
		h.ObservedRequests++
		h.ObservedOutputTokens = sat(h.ObservedOutputTokens, q.Buckets.Output+q.Buckets.Reasoning)
	}
	return hours
}

// SubagentRows are, by the account of the session that started them, the subagents' live usage per day
// and model. Sessions hold none of it.
func (v PerfView) SubagentRows() map[string][]PerfRow {
	responses := map[string][]SessionResponse{}
	for i := range v.Ledger.Sessions {
		s := &v.Ledger.Sessions[i]
		if s.SubscriptionRef == "" || s.Unbound {
			continue
		}
		end := s.attributedResponseEnd(v.Now)
		for _, r := range v.Ledger.UsageSessions[s.Key] {
			if r.agent && r.Source == s.Source && sameEpoch(r.GrantEpoch, s.GrantEpoch) && !r.At.Before(v.Ledger.Since) && r.covered(end, v.Now, s.SubscriptionRef) {
				responses[s.SubscriptionRef] = append(responses[s.SubscriptionRef], r)
			}
		}
	}
	out := map[string][]PerfRow{}
	for ref, rs := range responses {
		out[ref] = subagentUsageRows(rs)
	}
	return out
}

// leavingSubagentDays sums the days that the accounting is about to let go, before anything of them is
// dropped. The timing rows of a day live on in daily-long.json; these are what they leave out.
func leavingSubagentDays(l accountingLedger, source string, epoch *GrantEpoch, since, floor time.Time, retention string) []Daily {
	if source != toolid.ClaudeCodeSource || since.IsZero() {
		return nil
	}
	leaving := func(r usageRecord) bool { return day(r.At) < retention }
	old := accountingLedger{Version: l.Version, Files: map[string]usageFile{}}
	any := false
	for key, f := range l.Files {
		if f.Source == source && sameEpoch(f.Epoch, epoch) {
			old.Files[key] = f
			any = any || slices.ContainsFunc(f.Records, leaving)
		}
	}
	if !any {
		return nil
	}
	counted, _ := countedResponses(old, Cleared{})
	var responses []SessionResponse
	for _, r := range counted {
		if !r.timed && leaving(r.usageRecord) && !r.At.Before(since) && !r.At.Before(floor) {
			responses = append(responses, SessionResponse{Source: r.source, Model: r.Model, Response: Response{At: r.At, Buckets: r.usageBuckets}})
		}
	}
	return rollup(subagentUsageRows(responses), "")
}

// keepSubagentDays stores days in daily-long.json. A day is written whole: writing it again, after a
// failed save of the accounting, changes nothing. The caller holds perf.lock.
func keepSubagentDays(cache string, days []Daily, now time.Time) error {
	if len(days) == 0 {
		return nil
	}
	l, ok := LoadLong(cache)
	if !ok || l.Since.IsZero() {
		return nil // not ours to overwrite, or no long history yet
	}
	written := map[string]bool{}
	for _, d := range days {
		written[d.Day] = true
	}
	l.Subagents = slices.DeleteFunc(l.Subagents, func(d Daily) bool { return written[d.Day] })
	l.Subagents = append(l.Subagents, days...)
	b, _ := l.prune(now)
	return write(LongPath(cache), b)
}

// The history import reads subagents' logs for their usage alone: no turn, title or folder name.

// planSubagentRescan: a span imported before subagents were read lacks them. Its logs are read once
// more for that alone; its other rows stay as they are. With the records of an earlier import that could
// not read every log, only the time that import counted is read again.
func (j *importJob) planSubagentRescan(c Span, cutoff time.Time) {
	if !j.isTranscript() || c.Subagents || c.From.IsZero() {
		return
	}
	open := []openRange{{c.From, c.Through}}
	if j.open != nil {
		open = j.open.Ranges
	}
	for _, r := range open {
		s := span{later(later(r.From, c.From), j.cleared), r.Through}
		if s.hi.After(cutoff) {
			s.hi = cutoff
		}
		if !s.empty() {
			j.subagentRescans = append(j.subagentRescans, s)
		}
	}
}

// subagentRanges are the spans whose subagents' usage this run counts.
func (j *importJob) subagentRanges() []span {
	return append(slices.Clip(j.subagentRescans), j.ranges...)
}

// collectCopies keeps the records of one log that decide which responses are a subagent's own: every
// side record, and the main records that share a message with one, of any time: a copy can be newer than
// its original. Subagents' logs are read first. When one of them could not be read, any main record can be
// the original of its copies, so all are kept for the import that reads it.
func (j *importJob) collectCopies(path string, usage *accountingParser) {
	if !j.isTranscript() {
		return
	}
	if j.sideMessages == nil {
		j.sideMessages, j.copiesOf = map[string]bool{}, map[string]bool{}
		if j.open != nil {
			for _, l := range j.open.Files {
				for _, r := range l.Records {
					if l.Transcript != "" || r.Sidechain || r.Progress {
						j.sideMessages[r.Message] = true
					}
				}
			}
		}
	}
	j.copiesOf[fileKey(path)] = true
	transcript := claudeSubagentOf(j.source, path)
	if transcript != "" {
		transcript = fileKey(transcript) // the copies can be stored (saveOpenSubagents)
	}
	records := withoutRepeats(usage.records)
	side := func(r *usageRecord) bool { return transcript != "" || r.Sidechain || r.Progress }
	for i := range records {
		if r := &records[i]; side(r) && r.Message != "" {
			j.sideMessages[r.Message] = true
		}
	}
	for i := range records {
		r := &records[i]
		if (side(r) || j.subagentsUnread || r.Message != "" && j.sideMessages[r.Message]) && !r.At.After(j.now) {
			j.copies = append(j.copies, countedRecord{usageRecord: *r, source: j.source, epoch: j.epoch, file: fileKey(path), transcript: transcript})
		}
	}
}

// unlistedTranscripts returns the transcripts of the listed subagents' logs that are not listed themselves,
// as one older than the import's range. One that does not exist is no error; links are not followed.
func (j *importJob) unlistedTranscripts(work []importItem) (out []importItem) {
	listed := map[string]bool{"": true} // claudeSubagentOf gives "" for any other log
	for _, it := range work {
		listed[it.path] = true
	}
	for _, it := range work {
		path := claudeSubagentOf(j.source, it.path)
		if listed[path] {
			continue
		}
		listed[path] = true
		if fi, err := os.Lstat(path); err == nil && fi.Mode().IsRegular() || err != nil && !errors.Is(err, os.ErrNotExist) {
			out = append(out, importItem{path: path, evidence: true})
		}
	}
	return out
}

// readForSubagents reads one log for that usage alone. A log that cannot be read leaves the source
// owed: the next import counts the subagents of the whole span again.
func (j *importJob) readForSubagents(admitted func() error, path string) error {
	fi, err := os.Stat(path)
	usage := newAccountingLogParser(j.source, path)
	if err == nil {
		_, err = readWhole(admitted, path, usage)
	}
	if err != nil {
		if stop := admitted(); stop != nil {
			return stop
		}
		j.subagentsUnread = true
		return nil
	}
	if claudeSubagentOf(j.source, path) != "" && j.keepUsage(path, fi, usage, j.subagentRanges()) > 0 {
		j.backgroundUsage = true
	}
	j.collectCopies(path, usage)
	return nil
}

// subagentRows are the imported rows of the responses that no turn of a main session holds.
func (j *importJob) subagentRows() []PerfRow {
	var responses []SessionResponse
	ranges := j.subagentRanges()
	for _, r := range claudeResponsesOnce(j.copies) {
		if !r.timed && inRange(ranges, r.At) && !r.At.Before(j.cleared) {
			responses = append(responses, SessionResponse{Source: r.source, Model: r.Model, GrantEpoch: r.epoch, Response: Response{At: r.At, Buckets: r.usageBuckets}})
		}
	}
	rows := subagentUsageRows(responses)
	for i := range rows {
		rows[i].Origin = OriginImport
	}
	return rows
}

// dropImportedRepeats takes out of the usage kept for the accounting the subagents' records that repeat
// a response which the accounting does not keep.
func (j *importJob) dropImportedRepeats() {
	type record struct {
		file, key string
		at        int64
	}
	window := windowFrom(j.now, 35)
	drop := map[record]bool{}
	for r := range repeatsOfGone(pointers(j.copies), func(r *countedRecord) bool {
		return r.transcript == "" && (day(r.At) < window || r.At.Before(j.cleared))
	}) {
		drop[record{r.file, r.Key, r.At.UnixNano()}] = true
	}
	if len(drop) == 0 {
		return
	}
	for key, f := range j.usage {
		f.Records = slices.DeleteFunc(f.Records, func(r usageRecord) bool { return drop[record{key, r.Key, r.At.UnixNano()}] })
		j.usage[key] = f
	}
}
