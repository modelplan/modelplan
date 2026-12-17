package quota

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

func TestDiscardedReadReleasesSharedBudgets(t *testing.T) {
	for _, provider := range []string{"cursor", "grok", "kimi"} {
		t.Run(provider, func(t *testing.T) {
			for _, exit := range []string{"before dispatch", "restore expired record", "provider wait", "newer reservation"} {
				t.Run(exit, func(t *testing.T) {
					p := claudeTestPaths(t)
					now := claudeTestNow
					path := xSubscriptionPath(p.Cache)
					if provider == "kimi" {
						path = kimiBudgetPath(p.Cache)
					}

					var prior []byte
					if exit == "restore expired record" {
						if err := writeReadBudget(path, readBudget{SchemaVersion: 1, NextAttemptAt: now.Add(-time.Minute)}); err != nil {
							t.Fatal(err)
						}
						var err error
						prior, err = os.ReadFile(path)
						if err != nil {
							t.Fatal(err)
						}
						released := now.Add(-time.Minute)
						if err := writeReaderAttempt(p.Cache, provider, readerAttempt{
							SchemaVersion: 1, NextAttemptAt: released, ReleasedAt: &released,
						}); err != nil {
							t.Fatal(err)
						}
					}
					n := nativeReaders[provider]
					old := n.Managed
					t.Cleanup(func() { n.Managed = old })
					allowed := true
					calls := 0
					n.Managed = func(_ context.Context, _ *http.Client, r readerContext) readerOutcome {
						calls++
						allowed = false
						if exit == "provider wait" {
							return readerOutcome{Entry: readerEntry{Status: "error", ErrorCode: "http_429"}, RetryAfter: r.Now.Add(time.Hour)}
						}
						return readerOutcome{Entry: readerEntry{Status: "error", ErrorCode: "consent_required"}}
					}
					g := p.ReaderAccess.Grants["claude"]
					g.StillValid = func() bool {
						if exit != "provider wait" && allowed {
							if budget, _, err := readReadBudget(path); err == nil && budget.NextAttemptAt.After(now) {
								allowed = false
								if exit == "newer reservation" {
									if _, err := reserveReadBudget(path, now.Add(5*time.Minute)); err != nil {
										t.Fatal(err)
									}
								}
							}
						}
						return allowed
					}
					p.ReaderAccess.Grants[provider] = g
					if err := refreshManaged(context.Background(), p, provider, now); err == nil {
						t.Fatal("discarded read reported success")
					}

					wantCalls := 0
					if exit == "provider wait" {
						wantCalls = 1
					}
					if calls != wantCalls {
						t.Fatalf("started %d reads, want %d", calls, wantCalls)
					}
					if exit == "before dispatch" {
						if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
							t.Errorf("discarded read left a shared budget: %v", err)
						}
						if !readerAttemptDue(p.Cache, provider, now) || !xSubscriptionDue(p.Cache, "cursor", now) ||
							!xSubscriptionDue(p.Cache, "grok", now) || !n.budgetDue(p.Cache, now) {
							t.Error("a discarded read still blocks a retry")
						}
					} else if exit == "restore expired record" {
						got, err := os.ReadFile(path)
						if err != nil || !bytes.Equal(got, prior) || !readerAttemptDue(p.Cache, provider, now) {
							t.Errorf("previous budget was not restored: %s (%v)", got, err)
						}
					} else if (provider == "kimi" && n.budgetDue(p.Cache, now)) ||
						(provider != "kimi" && xSubscriptionDue(p.Cache, provider, now)) {
						t.Error("a provider wait or a newer reservation was cleared")
					}
				})
			}
		})
	}
	t.Run("kimi API key", func(t *testing.T) {
		for _, sent := range []bool{false, true} {
			name := "before dispatch"
			if sent {
				name = "provider wait"
			}
			t.Run(name, func(t *testing.T) {
				isolateHome(t)
				p := nativePaths(t)
				t.Setenv("KIMI_CODE_API_KEY", "synthetic-key")
				if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "kimi", Backend: BackendNative, Enabled: true}); err != nil {
					t.Fatal(err)
				}
				var requests atomic.Int32
				changed := func() {
					d529Set(t, []string{consent.ScopeKimiAccountUsageAPIKey, consent.ScopeKiroRuntimeUsage}, nil)
				}
				d529Set(t, []string{consent.ScopeKimiAccountUsageAPIKey}, nil)
				srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
					requests.Add(1)
					if sent {
						changed()
					}
					w.Header().Set("Retry-After", "3600")
					w.WriteHeader(http.StatusTooManyRequests)
				}))
				t.Cleanup(srv.Close)
				client := nativeClient
				nativeClient = readerFixtureClient(t, srv, "api.kimi.com")
				t.Cleanup(func() { nativeClient = client })
				if !sent {
					fetch := kimiReader.Fetch
					kimiReader.Fetch = func(ctx context.Context, c *http.Client, region, key string, now time.Time) codexbarEntry {
						changed()
						return fetch(ctx, c, region, key, now)
					}
					t.Cleanup(func() { kimiReader.Fetch = fetch })
				}
				if err := RefreshNative(context.Background(), p, kimiNow); err == nil {
					t.Fatal("discarded API-key read reported success")
				}
				if !sent {
					if got := requests.Load(); got != 0 {
						t.Fatalf("sent %d requests after the grant changed", got)
					}
					for _, path := range []string{kimiBudgetPath(p.Cache), readerAttemptPath(p.Cache, "kimi")} {
						if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
							t.Errorf("discarded read left %s: %v", path, err)
						}
					}
				} else if requests.Load() != 1 || kimiBudgetDue(p.Cache, kimiNow.Add(59*time.Minute)) ||
					readerAttemptDue(p.Cache, "kimi", kimiNow.Add(59*time.Minute)) {
					t.Error("discarded result lost the provider's Retry-After")
				}
			})
		}
	})

}

// These fixtures set the same files an older process might have left without a reservation ID.
func reserveXSubscription(cache, _ string, now time.Time) error {
	return writeReadBudget(xSubscriptionPath(cache), readBudget{SchemaVersion: 1, NextAttemptAt: now.Add(5 * time.Minute).UTC()})
}

func kimiBudgetDue(cache string, now time.Time) bool {
	return readBudgetDue(kimiBudgetPath(cache), now)
}

func kimiReserve(cache string, now time.Time) error {
	return kimiFinish(cache, now.Add(5*time.Minute))
}

func kimiFinish(cache string, next time.Time) error {
	return writeReadBudget(kimiBudgetPath(cache), readBudget{SchemaVersion: 1, NextAttemptAt: next.UTC()})
}
