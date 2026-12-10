// SPDX-License-Identifier: MIT
package blackbox

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// Export is what leaves the Mac: the ring's lines exactly as the preview showed them.
type Export struct {
	Schema      string         `json:"schema"`
	GeneratedAt time.Time      `json:"generatedAt"`
	PreviewID   string         `json:"previewId"`
	Records     []Record       `json:"records"`
	DailyHealth []HealthReport `json:"dailyHealth,omitempty"`
}

// previewFile is what a preview leaves on disk: no copy of the lines, only which lines and the digest of
// their canonical encoding. The id is the start of that digest, so the id names one exact content (D692-2).
type previewFile struct {
	Schema      string    `json:"schema"`
	PreviewID   string    `json:"previewId"`
	GeneratedAt time.Time `json:"generatedAt"`
	Digest      string    `json:"digest"`
	RecordIDs   []string  `json:"recordIds"`
	HealthDays  []string  `json:"healthDays,omitempty"`
}

// ErrFull: the folder has no room for a preview manifest within MaxBytes.
var ErrFull = errors.New("black box full")

// PreviewKeep: a preview older than this is no longer exportable; preview again.
const PreviewKeep = 24 * time.Hour

const exportSchema = "modelplan-blackbox/1"

var previewIDShape = regexp.MustCompile(`^[0-9a-f]{16}$`)

func previewPath(cache, id string) string { return filepath.Join(Dir(cache), "preview-"+id+".json") }

// digestOf is the SHA-256 of the canonical encoding of e without its id.
func digestOf(e Export) (string, error) {
	e.PreviewID = ""
	b, err := json.Marshal(e)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:]), nil
}

// Preview freezes the ring as it is now into a preview the owner reads before anything is exported. It
// returns the id and the export exactly as it would be shared.
func Preview(cache string, at time.Time) (string, []byte, error) {
	if !Enabled(cache) {
		return "", nil, errors.New("black box is off")
	}
	unlock, ok := lockRing(cache)
	if !ok {
		return "", nil, errors.New("black box busy")
	}
	defer unlock()
	session := Session(cache)
	if session == "" {
		return "", nil, errors.New("black box is off")
	}
	maintainLocked(cache, session, at)
	e := Export{Schema: exportSchema, GeneratedAt: at.UTC().Truncate(time.Second), Records: Records(cache, at)}
	e.DailyHealth = exportedHealth(loadDailyHealth(cache, session).Reports, e.Records)
	var days []string
	for _, day := range e.DailyHealth {
		days = append(days, day.Day)
	}
	digest, err := digestOf(e)
	if err != nil {
		return "", nil, err
	}
	e.PreviewID = digest[:16]
	ids := make([]string, len(e.Records))
	for i, r := range e.Records {
		ids[i] = r.ID
	}
	pf, _ := json.Marshal(previewFile{Schema: exportSchema, PreviewID: e.PreviewID, GeneratedAt: e.GeneratedAt, Digest: digest, RecordIDs: ids, HealthDays: days})
	// D692-5: the manifest must fit in the folder's byte cap next to the ring (the previous preview, which
	// this one replaces, does not count). Refused, not made room for: nothing is deleted to fit it.
	previews := map[string]bool{}
	matches, _ := filepath.Glob(filepath.Join(Dir(cache), "preview-*.json"))
	for _, m := range matches {
		previews[m] = true
	}
	if folderBytes(cache, previews)+len(pf) > MaxBytes {
		return "", nil, ErrFull
	}
	// One preview at a time: a new preview replaces the previous one.
	removePreviews(cache, func(string) bool { return true })
	if err := writeAtomic(previewPath(cache, e.PreviewID), pf); err != nil {
		return "", nil, err
	}
	shown, err := json.MarshalIndent(e, "", "  ")
	if err != nil {
		return "", nil, err
	}
	return e.PreviewID, append(shown, '\n'), nil
}

func removePreviews(cache string, drop func(path string) bool) {
	entries, _ := os.ReadDir(Dir(cache))
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "preview-") {
			if p := filepath.Join(Dir(cache), e.Name()); drop(p) {
				_ = os.Remove(p)
			}
		}
	}
}

// prunePreviews removes previews past PreviewKeep (by their own time and by the file's).
func prunePreviews(cache string, at time.Time) {
	removePreviews(cache, func(p string) bool {
		var pf previewFile
		b, err := os.ReadFile(p)
		fi, serr := os.Stat(p)
		return err != nil || serr != nil || json.Unmarshal(b, &pf) != nil ||
			at.Sub(pf.GeneratedAt) > PreviewKeep || at.Sub(fi.ModTime()) > PreviewKeep
	})
}

