// SPDX-License-Identifier: MIT
package quota

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"golang.org/x/sys/unix"

	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

func TestHistoryClearDoesNotOpenSources(t *testing.T) {
	for _, tool := range []string{"zai", "opencodego"} {
		t.Run(tool, func(t *testing.T) {
			testenv.IsolateHome(t)
			home, cache := t.TempDir(), t.TempDir()
			t.Setenv("CLAUDE_CONFIG_DIR", home)
			path := filepath.Join(home, "usage.db")
			t.Setenv("MODELPLAN_ZCODE_DB", path)
			t.Setenv("MODELPLAN_OPENCODE_DB", path)
			now := time.Now().UTC()
			seedPerfLedger(t, cache, now.Add(-time.Hour))
			db := zcodeBatchDB(t, path, "old", 1, now.Add(-time.Minute))
			if _, err := db.Exec(`CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, data TEXT);
				INSERT INTO session_message VALUES ('first','s','assistant','{}')`); err != nil {
				t.Fatal(err)
			}
			observe := speed.ObserveZCode
			if tool == "opencodego" {
				observe = speed.ObserveOpenCode
			}
			if err := observe(cache, home, speed.Ingest{}, now); err != nil {
				t.Fatal(err)
			}
			if _, err := db.Exec(`INSERT INTO model_usage SELECT 'second', session_id, model_id, started_at, completed_at, output_tokens FROM model_usage;
				INSERT INTO session_message VALUES ('second','s','assistant','{}')`); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(speed.Path(cache), []byte(`{"schemaVersion":1,"files":{"legacy":{"offset":1}}}`), 0600); err != nil {
				t.Fatal(err)
			}
			fd, err := unix.InotifyInit1(unix.IN_NONBLOCK | unix.IN_CLOEXEC)
			if err != nil {
				t.Fatal(err)
			}
			defer unix.Close(fd)
			for _, target := range []string{path, filepath.Join(home, "sessions"), filepath.Join(home, "projects")} {
				if target != path {
					if err := os.Mkdir(target, 0700); err != nil {
						t.Fatal(err)
					}
				}
				if _, err := unix.InotifyAddWatch(fd, target, unix.IN_OPEN); err != nil {
					t.Fatal(err)
				}
			}
			if err := EraseScope(Paths{Cache: cache, CodexHome: home}, tool+".local_history", false); err != nil {
				t.Fatal(err)
			}
			if n, err := unix.Read(fd, make([]byte, 4096)); err != unix.EAGAIN {
				t.Errorf("source open events during withdrawal: %d bytes, %v", n, err)
			}
			if got := speed.LoadCleared(cache).DBRows[tool]; got != 1 {
				t.Errorf("cached row = %d, want 1", got)
			}
		})
	}
}
