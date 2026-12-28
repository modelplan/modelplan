//go:build darwin || linux

// SPDX-License-Identifier: MIT
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/advise"
	"github.com/modelplan/modelplan/cli/internal/consent"
)

func exhaustedAdviceCache(t *testing.T) string {
	t.Helper()
	h := newQuotaHookTest(t, "claude-code", "en")
	t.Setenv("MODELPLAN_CACHE", h.st.Dir)
	now := time.Now().UTC().Truncate(time.Second)
	w := hookWindow("weekly", 0, now.Add(72*time.Hour))
	w.ObservedAt = now
	reading := map[string]any{
		"schemaVersion": 1, "observedAt": now, "windows": []any{w},
		"identity": map[string]any{"subscriptionRef": topNoticeRef, "observedAt": now},
	}
	putLocalFile(t, filepath.Join(h.st.Dir, "observed", "claude-code.json"), publicationJSON(t, reading))
	stampClaudeReading(t, h.st.Dir)
	return h.st.Dir
}

func TestAdviseJSONWithdrawalDuringStateWait(t *testing.T) {
	cache := exhaustedAdviceCache(t)
	lock := holdAdviceLock(t, cache)

	built := make(chan struct{})
	outputBuiltHook = func() {
		outputBuiltHook = nil
		close(built)
	}
	t.Cleanup(func() { outputBuiltHook = nil })
	done := make(chan error, 1)
	go func() {
		select {
		case <-built:
		case <-time.After(5 * time.Second):
			done <- errors.New("output was never built")
			return
		}
		// Let the command reach the held lock, well within its first one-second wait.
		time.Sleep(100 * time.Millisecond)
		err := consent.Change(consent.Path(), func(s *consent.State) error {
			return consent.Set(s, "claude", false, "", "", time.Now())
		})
		lock.Close()
		done <- err
	}()
	code, out, stderr := commandRun("advise", "--offline", "--json")
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	var view struct {
		Events []advise.Event `json:"events"`
	}
	if code != 0 || stderr != "" || json.Unmarshal([]byte(out), &view) != nil || view.Events == nil {
		t.Fatalf("exit=%d stdout=%s stderr=%s", code, out, stderr)
	}
	if len(view.Events) != 0 {
		t.Errorf("printed withdrawn quota: %s", out)
	}
	if _, err := os.Stat(filepath.Join(cache, "observed", "advice.json")); !os.IsNotExist(err) {
		t.Errorf("withdrawn advice state: stat error = %v", err)
	}
}

// Withdraw after the JSON has reached stdout but before the command can save it.
type adviceWriter struct {
	bytes.Buffer
	withdraw func()
}

func (w *adviceWriter) Write(p []byte) (int, error) {
	n, err := w.Buffer.Write(p)
	if w.withdraw != nil {
		w.withdraw()
	}
	return n, err
}

func TestAdviseJSONSavesOnlyUnderPrintedAdmission(t *testing.T) {
	for _, withdraw := range []bool{false, true} {
		name := "unchanged"
		if withdraw {
			name = "withdrawn-at-output"
		}
		t.Run(name, func(t *testing.T) {
			cache := exhaustedAdviceCache(t)
			var stdout adviceWriter
			var stderr bytes.Buffer
			if withdraw {
				stdout.withdraw = func() { denyReader(t, "claude") }
			}
			code := run([]string{"advise", "--offline", "--json"}, nil, &stdout, &stderr)
			var view struct {
				Events []advise.Event `json:"events"`
			}
			if code != 0 || stderr.Len() != 0 || json.Unmarshal(stdout.Bytes(), &view) != nil ||
				len(view.Events) != 1 || view.Events[0].Type != advise.WindowExhausted {
				t.Fatalf("exit=%d stdout=%s stderr=%s", code, &stdout, &stderr)
			}
			armed := advise.Load(cache).Armed
			if withdraw && len(armed) != 0 {
				t.Fatal("saved a window after withdrawal")
			}
			if !withdraw && (len(armed) != 1 || armed[0].Key != view.Events[0].Key) {
				t.Fatal("did not remember the printed window")
			}
		})
	}
}
