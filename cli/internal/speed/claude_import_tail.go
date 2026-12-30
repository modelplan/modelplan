// SPDX-License-Identifier: MIT
package speed

import (
	"bytes"
	"encoding/json"
	"io"
	"time"

	"github.com/modelplan/modelplan/cli/internal/confine"
	"github.com/modelplan/modelplan/cli/internal/idlework"
)

// claudeTailTimestamp checks restored transcripts whose mtime is outside the
// requested range. Follow ccusage 63c448cb's bounded tail before pruning.
func claudeTailTimestamp(projectsRoot, path string) (newest time.Time) {
	f, err := confine.Open(projectsRoot, path)
	if err != nil {
		return newest
	}
	defer f.Close()
	idlework.Open()
	info, err := f.Stat()
	if err != nil {
		return newest
	}
	const capBytes = 16 << 10
	start := max(int64(0), info.Size()-capBytes)
	tail, err := io.ReadAll(idlework.Reader(io.NewSectionReader(f, start, info.Size()-start)))
	if err != nil {
		return newest
	}
	if start > 0 {
		_, rest, found := bytes.Cut(tail, []byte("\n"))
		if !found {
			return newest
		}
		tail = rest
	}
	for line := range bytes.SplitSeq(tail, []byte("\n")) {
		var entry struct {
			Type      string    `json:"type"`
			Timestamp time.Time `json:"timestamp"`
			Data      struct {
				Message struct {
					Timestamp time.Time       `json:"timestamp"`
					Message   json.RawMessage `json:"message"`
				} `json:"message"`
			} `json:"data"`
		}
		if json.Unmarshal(line, &entry) != nil {
			continue
		}
		at := entry.Timestamp
		// A progress record's usage has its own time, which can be newer than the record's (ccusage c6f5f11f).
		if nested := entry.Data.Message; entry.Type == "progress" && nested.Timestamp.After(at) && bytes.Contains(nested.Message, []byte(`"usage"`)) {
			at = nested.Timestamp
		}
		if at.After(newest) {
			newest = at
		}
	}
	return newest
}