// Previewed rebuilds the export of preview id from the ring and returns it only when its canonical
// encoding still has the digest the preview recorded. An unknown, expired or changed preview, or a ring
// line edited or dropped since, is refused, never replaced by other content.
func Previewed(cache, id string, at time.Time) (json.RawMessage, error) {
	if !previewIDShape.MatchString(id) || !Enabled(cache) {
		return nil, errors.New("unknown preview")
	}
	unlock, ok := lockRing(cache)
	if !ok {
		return nil, errors.New("unknown preview")
	}
	defer unlock()
	session := Session(cache)
	if session == "" {
		return nil, errors.New("unknown preview")
	}
	maintainLocked(cache, session, at)
	path := previewPath(cache, id)
	fi, err := os.Lstat(path)
	if err != nil || !fi.Mode().IsRegular() {
		return nil, errors.New("unknown preview")
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var pf previewFile
	if json.Unmarshal(b, &pf) != nil || pf.Schema != exportSchema || pf.PreviewID != id || !strings.HasPrefix(pf.Digest, id) {
		return nil, errors.New("preview unreadable")
	}
	if at.Sub(pf.GeneratedAt) > PreviewKeep || pf.GeneratedAt.After(at.Add(time.Hour)) {
		return nil, errors.New("preview expired")
	}
	byID := map[string]Record{}
	for _, r := range Records(cache, at) {
		byID[r.ID] = r
	}
	e := Export{Schema: exportSchema, GeneratedAt: pf.GeneratedAt, Records: []Record{}}
	for _, rid := range pf.RecordIDs {
		r, ok := byID[rid]
		if !ok {
			return nil, errors.New("preview no longer matches the black box; preview again")
		}
		e.Records = append(e.Records, r)
	}
	if len(pf.HealthDays) != 0 {
		byDay := make(map[string]HealthReport)
		for _, day := range loadDailyHealth(cache, session).Reports {
			byDay[day.Day] = day
		}
		for _, date := range pf.HealthDays {
			report, ok := byDay[date]
			if !ok {
				return nil, errors.New("preview no longer matches the black box; preview again")
			}
			e.DailyHealth = append(e.DailyHealth, report)
		}
		e.DailyHealth = exportedHealth(e.DailyHealth, e.Records)
	}
	digest, err := digestOf(e)
	if err != nil || digest != pf.Digest {
		return nil, errors.New("preview no longer matches the black box; preview again")
	}
	e.PreviewID = id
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

// canonicalShape re-encodes a shape from its decoded value (sorted keys, one member per key).
func canonicalShape(raw json.RawMessage) (json.RawMessage, bool) {
	var v any
	if json.Unmarshal(raw, &v) != nil {
		return nil, false
	}
	b, err := json.Marshal(v)
	return b, err == nil
}

// ValidShape checks a shape structurally against the label's allow-list: every key is allow-listed,
// a placeholder, a listed limit id or a marker; every string is a fixed word or an enum value of the
// label; every number is a small integer. It is how a stored line is trusted again before export.
func ValidShape(label string, raw json.RawMessage) bool {
	p, ok := profiles[label]
	if !ok {
		return false
	}
	var v any
	if json.Unmarshal(raw, &v) != nil {
		return false
	}
	return p.valid(v, "", 0)
}

var aliasKey = regexp.MustCompile(`^#[0-9]{1,3}$`)

// valid walks a shape with the key it sits under: below rateLimitsByLimitId only "#codex" and positional
// "#n" keys are accepted; "#..." keys are accepted nowhere else.
func (p profile) valid(v any, key string, depth int) bool {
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
			if !p.valid(item, key, depth+1) {
				return false
			}
		}
		return true
	case map[string]any:
		inIDMap := hasKey(p, key) && p.keys[key] == idMap
		for k, child := range x {
			var ok bool
			if inIDMap {
				ok = strings.HasPrefix(k, "#") && limitIDs[k[1:]] || aliasKey.MatchString(k)
			} else {
				ok = hasKey(p, k) || placeholderKey.MatchString(k) || markerKeys[k]
			}
			childKey := k
			if inIDMap {
				childKey = ""
			}
			if !ok || !p.valid(child, childKey, depth+1) {
				return false
			}
		}
		return true
	}
	return false
}
