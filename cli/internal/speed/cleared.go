package speed

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/historysource"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// Clearing a tool's local history (quota.EraseScope) removes everything the ledgers kept about
// it: rows, sessions, request hashes, log cursors and database cursors. Without those, the next
// read would take the tool's logs from the start, and a resumed Claude Code session's copy of an
// old request would no longer be recognised. So the clear leaves one boundary per tool in
// <cache>/observed/cleared.json: the time of the clear. The observers and the history importer
// count nothing of that tool from before it. For a tool that keeps its history in an agent
// database (ZCode, OpenCode), the clear also keeps the last cached row number. The next admitted
// scan settles any unread backlog under the time boundary. The file holds only tool names, times
// and those row numbers: no paths,
// database hashes, request ids or counts. Each boundary applies only to its own tool: clearing one
// tool never holds back another tool's logs.
type Cleared struct {
	SchemaVersion int                  `json:"schemaVersion"`
	Tools         map[string]time.Time `json:"tools,omitempty"` // consent tool id → clear time, UTC
	// DBRows: consent tool id → the cached high-water mark at the clear.
	DBRows map[string]int64 `json:"dbRows,omitempty"`
	// Newer: this build cannot interpret or update the boundaries.
	Newer   bool `json:"-"`
	invalid bool
}

var errClearedNewer = errors.New("clear boundaries are of a newer schema; left as they are")

// ClearedPath is the boundary file.
func ClearedPath(cache string) string { return filepath.Join(cache, "observed", "cleared.json") }

// LoadCleared preserves the read-only view's fallback. Writers check the
// result before reading source history or advancing a boundary.
func LoadCleared(cache string) Cleared {
	var c Cleared
	missing, err := readLedger(ClearedPath(cache), 64<<10, &c)
	if missing {
		return Cleared{SchemaVersion: 1}
	}
	if err != nil || c.SchemaVersion != 1 {
		return Cleared{SchemaVersion: 1, Newer: c.SchemaVersion > 1, invalid: true}
	}
	for tool, at := range c.Tools {
		if strings.TrimSpace(tool) == "" || at.IsZero() {
			return Cleared{SchemaVersion: 1, invalid: true}
		}
	}
	for tool, row := range c.DBRows {
		if strings.TrimSpace(tool) == "" || row < 0 {
			return Cleared{SchemaVersion: 1, invalid: true}
		}
	}
	return c
}

func (c Cleared) check() error {
	if c.Newer {
		return errClearedNewer
	}
	if c.invalid {
		return errors.New("clear boundaries unreadable; left as they are")
	}
	return nil
}

// MarkCleared records a clear of tool at now. A boundary never moves back. The caller holds the
// ledger locks (LockLedgersForCleanup).
func MarkCleared(cache, tool string, now time.Time) error {
	if tool == "" {
		return errors.New("no tool")
	}
	// Rounded up: a request that finished in the second of the clear is cleared with it.
	at := now.UTC().Truncate(time.Second).Add(time.Second)
	c := LoadCleared(cache)
	if err := c.check(); err != nil {
		return err
	}
	if c.Tools == nil {
		c.Tools = map[string]time.Time{}
	}
	if at.After(c.Tools[tool]) {
		c.Tools[tool] = at
	}
	if err := os.MkdirAll(filepath.Dir(ClearedPath(cache)), 0o700); err != nil {
		return err
	}
	return writeLedger(ClearedPath(cache), c, 64<<10)
}

// The first admitted scan uses these queries to find the last old row past a verified
// cached cursor. The clear itself uses only the keys to identify database tools.
var clearedDBs = func() map[string]string {
	queries := make(map[string]string)
	for _, spec := range historysource.All() {
		switch spec.ClearDB {
		case "model_usage":
			queries[spec.Owner] = `SELECT COALESCE(MAX(rowid), ?) FROM model_usage WHERE rowid > ? AND CAST(COALESCE(started_at, 0) AS INTEGER) < ?`
		case "session_message":
			queries[spec.Owner] = `SELECT COALESCE(MAX(rowid), ?) FROM session_message WHERE rowid > ? AND ` + openCodeCounted + ` AND CAST(COALESCE(json_extract(data, '$.time.created'), 0) AS INTEGER) < ?`
		}
	}
	return queries
}()

