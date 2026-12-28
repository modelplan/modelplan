package qwenusage

import (
	"bufio"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/publication"
	"github.com/modelplan/modelplan/cli/internal/toolid"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// NativeAccess is CLIJIT's fail-closed local-reader seam. The installation key is
// transient; ProfileRef is a keyed opaque profile reference, never a path/account.
type NativeAccess struct {
	Allowed, Denied     bool
	Privacy, ProfileRef string
	Key                 []byte
}
type DailyUsage struct {
	Day   string `json:"day"`
	Model string `json:"model"`
	Totals
}
type NativeReport struct {
	ValidationBytes int64        `json:"validationBytes"`
	Source          string       `json:"source"`
	Measurement     string       `json:"measurement"`
	Timezone        string       `json:"timezone"`
	Availability    string       `json:"availability"`
	Freshness       string       `json:"freshness"`
	Beta            bool         `json:"beta"`
	NextStep        string       `json:"nextStep"`
	ObservedAt      time.Time    `json:"observedAt,omitempty"`
	NextAttemptAt   time.Time    `json:"nextAttemptAt,omitempty"`
	Rows            []DailyUsage `json:"rows"`
	BytesRead       int64        `json:"bytesRead"`
}
type nativeSummary struct {
	At     time.Time         `json:"at"`
	Models map[string]Totals `json:"models"`
}
type nativeState struct {
	ModelValidationRevision string                   `json:"modelValidationRevision,omitempty"`
	ValidationBytes         int64                    `json:"validationBytes"`
	SourceSize              int64                    `json:"sourceSize"`
	ChangeRef               string                   `json:"changeRef"`
	CursorStatus            string                   `json:"cursorStatus"`
	Catchup                 bool                     `json:"catchup"`
	SchemaVersion           int                      `json:"schemaVersion"`
	Offset                  int64                    `json:"offset"`
	FileRef                 string                   `json:"fileRef"`
	PrefixLength            int64                    `json:"prefixLength"`
	Prefix                  string                   `json:"prefix"`
	Tail                    string                   `json:"tail"`
	Availability            string                   `json:"availability"`
	Summaries               map[string]nativeSummary `json:"summaries"`
	BytesRead               int64                    `json:"bytesRead"`
	// Staged is what a re-read from the start has built so far. Summaries, the last complete
	// view, is served until that read ends.
	Staged    map[string]nativeSummary `json:"staged,omitempty"`
	Replaying bool                     `json:"replaying,omitempty"`
	// LostSession survives restarts because an abandoned source may be the only copy.
	LostSession bool `json:"lostSession,omitempty"`
	// Rejected: a record failed validation, in this batch of the read or an earlier one.
	Rejected bool `json:"rejected,omitempty"`
	// Refused: the record at Offset is a new session that found no room. It is read once there is.
	Refused bool `json:"refused,omitempty"`
}

const (
	nativeSessionLimit = 20000
	// nativeViewLimit bounds Summaries and Staged separately, so that a large stored view
	// leaves a replay its room. nativeStateLimit is both, and the newline that ends the file.
	nativeViewLimit  = 16 << 20
	nativeStateLimit = 2*nativeViewLimit + 1
)

type nativeGate struct {
	SchemaVersion int `json:"schemaVersion"`
	At, Next      time.Time
	Failures      int
}

func nativeHash(key []byte, domain, value string) string {
	h := hmac.New(sha256.New, key)
	h.Write([]byte(domain))
	h.Write([]byte{0})
	h.Write([]byte(value))
	return hex.EncodeToString(h.Sum(nil))
}
func nativeAdmission(a NativeAccess) string {
	mode := strings.ToLower(strings.TrimSpace(os.Getenv("MODELPLAN_READERS")))
	if mode == "off" || a.Privacy == "off" {
		return "off"
	}
	if a.Denied {
		return "denied"
	}
	if !a.Allowed {
		return "consent_required"
	}
	if mode != "" && mode != "automatic" && mode != "passive" {
		return "privacy_blocked"
	}
	ref, err := hex.DecodeString(a.ProfileRef)
	if len(a.Key) != 32 || err != nil || len(ref) != 32 {
		return "privacy_blocked"
	}
	return ""
}
func nativeNext(state string) string {
	switch state {
	case "ok":
		return "Refresh local usage when needed and allowed"
	case "not_detected":
		return "Open Qwen Code to record local usage"
	case "off", "consent_required", "privacy_blocked":
		return "Review Qwen Code consent and privacy settings"
	case "denied":
		return "Retry Qwen Code local usage in Settings"
	case "not_supported_yet":
		return "Report the Qwen Code version and usage-record format"
	case "partial":
		return "Wait for Qwen Code to complete its local usage record"
	default:
		return "Wait until the next eligible local usage read"
	}
}
func nativeCachePath(cache string, a NativeAccess) string {
	return filepath.Join(cache, "observed", "qwen-usage-v1-"+nativeHash(a.Key, "qwen/profile", a.ProfileRef)+".json")
}
func nativeJSON(path string, v any, limit int64) bool {
	b, err := nativeReadRegular(path, limit)
	return err == nil && json.Unmarshal(b, v) == nil
}
func nativeSave(path string, v any) bool {
	b, err := json.Marshal(v)
	return err == nil && nativeWrite(path, b)
}

// nativeSaveState holds each view to its own limit.
func nativeSaveState(path string, s nativeState) bool {
	b, err := json.Marshal(s)
	if err != nil {
		return false
	}
	staged := 0
	if len(s.Staged) > 0 {
		view, err := json.Marshal(s.Staged)
		if err != nil {
			return false
		}
		staged = len(view)
	}
	return staged <= nativeViewLimit && len(b)-staged <= nativeViewLimit && nativeWrite(path, b)
}
func nativeWrite(path string, b []byte) bool {
	if os.MkdirAll(filepath.Dir(path), 0700) != nil {
		return false
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".qwen-usage-*")
	if err != nil {
		return false
	}
	defer os.Remove(f.Name())
	_, err = f.Write(append(b, '\n'))
	closeErr := f.Close()
	return err == nil && closeErr == nil && os.Rename(f.Name(), path) == nil
}
func nativeOpen(path string) (*os.File, error) {
	if !filepath.IsAbs(path) {
		return nil, errors.New("unsafe path")
	}
	for p := filepath.Clean(path); ; p = filepath.Dir(p) {
		fi, err := os.Lstat(p)
		if err != nil {
			return nil, err
		}
		if fi.Mode()&os.ModeSymlink != 0 {
			return nil, errors.New("unsafe path")
		}
		if p == filepath.Dir(p) {
			break
		}
	}
	before, err := os.Lstat(path)
	if err != nil || !before.Mode().IsRegular() {
		return nil, errors.New("unavailable regular file")
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	after, err := f.Stat()
	if err != nil || !os.SameFile(before, after) {
		f.Close()
		return nil, errors.New("changed file")
	}
	return f, nil
}
func nativeReadRegular(path string, limit int64) ([]byte, error) {
	f, err := nativeOpen(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, limit+1))
	if int64(len(b)) > limit {
		return nil, errors.New("too large")
	}
	return b, err
}

func nativeLoad(cache string, a NativeAccess) nativeState {
	s := nativeState{}
	if !nativeJSON(nativeCachePath(cache, a), &s, nativeStateLimit) || s.SchemaVersion != 1 || s.Offset < 0 || s.PrefixLength < 0 || s.PrefixLength > 1024 || len(s.Summaries) > nativeSessionLimit || len(s.Staged) > nativeSessionLimit {
		s = nativeState{SchemaVersion: 1}
	}
	if s.Summaries == nil {
		s.Summaries = map[string]nativeSummary{}
	}
	return s
}

// ReadNativeCache never opens Qwen files. It exposes only completed-session
// aggregate tokens/model/UTC day, with source timestamps, never remaining quota.
func ReadNativeCache(cache string, a NativeAccess, now time.Time) NativeReport {
	r := NativeReport{Source: "qwen-code-local-aggregate", Measurement: "completed-session-usage", Timezone: "UTC", Beta: true, Freshness: "unknown", Rows: []DailyUsage{}}
	if blocked := nativeAdmission(a); blocked != "" {
		r.Availability = blocked
		r.NextStep = nativeNext(blocked)
		return r
	}
	s := nativeLoad(cache, a)
	r.Availability = s.Availability
	if r.Availability == "ok" && s.ModelValidationRevision != localusage.ModelValidationRevision(publication.CachedModelIDs(cache, toolid.Qwen)) {
		r.Availability = "stale"
	}
	if r.Availability == "" {
		r.Availability = "stale"
	}
	r.BytesRead = s.BytesRead
	r.ValidationBytes = s.ValidationBytes
	gate := nativeGate{}
	nativeJSON(filepath.Join(cache, "observed", "qwen-usage-gate-v1.json"), &gate, 4096)
	r.NextAttemptAt = gate.Next
	by := map[string]*DailyUsage{}
	for _, summary := range s.Summaries {
		if summary.At.Before(now.AddDate(0, 0, -35)) || summary.At.After(now) {
			continue
		}
		if summary.At.After(r.ObservedAt) {
			r.ObservedAt = summary.At
		}
		day := summary.At.UTC().Format("2006-01-02")
		for id, t := range summary.Models {
			k := day + ":" + id
			if row := by[k]; row != nil {
				nativeAdd(&row.Totals, t)
			} else {
				by[k] = &DailyUsage{Day: day, Model: id, Totals: t}
			}
		}
	}
	for _, row := range by {
		r.Rows = append(r.Rows, *row)
	}
	sort.Slice(r.Rows, func(i, j int) bool {
		if r.Rows[i].Day == r.Rows[j].Day {
			return r.Rows[i].Model < r.Rows[j].Model
		}
		return r.Rows[i].Day > r.Rows[j].Day
	})
	if !r.ObservedAt.IsZero() {
		r.Freshness = "fresh"
		if now.Sub(r.ObservedAt) > 24*time.Hour || r.Availability != "ok" {
			r.Freshness = "stale"
		}
	}
	r.NextStep = nativeNext(r.Availability)
	return r
}
func nativeAdd(a *Totals, b Totals) {
	sum := func(dst **int64, src *int64) {
		if *dst == nil || src == nil || **dst > 1<<62-*src {
			*dst = nil
			return
		}
		v := **dst + *src
		*dst = &v
	}
	sum(&a.Requests, b.Requests)
	sum(&a.InputTokens, b.InputTokens)
	sum(&a.OutputTokens, b.OutputTokens)
	sum(&a.CachedTokens, b.CachedTokens)
	sum(&a.ThoughtsTokens, b.ThoughtsTokens)
	sum(&a.TotalTokens, b.TotalTokens)
}
func nativeParse(line []byte, a NativeAccess, now time.Time, published map[string]bool) (string, nativeSummary, bool) {
	var raw struct {
		Version int               `json:"version"`
		Session string            `json:"sessionId"`
		At      int64             `json:"timestamp"`
		Models  map[string]Totals `json:"models"`
	}
	if json.Unmarshal(line, &raw) != nil || raw.Version != 1 || len(raw.Session) == 0 || len(raw.Session) > 256 || len(raw.Models) == 0 || len(raw.Models) > 256 {
		return "", nativeSummary{}, false
	}
	at := time.UnixMilli(raw.At).UTC()
	if at.After(now) {
		return "", nativeSummary{}, false
	}
	if at.Before(now.AddDate(0, 0, -35)) {
		return "", nativeSummary{}, true
	}
	summary := nativeSummary{At: at, Models: map[string]Totals{}}
	for id, counts := range raw.Models {
		if !nativeAccepted(id, published) {
			return "", nativeSummary{}, false
		}
		summary.Models[id] = clean(counts)
	}
	return nativeHash(a.Key, "qwen/session/"+a.ProfileRef, raw.Session), summary, true
}

// nativeAccepted: a published ID, or the local identifier grammar, which excludes URLs,
// resource/account selectors and paths.
func nativeAccepted(id string, published map[string]bool) bool {
	return published[id] || (len(id) <= 96 && !strings.ContainsAny(id, "/:@") && modelID.MatchString(id))
}

// nativeCurrent: today's rules accept every model of a stored session.
func nativeCurrent(summary nativeSummary, published map[string]bool) bool {
	for id := range summary.Models {
		if !nativeAccepted(id, published) {
			return false
		}
	}
	return true
}

// nativeLater: a is a later snapshot of a session than b. Snapshots are cumulative, so at
// one timestamp the larger total is the later one.
func nativeLater(a, b nativeSummary) bool {
	if !a.At.Equal(b.At) {
		return a.At.After(b.At)
	}
	total := func(s nativeSummary) (n int64) {
		for _, t := range s.Models {
			if t.TotalTokens != nil {
				n += *t.TotalTokens
			}
		}
		return n
	}
	return total(a) > total(b)
}

// nativeKeep folds the sessions of a replay that is being abandoned into the stored view: after
// a rotation, truncation or replacement, a session it recovered may be in no other place.
func nativeKeep(into, staged map[string]nativeSummary, published map[string]bool) (full bool) {
	for ref, summary := range staged {
		if !nativeCurrent(summary, published) {
			continue
		}
		old, ok := into[ref]
		switch {
		case ok && nativeCurrent(old, published) && nativeLater(old, summary):
		case !ok && len(into) >= nativeSessionLimit:
			full = true
		default:
			into[ref] = summary
		}
	}
	return full
}

// nativeMerge is the view a finished re-read leaves. Stored sessions that today's rules still
// accept come first, at the re-read's snapshot where it has one: a rotated source no longer holds
// every session that counts. New sessions get the room that is left, the oldest first. A re-read
// that stopped early may not have met a session's last snapshot, so there the later one wins.
func nativeMerge(staged, stored map[string]nativeSummary, published map[string]bool, early bool) (merged map[string]nativeSummary, rejected, full bool) {
	merged = make(map[string]nativeSummary, len(stored))
	for ref, old := range stored {
		summary, met := staged[ref]
		current := nativeCurrent(old, published)
		switch {
		case met && !(early && current && nativeLater(old, summary)):
			merged[ref] = summary
		case current:
			merged[ref] = old
		default:
			rejected = true
		}
	}
	added := []string{}
	for ref := range staged {
		if _, ok := stored[ref]; !ok {
			added = append(added, ref)
		}
	}
	sort.Slice(added, func(i, j int) bool {
		a, b := staged[added[i]].At, staged[added[j]].At
		if a.Equal(b) {
			return added[i] < added[j]
		}
		return a.Before(b)
	})
	if room := max(0, nativeSessionLimit-len(merged)); len(added) > room {
		added, full = added[:room], true
	}
	for _, ref := range added {
		merged[ref] = staged[ref]
	}
	return merged, rejected, full
}

// nativeHeld is the IDs of sessions already stored.
func nativeHeld(views ...map[string]nativeSummary) map[string]bool {
	ids := map[string]bool{}
	for _, view := range views {
		for _, summary := range view {
			for id := range summary.Models {
				ids[id] = true
			}
		}
	}
	return ids
}

func nativeExpire(summaries map[string]nativeSummary, now time.Time) {
	for ref, summary := range summaries {
		if summary.At.Before(now.AddDate(0, 0, -35)) {
			delete(summaries, ref)
		}
	}
}

var nativeAttempts sync.Map

// RefreshNative reads only <authorised-root>/usage_record.jsonl. It never scans
// transcripts, runs Qwen, opens OAuth/settings or requires a manual export.
func RefreshNative(ctx context.Context, root, cache string, a NativeAccess, now time.Time) NativeReport {
	if nativeAdmission(a) != "" || cache == "" {
		return ReadNativeCache(cache, a, now)
	}
	lockPath := filepath.Join(cache, "observed", "qwen-usage.lock")
	_ = os.MkdirAll(filepath.Dir(lockPath), 0700)
	if fi, err := os.Stat(lockPath); err == nil && time.Since(fi.ModTime()) > time.Minute {
		_ = os.Remove(lockPath)
	}
	lock, err := os.OpenFile(lockPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return ReadNativeCache(cache, a, now)
	}
	lock.Close()
	defer os.Remove(lockPath)
	gatePath := filepath.Join(cache, "observed", "qwen-usage-gate-v1.json")
	gate := nativeGate{SchemaVersion: 1}
	if _, err := os.Lstat(gatePath); err == nil {
		if !nativeJSON(gatePath, &gate, 4096) || gate.SchemaVersion != 1 {
			r := ReadNativeCache(cache, a, now)
			r.Availability = "not_supported_yet"
			r.NextStep = nativeNext(r.Availability)
			return r
		}
	} else if !os.IsNotExist(err) {
		return ReadNativeCache(cache, a, now)
	}
	if last, ok := nativeAttempts.Load(cache); ok && now.Sub(last.(time.Time)) < 5*time.Minute {
		return ReadNativeCache(cache, a, now)
	}
	if now.Before(gate.Next) || now.Before(gate.At.Add(5*time.Minute)) {
		return ReadNativeCache(cache, a, now)
	}
	gate.At = now.UTC()
	gate.Next = now.Add(5 * time.Minute).UTC()
	if !nativeSave(gatePath, gate) {
		return ReadNativeCache(cache, a, now)
	}
	nativeAttempts.Store(cache, now)
	s := nativeLoad(cache, a)
	published, publicationErr := publication.LoadModelIDs(cache, toolid.Qwen)
	revision := localusage.ModelValidationRevision(published)
	unvalidated := localusage.ModelValidationRevision(nil)
	if publicationErr != nil {
		// No publication could be read, which withdraws no model: what is stored stays, and
		// nothing is replayed for it. New IDs have only the local grammar.
		published = nativeHeld(s.Summaries, s.Staged)
		if revision = s.ModelValidationRevision; revision == "" {
			revision = unvalidated
		}
	}
	s.BytesRead = 0
	s.ValidationBytes = 0
	nativeExpire(s.Summaries, now)
	nativeExpire(s.Staged, now)
	s.Availability = "not_detected"
	current := false // the source was read, or is unchanged since it was
	f, err := nativeOpenSource(filepath.Join(root, "usage_record.jsonl"))
	if err == nil {
		defer f.Close()
		fi, _ := f.Stat()
		ref, change := nativeMetadata(fi, a.Key)
		validate := func(start, length int64) string {
			digest, n := nativeSegment(f, a.Key, start, length)
			s.ValidationBytes += n
			return digest
		}
		if ref == "" || change == "" {
			s.Availability = "not_supported_yet"
		} else if revision == s.ModelValidationRevision && ref == s.FileRef && change == s.ChangeRef && fi.Size() == s.SourceSize && !s.Catchup && !(s.Refused && len(s.Summaries) < nativeSessionLimit) {
			// A complete unchanged generation needs no source content reads.
			current = true
			s.Availability = s.CursorStatus
			if s.Availability == "" {
				s.Availability = "stale"
			}
		} else {
			if revision != s.ModelValidationRevision || s.ChangeRef == "" || s.FileRef != ref || fi.Size() < s.Offset || (change != s.ChangeRef && fi.Size() <= s.SourceSize) || validate(0, s.PrefixLength) != s.Prefix || validate(max(0, s.Offset-1024), min(s.Offset, 1024)) != s.Tail {
				s.Offset = 0
				s.PrefixLength = 0
				s.Prefix = ""
				s.Tail = ""
				full := nativeKeep(s.Summaries, s.Staged, published)
				// A refused record is met again, unless the source changed first.
				lost := s.Refused && change != s.ChangeRef
				s.LostSession = s.LostSession || full || lost
				s.Replaying, s.Staged, s.Rejected = len(s.Summaries) > 0, nil, false
			}
			s.Refused = false
			target := s.Summaries
			if s.Replaying {
				if s.Staged == nil {
					s.Staged = map[string]nativeSummary{}
				}
				target = s.Staged
			}
			// held counts the sessions this read leaves stored. In a replay that includes the
			// stored ones it has not met, so a new session cannot take the place of one.
			held := len(target)
			stored := func(ref string) bool {
				old, ok := s.Summaries[ref]
				return ok && nativeCurrent(old, published)
			}
			if s.Replaying {
				for ref := range s.Summaries {
					if _, met := target[ref]; !met && stored(ref) {
						held++
					}
				}
			}
			s.FileRef, current = ref, true
			_, _ = f.Seek(s.Offset, io.SeekStart)
			reader := bufio.NewReader(io.LimitReader(f, 4<<20))
			s.Availability = "ok"
			for s.BytesRead < 4<<20 {
				if ctx.Err() != nil {
					return ReadNativeCache(cache, a, now)
				}
				line, err := reader.ReadBytes('\n')
				s.BytesRead += int64(len(line))
				// Checked first: a record longer than the pass ends in EOF, and is blocked, not unfinished.
				if len(line) > 128<<10 {
					s.Availability = "not_supported_yet"
					break
				}
				if err != nil {
					if len(line) > 0 {
						s.Availability = "partial"
					}
					break
				}
				s.Offset += int64(len(line))
				if ref, summary, valid := nativeParse(line, a, now, published); valid {
					if ref != "" {
						if _, exists := target[ref]; !exists && !(s.Replaying && stored(ref)) {
							if held >= nativeSessionLimit {
								s.Offset -= int64(len(line))
								s.Availability = "not_supported_yet"
								s.Refused = true
								break
							}
							held++
						}
						target[ref] = summary
					}
				} else {
					s.Availability = "partial"
					s.Rejected = true
				}
			}
			// A blocked record stops the read for good; more passes cannot get past it.
			s.Catchup = s.Availability != "not_supported_yet" && s.BytesRead >= 4<<20 && s.Offset < fi.Size()
			if s.Offset < fi.Size() && s.Availability == "ok" {
				s.Availability = "partial"
			}
			if s.PrefixLength == 0 {
				s.PrefixLength = min(s.Offset, 1024)
			}
			s.Prefix = validate(0, s.PrefixLength)
			s.Tail = validate(max(0, s.Offset-1024), min(s.Offset, 1024))
			s.SourceSize = fi.Size()
			s.ChangeRef = change
			s.ModelValidationRevision = revision
			if publicationErr != nil {
				// Read without a publication: replay it once one can be read.
				s.ModelValidationRevision = unvalidated
			}
			if s.Replaying && !s.Catchup {
				merged, rejected, full := nativeMerge(s.Staged, s.Summaries, published, s.Availability == "not_supported_yet")
				s.Rejected = s.Rejected || rejected || full
				if full {
					s.Availability = "not_supported_yet"
				}
				s.Summaries, s.Staged, s.Replaying = merged, nil, false
			}
			s.CursorStatus = s.Availability
		}
	} else if !os.IsNotExist(err) {
		s.Availability = "denied"
	}
	if !current {
		// No source to re-read. What today's rules reject still must not stay counted, and
		// dropping it makes the next readable source start over.
		if kept, rejected, _ := nativeMerge(nil, s.Summaries, published, false); rejected {
			s.Summaries, s.ModelValidationRevision = kept, ""
		}
		// Nor may what an interrupted replay recovered wait for a source that may not return.
		s.LostSession = nativeKeep(s.Summaries, s.Staged, published) || s.LostSession
	}
	nativeExpire(s.Summaries, now)
	nativeExpire(s.Staged, now)
	if ctx.Err() != nil || nativeAdmission(a) != "" {
		return ReadNativeCache(cache, a, now)
	}
	if s.Availability == "ok" {
		gate.Failures = 0
		gate.Next = now.Add(5 * time.Minute).UTC()
	} else {
		gate.Failures = min(gate.Failures+1, 4)
		wait := time.Duration(10*(1<<(gate.Failures-1))) * time.Minute
		if gate.Failures == 4 {
			wait = time.Hour
		}
		gate.Next = now.Add(wait).UTC()
	}
	// Applied after the gate: a rejection from an earlier batch is not a failure of this one.
	if (s.Rejected || s.LostSession) && s.Availability == "ok" {
		s.Availability = "partial"
	}
	if !nativeSaveState(nativeCachePath(cache, a), s) {
		r := ReadNativeCache(cache, a, now)
		r.Availability = "stale"
		r.Freshness = "stale"
		r.NextStep = nativeNext("stale")
		return r
	}
	nativeSave(gatePath, gate)
	return ReadNativeCache(cache, a, now)
}
