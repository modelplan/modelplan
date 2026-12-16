// SPDX-License-Identifier: MIT
// Ported from ccusage (github.com/ccusage/ccusage, MIT, Copyright (c) 2025
// ryoppippi; LICENSES/ccusage-MIT.txt) at d4550ab0:
// rust/adapters/opencode/src/loader/parts.rs. Modified for Go: only whether a
// non-blank session id exists leaves SQL, never the id.

package tokenacct

// OpenCodeLinkedSQL is a SQL expression (1 or 0) over a session_message row aliased m: a claude-agent
// row that names the Claude Code session it ran in, in content[].native.sessionID or, in newer OpenCode,
// in the first session_part with one. That row's usage is in the Claude transcript, so the
// OpenCode readers leave it out (one rule for the local-usage cache and the performance ledger; the ledger only while
// the Claude history is admitted). parts: the
// database has a native session_part table with message_id and data, and session_message an id. Other
// providers never look at parts. Malformed row JSON is never linked.
func OpenCodeLinkedSQL(parts bool) string {
	const blank = "' '||char(9)||char(10)||char(13)"
	inline := `EXISTS(SELECT 1 FROM json_each(m.data,'$.content') c WHERE c.type='object' AND CASE WHEN json_type(c.value,'$.native.sessionID')='text' THEN length(trim(json_extract(c.value,'$.native.sessionID'),` + blank + `))>0 END)`
	part := "0"
	if parts {
		part = `EXISTS(SELECT 1 FROM session_part p WHERE p.message_id=m.id AND json_valid(p.data) AND CASE WHEN json_type(p.data,'$.native.sessionID')='text' THEN length(trim(json_extract(p.data,'$.native.sessionID'),` + blank + `))>0 END)`
	}
	return `CASE WHEN json_valid(m.data) AND json_type(m.data,'$.model.providerID')='text' AND json_extract(m.data,'$.model.providerID')='claude-agent' AND (` + inline + ` OR ` + part + `) THEN 1 ELSE 0 END`
}
