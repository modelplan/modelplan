// SPDX-License-Identifier: MIT
package advicestate

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/resetmark"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// Forget fences writers that loaded the file before or during the erase, as
// reset does. Even the first writer may have loaded an empty state.
func Forget(cache, tool string, wait time.Duration) error {
	path := Path(cache)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	unlock, err := Lock(path, wait)
	if err != nil {
		return err
	}
	defer unlock()
	lock, err := os.OpenFile(path+".lock", os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer lock.Close()
	count := resetmark.Count(lock.Name())
	if err := lock.Truncate(count + 1); err != nil {
		return err
	}
	if err := erase(path, tool); err != nil {
		return err
	}
	return lock.Truncate(count + 2)
}

// Keep the original JSON for unrelated hints, briefs and marks.
type file struct {
	SchemaVersion int                        `json:"schemaVersion"`
	Seen          map[string]json.RawMessage `json:"seen"`
	Armed         []json.RawMessage          `json:"armed"`
	Briefs        json.RawMessage            `json:"briefs,omitempty"`
	Quotas        map[string]session         `json:"quotas,omitempty"`
}

type session struct {
	At        json.RawMessage            `json:"at"`
	Windows   map[string]json.RawMessage `json:"windows"`
	Surpluses map[string]json.RawMessage `json:"surpluses,omitempty"`
	Spend     int                        `json:"spend,omitempty"`
}

func erase(path, tool string) error {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var saved file
	if err := json.Unmarshal(data, &saved); err != nil {
		return err
	}
	owns := func(source string) bool { return toolid.Canonical(source) == tool }
	for key := range saved.Seen {
		// Event keys name the source after the type, with an optional status-line prefix.
		_, rest, _ := strings.Cut(strings.TrimPrefix(key, "shown|"), "|")
		source, _, _ := strings.Cut(rest, "|")
		if owns(source) {
			delete(saved.Seen, key)
		}
	}
	kept := saved.Armed[:0]
	for _, raw := range saved.Armed {
		var hint map[string]json.RawMessage
		if err := json.Unmarshal(raw, &hint); err != nil {
			return err
		}
		var source string
		if err := json.Unmarshal(hint["source"], &source); err != nil {
			return err
		}
		if !owns(source) {
			delete(hint, "remaining")
			raw, err = json.Marshal(hint)
			if err != nil {
				return err
			}
			kept = append(kept, raw)
		}
	}
	saved.Armed = kept
	for thread, q := range saved.Quotas {
		for _, marks := range []map[string]json.RawMessage{q.Windows, q.Surpluses} {
			for key := range marks {
				source, _, _ := strings.Cut(key, "|")
				if owns(source) {
					delete(marks, key)
				}
			}
		}
		if len(q.Windows) == 0 && len(q.Surpluses) == 0 {
			delete(saved.Quotas, thread)
		}
	}
	data, err = json.MarshalIndent(saved, "", "  ")
	if err != nil {
		return err
	}
	return Write(path, data)
}
