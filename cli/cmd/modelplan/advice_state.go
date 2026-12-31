// SPDX-License-Identifier: MIT
package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"

	"github.com/modelplan/modelplan/cli/internal/advise"
	"github.com/modelplan/modelplan/cli/internal/consent"
)

const (
	adviceStateBusy       = "advice_state_busy"
	adviceStateSaveFailed = "advice_state_save_failed"
)

// Tests can synchronize withdrawal with the pre-output wait for the advice lock.
var waitForAdviceSave = (*advise.State).WaitForSave

// saveAdviceState retries only lock contention, once. No filesystem error text,
// quota values or identifiers enter the diagnostic record or fallback stderr.
func saveAdviceState(state *advise.State, cache string, now time.Time) {
	saveAdviceStateUntil(state, cache, now, time.Time{})
}

// A prompt hook has a host deadline; both attempts share its remaining budget.
func saveAdviceStateUntil(state *advise.State, cache string, now, deadline time.Time) {
	save := func() error {
		if deadline.IsZero() {
			return state.Save(cache, now)
		}
		return state.SaveWithLockWait(cache, now, time.Until(deadline))
	}
	err := save()
	if errors.Is(err, advise.ErrStateBusy) {
		err = save()
	}
	reportAdviceSaveResult(cache, err)
}

// Never hold the consent lock through a wait for the advice lock. If another
// writer took it after the output check, wait outside Publish and fence again.
func saveJSONAdviceState(state *advise.State, cache string, now time.Time, fence consent.Fence) {
	if !state.NeedsSave() {
		return
	}
	save := func() error {
		return consent.Publish(fence, func() error {
			return state.SaveWithLockWait(cache, now, 0)
		})
	}
	err := save()
	if errors.Is(err, advise.ErrStateBusy) {
		if err = state.WaitForSave(cache); err == nil {
			err = save()
		}
	}
	if !errors.Is(err, consent.ErrChanged) {
		reportAdviceSaveResult(cache, err)
	}
}

func reportAdviceSaveResult(cache string, err error) {
	if err == nil {
		return
	}
	code := adviceStateSaveFailed
	if errors.Is(err, advise.ErrStateBusy) {
		code = adviceStateBusy
	}
	reportAdviceSaveError(cache, code, os.Stderr)
}

func reportAdviceSaveError(cache, code string, fallback io.Writer) {
	if code != adviceStateBusy && code != adviceStateSaveFailed {
		code = adviceStateSaveFailed
	}
	if recordAdviceSaveError(cache, code) != nil {
		fmt.Fprintln(fallback, code)
	}
}

// One bounded record replaces the previous one; only the two compiled codes
// can be written, and rename never follows a final-component symlink.
func recordAdviceSaveError(cache, code string) error {
	if code != adviceStateBusy && code != adviceStateSaveFailed {
		return errors.New("invalid advice save code")
	}
	dir := filepath.Join(cache, "observed")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	// Taken for `modelplan reset`, which holds it while it removes this record (cleanreset/datalocks.go).
	unlock, ok := consent.TryCacheLock(filepath.Join(dir, "advice-save-error.lock"))
	if !ok {
		return errors.New("advice save record busy")
	}
	defer unlock()
	f, err := os.CreateTemp(dir, ".advice-error-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = fmt.Fprintf(f, "{\"code\":\"%s\"}\n", code)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), filepath.Join(dir, "advice-save-error.json"))
}
