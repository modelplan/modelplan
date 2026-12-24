// SPDX-License-Identifier: MIT
package quota

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/klauspost/compress/zstd"
)

// A compressed rollout says where its thread came from exactly as the plain one does, so the
// history import leaves out the same background threads; a damaged one has no known origin.
func TestThreadOriginReadsZstdRollouts(t *testing.T) {
	home := t.TempDir()
	t.Setenv("CODEX_HOME", home)
	dir := filepath.Join(home, "sessions", "2026", "12")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	enc, err := zstd.NewWriter(nil)
	if err != nil {
		t.Fatal(err)
	}
	write := func(name string, b []byte) string {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, b, 0o600); err != nil {
			t.Fatal(err)
		}
		return p
	}
	for source, isBackground := range map[string]bool{`"cli"`: false, `{"subagent":"review"}`: true} {
		line := []byte(`{"type":"session_meta","payload":{"source":` + source + `}}` + "\n")
		plain, packed := ThreadOrigin(write("rollout-a.jsonl", line)), ThreadOrigin(write("rollout-a.jsonl.zst", enc.EncodeAll(line, nil)))
		if packed == "" || packed != plain || Background(packed, "") != isBackground {
			t.Errorf("source %s: plain %q, compressed %q, want background %v", source, plain, packed, isBackground)
		}
	}
	if got := ThreadOrigin(write("rollout-bad.jsonl.zst", []byte("not zstd"))); got != "" {
		t.Errorf("damaged rollout: origin %q", got)
	}
}
