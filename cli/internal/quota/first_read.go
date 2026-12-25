// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// #3001: a tool that was never read once (an ended subscription whose program is still installed)
// was retried for ever. After FirstReadLimit failed reads in a row its automatic reading pauses;
// a read the user asks for, or a new sign-in, still runs. A tool read once is never paused.

// FirstReadLimit is how many failed reads in a row, with no good read ever, pause a tool.
const FirstReadLimit = 5

// firstReadRecord is <cache>/first-read/<tool>.json: two counts, never anything a provider said.
type firstReadRecord struct {
	SchemaVersion int  `json:"schemaVersion"`
	Failures      int  `json:"failures,omitempty"`
	Read          bool `json:"read,omitempty"`
}

const firstReadDir = "first-read"

func firstReadPath(cache, tool string) string {
	return filepath.Join(cache, firstReadDir, tool+".json")
}

func loadFirstRead(cache, tool string) firstReadRecord {
	var r firstReadRecord
	if cache == "" || !consent.ValidTool(tool) {
		return r
	}
	b, status := readBounded(firstReadPath(cache, tool), 1<<10)
	if status != "" || json.Unmarshal(b, &r) != nil || r.SchemaVersion != 1 {
		return firstReadRecord{}
	}
	return r
}

// saveFirstRead is best effort: a record that cannot be written leaves the tool reading as before.
func saveFirstRead(cache, tool string, r firstReadRecord) {
	if cache == "" || !consent.ValidTool(tool) {
		return
	}
	r.SchemaVersion = 1
	b, err := json.Marshal(r)
	if err != nil || os.MkdirAll(filepath.Join(cache, firstReadDir), 0o700) != nil {
		return
	}
	_ = writeAtomic(firstReadPath(cache, tool), append(b, '\n'))
}

func firstReadPaused(cache, tool string) bool {
	r := loadFirstRead(cache, tool)
	return !r.Read && r.Failures >= FirstReadLimit
}

// FirstReadPaused reports that automatic reading of tool is paused until the user asks again. GLM read
// from ZCode's file or sign-in is not paused: no new sign-in there can end the pause yet (#3105).
func FirstReadPaused(p Paths, tool string) bool {
	return firstReadPaused(p.Cache, tool) && !(tool == zaiVendor && zcodeSource(p))
}

func zcodeSource(p Paths) bool {
	g, ok := p.ReaderAccessGrant(zaiVendor)
	return ok && g.ConfigSource != nil && (g.ConfigSource.Tool == zcodeFileTool || g.ConfigSource.Tool == zcodeLoginTool) && !pastedGLMKeyRoute(p)
}

// noteFirstRead records how a published read ended: code "" is a good read. A code that says the
// provider was never asked (no runtime, no key, no permission, the Keychain) counts for nothing.
func noteFirstRead(cache, tool, code string) {
	r := loadFirstRead(cache, tool)
	switch {
	case r.Read:
		return
	case code == "":
		r = firstReadRecord{Read: true}
	case strings.HasPrefix(code, "keychain_"):
		return
	default:
		switch code {
		case "consent_required", "denied", "off", "privacy_blocked", "policy_pending", "busy", "reader_busy",
			"runtime_missing", "not_found", "no_key", "file_missing":
			return
		}
		r.Failures++
	}
	saveFirstRead(cache, tool, r)
}

// firstReadCode is the code noteFirstRead takes for a finished read.
func firstReadCode(status, code string) string {
	switch {
	case status == "ok":
		return ""
	case code == "":
		return "other"
	}
	return code
}

// keepPastReading records a good reading this cache already holds, made before the record existed.
// Each read calls it before its result can replace that reading.
func keepPastReading(cache, tool string) {
	if cache != "" && !loadFirstRead(cache, tool).Read && pastReading(cache, tool) {
		saveFirstRead(cache, tool, firstReadRecord{Read: true})
	}
}

func pastReading(cache, tool string) bool {
	if s := loadNative(cache); s != nil {
		for _, e := range s.Providers {
			if e.Provider == tool && (e.Status == "ok" || len(e.Windows) > 0 || e.SubscriptionRef != "") {
				return true
			}
		}
		if s.Balances[tool] != nil {
			return true
		}
	}
	if s, err := loadReaderState(cache, tool); err == nil {
		for _, e := range s.Entries {
			if e.Status == "ok" || e.Account != nil && len(e.Account.Windows) > 0 {
				return true
			}
		}
	}
	if tool == toolid.Codex {
		if s := loadAccount(cache); s != nil && (s.Status == "ok" || s.Good != nil || len(s.Windows) > 0) {
			return true
		}
	}
	for _, ledger := range quotaHistoryLedgers {
		b, status := readHistoryLedger(filepath.Join(cache, "observed", ledger.name), 4<<20)
		if status == "" && ledgerNames(b, tool) {
			return true
		}
	}
	return false
}

// ledgerNames reports a quota-history row of tool, whichever way the ledger groups its rows.
func ledgerNames(b []byte, tool string) bool {
	var v any
	if json.Unmarshal(b, &v) != nil {
		return false
	}
	var walk func(any) bool
	walk = func(v any) bool {
		switch x := v.(type) {
		case map[string]any:
			// A row keeps the reading's source, which names a reader and is not the tool id.
			if source, ok := x["source"].(string); ok && toolid.Canonical(source) == tool {
				return true
			}
			for _, child := range x {
				if walk(child) {
					return true
				}
			}
		case []any:
			for _, child := range x {
				if walk(child) {
					return true
				}
			}
		}
		return false
	}
	return walk(v)
}

// resetFirstRead starts the count again after the user switched the tool off or saved a new key.
// Forget erases the record with everything else derived from the tool.
func resetFirstRead(cache, tool string, forget bool) error {
	if cache == "" || !consent.ValidTool(tool) {
		return nil
	}
	if !forget && loadFirstRead(cache, tool).Read {
		return nil
	}
	if err := os.Remove(firstReadPath(cache, tool)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

type userRefreshKey struct{}

// WithUserRefresh marks a refresh the user ran by hand that keeps the automatic spacing: it
// still reads a tool whose automatic reading is paused.
func WithUserRefresh(ctx context.Context) context.Context {
	return context.WithValue(ctx, userRefreshKey{}, true)
}

type scheduledRefreshKey struct{}

// WithScheduledRefresh marks a refresh that hooks and status commands start by themselves. It keeps
// its spacing, but nobody asked for it, so it does not read a tool whose automatic reading is paused.
func WithScheduledRefresh(ctx context.Context) context.Context {
	return context.WithValue(ctx, scheduledRefreshKey{}, true)
}

// askedByUser reports a read the user asked for.
func askedByUser(ctx context.Context) bool {
	if scheduled, _ := ctx.Value(scheduledRefreshKey{}).(bool); scheduled {
		return false
	}
	v, _ := ctx.Value(userRefreshKey{}).(bool)
	return v || IsManualRefresh(ctx)
}
