package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"sort"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/connections"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detach"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/qwenusage"
	"github.com/modelplan/modelplan/cli/internal/store"
)

// connectCmd: `connect <provider>` chooses the backend that reads a provider (connections.json),
// `disconnect <provider>` turns it off (its codexbar.json setting too), `connections` shows the
// effective choice per provider without reading anything, and `connections refresh` asks the
// native readers now.
func connectCmd(cmd string, args []string, stdout, stderr io.Writer, st *store.Store, c common, quiet, scheduled bool, backend, region, keyEnv string) int {
	p := quotaPaths(st)
	switch cmd {
	case "connections":
		sub := "status"
		if len(args) > 0 {
			sub = args[0]
		}
		switch sub {
		case "status":
			return connectionsStatus(stdout, stderr, p, c, quiet)
		case "refresh":
			if scheduled {
				detach.KeepLockInWorker()
			}
			quiet = quiet || scheduled
			if c.offline {
				return connectionsStatus(stdout, stderr, p, c, quiet)
			}
			if scheduled && !nativeRefreshDue(st, time.Now()) {
				return 0
			}
			if !quiet && !c.json {
				p = quota.InteractiveReaders(p)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
			defer cancel()
			if !scheduled {
				ctx = quota.WithUserRefresh(ctx) // reads a never-read tool whose reading is paused
			}
			home, _ := os.UserHomeDir()
			now := time.Now()
			if !scheduled {
				// #3166: the user's refresh waits only for each reader's floor; the pass below then
				// finds them not due and reads the rest.
				_ = quota.RefreshSavedLogins(ctx, p, now)
			}
			err := quota.RefreshNative(ctx, p, now)
			// Codex/helper work can hold reader admission longer than the normal
			// two-second wait. A scheduled worker retains its launch lock and
			// retries admission only, before any provider attempt was reserved.
			for scheduled && errors.Is(err, consent.ErrReaderBusy) && ctx.Err() == nil && nativeRefreshDue(st, time.Now()) {
				select {
				case <-ctx.Done():
					err = ctx.Err()
				case <-time.After(50 * time.Millisecond):
					p = quotaPaths(st)
					err = quota.RefreshNative(ctx, p, time.Now())
				}
			}
			// Quota cache fill takes priority over optional local-history sweeps.
			// Gemini/Qwen keep their existing desktop feed; only explicitly
			// admitted sources prime the shared incremental adapter.
			historyCtx := context.Background()
			if scheduled {
				historyCtx = localusage.OwnRead(historyCtx)
			}
			histories := localusage.RefreshProductionHistories(historyCtx, home, st.Dir, false, time.Now())
			if err != nil && len(histories) == 0 {
				if !quiet {
					fmt.Fprintln(stderr, "connections:", err)
				}
				return exitErr
			}
			return connectionsStatus(stdout, stderr, p, c, quiet)
		}
		fmt.Fprintln(stderr, "usage: modelplan connections [status|refresh]")
		return exitUsage
	}
	return exitUsage
}

func providerIDs() []string {
	var ids []string
	ids = append(ids, "kimi", "minimax", "deepseek")
	for id := range quota.CodexBarProviders {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}

// connectionsStatus prints the effective backend per provider and its last reading.
func connectionsStatus(stdout, stderr io.Writer, p quota.Paths, c common, quiet bool) int {
	ss, err := quota.Selections(p)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return exitErr
	}
	if quiet {
		return 0
	}
	r := quota.ReadPermitted(p, time.Now())
	status := map[string]quota.SourceStatus{}
	for _, s := range r.Sources {
		status[s.Source] = s
	}
	type row struct {
		quota.Selection
		Reading *quota.SourceStatus `json:"reading,omitempty"`
		// KeptByApp (P2-54): the app holds the pasted key; this command does not read it.
		KeptByApp bool `json:"keptByApp,omitempty"`
	}
	rows := []row{}
	for _, x := range ss {
		w := row{Selection: x, KeptByApp: x.Backend == quota.BackendNative && quota.ManualKeyNeedsApp(p, x.Provider)}
		src := map[string]string{quota.BackendNative: "native:", quota.BackendCodexBar: "codexbar:"}[x.Backend]
		if s, ok := status[src+x.Provider]; ok && src != "" {
			w.Reading = &s
		}
		rows = append(rows, w)
	}
	home, _ := os.UserHomeDir()
	local := localusage.GeminiStatus(home, time.Now())
	qwen := localusage.QwenStatus(home, time.Now())
	if c.json {
		return printJSON(stdout, map[string]any{"file": p.ConnectionsFile, "connections": rows, "localUsage": []localusage.Report{local, qwen}, "localSources": exportSources()})
	}
	fmt.Fprintf(stdout, "gemini local · %s · %s\n", local.Status, strings.Join(local.ReadPaths, ", "))
	fmt.Fprintf(stdout, "qwen local · %s · %s\n", qwen.Status, strings.Join(qwen.ReadPaths, ", "))
	if c.lang == "en" {
		fmt.Fprintln(stdout, "  No host called; credentials are never read, printed or stored. Enable: modelplan usage <gemini|qwen> enable")
	} else {
		fmt.Fprintln(stdout, "  不访问任何主机，不读取、打印或保存凭据。启用：modelplan usage <gemini|qwen> enable")
	}
	if len(rows) == 0 {
		if c.lang == "en" {
			fmt.Fprintln(stdout, "No other plan is connected. `modelplan connect zai` reads Z.ai / GLM with the key in Z_AI_API_KEY; `modelplan connect opencodego` reads OpenCode Go with OPENCODE_API_KEY.")
		} else {
			fmt.Fprintln(stdout, "没有连接其他套餐。`modelplan connect zai` 用 Z_AI_API_KEY 里的 key 读取 Z.ai / GLM；`modelplan connect opencodego` 用 OPENCODE_API_KEY 读取 OpenCode Go。")
		}
		return 0
	}
	for _, w := range rows {
		line := fmt.Sprintf("%-11s %-16s %s", w.Provider, w.Backend, w.Origin)
		if w.Backend == quota.BackendNative && w.KeyEnv != "" {
			set := "unset"
			if w.KeySet {
				set = "set"
			}
			line += fmt.Sprintf(" · %s · %s %s", w.Region, w.KeyEnv, set)
		}
		if w.Host != "" {
			line += " · " + w.Host + " · " + w.EndpointNotice
		}
		if w.Provider == "kimi" && w.Blocked == "no-key" {
			line += " · No key was read or request sent. Kimi quota is unknown; see docs/kimi-code-quota.md."
		}
		if w.Blocked != "" {
			line += " · blocked: " + w.Blocked
		}
		if w.Reading != nil {
			line += " · " + w.Reading.Status
			if w.Reading.Reason != "" {
				line += " (" + w.Reading.Reason + ")"
			}
		}
		if w.Read != "" {
			line += "\n  read: " + w.Read + "\n  hosts: " + strings.Join(w.Hosts, ", ") + "\n  " + w.SecretPolicy
		}
		if w.KeptByApp {
			line += "\n  " + quota.ManualKeyNeedsAppText(w.Provider, c.lang)
		}
		fmt.Fprintln(stdout, line)
	}
	return 0
}

func exportSources() []connections.Connection {
	if qwenusage.Configured() != "" {
		return []connections.Connection{connections.Qwen()}
	}
	return []connections.Connection{}
}
