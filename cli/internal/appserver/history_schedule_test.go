// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// historyProtoField and historyProtoBytes build the few protobuf fields of a handwritten
// Antigravity record (no installed tool, real conversation or account).
func historyProtoVarint(out []byte, v uint64) []byte {
	for v >= 0x80 {
		out = append(out, byte(v)|0x80)
		v >>= 7
	}
	return append(out, byte(v))
}

func historyProtoField(out []byte, n, v uint64) []byte {
	return historyProtoVarint(historyProtoVarint(out, n<<3), v)
}

func historyProtoBytes(out []byte, n uint64, b []byte) []byte {
	return append(historyProtoVarint(historyProtoVarint(out, n<<3|2), uint64(len(b))), b...)
}

func writeAntigravityConversation(t *testing.T, path string, at time.Time) {
	t.Helper()
	usage := historyProtoField(historyProtoField(nil, 2, 120), 3, 40)
	chat := historyProtoBytes(nil, 4, usage)
	chat = historyProtoBytes(chat, 9, historyProtoBytes(nil, 4, historyProtoField(nil, 1, uint64(at.Unix()))))
	chat = historyProtoBytes(chat, 19, []byte("Gemini 3 Pro"))
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec("CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB NOT NULL)"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("INSERT INTO gen_metadata VALUES (0, ?)", historyProtoBytes(nil, 1, chat)); err != nil {
		t.Fatal(err)
	}
}

// #3191: a conversation folder is there when Antigravity's history is allowed. The engine's own
// schedule must start the read at once and the row must reach an end: records, none in the range,
// or a named failure. It must not stay "stale" (the app's "Waiting for local history").
func TestAllowedHistoryIsReadAtOnce(t *testing.T) {
	for _, test := range []struct {
		name  string
		write func(t *testing.T, path string)
		ends  []string
	}{
		{"records", func(t *testing.T, path string) { writeAntigravityConversation(t, path, time.Now().Add(-time.Hour)) }, []string{"not_counted"}},
		{"none in range", func(t *testing.T, path string) { writeAntigravityConversation(t, path, time.Now().AddDate(0, 0, -60)) }, []string{"empty"}},
		{"unreadable", func(t *testing.T, path string) {
			if err := os.WriteFile(path, []byte("not a database"), 0o600); err != nil {
				t.Fatal(err)
			}
		}, []string{"denied", "not_supported_yet"}},
	} {
		t.Run(test.name, func(t *testing.T) {
			testenv.IsolateHome(t)
			t.Setenv("MODELPLAN_READERS", "automatic")
			t.Setenv("MODELPLAN_HISTORY", "")
			home, err := os.UserHomeDir()
			if err != nil {
				t.Fatal(err)
			}
			conversations := filepath.Join(home, ".gemini/antigravity/conversations")
			if err := os.MkdirAll(conversations, 0o700); err != nil {
				t.Fatal(err)
			}
			test.write(t, filepath.Join(conversations, "conversation.db"))
			state, err := consent.EnsureStore(consent.Path())
			if err != nil {
				t.Fatal(err)
			}
			cache := t.TempDir()
			paths := func(admission consent.Admission) quota.Paths {
				return quota.ProductionPathsWithAdmission(cache, "1.0.0", admission)
			}
			var scheduler *RefreshScheduler
			backend, err := NewSharedBackend(SharedConfig{
				Detect: func() detect.Report {
					return detect.Report{Tools: []detect.Tool{{Entry: detect.Entry{ProviderID: "antigravity", ReaderID: "native:antigravity", Preferred: "native"}, Detected: true}}}
				},
				Paths:   paths,
				Cleanup: func(string, bool, consent.EraseGuard) error { return nil },
				// The hook the engine wires (cmd/modelplan/app_server.go).
				Granted: func() {
					if scheduler != nil {
						scheduler.ReadGrantedHistory()
					}
				},
			})
			if err != nil {
				t.Fatal(err)
			}
			read := make(chan struct{}, 8)
			idle := make(chan struct{}, 1)
			scheduler = NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths,
				Run: func(ctx context.Context, p quota.Paths, scope string, now time.Time) error {
					if scope != consent.ScopeAntigravityLocalHistory {
						return nil
					}
					err := quota.ExecuteScopeRefresh(ctx, p, scope, now)
					read <- struct{}{}
					return err
				},
				parked: func(isIdle bool) {
					if isIdle {
						select {
						case idle <- struct{}{}:
						default:
						}
					}
				},
			})
			defer scheduler.Close()
			scheduler.StartAutomatic()
			select {
			case <-idle:
			case <-time.After(10 * time.Second):
				t.Fatal("the first pass did not finish")
			}
			select {
			case <-read:
				t.Fatal("history was read before it was allowed")
			default:
			}
			if _, err := backend.Grant(context.Background(), wire.ConsentGrantParams{RequestID: "history", ExpectStoreEpoch: state.StoreEpoch,
				ExpectGeneration: state.Generation, TextVersion: consent.TextVersion, Allow: []string{consent.ScopeAntigravityLocalHistory}}); err != nil {
				t.Fatal(err)
			}
			// Well under the minute between two passes: the grant itself starts the read.
			select {
			case <-read:
			case <-time.After(20 * time.Second):
				t.Fatal("the allowed history was never read")
			}
			view, err := backend.Get(context.Background())
			if err != nil {
				t.Fatal(err)
			}
			got := ""
			for _, row := range view.Projection.Rows {
				if row.ID == "antigravity" {
					got = row.LocalUsage
				}
			}
			if !slices.Contains(test.ends, got) {
				t.Fatalf("the row ends in %q, want one of %v", got, test.ends)
			}
		})
	}
}
