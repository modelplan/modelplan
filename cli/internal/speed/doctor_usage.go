// SPDX-License-Identifier: MIT
package speed

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// CheckUsage uses the same log discovery and accounting parsers as history
// import, and the same database readers as live observation. No ledger is saved.
func CheckUsage(ctx context.Context, source, home, codexHome string, now time.Time, admission consent.Admission) (int, []string, string) {
	_, _, allowed := sourceAdmitted(admission, source)
	if Off() || !allowed {
		return 0, nil, "SKIP"
	}
	_, _, live := sourceAdmitted(consent.Capture(), source)
	if !live || !consent.CurrentFence(admission.Fence()) {
		return 0, nil, "SKIP"
	}
	admitted := func() error {
		if !consent.CurrentFence(admission.Fence()) {
			return errGrantWithdrawn
		}
		return ctx.Err()
	}
	cutoff := now.AddDate(0, 0, -30)
	sessions, models := map[string]bool{}, map[string]bool{}
	add := func(session, model string, at time.Time) {
		if at.Before(cutoff) || at.After(now) {
			return
		}
		if session != "" {
			sessions[session] = true
		}
		if model != "" && model != "unknown" {
			models[model] = true
		}
	}
	switch source {
	case "claude-code", "codex":
		root := os.Getenv("CLAUDE_CONFIG_DIR")
		if root == "" {
			root = filepath.Join(home, ".claude")
		}
		job := importJob{source: source, root: &ImportRoot{Dir: root}, dirs: []string{"projects"}, live: consent.Capture, epoch: currentEpoch(admission, source)}
		if source == "codex" {
			job.root.Dir, job.dirs, job.prefix = codexHome, CodexImportDirs, "rollout-"
		}
		files, complete := job.walk(ctx, cutoff)
		if !complete {
			return 0, nil, "FAIL"
		}
		for _, path := range files {
			if err := admitted(); err != nil {
				return 0, nil, "SKIP"
			}
			p := newAccountingParser(source, fileKey(path))
			if _, err := readWhole(admitted, path, p); err != nil {
				if errors.Is(err, errGrantWithdrawn) {
					return 0, nil, "SKIP"
				}
				return 0, nil, "FAIL"
			}
			session := p.session
			if session == "" {
				session = fileKey(path)
			}
			for _, record := range p.records {
				add(session, record.Model, record.At)
			}
		}
	case "opencode", "zcode":
		path := ZCodeDB(home)
		read := readZCode(zcodeSessionID)
		if source == "opencode" {
			path, read = OpenCodeDB(home), readOpenCode
		}
		if _, err := os.Stat(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return 0, nil, "FAIL"
		}
		db, err := openRO(path)
		if errors.Is(err, os.ErrNotExist) {
			return 0, nil, "SKIP"
		}
		if err != nil {
			return 0, nil, "FAIL"
		}
		defer db.Close()
		rows, err := read(db, 0, nil)
		if err != nil {
			return 0, nil, "FAIL"
		}
		for _, r := range rows {
			if r.end > 0 {
				add(r.session, r.model, time.UnixMilli(r.start))
			}
		}
	}
	if err := admitted(); err != nil {
		return 0, nil, "SKIP"
	}
	ids := make([]string, 0, len(models))
	for id := range models {
		ids = append(ids, id)
	}
	return len(sessions), ids, ""
}
