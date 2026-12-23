// SPDX-License-Identifier: MIT
// Ported from ccusage (github.com/ccusage/ccusage, MIT, Copyright (c) 2025
// ryoppippi; LICENSES/ccusage-MIT.txt) at
// 58866ba681343634ab6e5add61f18f3b70aa98f7: rust/adapters/opencode/src/parser.rs
// (OpenCodeTokens, message_value_to_entry_inner) and
// rust/adapters/opencode/src/loader.rs (fork_copy_cutoffs, fork_copy_cutoff,
// last_parent_seq_before, is_fork_copy). Modified for Go: the caller selects
// only the tokens object with json_extract, never message content.

package tokenacct

import (
	"database/sql"
	"encoding/json"
	"slices"
)

type openCodeTokens struct {
	Input     json.RawMessage `json:"input"`
	Output    json.RawMessage `json:"output"`
	Reasoning json.RawMessage `json:"reasoning"`
	Total     json.RawMessage `json:"total"`
	Cache     json.RawMessage `json:"cache"`
}

type openCodeCache struct {
	Read  json.RawMessage `json:"read"`
	Write json.RawMessage `json:"write"`
}

// A cache field of another shape reads as no cache (jsonl::lenient_object).
func (t openCodeTokens) cache() openCodeCache {
	var c openCodeCache
	_ = json.Unmarshal(t.Cache, &c)
	return c
}

// OpenCodeTokensUnreadable reports a recorded tokens value in which a token
// field is no number, or OpenCodeTokens can read no count at all. A recorded zero
// is a count, and a message without tokens records nothing.
func OpenCodeTokensUnreadable(raw string) bool {
	if !present(json.RawMessage(raw)) {
		return false
	}
	var t openCodeTokens
	if json.Unmarshal([]byte(raw), &t) != nil {
		return true
	}
	cache := t.cache()
	fields := []json.RawMessage{t.Input, t.Output, t.Reasoning, t.Total, cache.Read, cache.Write}
	noNumber := func(f json.RawMessage) bool {
		_, ok := f64u(f)
		return present(f) && !ok
	}
	return slices.ContainsFunc(fields, noNumber) || !slices.ContainsFunc(fields, isCount)
}

// OpenCodeTokens converts an OpenCode message's tokens object to buckets:
// input, output, cache and reasoning as stored. The emitter's total is
// independent because its unexplained remainder has no billable category.
func OpenCodeTokens(raw string) (Buckets, int64, bool) {
	var t openCodeTokens
	if !present(json.RawMessage(raw)) || json.Unmarshal([]byte(raw), &t) != nil {
		return Buckets{}, 0, false
	}
	cache := t.cache()
	b := Buckets{Input: u64(t.Input), Output: u64(t.Output), CacheRead: u64(cache.Read), CacheWrite: u64(cache.Write), Reasoning: u64(t.Reasoning)}
	b.Total = b.Sum()
	reportedTotal := u64(t.Total)
	return b, reportedTotal, b.Total > 0 || reportedTotal > 0
}

// OpenCodeForkCutoffs maps each forked session to the largest session_message
// seq that is copied parent history. ccusage skips those rows: the copies get
// new ids, so an id dedupe cannot catch them. A fork whose boundary cannot be
// resolved keeps all of its rows. Without the columns the map is empty.
func OpenCodeForkCutoffs(db *sql.DB) map[string]int64 {
	out := map[string]int64{}
	rows, err := db.Query(`SELECT id, fork_session_id, fork_boundary FROM session_v2 WHERE fork_session_id IS NOT NULL AND fork_boundary IS NOT NULL`)
	if err != nil {
		return out
	}
	type fork struct{ id, parent, boundary string }
	var forks []fork
	for rows.Next() {
		var f fork
		if rows.Scan(&f.id, &f.parent, &f.boundary) == nil && f.id != "" && f.parent != "" {
			forks = append(forks, f)
		}
	}
	rows.Close()
	for _, f := range forks {
		var b struct {
			Type      string `json:"type"`
			MessageID string `json:"messageID"`
		}
		if json.Unmarshal([]byte(f.boundary), &b) != nil || b.MessageID == "" {
			continue
		}
		var seq int64
		if db.QueryRow(`SELECT seq FROM session_message WHERE session_id = ? AND id = ? LIMIT 1`, f.parent, b.MessageID).Scan(&seq) != nil {
			continue
		}
		switch b.Type {
		case "through":
			out[f.id] = seq
		case "before":
			// seq is sparse: the last parent row below the boundary, not boundary-1.
			var last sql.NullInt64
			if db.QueryRow(`SELECT MAX(seq) FROM session_message WHERE session_id = ? AND seq < ?`, f.parent, seq).Scan(&last) == nil && last.Valid {
				out[f.id] = last.Int64
			}
		}
	}
	return out
}
