// SPDX-License-Identifier: MIT
package publication

import (
	"encoding/json"
	"os"

	"github.com/modelplan/modelplan/cli/internal/store"
)

// Why a published calendar is refused. `modelplan windows --json` prints these codes.
const (
	CalendarTooLarge         = "too_large"          // the file is over the fetch and cache limit
	CalendarTooLargeExpanded = "too_large_expanded" // the record table is over an expansion limit
	CalendarMismatch         = "mismatch"           // the bytes are not the ones the manifest names
	CalendarUnreadable       = "unreadable"         // the contents are not in a form this version reads
)

var calendarRefusals = map[string][2]string{
	CalendarTooLarge: {"The published calendar was refused: its file is larger than this version reads. Later rate changes may be missing; update ModelPlan.",
		"公开的计费日历未被采用：文件超过本版本的读取上限。之后的倍率变化可能缺失，请更新 ModelPlan。"},
	CalendarTooLargeExpanded: {"The published calendar was refused: it expands to more than this version reads. Later rate changes may be missing; update ModelPlan.",
		"公开的计费日历未被采用：展开后超过本版本的读取上限。之后的倍率变化可能缺失，请更新 ModelPlan。"},
	CalendarMismatch: {"The published calendar was refused: the file does not match the publication. Later rate changes may be missing; run modelplan sync again.",
		"公开的计费日历未被采用：文件与发布清单不一致。之后的倍率变化可能缺失，请再运行一次 modelplan sync。"},
	CalendarUnreadable: {"The published calendar was refused: this version cannot read its contents. Later rate changes may be missing; update ModelPlan.",
		"公开的计费日历未被采用：本版本无法读取其内容。之后的倍率变化可能缺失，请更新 ModelPlan。"},
}

// CalendarRefusalText is the line a person reads; empty for a code that is not a refusal.
func CalendarRefusalText(code, lang string) string {
	text := calendarRefusals[code]
	if lang == "en" {
		return text[0]
	}
	return text[1]
}

type calendarRefusal string

func (r calendarRefusal) Error() string { return CalendarRefusalText(string(r), "en") }

// refusalNote is what a sync keeps about a refused calendar: the refused bytes are not cached, so a later
// cache-only read could not tell a refusal from a calendar that was never downloaded. It names the two
// components it was about and applies to no others.
type refusalNote struct {
	Rules    string `json:"rules"`
	Calendar string `json:"calendar"`
	Reason   string `json:"reason"`
}

func noteCalendarRefusal(s *store.Store, m manifest, reason calendarRefusal) {
	b, err := json.Marshal(refusalNote{m.Components["rules"].Hash, m.Components["calendar"].Hash, string(reason)})
	if err == nil {
		_ = s.PutCalendarRefusal(b) // best effort, like the calendar itself
	}
}

func notedCalendarRefusal(s *store.Store, m manifest) string {
	b, err := os.ReadFile(s.CalendarRefusalPath())
	var note refusalNote
	if err != nil || json.Unmarshal(b, &note) != nil || calendarRefusals[note.Reason] == [2]string{} ||
		note.Rules != m.Components["rules"].Hash || note.Calendar != m.Components["calendar"].Hash {
		return ""
	}
	return note.Reason
}
