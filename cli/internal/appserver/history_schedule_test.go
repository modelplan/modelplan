// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/localusage"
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

// #3191: a read the engine starts by itself holds the engine's own next read, not one a client asks for.
// The U14 harness asks for the local scopes in a new session, right after the engine has read them.
func TestEngineHistoryReadDoesNotHoldAClient(t *testing.T) {
	for _, test := range []struct {
		tool, scope string
		add         func(t *testing.T, home string, n int, at time.Time)
	}{
		{"cursor", consent.ScopeCursorLocalHistory, func(t *testing.T, home string, n int, at time.Time) {
			path := filepath.Join(home, ".cursor/token-usage/usage.jsonl")
			if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
				t.Fatal(err)
			}
			f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
			if err != nil {
				t.Fatal(err)
			}
			defer f.Close()
			if _, err := fmt.Fprintf(f, `{"event":"stop","ts":%q,"conversation_id":"synthetic","generation_id":"turn-%d","model":"synthetic-model","tokens_present":true,"total_tokens":12}`+"\n", at.Format(time.RFC3339), n); err != nil {
				t.Fatal(err)
			}
		}},
		{"antigravity", consent.ScopeAntigravityLocalHistory, func(t *testing.T, home string, n int, at time.Time) {
			path := filepath.Join(home, ".gemini/antigravity/conversations", fmt.Sprintf("conversation-%d.db", n))
			if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
				t.Fatal(err)
			}
			writeAntigravityConversation(t, path, at)
		}},
	} {
		t.Run(test.tool, func(t *testing.T) {
			testenv.IsolateHome(t)
			t.Setenv("MODELPLAN_READERS", "automatic")
			t.Setenv("MODELPLAN_HISTORY", "")
			home, err := os.UserHomeDir()
			if err != nil {
				t.Fatal(err)
			}
			if _, err := consent.EnsureStore(consent.Path()); err != nil {
				t.Fatal(err)
			}
			if err := consent.Change(consent.Path(), func(s *consent.State) error {
				s.Scopes[test.scope] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			cache := t.TempDir()
			paths := func(admission consent.Admission) quota.Paths {
				return quota.ProductionPathsWithAdmission(cache, "1.0.0", admission)
			}
			observed := func() time.Time {
				_, access := localusage.ProductionHistoryAccess(home, test.tool, false)
				return localusage.ReadHistoryCache(cache, test.tool, access, time.Now()).ObservedAt
			}
			// session is one run of the engine: its own schedule, and read reports each finished read.
			session := func() (*RefreshScheduler, chan struct{}) {
				backend, err := NewSharedBackend(SharedConfig{
					Detect: func() detect.Report {
						return detect.Report{Tools: []detect.Tool{{Entry: detect.Entry{ProviderID: test.tool, ReaderID: "native:" + test.tool, Preferred: "native"}, Detected: true}}}
					},
					Paths:   paths,
					Cleanup: func(string, bool, consent.EraseGuard) error { return nil },
				})
				if err != nil {
					t.Fatal(err)
				}
				read := make(chan struct{}, 8)
				scheduler := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths,
					Run: func(ctx context.Context, p quota.Paths, scope string, now time.Time) error {
						if scope != test.scope {
							return nil
						}
						err := quota.ExecuteScopeRefresh(ctx, p, scope, now)
						read <- struct{}{}
						return err
					},
				})
				t.Cleanup(scheduler.Close)
				scheduler.StartAutomatic()
				return scheduler, read
			}
			finished := func(read chan struct{}, step string) {
				t.Helper()
				select {
				case <-read:
				case <-time.After(20 * time.Second):
					t.Fatalf("%s: no read", step)
				}
			}
			ask := func(s *RefreshScheduler) *wire.RefreshDisabledReason {
				t.Helper()
				scheduled, _, err := s.Request(context.Background(), wire.RefreshRequestParams{Scopes: []string{test.scope}})
				if err != nil || len(scheduled) != 1 {
					t.Fatalf("refresh request: %+v %v", scheduled, err)
				}
				return scheduled[0].DisabledReason
			}
			first, second := time.Now().Add(-2*time.Hour).UTC().Truncate(time.Second), time.Now().Add(-time.Hour).UTC().Truncate(time.Second)

			test.add(t, home, 1, first)
			engine, read := session()
			finished(read, "the engine's own read")
			engine.Close()
			if got := observed(); !got.Equal(first) {
				t.Fatalf("the engine read up to %v, want %v", got, first)
			}

			test.add(t, home, 2, second)
			engine, read = session()
			// The next session plans its own read for later: the engine keeps its five minutes.
			for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(10 * time.Millisecond) {
				engine.mu.Lock()
				_, planned := engine.pending[test.scope]
				engine.mu.Unlock()
				if planned {
					break
				}
				if time.Now().After(deadline) {
					t.Fatal("the second session planned no read")
				}
			}
			if got := observed(); !got.Equal(first) {
				t.Fatalf("the engine read again inside its floor, up to %v", got)
			}
			if reason := ask(engine); reason != nil {
				t.Fatalf("the engine's own read holds the client's: %s", *reason)
			}
			finished(read, "the asked read")
			if got := observed(); !got.Equal(second) {
				t.Fatalf("the asked read reached %v, want %v", got, second)
			}
			// It reports from inside; a request before its end joins it (#3344). Its slot is free, or queued again for later, once it is over.
			for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(time.Millisecond) {
				engine.mu.Lock()
				_, busy := engine.pending[test.scope]
				_, queued := engine.scheduled[test.scope]
				engine.mu.Unlock()
				if !busy || queued {
					break
				}
				if time.Now().After(deadline) {
					t.Fatal("the asked read never ended")
				}
			}
			// The asked read has its own five minutes.
			if reason := ask(engine); reason == nil || *reason != wire.RefreshCooldown {
				t.Fatalf("a second request right away: %v", reason)
			}
		})
	}
}
