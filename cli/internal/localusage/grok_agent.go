// SPDX-License-Identifier: MIT
package localusage

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// TokenMonitor 6c2626c1 clientSourceRoots lists the agent-host store separately.
// A fixed prefix preserves legacy file hashes and keeps the two layouts distinct.
const grokAgentPrefix = "../agent-host/sessions/"

func discoverGrokHistory(root string, valid func() bool) ([]string, bool, error) {
	files, limited, err := historyDiscoverOne(root, toolid.Grok, valid)
	if errors.Is(err, errHistoryDiscoveryRevoked) {
		return nil, false, err
	}
	// Legacy summaries and usage files take priority in the shared cursor budget.
	agents, agentLimited, agentErr := historyDiscoverUpTo(grokAgentRoot(root), "grok-agent", valid, historyCursorLimit-len(files))
	if errors.Is(agentErr, errHistoryDiscoveryRevoked) {
		return nil, false, agentErr
	}
	if err != nil && agentErr != nil {
		if os.IsNotExist(err) {
			err = agentErr
		}
		return nil, false, err
	}
	for _, rel := range agents {
		files = append(files, grokAgentPrefix+filepath.ToSlash(rel))
	}
	return files, limited || agentLimited || (err != nil && !os.IsNotExist(err)) ||
		(agentErr != nil && !os.IsNotExist(agentErr)), nil
}

// The old row's scope is the keyed summary path. Resolve it against discovery
// before testing models, so a different session cannot consume this file's budget.
func retainedGrokModels(s historyState, files []string, a HistoryAccess) map[string]map[string]bool {
	scopes := map[string]string{}
	for _, rel := range files {
		if filepath.Base(rel) == "summary.json" {
			ref := historyHash(a.Key, "history/path/"+a.ProfileRef+"/"+toolid.Grok, rel)
			scopes[ref] = historySession(toolid.Grok, rel)
		}
	}
	models := map[string]map[string]bool{}
	for _, e := range s.Entries {
		if e.GrokAgent || e.GrokTurn != "" || !historyGrokScopeEligible(s, e) {
			continue
		}
		// A removed summary leaves no path to identify the session. Keep
		// those candidates separate and verify them against the original ID.
		session := scopes[e.ScopeRef]
		if models[session] == nil {
			models[session] = map[string]bool{}
		}
		models[session][e.Model] = true
		if e.Model != "" {
			models[session]["xai/"+e.Model] = true
			models[session]["x-ai/"+e.Model] = true
		}
	}
	return models
}

// Finish migration before replacing this snapshot. A changed file resets the
// cursor, while an unchanged retry resumes at the next unchecked row.
func recoverGrokTurns(entries map[string]historyStored, a HistoryAccess, session, sessionRef string, rows []historyDatum, candidates map[string]map[string]bool, next *int) bool {
	models, orphaned := candidates[session], candidates[""]
	if len(models) == 0 && len(orphaned) == 0 {
		*next = 0
		return true
	}
	if *next < 0 || *next > len(rows) {
		*next = 0
	}
	domain := "history/entry/" + a.ProfileRef + "/" + toolid.Grok
	budget := 20000 * 16
	for i := *next; i < len(rows); i++ {
		if len(models)+len(orphaned) > budget {
			*next = i
			return false
		}
		budget -= len(models) + len(orphaned)
		recoverGrokTurn(entries, a.Key, domain, session, sessionRef, rows[i].ID, models)
		recoverGrokTurn(entries, a.Key, domain, session, sessionRef, rows[i].ID, orphaned)
	}
	*next = 0
	return true
}

// Older caches stored only the keyed session/turn/model ID. Check the original
// key with the retained model, even when the new snapshot reports another.
func recoverGrokTurn(entries map[string]historyStored, key []byte, domain, session, sessionRef, rowID string, models map[string]bool) {
	if len(models) == 0 {
		return
	}
	turn := grokTurnKey(rowID)
	prefix := session + "\x00" + turn + "/"
	// The original key can also contain a raw model that was not displayable.
	id := historyHash(key, domain, session+"\x00"+rowID)
	if old, ok := entries[id]; ok && old.GrokTurn == "" {
		old.GrokTurn = sessionRef + "/" + turn
		entries[id] = old
	}
	for model := range models {
		id := historyHash(key, domain, prefix+model)
		if old, ok := entries[id]; ok && old.GrokTurn == "" {
			old.GrokTurn = sessionRef + "/" + turn
			entries[id] = old
		}
	}
}

// Identical agent rows share the legacy payload on disk. Keep both keyed IDs
// and the agent capture provenance so a rewrite can still retire either file.
type grokCopies struct {
	CapturedAt time.Time         `json:"capturedAt"`
	Rows       map[string]string `json:"rows"`
}

func (s *historyState) compactGrokCopies() {
	type identity struct{ turn, model string }
	legacy := map[identity]string{}
	for id, row := range s.Entries {
		if !row.GrokAgent && row.GrokTurn != "" {
			legacy[identity{row.GrokTurn, row.Model}] = id
		}
	}
	for id, row := range s.Entries {
		if !row.GrokAgent {
			continue
		}
		source, ok := legacy[identity{row.GrokTurn, row.Model}]
		if !ok {
			continue
		}
		duplicate := s.Entries[source]
		duplicate.File, duplicate.CapturedAt = row.File, row.CapturedAt
		duplicate.GrokAgent, duplicate.ScopeRef, duplicate.CapturedScope = true, "", "root"
		if !reflect.DeepEqual(duplicate, row) {
			continue
		}
		group, exists := s.GrokCopies[row.File]
		if !exists {
			if s.GrokCopies == nil {
				s.GrokCopies = map[string]grokCopies{}
			}
			group = grokCopies{CapturedAt: row.CapturedAt, Rows: map[string]string{}}
			s.GrokCopies[row.File] = group
		}
		if group.CapturedAt.Equal(row.CapturedAt) {
			group.Rows[id] = source
			delete(s.Entries, id)
		}
	}
}

