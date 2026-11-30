// SPDX-License-Identifier: MIT
package speed

// ActivitySignal declares how one adapted tool's "a turn is running now" is read (D521, D507):
// the signal kind, the reference app method it ports, and whether this engine reads it yet.
// A tool joins by adding a row here and a case in lifecycleShape (activity_signals_test.go).
type ActivitySignal struct {
	Tool      string
	Kind      string // "log" (JSONL lifecycle), "session-file" (transcript tail) or "database"
	Source    string // LiveLog.Source when Implemented
	Reference string // reference app, commit and file
	// Implemented is false for tools whose signal the reference reads and this engine does not.
	Implemented bool
}

const pulseActivity = "Pulse@fd98328 Sources/Pulse/Usage/AgentActivity.swift"

var ActivitySignals = []ActivitySignal{
	{"claude-code", "session-file", "claude-code", pulseActivity + ":321", true},
	{"codex", "session-file", "codex", pulseActivity + ":354", true},
	{"zcode", "log", "zcode", pulseActivity + ":478", true},
	{"kiro", "session-file", "", pulseActivity + ":373", false},
	{"antigravity", "database", "", pulseActivity + ":581", false},
	{"command-code", "session-file", "", pulseActivity + ":402", false},
}
