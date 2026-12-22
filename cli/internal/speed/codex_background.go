// SPDX-License-Identifier: MIT
package speed

import (
	"errors"
	"os"
	"time"

	"github.com/modelplan/modelplan/cli/internal/toolid"
)

// A thread Codex runs by itself (a subagent, a guardian, an automatic review) spends tokens like any
// other: ccusage counts every rollout under the Codex home, and the live accounting does too. The
// history import therefore reads such a thread for its usage alone (#2660). Its turns are no timing
// samples, and its title and folder name are not looked at.

// planBackgroundRescan: a span imported before background threads were read has skipped them. They
// are read once more inside that span; its own rows stay as they are. Usage older than the
// accounting window is not kept, so it is not read.
func (j *importJob) planBackgroundRescan(c Span, cutoff time.Time) {
	if j.source != toolid.Codex || j.root.Background == nil || c.Background || c.From.IsZero() {
		return
	}
	s := span{c.From, c.Through}
	for _, floor := range []time.Time{j.cleared, dayStart(j.now.AddDate(0, 0, -35))} {
		if s.lo.Before(floor) {
			s.lo = floor
		}
	}
	if s.hi.After(cutoff) {
		s.hi = cutoff
	}
	j.backgroundRescan = s
}

// readBackground reads one background thread for its usage inside ranges and the rescan. Only the
// accounting parser sees the log: token counts, model, tier, times and hashed ids. An unreadable
// log is owed; the error is a withdrawn grant or a cancel.
func (j *importJob) readBackground(admitted func() error, path string, ranges []span) error {
	all := append([]span(nil), ranges...)
	if !j.backgroundRescan.empty() {
		all = append(all, j.backgroundRescan)
	}
	if len(all) == 0 {
		return nil // listed for folder names only
	}
	if err := admitted(); err != nil {
		return err
	}
	fi, err := os.Stat(path)
	usage := newAccountingParser(j.source, fileKey(path))
	if err == nil {
		_, err = readWhole(admitted, path, usage)
	}
	if err != nil {
		if errors.Is(err, errGrantWithdrawn) {
			return err
		}
		if stop := admitted(); stop != nil {
			return stop
		}
		j.owe(path, ranges)
		return nil
	}
	if j.keepUsage(path, fi, usage, all) > 0 {
		j.backgroundUsage = true
	}
	return nil
}

// checkReadable: a log that cannot be opened cannot be told from a background thread, so the rescan
// stays owed. Nothing is read from it.
func (j *importJob) checkReadable(admitted func() error, path string) error {
	if err := admitted(); err != nil {
		return err
	}
	fh, err := importOpen(path)
	if err != nil {
		j.owe(path, nil)
		return nil
	}
	return fh.Close()
}
