// SPDX-License-Identifier: MIT
package localusage

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// TokenMonitor 6c2626c1 clientSourceRoots lists the agent-host store separately.
// A fixed prefix keeps its file hashes apart from the legacy ones.
const grokAgentPrefix = "../agent-host/sessions/"

// The legacy tree is the only source while it holds a session file, usage.json or
// summary.json. agent-host is listed only when legacy is absent or holds none, so
// one pass never reads both. A partial or failed legacy walk cannot show that.
func discoverGrokHistory(root string, valid func() bool) ([]string, bool, error) {
	files, limited, err := historyDiscoverOne(root, toolid.Grok, valid)
	if len(files) > 0 || limited || (err != nil && !os.IsNotExist(err)) {
		return files, limited, err
	}
	agents, agentLimited, agentErr := historyDiscoverOne(grokAgentRoot(root), "grok-agent", valid)
	if os.IsNotExist(agentErr) {
		return nil, false, err
	}
	for i, rel := range agents {
		agents[i] = grokAgentPrefix + filepath.ToSlash(rel)
	}
	return agents, agentLimited, agentErr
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

func decodeGrokAgent(data []byte, path string, a HistoryAccess, bytesRead *int64, retry *bool) ([]historyDatum, error) {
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
		turns[0].At = snapshot.Updated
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
				var model []byte
				model, *retry = grokSidecar(dir, "grok-session-model", 256, a, bytesRead)
				fallback = strings.TrimSpace(string(model))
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
			data, _ := grokSidecar(dir, "meta.json", 64<<10, a, bytesRead)
			if json.Unmarshal(data, &meta) == nil && meta.Updated > 0 {
				snapshot.Updated = time.UnixMilli(meta.Updated).UTC().Format(time.RFC3339Nano)
				turn.At = snapshot.Updated
			}
		}
		if len(turn.Models) == 0 && turn.display == "" {
			turn.display = "unknown"
		}
		// A turn that records only a cost stays one "unknown" cost row, as in legacy.
		if len(turn.Models) == 0 && (turn.Total != nil || turn.Ticks.value() == nil) {
			turn.Models = map[string]grokUsage{turn.Primary: turn.grokUsage}
		}
	}
	return decodeGrokTurns(turns)
}

// The second result reports whether a later pass could complete this read.
func grokSidecar(dir, name string, limit int64, a HistoryAccess, bytesRead *int64) ([]byte, bool) {
	if !historyDiscoveryAllowed(a.StillValid) {
		return nil, false
	}
	path := filepath.Join(dir, name)
	if *bytesRead+limit <= 32<<20 {
		b, err := readRegular(path, limit)
		if err == nil {
			*bytesRead += int64(len(b))
			return b, false
		}
		if os.IsNotExist(err) {
			return nil, false
		}
	}
	// A missing, non-regular or oversized sidecar cannot benefit from a retry.
	info, err := os.Lstat(path)
	if err != nil {
		return nil, !os.IsNotExist(err)
	}
	return nil, info.Mode().IsRegular() && info.Size() <= limit
}