func (s *historyState) expandGrokCopies() bool {
	for file, group := range s.GrokCopies {
		for id, source := range group.Rows {
			row, ok := s.Entries[source]
			if !ok || row.GrokAgent || row.GrokTurn == "" || len(s.Entries) >= 20000 {
				return false
			}
			if _, exists := s.Entries[id]; exists {
				return false
			}
			row.File, row.CapturedAt = file, group.CapturedAt
			row.GrokAgent, row.ScopeRef, row.CapturedScope = true, "", "root"
			s.Entries[id] = row
		}
	}
	s.GrokCopies = nil
	return true
}

// historyGrokCounted reports which stored Grok rows enter the totals. One session
// is counted once and the legacy tree is the established identity: an agent-host
// row of a turn that legacy counts is left out, whatever model either copy shows,
// and a session rollup is left out while either tree records the session's turns.
// The rule is applied to the stored rows, so the reading order does not matter.
func historyGrokCounted(s historyState) func(historyStored) bool {
	legacy, recorded := map[string]bool{}, map[string]bool{}
	for _, c := range s.Files {
		recorded[c.Decode.GrokTurns] = true
	}
	for _, e := range s.Entries {
		session, turn, ok := strings.Cut(e.GrokTurn, "/")
		if !ok || turn == grokRollupTurn {
			continue
		}
		recorded[session] = true
		if !e.GrokAgent && historyGrokScopeEligible(s, e) {
			legacy[e.GrokTurn] = true
		}
	}
	return func(e historyStored) bool {
		if !historyGrokScopeEligible(s, e) {
			return false
		}
		if !e.GrokAgent {
			return true
		}
		session, turn, _ := strings.Cut(e.GrokTurn, "/")
		if turn == grokRollupTurn {
			return !recorded[session]
		}
		return !legacy[e.GrokTurn]
	}
}

// Tokscale 6e969ad0 grok.rs tracks the two metadata sidecars and skips
// companion snapshots beside updates.jsonl. Only keyed generations persist.
func grokAgentChange(path, change string, a HistoryAccess) string {
	for _, name := range []string{"meta.json", "grok-session-model", "updates.jsonl"} {
		if !historyDiscoveryAllowed(a.StillValid) {
			return ""
		}
		if info, err := os.Lstat(filepath.Join(filepath.Dir(path), name)); err == nil && info.Mode().IsRegular() {
			id, generation := historyMetadata(info, a.Key)
			change = historyHash(a.Key, "history/grok/"+name, change+id+generation)
		}
	}
	return change
}

func decodeGrokAgent(data []byte, path string, a HistoryAccess, bytesRead *int64) ([]historyDatum, error) {
	dir := filepath.Dir(path)
	if !historyDiscoveryAllowed(a.StillValid) {
		return nil, errHistoryDiscoveryRevoked
	}
	if info, err := os.Lstat(filepath.Join(dir, "updates.jsonl")); err == nil && info.Mode().IsRegular() {
		return nil, nil
	}
	var snapshot struct {
		Turns   []grokTurn `json:"turns"`
		Session *grokTurn  `json:"session"`
		Updated string     `json:"updatedAt"`
	}
	if json.Unmarshal(data, &snapshot) != nil || len(snapshot.Turns) > 20000 {
		return nil, errUnsupportedHistory
	}
	turns := snapshot.Turns
	if len(turns) == 0 && snapshot.Session != nil {
		// A rollup is a fallback only. Never add it to the per-turn records.
		turns = []grokTurn{*snapshot.Session}
		turns[0].At, turns[0].key = snapshot.Updated, grokRollupTurn
	}
	if len(turns) == 0 {
		return nil, errUnsupportedHistory
	}
	var fallback string
	if snapshot.Session != nil {
		fallback = snapshot.Session.Primary
	}
	var checkedModel, checkedMeta bool
	for i := range turns {
		turn := &turns[i]
		turn.display = turn.Primary
		if turn.Primary == "" && len(turn.Models) == 0 {
			if fallback == "" && !checkedModel {
				checkedModel = true
				fallback = strings.TrimSpace(string(grokSidecar(dir, "grok-session-model", 256, a, bytesRead)))
			}
			turn.display = fallback
		}
		if turn.At == "" {
			turn.At = snapshot.Updated
		}
		if turn.At == "" && !checkedMeta {
			checkedMeta = true
			var meta struct {
				Updated int64 `json:"updatedAtMs"`
			}
			if json.Unmarshal(grokSidecar(dir, "meta.json", 64<<10, a, bytesRead), &meta) == nil && meta.Updated > 0 {
				snapshot.Updated = time.UnixMilli(meta.Updated).UTC().Format(time.RFC3339Nano)
				turn.At = snapshot.Updated
			}
		}
		if len(turn.Models) == 0 && turn.display == "" {
			turn.display = "unknown"
		}
		if len(turn.Models) == 0 {
			turn.Models = map[string]grokUsage{turn.Primary: turn.grokUsage}
		}
	}
	return decodeGrokTurns(turns)
}

func grokSidecar(dir, name string, limit int64, a HistoryAccess, bytesRead *int64) []byte {
	if !historyDiscoveryAllowed(a.StillValid) || *bytesRead+limit > 32<<20 {
		return nil
	}
	b, err := readRegular(filepath.Join(dir, name), limit)
	if err != nil {
		return nil
	}
	*bytesRead += int64(len(b))
	return b
}
