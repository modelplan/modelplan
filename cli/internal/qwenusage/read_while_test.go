// SPDX-License-Identifier: MIT
package qwenusage

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// A withdrawal stops the export read before the next file is opened and leaves no period.
func TestReadWhileStopsOnWithdrawal(t *testing.T) {
	t.Setenv("MODELPLAN_CACHE", t.TempDir())
	dir := t.TempDir()
	for _, day := range []string{"2026-01-01", "2026-01-02"} {
		body := `{"period":"day","value":"` + day + `","generatedAt":"2026-01-03T10:00:00Z","totals":{"outputTokens":1},"byModel":[]}`
		if err := os.WriteFile(filepath.Join(dir, "qwen-token-usage-"+day+".json"), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	asked := 0
	if r := ReadWhile(dir, time.Now(), func() bool { asked++; return true }); r.Status != "ok" || len(r.Periods) != 2 || asked != 3 {
		t.Fatal(asked, r)
	}
	for stop := 0; stop < asked; stop++ {
		n := 0
		if r := ReadWhile(dir, time.Now(), func() bool { n++; return n <= stop }); r.Status != "off" || len(r.Periods) != 0 || n != stop+1 {
			t.Errorf("withdrawn after %d checks: asked %d times, %+v", stop, n, r)
		}
	}
}