// MarkClearedDB records only cached progress before the caller removes the cursors under lock.
func MarkClearedDB(cache, tool string) error {
	if _, ok := clearedDBs[tool]; !ok {
		return nil
	}
	// Cleanup needs the stored cursors, not a live view. Legacy schema 1
	// caches can have cursors without a recording start.
	var p PerfLedger
	missing, err := readLedger(PerfPath(cache), maxFile, &p)
	if err != nil || !missing && (p.SchemaVersion < 1 || p.SchemaVersion > LedgerSchema ||
		p.SchemaVersion > 1 && p.Since.IsZero()) {
		return errors.New("performance history unreadable; retry clear")
	}
	var rows int64
	for key, cursor := range p.Stores {
		if strings.HasPrefix(key, toolid.LedgerSource(tool)+":") {
			if cursor.RowID < 0 {
				return errors.New("performance history unreadable; retry clear")
			}
			rows = max(rows, cursor.RowID)
		}
	}
	c := LoadCleared(cache)
	if err := c.check(); err != nil {
		return err
	}
	if c.DBRows == nil {
		c.DBRows = map[string]int64{}
	}
	if rows > 0 {
		c.DBRows[tool] = rows
	} else {
		delete(c.DBRows, tool)
	}
	if err := os.MkdirAll(filepath.Dir(ClearedPath(cache)), 0o700); err != nil {
		return err
	}
	return writeLedger(ClearedPath(cache), c, 64<<10)
}

// dbRows: the row a database of source was cleared through, 0 when none.
func (c Cleared) dbRows(source string) int64 { return c.DBRows[sourceTool(source)] }

// sourceTool: the consent tool id of a ledger source (claude-code → claude, zcode → zai, …).
func sourceTool(source string) string {
	if tool := toolid.LedgerTool(source); tool != "" {
		return tool
	}
	return source
}

// floor: the earliest time a turn of source may count from in the live ledgers.
func (c Cleared) floor(source string) time.Time { return c.Tools[sourceTool(source)] }

// tool: the importer's boundary for source.
func (c Cleared) tool(source string) time.Time { return c.Tools[sourceTool(source)] }

// LegacyCursorSources attributes source-less log cursors from cached evidence: the accounting
// file, the source of the same key's cursor in the other ledger, a perf session or live record
// kept under it, a Claude counted
// request read from it (claude-code), or a Codex-only field (a cumulative total, a background
// thread's skip mark: codex). A key with no evidence, or with conflicting ledger evidence, is left
// out. A clear removes such a cursor with the cleared tool's: it may be that tool's history. The
// caller holds the ledger locks and calls this once, before rewriting either ledger.
func LegacyCursorSources(cache string) map[string]string {
	rollout := historysource.LegacySource(historysource.CodexRolloutV1)
	transcript := historysource.LegacySource(historysource.ClaudeTranscriptV1)
	evidence := map[string]map[string]bool{}
	note := func(key, source string) {
		if key == "" || source == "" || (source != transcript && source != rollout) {
			return
		}
		if evidence[key] == nil {
			evidence[key] = map[string]bool{}
		}
		evidence[key][source] = true
	}
	unattributed := map[string]bool{}
	for _, p := range []string{Path(cache), PerfPath(cache)} {
		var l struct {
			Files    map[string]Cursor `json:"files"`
			Counted  []CountedRequest  `json:"counted"`
			Sessions []struct {
				Key    string `json:"key"`
				Source string `json:"source"`
			} `json:"sessions"`
			Live []struct {
				Key    string `json:"key"`
				Source string `json:"source"`
			} `json:"live"`
		}
		if missing, err := readLedger(p, 4<<20, &l); missing || err != nil {
			continue
		}
		for key, c := range l.Files {
			switch {
			case c.Source != "":
				note(key, c.Source)
			case c.Total != nil || c.Skip:
				note(key, rollout)
				unattributed[key] = true
			default:
				unattributed[key] = true
			}
		}
		for _, c := range l.Counted {
			note(c.File, transcript)
		}
		for _, s := range l.Sessions {
			note(s.Key, s.Source)
		}
		for _, r := range l.Live {
			note(r.Key, r.Source)
		}
	}
	out := map[string]string{}
	if len(unattributed) > 0 {
		if accounting, ok := loadAccounting(cache); ok {
			for key := range unattributed {
				note(key, accounting.Files[key].Source)
			}
		}
	}
	for key := range unattributed {
		if len(evidence[key]) == 1 {
			for source := range evidence[key] {
				out[key] = source
			}
		}
	}
	return out
}
