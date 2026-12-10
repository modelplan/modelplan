// SPDX-License-Identifier: MIT
package blackbox

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// Export is what leaves the Mac: the ring's lines, exactly as the preview showed them.
type Export struct {
	Schema      string    `json:"schema"`
	GeneratedAt time.Time `json:"generatedAt"`
	PreviewID   string    `json:"previewId"`
	Records     []Record  `json:"records"`
}

// PreviewKeep: a preview older than this is no longer exportable; preview again.
const PreviewKeep = 24 * time.Hour

func previewPath(cache, id string) string { return filepath.Join(Dir(cache), "preview-"+id+".json") }

// Preview freezes the ring as it is now into a preview the owner reads before anything is exported.
// The export then carries exactly this file (Previewed), never a newer ring.
func Preview(cache string, at time.Time) (string, []byte, error) {
	if !Enabled(cache) {
		return "", nil, errors.New("black box is off")
	}
	prunePreviews(cache, at)
	id := shortID()
	e := Export{Schema: "modelplan-blackbox/1", GeneratedAt: at.UTC().Truncate(time.Second), PreviewID: id, Records: Records(cache, at)}
	b, err := json.MarshalIndent(e, "", "  ")
	if err != nil {
		return "", nil, err
	}
	b = append(b, '\n')
	if err := writeAtomic(previewPath(cache, id), b); err != nil {
		return "", nil, err
	}
	return id, b, nil
}

func prunePreviews(cache string, at time.Time) {
	entries, _ := os.ReadDir(Dir(cache))
	for _, e := range entries {
		if !strings.HasPrefix(e.Name(), "preview-") {
			continue
		}
		if fi, err := e.Info(); err == nil && at.Sub(fi.ModTime()) > PreviewKeep {
			_ = os.Remove(filepath.Join(Dir(cache), e.Name()))
		}
	}
}

// Previewed returns the preview id for the diagnostics export, checked again line by line. An unknown,
// expired or altered preview is refused, never replaced by the current ring.
func Previewed(cache, id string, at time.Time) (json.RawMessage, error) {
	if !hexID.MatchString(id) {
		return nil, errors.New("unknown preview")
	}
	path := previewPath(cache, id)
	fi, err := os.Lstat(path)
	if err != nil || !fi.Mode().IsRegular() {
		return nil, errors.New("unknown preview")
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var e Export
	if json.Unmarshal(b, &e) != nil || e.Schema != "modelplan-blackbox/1" || e.PreviewID != id {
		return nil, errors.New("preview unreadable")
	}
	if at.Sub(e.GeneratedAt) > PreviewKeep || e.GeneratedAt.After(at.Add(time.Hour)) {
		return nil, errors.New("preview expired")
	}
	for i, r := range e.Records {
		e.Records[i] = sanitize(r) // every word on its vocabulary, every shape valid for its label
	}
	return json.Marshal(e)
}

var (
	placeholderKey = regexp.MustCompile(`^\?[0-9]{1,3}$`)
	markerKeys     = set("$time", "offsetMin", "$empty", "$media", "$nonJSON", "$bytes", "$withheld", "$moreKeys")
	leafWords      = set("null", "bool", "int", "float", "string", "string:empty", "$deep", "other",
		"s", "ms", "iso", "invalid", "far", "json", "html", "text", "none", "binary",
		"guard", "encode", "size")
	moreWord = regexp.MustCompile(`^\$more:[0-9]{1,6}$`)
)

// ValidShape checks a shape structurally against the label's allow-list: every key is allow-listed,
// a placeholder, a safe id or a marker; every string is a fixed word or an enum value of the label;
// every number is a small integer. It is how a stored line is trusted again before export.
func ValidShape(label string, raw json.RawMessage) bool {
	p, ok := profiles[label]
	if !ok {
		return false
	}
	var v any
	if json.Unmarshal(raw, &v) != nil {
		return false
	}
	return p.valid(v, 0)
}

func (p profile) valid(v any, depth int) bool {
	if depth > maxDepth+2 {
		return false
	}
	switch x := v.(type) {
	case nil, bool:
		return true
	case float64:
		return x == float64(int64(x)) && x > -1e6 && x < 1e6
	case string:
		if leafWords[x] || moreWord.MatchString(x) {
			return true
		}
		if strings.HasPrefix(x, "=") {
			for _, words := range p.enums {
				if words[x[1:]] {
					return true
				}
			}
		}
		return false
	case []any:
		for _, item := range x {
			if !p.valid(item, depth+1) {
				return false
			}
		}
		return true
	case map[string]any:
		for k, child := range x {
			ok := hasKey(p, k) || placeholderKey.MatchString(k) || markerKeys[k] ||
				strings.HasPrefix(k, "#") && safeID.MatchString(k[1:])
			if !ok || !p.valid(child, depth+1) {
				return false
			}
		}
		return true
	}
	return false
}
