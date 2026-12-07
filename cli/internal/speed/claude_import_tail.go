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
			Timestamp time.Time `json:"timestamp"`
		}
		if json.Unmarshal(line, &entry) == nil && entry.Timestamp.After(newest) {
			newest = entry.Timestamp
		}
	}
	return newest
}
