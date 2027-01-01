package localusage

import (
	"bufio"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/toolid"
	"io"
	"math"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// HistoryAccess contains authorised local-only inputs from CLIJIT. Key is the
// existing installation key; ProfileRef is an opaque keyed reference. Neither
// credentials nor raw identities are needed. No access is granted by detection.
type HistoryAccess struct {
	Admission           *consent.CaptureStamp
	CaptureAllowed      func(*consent.CaptureStamp) bool
	StillValid          func() bool
	Publish             func(func() error) error
	Allowed, Denied     bool
	Privacy, ProfileRef string
	Key                 []byte
	kimiProfiles        []kimiHistoryProfile
	agLabels            map[string]string
}
type HistoryRow struct {
	Calls           *int64   `json:"calls,omitempty"`
	RecordedCostUSD *float64 `json:"recordedCostUsd,omitempty"`
	Day             string   `json:"day,omitempty"`
	Model           string   `json:"model,omitempty"`
	Reason          string   `json:"reason,omitempty"`
	// CreditOnly: the row holds recovered credits and no token observation.
	CreditOnly bool `json:"-"`
	HistoryCounts
}

// merge sums one more entry into the row. A credit-only entry's placeholder
// zero never blanks observed counts, whichever of the two comes first.
func (r *HistoryRow) merge(c HistoryCounts, creditOnly bool) {
	switch {
	case creditOnly:
	case r.CreditOnly && c.known():
		r.CreditOnly, r.HistoryCounts = false, c
	default:
		r.HistoryCounts.add(c)
	}
}

type HistoryResult struct {
	ValidationBytes int64        `json:"validationBytes"`
	Confidence      string       `json:"confidence"`
	Tool            string       `json:"tool"`
	Measurement     string       `json:"measurement"`
	Timezone        string       `json:"timezone"`
	Availability    string       `json:"availability"`
	Freshness       string       `json:"freshness"`
	Beta            bool         `json:"beta"`
	NextStep        string       `json:"nextStep"`
	ObservedAt      time.Time    `json:"observedAt,omitempty"`
	NextAttemptAt   time.Time    `json:"nextAttemptAt,omitempty"`
	Rows            []HistoryRow `json:"rows"`
	Unallocated     []HistoryRow `json:"unallocated"`
	BytesRead       int64        `json:"bytesRead"`
	// OwnWait: the wait in NextAttemptAt was left by a read the engine started by itself.
	OwnWait bool `json:"-"`
}
type historyStored struct {
	diagnosticSession string
	Copilot           *copilotRecord `json:"copilot,omitempty"`
	// GrokTurn is the keyed session and turn of a Grok row, GrokAgent marks the
	// agent-host copy; historyGrokCounted decides from them what is counted.
	GrokTurn  string `json:"grokTurn,omitempty"`
	GrokAgent bool   `json:"grokAgent,omitempty"`
	// Safe capture-time scope is independent of live cursor retention. An
	// explicit exclusion invalidates it permanently until a fresh root capture.
	CapturedScope string    `json:"capturedScope,omitempty"`
	ScopeRef      string    `json:"scopeRef,omitempty"`
	File          string    `json:"fileRef"`
	QwenCopies    []string  `json:"qwenCopies,omitempty"`
	QwenCopyIDs   []byte    `json:"qwenCopyIDs,omitempty"`
	CapturedAt    time.Time `json:"capturedAt"`
	At            time.Time `json:"at"`
	Model         string    `json:"model,omitempty"`
	Reason        string    `json:"reason,omitempty"`
	KimiCode      bool      `json:"kimiCode,omitempty"`
	CostUSD       *float64  `json:"costUsd,omitempty"`
	HistoryCounts
}
type historyCursor struct {
	GrokMigration int `json:"grokMigration,omitempty"`

	Checked      bool               `json:"checked,omitempty"`
	Refusal      *historyRefusal    `json:"refusal,omitempty"`
	ChangeRef    string             `json:"changeRef"`
	Status       string             `json:"status"`
	Catchup      bool               `json:"catchup"`
	Retry        bool               `json:"retry,omitempty"`
	Offset       int64              `json:"offset"`
	Size         int64              `json:"size"`
	Modified     time.Time          `json:"modified"`
	FileRef      string             `json:"fileRef"`
	PrefixLength int64              `json:"prefixLength"`
	Prefix       string             `json:"prefix"`
	Tail         string             `json:"tail"`
	Decode       historyDecodeState `json:"decode"`
	KimiReplay   *kimiReplay        `json:"kimiReplay,omitempty"`
	// Projection-only bootstrap markers; no transcript data is retained.
	OmittedPrefix bool `json:"omittedPrefix,omitempty"`
	Align         bool `json:"align,omitempty"`
}
type historyState struct {
	GrokCopies map[string]grokCopies `json:"grokCopies,omitempty"`

	QwenCopyFiles           []string                 `json:"qwenCopyFiles,omitempty"`
	AmpDecoder              int                      `json:"ampDecoder,omitempty"`  // 0 before event-ledger and total support
	QwenDecoder             int                      `json:"qwenDecoder,omitempty"` // 1 added unkeyed usage, 2 shares record IDs across files
	Admission               *consent.CaptureStamp    `json:"admission,omitempty"`
	ValidationBytes         int64                    `json:"validationBytes"`
	SchemaVersion           int                      `json:"schemaVersion"`
	Availability            string                   `json:"availability"`
	Files                   map[string]historyCursor `json:"files"`
	Entries                 map[string]historyStored `json:"entries"`
	BytesRead               int64                    `json:"bytesRead"`
	Projection              *ProjectionState         `json:"projection,omitempty"`
	ModelValidationRevision string                   `json:"modelValidationRevision,omitempty"`
	ProjectionOrder         int                      `json:"projectionOrder,omitempty"`
	Complete                bool                     `json:"complete,omitempty"`
	// GrokDecoder: the Grok usage.json rules the stored rows were decoded with (0 before
	// grokDecoderVersion). Older rows are replaced by one re-read of every Grok file.
	GrokDecoder int `json:"grokDecoder,omitempty"`
	// KimiDecoder: 0 for legacy session/message keys, 1 for a key shared by both stores.
	KimiDecoder          int      `json:"kimiDecoder,omitempty"`
	KimiImportedProfiles []string `json:"kimiImportedProfiles,omitempty"`
	// CopilotCallIDs: the stored rows carry receipts, full session start
	// times and the call ID a receipt leaves in accounting.usageId.
	CopilotCallIDs bool `json:"copilotCallIds,omitempty"`
}

// Version 4 replays files that could have stopped at an invalid count.
const kimiDecoderVersion = 4

// Version 2 already stored one row per file and relied on read-time pairing, so
// a cache-only read of a version 2 snapshot must pair too; the version 3 replay
// only adds retained totals.
const kimiPairedReadVersion = 2

// grokDecoderVersion 2: each usage.json turn counts once from its own totalTokens (CodexBar
// 7e51f6593). Version 0/1 rows counted every model subtotal and dropped turns without a breakdown.
// Version 3 also accepts the xAI routing prefix when projecting the raw model.
// Version 4 records costUsdTicks (Tokei 915e33b).
// Version 5 keeps each model's tokens when the model costs conflict with the turn cost (A08), so caches
// decoded by version 4 are read again once.
// Version 6 marks every row of an incomplete turn, including its separate cost row.
// Version 7 revisits refusals to record the rule and safe schema.
// Version 8 records shared turn identities and retries older agent snapshots.
// Version 9 retries snapshots that version 8 could leave partially ingested.
const grokDecoderVersion = 9

type historyGate struct {
	SchemaVersion int `json:"schemaVersion"`
	At, Next      time.Time
	Failures      int
	// Own: the engine started the latest read by itself (OwnRead). An older reader ignores the field.
	Own bool `json:"own,omitempty"`
}

type ownReadKey struct{}

// OwnRead marks a read the engine starts by itself. The wait it leaves holds the engine's next read,
// not a read someone asks for: that one goes at once and leaves its own wait (#3191).
func OwnRead(ctx context.Context) context.Context {
	return context.WithValue(ctx, ownReadKey{}, true)
}

func ownRead(ctx context.Context) bool {
	own, _ := ctx.Value(ownReadKey{}).(bool)
	return own
}

func (gate historyGate) holds(ctx context.Context) bool { return !gate.Own || ownRead(ctx) }

func (gate *historyGate) fail(now time.Time, floor time.Duration, projection bool) {
	gate.Failures = min(gate.Failures+1, 4)
	wait := time.Duration(10*(1<<(gate.Failures-1))) * time.Minute
	if gate.Failures == 4 {
		wait = time.Hour
	}
	if projection {
		wait = min(time.Duration(1<<gate.Failures)*floor, time.Minute)
	}
	gate.Next = now.Add(wait).UTC()
}

func historyHash(key []byte, domain, value string) string {
	h := hmac.New(sha256.New, key)
	h.Write([]byte(domain))
	h.Write([]byte{0})
	h.Write([]byte(value))
	return hex.EncodeToString(h.Sum(nil))
}
func historyAdmission(tool string, a HistoryAccess) string {
	if os.Getenv("MODELPLAN_HISTORY") == "off" || (tool == "gemini" && os.Getenv("MODELPLAN_GEMINI") == "off") || (tool == "qwen" && os.Getenv("MODELPLAN_QWEN") == "off") {
		return "off"
	}
	if a.StillValid != nil && !a.StillValid() {
		return "consent_required"
	}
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
	if (a.Privacy != "" && a.Privacy != "automatic" && a.Privacy != "passive") || (mode != "" && mode != "automatic" && mode != "passive") {
		return "privacy_blocked"
	}
	ref, err := hex.DecodeString(a.ProfileRef)
	if len(a.Key) != 32 || err != nil || len(ref) != 32 {
		return "privacy_blocked"
	}
	if historyDepth(tool) < 0 {
		return "not_supported_yet"
	}
	return ""
}
func historyNext(tool, state string) string {
	switch state {
	case "ok":
		return "Refresh local usage when needed and allowed"
	case "not_detected":
		return "Open " + tool + " to record local usage"
	case "off", "privacy_blocked", "consent_required":
		return "Review " + tool + " consent and privacy settings"
	case "denied":
		return "Retry " + tool + " local usage in Settings"
	case "not_supported_yet":
		return "Report the " + tool + " version and local usage format"
	case "partial":
		return "Review local usage coverage; missing model or day stays unknown"
	default:
		return "Wait until the next eligible local usage read"
	}
}
func historyPath(cache, tool string, a HistoryAccess) string {
	return filepath.Join(cache, "observed", "history-v1-"+tool+"-"+historyHash(a.Key, "history/profile", a.ProfileRef)+".json")
}
func historyGatePaths(cache, tool string) (string, string) {
	if tool == "qwen" {
		return filepath.Join(cache, "observed", "qwen-usage-gate-v1.json"), filepath.Join(cache, "observed", "qwen-usage.lock")
	}
	return filepath.Join(cache, "observed", "history-"+tool+"-gate-v1.json"), filepath.Join(cache, "observed", "history-"+tool+".lock")
}
func historyLoad(path string, v any, limit int64) bool {
	b, err := readRegular(path, limit)
	return err == nil && json.Unmarshal(b, v) == nil
}
func historySave(path string, v any) bool {
	b, err := json.Marshal(v)
	if err != nil || len(b) > 8<<20 {
		return false
	}
	if os.MkdirAll(filepath.Dir(path), 0700) != nil {
		return false
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".history-*")
	if err != nil {
		return false
	}
	defer os.Remove(f.Name())
	_, err = f.Write(append(b, '\n'))
	closeErr := f.Close()
	return err == nil && closeErr == nil && os.Rename(f.Name(), path) == nil
}

// Store shared file hashes once. A byte covers the 256 files in a refresh.
// Retained history can also refer to older files, so keep the original
// representation for single copies and references beyond the table.
func (s *historyState) compactQwenCopies() {
	ids := map[string]byte{}
	for id, entry := range s.Entries {
		if len(entry.QwenCopies) < 2 {
			continue
		}
		entry.QwenCopyIDs = make([]byte, 0, min(len(entry.QwenCopies), 256))
		for _, file := range entry.QwenCopies {
			index, ok := ids[file]
			if !ok {
				if len(ids) == 256 {
					break
				}
				index = byte(len(ids))
				ids[file] = index
				s.QwenCopyFiles = append(s.QwenCopyFiles, file)
			}
			entry.QwenCopyIDs = append(entry.QwenCopyIDs, index)
		}
		entry.QwenCopies = entry.QwenCopies[len(entry.QwenCopyIDs):]
		s.Entries[id] = entry
	}
}

func (s *historyState) expandQwenCopies() bool {
	if len(s.QwenCopyFiles) > 256 {
		return false
	}
	for id, entry := range s.Entries {
		if len(entry.QwenCopyIDs) == 0 {
			continue
		}
		if len(entry.QwenCopyIDs) > len(s.QwenCopyFiles) {
			return false
		}
		copies := make([]string, 0, len(entry.QwenCopyIDs)+len(entry.QwenCopies))
		for _, index := range entry.QwenCopyIDs {
			if int(index) >= len(s.QwenCopyFiles) {
				return false
			}
			copies = append(copies, s.QwenCopyFiles[index])
		}
		entry.QwenCopies = append(copies, entry.QwenCopies...)
		entry.QwenCopyIDs = nil
		s.Entries[id] = entry
	}
	s.QwenCopyFiles = nil
	return true
}

func historyReadState(cache, tool string, a HistoryAccess) historyState {
	s := historyReadProfile(cache, tool, a)
	if tool == "kimi" && len(a.kimiProfiles) > 0 {
		readPreviousKimiProfiles(cache, a, &s)
	}
	return s
}

const historyCursorLimit = 256

func historyReadProfile(cache, tool string, a HistoryAccess) historyState {
	s := historyState{}
	if !historyLoad(historyPath(cache, tool, a), &s, 8<<20) || s.SchemaVersion != 1 || len(s.Files) > historyCursorLimit || len(s.Entries) > 20000 {
		s = historyState{SchemaVersion: 1}
	}
	if !historyCaptureAllowed(tool, a, s.Admission) {
		s = historyState{SchemaVersion: 1}
	}
	if tool == toolid.Qwen && !s.expandQwenCopies() {
		s = historyState{SchemaVersion: 1}
	}
	if tool == toolid.Grok && !s.expandGrokCopies() {
		s = historyState{SchemaVersion: 1}
	}
	if s.Files == nil {
		s.Files = map[string]historyCursor{}
	}
	if s.Entries == nil {
		s.Entries = map[string]historyStored{}
	}
	return s
}

func historyCaptureAllowed(tool string, a HistoryAccess, stamp *consent.CaptureStamp) bool {
	scope := historyConsentScope(tool)
	valid := false
	if a.CaptureAllowed != nil {
		valid = a.CaptureAllowed(stamp)
	} else {
		state, err := consent.Load(consent.Path())
		valid = err == nil && state.CaptureAllowed(stamp, scope)
	}
	return valid
}

// ReadHistoryCache opens ModelPlan's sanitised cache only. It does not discover
// tools, stat their logs, read credentials, invoke commands or make requests.
func ReadHistoryCache(cache, tool string, a HistoryAccess, now time.Time) HistoryResult {
	return readHistoryCacheInLocation(cache, tool, a, now, time.UTC)
}

// ReadCockpitHistoryCache projects the admitted cache on local calendar days.
func ReadCockpitHistoryCache(cache, tool string, a HistoryAccess, now time.Time) HistoryResult {
	return readHistoryCacheInLocation(cache, tool, a, now, time.Local)
}

func readHistoryCacheInLocation(cache, tool string, a HistoryAccess, now time.Time, loc *time.Location) HistoryResult {
	if tool == antigravityTool {
		return readAntigravityCacheInLocation(cache, a, now, loc).HistoryResult
	}
	r := HistoryResult{Confidence: "exact", Tool: tool, Measurement: "local-usage", Timezone: loc.String(), Beta: true, Freshness: "unknown", Rows: []HistoryRow{}, Unallocated: []HistoryRow{}}
	if blocked := historyAdmission(tool, a); blocked != "" {
		r.Availability = blocked
		r.NextStep = historyNext(tool, blocked)
		return r
	}
	s := historyReadState(cache, tool, a)
	r.Availability = s.Availability
	if r.Availability == "" {
		r.Availability = "stale"
	}
	r.BytesRead = s.BytesRead
	r.ValidationBytes = s.ValidationBytes
	gatePath, _ := historyGatePaths(cache, tool)
	var gate historyGate
	historyLoad(gatePath, &gate, 4096)
	r.NextAttemptAt, r.OwnWait = gate.Next, gate.Own
	by := map[string]*HistoryRow{}
	cutoff := now.AddDate(0, 0, -35)
	var grokCounted func(historyStored) bool
	if tool == "grok" {
		grokCounted = historyGrokCounted(s)
	}
	emit := func(entry historyStored) {
		if grokCounted != nil && !grokCounted(entry) {
			return
		}
		if !historyEntryInWindow(entry, cutoff, now) {
			return
		}
		day := ""
		if !entry.At.IsZero() {
			day = entry.At.In(loc).Format("2006-01-02")
			if entry.At.After(r.ObservedAt) {
				r.ObservedAt = entry.At
			}
		}
		// A shutdown total belongs to a day only if the entire session fits
		// that day in the calendar used by this reader.
		if c := entry.Copilot; c != nil && c.Kind == "model" &&
			(c.StartAt == nil || c.StartAt.IsZero() || c.StartAt.In(loc).Format("2006-01-02") != day) {
			day = ""
			entry.Reason = "session_spans_unknown_or_multiple_days"
			if r.Availability == "ok" {
				r.Availability = "partial"
			}
		}
		key := day + "\x00" + entry.Model + "\x00" + entry.Reason
		row := by[key]
		creditOnly := entry.Copilot != nil && entry.Copilot.Kind == copilotResidual
		if row == nil {
			row = &HistoryRow{Day: day, Model: entry.Model, Reason: entry.Reason, CreditOnly: creditOnly, HistoryCounts: entry.HistoryCounts}
			by[key] = row
		} else {
			row.merge(entry.HistoryCounts, creditOnly)
		}
		if entry.CostUSD != nil {
			usd := *entry.CostUSD
			if row.RecordedCostUSD != nil {
				usd += *row.RecordedCostUSD
			}
			row.RecordedCostUSD = &usd
		}
		if c := entry.Copilot; c != nil {
			if c.Calls != nil {
				n := copilotNum(row.Calls) + *c.Calls
				if n >= 0 {
					row.Calls = &n
				}
			}
			if c.Credits != nil {
				// One AIU is a cent. The receipt stores billionths of an AIU.
				usd := float64(*c.Credits) / 1e11
				if row.RecordedCostUSD != nil {
					usd += *row.RecordedCostUSD
				}
				row.RecordedCostUSD = &usd
			}
		}
	}
	if tool == "copilot" {
		for _, entry := range reconcileCopilot(s.Entries) {
			emit(entry)
		}
	} else {
		entries := s.Entries
		if tool == "kimi" && s.KimiDecoder >= kimiPairedReadVersion {
			var partial bool
			entries, partial = kimiLedger(entries, cutoff, now)
			if partial && r.Availability == "ok" {
				r.Availability = "partial"
			}
		}
		for _, entry := range entries {
			emit(entry)
		}
	}
	for _, row := range by {
		if row.Day == "" || row.Reason != "" {
			r.Unallocated = append(r.Unallocated, *row)
		} else {
			r.Rows = append(r.Rows, *row)
		}
	}
	less := func(rows []HistoryRow) func(int, int) bool {
		return func(i, j int) bool {
			if rows[i].Day != rows[j].Day {
				return rows[i].Day > rows[j].Day
			}
			if rows[i].Model != rows[j].Model {
				return rows[i].Model < rows[j].Model
			}
			return rows[i].Reason < rows[j].Reason
		}
	}
	sort.Slice(r.Rows, less(r.Rows))
	sort.Slice(r.Unallocated, less(r.Unallocated))
	if !r.ObservedAt.IsZero() {
		r.Freshness = "fresh"
		if now.Sub(r.ObservedAt) > 24*time.Hour || r.Availability != "ok" {
			r.Freshness = "stale"
		}
	}
	r.NextStep = historyNext(tool, r.Availability)
	return r
}

func historyEntryInWindow(entry historyStored, cutoff, now time.Time) bool {
	if entry.At.IsZero() {
		return !entry.CapturedAt.Before(cutoff)
	}
	return !entry.At.Before(cutoff) && !entry.At.After(now)
}

// ccusage@fa4fdc22 rust/adapters/kimi/src/parser.rs scopes identity to the
// session, message and full timestamp. Use the keyed wire path as our scope and
// the record offset when the wire format has no message ID.
func kimiTurnID(row historyDatum, counts HistoryCounts, sequence int64) string {
	id := row.ID
	if id == "" || len(id) > 512 {
		id = fmt.Sprintf("offset:%d", sequence)
	} else {
		id = "message:" + id
	}
	return fmt.Sprintf("%t:%s:%s:%s", row.KimiCode, kimiSignature(row.At.UnixMilli(), counts), row.Model, id)
}

// Pulse@0a220151 KimiCLIStore.ledger checks the sum after migration pairing.
// Use a stable order for cache reads and keep checking after a rejected turn.
func kimiLedger(stored map[string]historyStored, cutoff, now time.Time) (map[string]historyStored, bool) {
	entries := kimiUnpairedEntries(stored, cutoff, now)
	ids := make([]string, 0, len(entries))
	for id := range entries {
		ids = append(ids, id)
	}
	slices.SortFunc(ids, func(a, b string) int {
		if order := entries[a].At.Compare(entries[b].At); order != 0 {
			return order
		}
		return strings.Compare(a, b)
	})
	var sum int64
	partial := false
	for _, id := range ids {
		entry := entries[id]
		n, ok := kimiTally(entry.HistoryCounts)
		if !ok || n > math.MaxInt64-sum {
			delete(entries, id)
			partial = true
			continue
		}
		sum += n
		entry.HistoryCounts = kimiAdditiveCounts(entry.HistoryCounts)
		entries[id] = entry
	}
	return entries, partial
}

// Pulse@bdbd4ca0 Sources/Pulse/Usage/KimiCLIStore.swift matches migrated
// copies by second and counts. Pair one legacy turn per Kimi Code turn.
func kimiUnpairedEntries(entries map[string]historyStored, cutoff, now time.Time) map[string]historyStored {
	result := make(map[string]historyStored, len(entries))
	code := map[string][]string{}
	var legacy []string
	for id, entry := range entries {
		if !historyEntryInWindow(entry, cutoff, now) {
			continue
		}
		if !entry.At.IsZero() {
			if !entry.KimiCode {
				legacy = append(legacy, id)
				continue
			}
			key := kimiPairSignature(entry.At.Unix(), entry.HistoryCounts)
			code[key] = append(code[key], id)
		}
		result[id] = entry
	}
	for _, ids := range code {
		sort.Strings(ids)
	}
	sort.Strings(legacy)
	for _, id := range legacy {
		entry := entries[id]
		key := kimiPairSignature(entry.At.Unix(), entry.HistoryCounts)
		copies := code[key]
		if len(copies) == 0 {
			result[id] = entry
			continue
		}
		copyID := copies[len(copies)-1]
		code[key] = copies[:len(copies)-1]
		copy := result[copyID]
		if copy.Model == "" {
			copy.Model = entry.Model
		}
		if copy.Total == nil {
			copy.Total = entry.Total
		}
		result[copyID] = copy
	}
	return result
}

// Missing additive counters mean zero. A legacy total may include unclassified
// tokens, so leave its missing components unknown.
func kimiAdditiveCounts(c HistoryCounts) HistoryCounts {
	if c.Total == nil {
		for _, p := range []**int64{&c.Input, &c.Output, &c.CacheRead, &c.CacheWrite} {
			if *p == nil {
				*p = new(int64)
			}
		}
	}
	return c
}

// A legacy remainder can identify a fully classified copy when every input
// component was recorded. Use it for matching only; it never becomes output.
func kimiPairSignature(timestamp int64, c HistoryCounts) string {
	c = kimiAdditiveCounts(c)
	if c.Output == nil && c.Total != nil && c.Input != nil && c.CacheRead != nil && c.CacheWrite != nil {
		known := *c.Input + *c.CacheRead + *c.CacheWrite
		if *c.Total >= known {
			output := *c.Total - known
			c.Output = &output
		}
	}
	return kimiSignature(timestamp, c)
}

type kimiReplay struct {
	Entries     map[string]historyStored `json:"entries"`
	Rejected    map[string]bool          `json:"rejected,omitempty"`
	PreviousIDs map[string]string        `json:"previousIds,omitempty"`
}

func kimiHadOversizedBucket(c HistoryCounts) bool {
	for _, n := range []*int64{c.Input, c.Output, c.CacheRead, c.CacheWrite} {
		if n != nil && *n > maxHistoryCount {
			return true
		}
	}
	return false
}

// Version 3 hashed the counts after dropping oversized buckets. Keep the old
// keyed identity across bounded reads, without persisting offsets or message IDs.
func (pending *kimiReplay) rememberPreviousID(a HistoryAccess, fileKey, id string, row historyDatum, sequence int64) {
	old := kimiTurnID(row, row.Counts.valid(), sequence)
	previous := historyHash(a.Key, "history/entry/"+a.ProfileRef+"/kimi", fileKey+"\x00"+old)
	if pending.PreviousIDs == nil {
		pending.PreviousIDs = map[string]string{}
	}
	pending.PreviousIDs[id] = previous
}

// Publish a completed replay together with its cursor. Rows whose original
// records are gone survive under their old keys until normal retention expires.
func finishKimiReplay(entries map[string]historyStored, pending *kimiReplay, previous []string) bool {
	replay := pending.Entries
	ids := make([]string, 0, len(replay))
	for id := range replay {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	// Reserve exact matches before using signatures, so a restored turn
	// cannot consume a distinct turn with the same partial counts.
	matches := map[string]string{}
	replaced := map[string]bool{}
	for _, id := range ids {
		if _, found := entries[id]; found {
			matches[id] = id
			replaced[id] = true
		}
	}
	for _, id := range ids {
		oldID := pending.PreviousIDs[id]
		if _, found := entries[oldID]; found && !replaced[oldID] && matches[id] == "" {
			matches[id] = oldID
			replaced[oldID] = true
		}
	}
	for id := range pending.Rejected {
		if _, found := entries[id]; found {
			replaced[id] = true
		}
	}
	byTurn := map[string][]string{}
	sort.Strings(previous)
	for _, id := range previous {
		if !replaced[id] {
			entry := entries[id]
			key := kimiSignature(entry.At.UnixMilli(), entry.HistoryCounts)
			byTurn[key] = append(byTurn[key], id)
		}
	}
	// Imported profiles and older caches may have different keys. Match
	// complete signatures first, then the version-three form, one for one.
	for _, sanitized := range []bool{false, true} {
		for _, id := range ids {
			if matches[id] != "" {
				continue
			}
			entry := replay[id]
			counts := entry.HistoryCounts
			if sanitized {
				if !kimiHadOversizedBucket(counts) {
					continue
				}
				counts = counts.valid()
			}
			key := kimiSignature(entry.At.UnixMilli(), counts)
			copies := byTurn[key]
			if len(copies) == 0 {
				continue
			}
			oldID := copies[len(copies)-1]
			byTurn[key] = copies[:len(copies)-1]
			matches[id] = oldID
			replaced[oldID] = true
		}
	}
	for id, oldID := range matches {
		entry := replay[id]
		if entry.Model == "" {
			entry.Model = entries[oldID].Model
			replay[id] = entry
		}
	}
	if len(entries)-len(replaced)+len(replay) > 20000 {
		return false
	}
	for id := range replaced {
		delete(entries, id)
	}
	for id, entry := range replay {
		entries[id] = entry
	}
	return true
}
func historyOpen(path string) (*os.File, os.FileInfo, error) {
	if err := safePath(path, false); err != nil {
		return nil, nil, err
	}
	before, err := os.Lstat(path)
	if err != nil {
		return nil, nil, err
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, nil, err
	}
	after, err := f.Stat()
	if err != nil || !os.SameFile(before, after) || !after.Mode().IsRegular() {
		f.Close()
		return nil, nil, fmt.Errorf("source changed")
	}
	return f, after, nil
}

// Enumerate bounded known record paths only. No browser/config/auth/history
// directories are searched; symlink components and subagent trees are rejected.
// historyRoots splits a multi-store root. Only Kimi has two stores; every other
// tool has exactly one root and no prefix on its relative paths.
func historyRoots(tool, root string) []string {
	if tool == "kimi" {
		if roots := filepath.SplitList(root); len(roots) > 1 {
			return roots
		}
	}
	return []string{root}
}

// historySourcePath resolves a discovered relative path; with several roots the
// first element is the index of the root it was found under.
func historySourcePath(tool, root, rel string) string {
	roots := historyRoots(tool, root)
	if len(roots) == 1 {
		return filepath.Join(root, rel)
	}
	idx, rest, _ := strings.Cut(filepath.ToSlash(rel), "/")
	if i, err := strconv.Atoi(idx); err == nil && i >= 0 && i < len(roots) {
		return filepath.Join(roots[i], rest)
	}
	return filepath.Join(root, "invalid", rel)
}

var errHistoryDiscoveryRevoked = errors.New("history discovery no longer admitted")

func historyDiscoveryAllowed(stillValid func() bool) bool {
	return stillValid == nil || stillValid()
}

func historyDiscover(root, tool string, stillValid func() bool) ([]string, bool, error) {
	if tool == toolid.Grok && filepath.Base(root) == "sessions" {
		return discoverGrokHistory(root, stillValid)
	}
	if tool == "copilot" && filepath.Base(root) == "session-state" {
		files, limited, err := historyDiscoverOne(root, tool, stillValid)
		if errors.Is(err, errHistoryDiscoveryRevoked) {
			return nil, false, err
		}
		otel, otelLimited, otelErr := historyDiscoverOne(filepath.Join(root, "..", "otel"), "copilot-otel", stillValid)
		if errors.Is(otelErr, errHistoryDiscoveryRevoked) {
			return nil, false, otelErr
		}
		for _, rel := range otel {
			files = append(files, "../otel/"+filepath.ToSlash(rel))
		}
		if err == nil || otelErr == nil {
			return files, limited || otelLimited ||
				(err != nil && !os.IsNotExist(err)) || (otelErr != nil && !os.IsNotExist(otelErr)), nil
		}
		return files, limited || otelLimited, err
	}
	roots := historyRoots(tool, root)
	if len(roots) == 1 {
		return historyDiscoverOne(root, tool, stillValid)
	}
	var all []string
	limited, readable := false, 0
	var firstErr error
	for i, r := range roots {
		files, lim, err := historyDiscoverOne(r, tool, stillValid)
		if errors.Is(err, errHistoryDiscoveryRevoked) {
			return nil, false, err
		}
		if os.IsNotExist(err) {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		if err != nil {
			firstErr = err
			limited = true
		} else {
			readable++
		}
		limited = limited || lim
		for _, f := range files {
			all = append(all, strconv.Itoa(i)+"/"+filepath.ToSlash(f))
		}
	}
	sort.Strings(all)
	if readable == 0 {
		return nil, limited, firstErr
	}
	return all, limited, nil
}

func historyDiscoverOne(root, tool string, stillValid func() bool) ([]string, bool, error) {
	return historyDiscoverUpTo(root, tool, stillValid, historyCursorLimit)
}

func historyDiscoverUpTo(root, tool string, stillValid func() bool, maxFiles int) ([]string, bool, error) {
	if !historyDiscoveryAllowed(stillValid) {
		return nil, false, errHistoryDiscoveryRevoked
	}
	if err := safePath(root, true); err != nil {
		return nil, false, err
	}
	// The session projection reads only the newest main files, so it may list
	// more names than count history tracks; projectionWindow bounds the reads.
	budget := 4096
	if tool == projectionTool {
		budget, maxFiles = projectionDiscoverEntries, projectionDiscoverFiles
	}
	limited := false
	var files []string
	var walk func(string, int) error
	walk = func(rel string, depth int) error {
		if len(files) >= maxFiles {
			limited = true
			return nil
		}
		if !historyDiscoveryAllowed(stillValid) {
			return errHistoryDiscoveryRevoked
		}
		dir, err := os.Open(filepath.Join(root, rel))
		if err != nil {
			return err
		}
		defer dir.Close()
		for budget > 0 {
			if !historyDiscoveryAllowed(stillValid) {
				return errHistoryDiscoveryRevoked
			}
			entries, err := dir.ReadDir(min(256, budget))
			budget -= len(entries)
			for _, entry := range entries {
				if entry.Type()&os.ModeSymlink != 0 {
					continue
				}
				name := entry.Name()
				next := filepath.Join(rel, name)
				if entry.IsDir() {
					if historyDescend(tool, next, depth) && name != "subagents" && name != "subagent" && !strings.HasPrefix(name, ".") {
						if err := walk(next, depth+1); err != nil {
							if errors.Is(err, errHistoryDiscoveryRevoked) {
								return err
							}
							limited = true
						}
						if len(files) >= maxFiles {
							return nil
						}
					}
					continue
				}
				if historyAllowed(tool, next) {
					files = append(files, next)
					if len(files) >= maxFiles {
						limited = true
						return nil
					}
				}
			}
			if err == io.EOF {
				return nil
			}
			if err != nil {
				return err
			}
		}
		limited = true
		return nil
	}
	err := walk("", 0)
	if errors.Is(err, errHistoryDiscoveryRevoked) {
		return nil, false, err
	}
	sort.Strings(files)
	return files, limited, err
}

// Absence/unreadability cannot erase known capture provenance. Positive
// contradictory evidence still overrides a historical root classification.
func historyGrokScopeEligible(s historyState, entry historyStored) bool {
	current := s.Files[entry.ScopeRef].Decode.GrokScope
	if entry.CapturedScope == "excluded" || current == "excluded" {
		return false
	}
	return entry.CapturedScope == "root" || current == "root"
}

var historyAttempts sync.Map

type historyCountReader struct {
	io.Reader
	bytes *int64
}

func (r historyCountReader) Read(b []byte) (int, error) {
	n, err := r.Reader.Read(b)
	*r.bytes += int64(n)
	return n, err
}

// RefreshHistory incrementally reads only the selected tool's authorised store.
// Immutable files are skipped, JSONL resumes at its last complete line, and
// changed JSON snapshots replace keyed rows without rescanning other files.
func RefreshHistory(ctx context.Context, tool, root, cache string, a HistoryAccess, now time.Time) HistoryResult {
	if tool == antigravityTool {
		return refreshAntigravity(ctx, root, cache, a, now).HistoryResult
	}
	if tool == projectionTool {
		return HistoryResult{Availability: "not_supported_yet"}
	}
	return refreshHistory(ctx, tool, root, cache, a, now, nil, nil)
}

// The projection seam uses the same discovery, validation, complete-line cursor
// advancement and atomic state writer as count-oriented history.
func refreshHistory(ctx context.Context, tool, root, cache string, a HistoryAccess, now time.Time, projection *projectionRun, diagnostic *historyState) HistoryResult {
	admission := a.Admission
	if admission == nil {
		state, _ := consent.Current()
		admission = state.CaptureStamp(historyConsentScope(tool))
	}
	floor := 5 * time.Minute
	if projection != nil {
		floor = ProjectionInterval
	}
	checking := diagnostic != nil
	if historyAdmission(tool, a) != "" || (!checking && cache == "") {
		return ReadHistoryCache(cache, tool, a, now)
	}
	gatePath, lockPath := historyGatePaths(cache, tool)
	gate := historyGate{SchemaVersion: 1}
	s := historyState{SchemaVersion: 1, Files: map[string]historyCursor{}, Entries: map[string]historyStored{}}
	if !checking {
		unlock, ok := consent.TryCacheLock(lockPath)
		if !ok {
			return ReadHistoryCache(cache, tool, a, now)
		}
		defer unlock()
		if _, err := os.Lstat(gatePath); err == nil {
			if !historyLoad(gatePath, &gate, 4096) || gate.SchemaVersion != 1 {
				r := ReadHistoryCache(cache, tool, a, now)
				r.Availability = "not_supported_yet"
				r.NextStep = historyNext(tool, r.Availability)
				return r
			}
		} else if !os.IsNotExist(err) {
			return ReadHistoryCache(cache, tool, a, now)
		}
		attemptKey := cache + "/" + tool
		if gate.holds(ctx) {
			if last, ok := historyAttempts.Load(attemptKey); ok && now.Sub(last.(time.Time)) < floor {
				return ReadHistoryCache(cache, tool, a, now)
			}
			if now.Before(gate.Next) || now.Before(gate.At.Add(floor)) {
				return ReadHistoryCache(cache, tool, a, now)
			}
		}
		gate.At, gate.Own = now.UTC(), ownRead(ctx)
		gate.Next = now.Add(floor).UTC()
		if !historySave(gatePath, gate) {
			return ReadHistoryCache(cache, tool, a, now)
		}
		historyAttempts.Store(attemptKey, now)
		s = historyReadState(cache, tool, a)
	}
	if projection != nil {
		if s.ProjectionOrder != projectionOrder || s.ModelValidationRevision != projection.modelRevision {
			// Rebuild the bounded projection when its cursor order or model
			// acceptance rules change.
			s = historyState{SchemaVersion: 1, Files: map[string]historyCursor{}, Entries: map[string]historyStored{}}
		}
		s.ProjectionOrder = projectionOrder
		s.ModelValidationRevision = projection.modelRevision
		projection.start(s.Projection)
	}
	if tool == "kimi" {
		upgradeKimiHistoryDecoder(&s)
	}
	if tool == "copilot" && !s.CopilotCallIDs {
		// Revisit unchanged files once to recover receipts, full session
		// start times and receipt call IDs. Keep unavailable files' rows.
		clear(s.Files)
		s.CopilotCallIDs = true
	}
	if tool == "grok" && s.GrokDecoder < grokDecoderVersion {
		// Unchanged files would otherwise keep rows decoded by the older rules. Re-reading a
		// whole-JSON file replaces all of that file's rows, so this corrects each file once; a
		// cursor not reached in this pass keeps its retry mark for the next one.
		for k, c := range s.Files {
			c.Retry = true
			s.Files[k] = c
		}
		s.GrokDecoder = grokDecoderVersion
	}
	if tool == "amp" && s.AmpDecoder == 0 {
		// Refresh reachable snapshots once. Whole-file replacement preserves
		// retained entries while their source cannot be reread.
		for k, c := range s.Files {
			c.Retry = true
			s.Files[k] = c
		}
		s.AmpDecoder = 1
	}
	if tool == toolid.Qwen && s.QwenDecoder < 2 {
		// The old hashes cannot yield the record ID. Replay reachable logs once
		// to replace their file-scoped keys and pick up usage without a uuid.
		clear(s.Files)
		s.QwenDecoder = 2
	}
	// Migrate schema-1 readings while their original safe scope cursor still
	// exists, before discovery may prune it. No new provenance is guessed.
	if tool == "grok" {
		for id, entry := range s.Entries {
			scope := s.Files[entry.ScopeRef].Decode.GrokScope
			if scope == "excluded" || (scope == "root" && entry.CapturedScope == "") {
				entry.CapturedScope = scope
				s.Entries[id] = entry
			}
		}
	}
	s.BytesRead = 0
	s.ValidationBytes = 0
	s.Availability = "ok"
	// Retained cursors can outlive a file or its verified Grok scope.
	// Count only files checked in this pass, including unchanged files.
	for key, cursor := range s.Files {
		cursor.Checked = false
		s.Files[key] = cursor
	}
	cutoff := now.AddDate(0, 0, -35)
	kimiFiles := map[string][]string{}
	for ref, e := range s.Entries {
		if (!e.At.IsZero() && e.At.Before(cutoff)) || (e.At.IsZero() && e.CapturedAt.Before(cutoff)) {
			delete(s.Entries, ref)
		} else if tool == "kimi" {
			kimiFiles[e.File] = append(kimiFiles[e.File], ref)
		}
	}
	files, limited, err := historyDiscover(root, tool, a.StillValid)
	if errors.Is(err, errHistoryDiscoveryRevoked) {
		return ReadHistoryCache(cache, tool, a, now)
	}
	// The projection reads newest-first within a bounded window. Anything it
	// leaves unread this pass is summarized by the newest modification time it
	// could hide (projection.unread), never by dropping the whole pass.
	modified := map[string]time.Time{}
	if projection != nil && err == nil && !limited {
		var outside time.Time
		files, modified, outside = projectionWindow(root, files)
		projection.unread(outside)
	}
	if err != nil {
		if os.IsNotExist(err) {
			s.Availability = "not_detected"
		} else {
			s.Availability = "denied"
		}
	} else if len(files) == 0 {
		s.Availability = "not_detected"
	}
	if limited {
		s.Availability = "partial"
	}
	// At capacity the selected Grok files need every cursor, even on a
	// partial walk. Retain captured rows but release unselected cursors.
	if err == nil && (!limited || (tool == toolid.Grok && len(files) == historyCursorLimit)) {
		live := map[string]bool{}
		for _, rel := range files {
			live[historyHash(a.Key, "history/path/"+a.ProfileRef+"/"+tool, rel)] = true
		}
		if tool == "grok" && s.Availability == "ok" {
			for _, entry := range s.Entries {
				if historyGrokScopeEligible(s, entry) && !live[entry.File] {
					s.Availability = "partial"
					break
				}
			}
		}
		for key := range s.Files {
			if !live[key] {
				delete(s.Files, key)
			}
		}
	}
	if projection != nil {
		projection.discovery(files, !limited && err == nil, a)
	}
	verifiedGrokScopes := map[string]bool{}
	var grokModels map[string]map[string]bool
	for _, rel := range files {
		if projection != nil && projection.failed {
			break
		}
		if ctx.Err() != nil || (checking && historyAdmission(tool, a) != "") {
			return ReadHistoryCache(cache, tool, a, now)
		}
		fileKey := historyHash(a.Key, "history/path/"+a.ProfileRef+"/"+tool, rel)
		if tool == "kimi" && len(a.kimiProfiles) > 0 {
			movePreviousKimiFileEntries(&s, kimiFiles, root, rel, fileKey, a)
		}
		// Budget exhaustion ends count history's pass. The projection still
		// confirms unchanged files and records what it could not read yet.
		exhausted := s.BytesRead >= 32<<20 || (projection != nil && projection.records >= projectionRecordLimit)
		if _, exists := s.Files[fileKey]; !exists && len(s.Files) >= historyCursorLimit {
			exhausted = true
		}
		if exhausted && projection == nil {
			s.Availability = "partial"
			break
		}
		scopeRef := ""
		agent := tool == toolid.Grok && strings.HasPrefix(rel, grokAgentPrefix)
		if tool == "grok" && !agent && filepath.Base(rel) == "usage.json" {
			summaryRel := filepath.Join(filepath.Dir(rel), "summary.json")
			scopeRef = historyHash(a.Key, "history/path/"+a.ProfileRef+"/"+tool, summaryRel)
			scope := s.Files[scopeRef].Decode.GrokScope
			if scope != "root" || !verifiedGrokScopes[scopeRef] {
				if scope != "excluded" {
					s.Availability = "partial"
				}
				continue
			}
		}
		cursor := s.Files[fileKey]
		if cursor.Offset < 0 || cursor.PrefixLength < 0 || cursor.PrefixLength > 1024 {
			cursor = historyCursor{}
		}
		path := historySourcePath(tool, root, rel)
		if agent && !historyDiscoveryAllowed(a.StillValid) {
			return ReadHistoryCache(cache, tool, a, now)
		}
		f, info, err := historyOpenSource(path)
		if err != nil {
			if projection != nil && !modified[rel].IsZero() {
				// Its prior frontier stays; only what it may hide is unknown.
				projection.unread(modified[rel])
				continue
			}
			s.Availability = "partial"
			continue
		}
		identity, change := historyMetadata(info, a.Key)
		if agent && change != "" {
			change = grokAgentChange(path, change, a)
			if change == "" {
				f.Close()
				return ReadHistoryCache(cache, tool, a, now)
			}
		}
		if identity == "" || change == "" {
			f.Close()
			s.Availability = "not_supported_yet"
			continue
		}
		if identity == cursor.FileRef && change == cursor.ChangeRef && info.Size() == cursor.Size && !cursor.Catchup && !cursor.Retry {
			cursor.Checked = true
			s.Files[fileKey] = cursor
			if tool == "grok" && filepath.Base(rel) == "summary.json" && cursor.Decode.GrokScope == "root" {
				verifiedGrokScopes[fileKey] = true
			}
			if cursor.Status != "" && cursor.Status != "ok" && s.Availability == "ok" {
				s.Availability = cursor.Status
			}
			if projection != nil {
				if cursor.Offset < cursor.Size {
					// An unfinished last line still waits for its writer.
					projection.unread(info.ModTime())
				}
				projection.reset("", cursor.OmittedPrefix)
				projection.file(rel, fileKey, cursor.Status == "ok", true, info.ModTime())
			}
			f.Close()
			continue
		}
		if exhausted {
			// Projection only: read on a later pass, newest first.
			projection.unread(info.ModTime())
			f.Close()
			continue
		}
		isJSONL := strings.HasSuffix(rel, ".jsonl")
		validate := func(start, n int64) string {
			hash, count := historySegment(f, a.Key, start, n)
			s.ValidationBytes += count
			return hash
		}
		reset := ""
		switch {
		case cursor.ChangeRef == "":
			reset = "initial"
		case identity != cursor.FileRef:
			reset = "replacement"
		case info.Size() < cursor.Offset:
			reset = "truncation"
		case (change != cursor.ChangeRef && info.Size() <= cursor.Size) || validate(0, cursor.PrefixLength) != cursor.Prefix || validate(max(0, cursor.Offset-1024), min(cursor.Offset, 1024)) != cursor.Tail:
			reset = "rewrite"
		case projection != nil && info.Size()-cursor.Offset > 8<<20:
			// The projection needs only a transcript's newest records. A suffix
			// longer than one pass's per-file read restarts from a bounded tail.
			reset = "gap"
		}
		if reset != "" {
			cursor = historyCursor{}
			if len(kimiFiles[fileKey]) != 0 {
				cursor.KimiReplay = &kimiReplay{Entries: map[string]historyStored{}}
			}
			if projection != nil && info.Size() > projectionBootstrapBytes {
				cursor.Offset = info.Size() - projectionBootstrapBytes
				cursor.OmittedPrefix, cursor.Align = true, true
			}
		}
		if projection != nil {
			projection.reset(reset, cursor.OmittedPrefix)
		}
		cursor.FileRef = identity
		cursor.Checked = true
		cursor.Refusal = nil
		fileStatus := "ok"
		sourceChanged := false
		retrySource := false
		parsedStart := s.BytesRead
		destination := s.Entries
		if cursor.KimiReplay != nil {
			if cursor.KimiReplay.Entries == nil {
				cursor.KimiReplay.Entries = map[string]historyStored{}
			}
			destination = cursor.KimiReplay.Entries
		}
		markFile := func(status string) {
			fileStatus = status
			if s.Availability == "ok" || status == "not_supported_yet" {
				s.Availability = status
			}
		}
		apply := func(data []byte, sequence int64) bool {
			if projection != nil {
				return projection.line(rel, fileKey, data, sequence)
			}
			if !isJSONL {
				cursor.Decode = historyDecodeState{}
			}
			if tool == toolid.Grok {
				cursor.Decode.grokFile = filepath.Base(rel)
			}
			if tool == "kimi" && historyKimiCode(rel) {
				cursor.Decode.Protocol = "kimi-code"
			}
			var rows []historyDatum
			var err error
			switch {
			case tool == "copilot" && copilotOTelPath(rel):
				rows, err = decodeCopilotSpan(data)
			case tool == "copilot":
				rows, err = decodeCopilotEvent(data, &cursor.Decode, historySession(tool, rel))
			case agent:
				rows, err = decodeGrokAgent(data, path, a, &s.BytesRead)
			default:
				rows, err = decodeHistory(tool, data, isJSONL, &cursor.Decode)
			}
			if err != nil {
				cursor.Refusal = historyDecodeRefusal(data, err)
				markFile("partial")
				if errors.Is(err, errUnsupportedHistory) {
					markFile("not_supported_yet")
				}
				return false
			}
			rejected := cursor.Decode.kimiRejected
			cursor.Decode.kimiRejected = nil
			if rejected != nil && cursor.KimiReplay != nil {
				// Retire only a matching old partial turn on completed replay.
				old := kimiTurnID(*rejected, rejected.Counts.valid(), sequence)
				id := historyHash(a.Key, "history/entry/"+a.ProfileRef+"/kimi", fileKey+"\x00"+old)
				if _, found := s.Entries[id]; found {
					if cursor.KimiReplay.Rejected == nil {
						cursor.KimiReplay.Rejected = map[string]bool{}
					}
					cursor.KimiReplay.Rejected[id] = true
				}
			}
			if tool == "grok" && filepath.Base(rel) == "summary.json" && cursor.Decode.GrokScope == "excluded" {
				for id, entry := range s.Entries {
					if entry.ScopeRef == fileKey {
						entry.CapturedScope = "excluded"
						s.Entries[id] = entry
					}
				}
			}
			// The cursor remembers that this session has recorded turns, also
			// when all of them are too old to be stored.
			grokSession := ""
			if tool == toolid.Grok && filepath.Base(rel) == "usage.json" {
				grokSession = historyHash(a.Key, "history/grok-session/"+a.ProfileRef, historySession(tool, rel))[:16]
				if agent && len(rows) != 0 {
					if grokModels == nil {
						grokModels = retainedGrokModels(s, files, a)
					}
					session := historySession(tool, rel)
					if !recoverGrokTurns(s.Entries, a, session, grokSession, rows, grokModels, &cursor.GrokMigration) {
						markFile("partial")
						retrySource = true
						return false
					}
				}
				if len(rows) > 0 && grokTurnKey(rows[0].ID) != grokRollupTurn {
					cursor.Decode.GrokTurns = grokSession
				}
			}
			if !isJSONL {
				for id, e := range s.Entries {
					if e.File != fileKey {
						if i := slices.Index(e.QwenCopies, fileKey); i >= 0 {
							e.QwenCopies = slices.Delete(e.QwenCopies, i, i+1)
							s.Entries[id] = e
						}
						continue
					}
					if len(e.QwenCopies) == 0 {
						delete(s.Entries, id)
						continue
					}
					e.File, e.QwenCopies = e.QwenCopies[0], e.QwenCopies[1:]
					s.Entries[id] = e
				}
			}
			for _, row := range rows {
				c := row.Counts
				if tool != toolid.Kimi {
					c = c.valid()
				}
				// A cost-only row (a Grok turn cost no model can claim) is kept: its recorded cost is the only copy.
				if !c.known() && row.Copilot == nil && row.CostUSD == nil {
					continue
				}
				at := row.At
				if row.Copilot != nil {
					at = row.Copilot.At
				}
				if at.After(now) || (!at.IsZero() && at.Before(cutoff)) {
					continue
				}
				if row.At.IsZero() && row.Unallocated == "" {
					row.Unallocated = "source_timestamp_unavailable"
				}
				var id string
				if tool == "kimi" {
					id = historyHash(a.Key, "history/entry/"+a.ProfileRef+"/kimi", fileKey+"\x00"+kimiTurnID(row, c, sequence))
					if cursor.KimiReplay != nil && kimiHadOversizedBucket(c) {
						cursor.KimiReplay.rememberPreviousID(a, fileKey, id, row, sequence)
					}
				} else if row.Copilot != nil {
					// Every OTel copy is kept until its cross-file metadata
					// has been reconciled. Anonymous calls are distinct.
					recordID := row.ID
					if recordID == "" || strings.HasPrefix(recordID, "/") {
						recordID = strconv.FormatInt(sequence, 10) + recordID
					}
					if len(recordID) > 512 {
						continue
					}
					id = historyHash(a.Key, "history/copilot-entry/"+a.ProfileRef, fileKey+"\x00"+recordID)
				} else {
					if row.ID == "" {
						row.ID = fmt.Sprintf("offset:%d", sequence)
					}
					if len(row.ID) > 512 {
						continue
					}
					domain := "history/entry/" + a.ProfileRef + "/" + tool
					sessionID := historySession(tool, rel) + "\x00" + row.ID
					if tool == toolid.Qwen {
						// A branch can copy a response into another log. Retire the
						// matching legacy entry as each file reaches it, even on catch-up.
						delete(destination, historyHash(a.Key, domain, sessionID))
						id = historyHash(a.Key, domain+"/record", row.ID)
					} else if agent {
						// The agent-host copy is stored beside the legacy row, never
						// over it. Recover retained legacy turns even if the model changed.
						id = historyHash(a.Key, "history/grok-agent-entry/"+a.ProfileRef, sessionID)
					} else {
						id = historyHash(a.Key, domain, sessionID)
					}
				}
				if _, exists := destination[id]; !exists && len(destination) >= 20000 {
					markFile("partial")
					return false
				}
				capturedScope := ""
				if tool == "grok" {
					capturedScope = "root"
				}
				var copilot *copilotRecord
				if row.Copilot != nil {
					copilot = row.Copilot.keyed(a)
					if copilot.Kind == "shutdown" || copilot.Kind == "model" {
						copilot.Snapshot = historyHash(a.Key, "history/copilot-snapshot/"+a.ProfileRef, fileKey+"/"+strconv.FormatInt(sequence, 10))
					}
				}
				session := ""
				if checking {
					session = rel
					switch tool {
					case toolid.Cursor:
						session, _, _ = strings.Cut(row.ID, "\x00")
					case toolid.Grok:
						session = filepath.Dir(rel)
					case toolid.Kimi:
						if historyKimiCode(rel) {
							session = filepath.Base(filepath.Dir(filepath.Dir(filepath.Dir(rel))))
						} else {
							session = filepath.Base(filepath.Dir(rel))
						}
					case toolid.Copilot:
						if copilot != nil && copilot.Session != "" {
							session = copilot.Session
						}
					}
				}
				if session != "" {
					session = historyHash(a.Key, "doctor/session/"+tool, session)
				}
				entry := historyStored{diagnosticSession: session, Copilot: copilot, CapturedScope: capturedScope, ScopeRef: scopeRef, File: fileKey, CapturedAt: now.UTC(), At: row.At, Model: row.Model, Reason: row.Unallocated, KimiCode: row.KimiCode, CostUSD: row.CostUSD, HistoryCounts: c}
				if grokSession != "" {
					entry.GrokTurn, entry.GrokAgent = grokSession+"/"+grokTurnKey(row.ID), agent
				}
				if previous, ok := destination[id]; tool == toolid.Qwen && ok {
					// A snapshot rewrite replaces only that file's copy.
					entry.QwenCopies = previous.QwenCopies
					if previous.File != fileKey {
						if i := slices.Index(entry.QwenCopies, fileKey); i >= 0 {
							entry.QwenCopies[i] = previous.File
						} else {
							entry.QwenCopies = append(entry.QwenCopies, previous.File)
						}
					}
				}
				destination[id] = entry
			}
			return true
		}
		if isJSONL {
			if _, err := f.Seek(cursor.Offset, io.SeekStart); err != nil {
				markFile("partial")
				retrySource = true
			} else {
				reader := bufio.NewReader(historyCountReader{Reader: io.LimitReader(f, min(int64(8<<20), 32<<20-s.BytesRead)), bytes: &s.BytesRead})
				consumed := int64(0)
				for lines := 0; consumed < 8<<20 && s.BytesRead < 32<<20; lines++ {
					if ctx.Err() != nil || (checking && lines%128 == 0 && historyAdmission(tool, a) != "") {
						break
					}
					if projection != nil && projection.records >= projectionRecordLimit {
						break
					}
					line, err := reader.ReadBytes('\n')
					consumed += int64(len(line))
					if err != nil {
						retrySource = err != io.EOF
						if projection != nil && err == io.EOF {
							// A fragment cut by this pass's read limit is either the
							// start of an overlarge record, skipped up to its newline,
							// or read whole on a later pass. A trailing unfinished
							// line waits for its writer.
							if cursor.Offset+int64(len(line)) < info.Size() && (cursor.Align || len(line) > 1<<20) {
								cursor.Offset += int64(len(line))
								cursor.Align = true
								projection.gap()
							}
							break
						}
						if err != io.EOF || len(line) > 0 {
							markFile("partial")
						}
						break
					}
					if len(line) > 1<<20 {
						if projection != nil {
							// Huge tool output: never delivered, only skipped. The
							// reducer treats the missing record as unknown ancestry.
							cursor.Offset += int64(len(line))
							cursor.Align = false
							projection.gap()
							continue
						}
						markFile("not_supported_yet")
						cursor.Refusal = &historyRefusal{Rule: "record_limit"}
						break
					}
					previous := cursor.Offset
					if cursor.Align {
						// Tail bootstrap starts at a byte boundary. Discard the first
						// fragment and expose only complete subsequent records.
						cursor.Offset += int64(len(line))
						cursor.Align = false
						continue
					}
					if !apply(line, previous) {
						break
					}
					cursor.Offset += int64(len(line))
				}
			}
			if cursor.Offset < info.Size() && fileStatus == "ok" {
				if projection != nil {
					projection.unread(info.ModTime())
				} else {
					markFile("partial")
				}
			}
		} else {
			if info.Size() > 8<<20 || info.Size() > 32<<20-s.BytesRead {
				markFile("partial")
				f.Close()
				continue
			}
			b, err := io.ReadAll(io.LimitReader(f, 8<<20+1))
			s.BytesRead += int64(len(b))
			if err != nil || len(b) > 8<<20 || !apply(b, 0) {
				if fileStatus == "ok" {
					markFile("partial")
				}
				cursor.Retry = err != nil || retrySource
				cursor.Size = info.Size()
				cursor.ChangeRef = change
				cursor.Status = fileStatus
				cursor.Modified = info.ModTime()
				s.Files[fileKey] = cursor
				f.Close()
				continue
			}
			cursor.Offset = int64(len(b))
		}
		if cursor.PrefixLength == 0 {
			cursor.PrefixLength = min(cursor.Offset, 1024)
		}
		cursor.Prefix = validate(0, cursor.PrefixLength)
		cursor.Tail = validate(max(0, cursor.Offset-1024), min(cursor.Offset, 1024))
		if projection != nil || cursor.KimiReplay != nil {
			// A changing file cannot establish a complete replay.
			after, err := f.Stat()
			afterID, afterChange := historyMetadata(after, a.Key)
			if err != nil || identity != afterID || change != afterChange {
				markFile("partial")
				sourceChanged = true
			}
		}
		if cursor.KimiReplay != nil && fileStatus == "ok" && cursor.Offset == info.Size() {
			if finishKimiReplay(s.Entries, cursor.KimiReplay, kimiFiles[fileKey]) {
				cursor.KimiReplay = nil
			} else {
				markFile("partial")
				retrySource = true
			}
		}
		if cursor.Decode.KimiOverflow && fileStatus == "ok" {
			markFile("partial")
		}
		f.Close()
		// Incomplete unchanged suffixes wait for source changes. Transient I/O
		// failures remain retryable independently of bounded catch-up.
		cursor.Retry = retrySource
		cursor.Catchup = sourceChanged || (isJSONL && ((s.BytesRead-parsedStart >= 8<<20) || (s.BytesRead >= 32<<20)) && cursor.Offset < info.Size())
		if projection != nil && projection.records >= projectionRecordLimit && cursor.Offset < info.Size() {
			cursor.Catchup = true
		}
		cursor.Status = fileStatus
		cursor.ChangeRef = change
		cursor.Size = info.Size()
		cursor.Modified = info.ModTime()
		s.Files[fileKey] = cursor
		if projection != nil {
			projection.file(rel, fileKey, fileStatus == "ok", false, info.ModTime())
		}
		if tool == "grok" && filepath.Base(rel) == "summary.json" && cursor.Decode.GrokScope == "root" {
			verifiedGrokScopes[fileKey] = true
		}
	}
	if ctx.Err() != nil || historyAdmission(tool, a) != "" {
		return ReadHistoryCache(cache, tool, a, now)
	}
	if projection != nil {
		if !projection.finish(&s, now) {
			// The reservation survives aborts, but a failing reducer must also
			// back off without committing its snapshot or cursor. Honor the
			// same cancellation and consent fence as a successful projection.
			if ctx.Err() == nil && historyAdmission(tool, a) == "" {
				gate.fail(now, floor, true)
				saveGate := func() error {
					if !historySave(gatePath, gate) {
						return errors.New("history gate unavailable")
					}
					return nil
				}
				if a.Publish != nil {
					_ = a.Publish(saveGate)
				} else {
					_ = saveGate()
				}
			}
			r := ReadHistoryCache(cache, tool, a, now)
			r.Availability = "partial"
			return r
		}
	}
	// The diagnostic judges Grok by this same rule. Other readers keep rows that are unallocated
	// by format (Droid totals, legacy Kimi steps), which it does not fail.
	if s.Availability == "ok" && (!checking || tool == toolid.Grok) {
		entries := s.Entries
		if tool == "kimi" {
			var partial bool
			entries, partial = kimiLedger(entries, cutoff, now)
			if partial {
				s.Availability = "partial"
			}
		}
		var grokCounted func(historyStored) bool
		if tool == toolid.Grok {
			grokCounted = historyGrokCounted(s)
		}
		for _, e := range entries {
			// An agent-host copy that is not counted cannot make the totals partial.
			if e.GrokAgent && !grokCounted(e) {
				continue
			}
			if e.Copilot != nil && (e.Copilot.Kind == "shutdown" || e.Copilot.Kind == "checkpoint" || e.Copilot.Kind == "trace" || e.Copilot.Kind == "otel") {
				continue
			}
			if e.Reason != "" || e.Model == "" {
				s.Availability = "partial"
				break
			}
		}
	}
	if checking {
		*diagnostic = s
		return HistoryResult{Availability: s.Availability}
	}
	if projection == nil && len(s.Entries) == 0 && s.Availability == "ok" {
		s.Availability = "not_supported_yet"
	}
	if s.Availability == "ok" {
		gate.Failures = 0
		gate.Next = now.Add(floor).UTC()
	} else {
		gate.fail(now, floor, projection != nil)
	}
	if ctx.Err() != nil || historyAdmission(tool, a) != "" {
		return ReadHistoryCache(cache, tool, a, now)
	}
	save := func() error {
		s.Admission = admission
		if tool == toolid.Qwen {
			s.compactQwenCopies()
		}
		if tool == toolid.Grok {
			s.compactGrokCopies()
		}
		if len(s.Entries) > 20000 || !historySave(historyPath(cache, tool, a), s) {
			return errors.New("history cache unavailable")
		}
		historySave(gatePath, gate)
		return nil
	}
	var publishErr error
	if a.Publish != nil {
		publishErr = a.Publish(save)
	} else {
		publishErr = save()
	}
	if publishErr != nil {
		r := ReadHistoryCache(cache, tool, a, now)
		r.Availability = "stale"
		r.Freshness = "stale"
		r.NextStep = historyNext(tool, "stale")
		return r
	}
	return ReadHistoryCache(cache, tool, a, now)
}

// ForgetHistoryProfile deletes this profile's derived readings/checkpoints only.
// CLIJIT cancels in-flight work before calling it. The provider attempt gate is
// retained so disconnect/reconnect cannot bypass the five-minute floor.
func ForgetHistoryProfile(cache, tool string, a HistoryAccess) error {
	ref, err := hex.DecodeString(a.ProfileRef)
	if !filepath.IsAbs(cache) || historyDepth(tool) < 0 || len(a.Key) != 32 || err != nil || len(ref) != 32 {
		return fmt.Errorf("local history profile unavailable")
	}
	_, lockPath := historyGatePaths(cache, tool)
	if _, err := os.Stat(filepath.Dir(lockPath)); os.IsNotExist(err) {
		return nil
	}
	unlock, ok := consent.TryCacheLock(lockPath)
	if !ok {
		return fmt.Errorf("local history refresh must finish before cleanup")
	}
	defer unlock()
	if err := os.Remove(historyPath(cache, tool, a)); err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("local history cleanup unavailable")
	}
	return nil
}

func historyConsentScope(tool string) string {
	if tool == projectionTool {
		tool = "claude"
	}
	return tool + ".local_history"
}
