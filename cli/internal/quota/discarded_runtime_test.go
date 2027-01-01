package quota

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

func TestUnsentRuntimeReadRestoresAttempt(t *testing.T) {
	t.Run("Codex", func(t *testing.T) {
		isolateHome(t)
		p := nativePaths(t)
		d529Set(t, []string{consent.ScopeCodexRuntimeUsage}, nil)
		if err := refreshCodexAccount(context.Background(), p, func(context.Context) string {
			d529Set(t, nil, []string{consent.ScopeCodexRuntimeUsage})
			return ""
		}, claudeTestNow); !errors.Is(err, errCodexLaunchRevoked) {
			t.Fatalf("wanted a stopped launch, got %v", err)
		}
		assertNoRuntimeCheckpoint(t, readerAttemptPath(p.Cache, "codex"))
	})

	for _, provider := range []string{"copilot", "antigravity", "zai"} {
		t.Run(provider, func(t *testing.T) {
			isolateHome(t)
			cache := t.TempDir()
			stillValid := true
			valid := func() bool { return stillValid }
			publishCheckpoint := func(write func() error) error {
				err := write()
				stillValid = false
				return err
			}
			ctx := context.Background()
			switch provider {
			case "copilot":
				ctx = WithCopilotAccess(ctx, CopilotAccess{Allowed: true, StillValid: valid, Publish: publishCheckpoint})
				collectCopilot(ctx, nil, cache, claudeTestNow)
				assertNoRuntimeCheckpoint(t, copilotStatePath(cache))
				if _, ok := copilotAttempts.Load(cache); ok {
					t.Error("left an in-memory Copilot reservation")
				}
			case "antigravity":
				ctx = WithAntigravityAccess(ctx, AntigravityAccess{Allowed: true, StillValid: valid, Publish: publishCheckpoint})
				collectAntigravity(ctx, nil, cache, claudeTestNow)
				assertNoRuntimeCheckpoint(t, antigravityStatePath(cache))
				if _, ok := antigravityAttempts.Load(cache); ok {
					t.Error("left an in-memory Antigravity reservation")
				}
			case "zai":
				ctx = WithZaiConfigAccess(ctx, ZaiConfigAccess{Allowed: true, StillValid: valid, Publish: publishCheckpoint})
				collectZaiConfig(ctx, nil, cache, claudeTestNow)
				assertNoRuntimeCheckpoint(t, zaiConfigStatePath(cache))
				assertNoRuntimeCheckpoint(t, readerAttemptPath(cache, provider))
				if _, ok := zaiConfigAttempts.Load(cache); ok {
					t.Error("left an in-memory configured Z.ai reservation")
				}
			}
			if stillValid {
				t.Fatal("the read never wrote its checkpoint")
			}
		})
	}
}

func assertNoRuntimeCheckpoint(t *testing.T, path string) {
	t.Helper()
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("discarded read left %s: %v", path, err)
	}
}

func TestRuntimeReadDeadlineKeepsTimeoutReason(t *testing.T) {
	for _, provider := range []string{"copilot", "antigravity", "zai"} {
		t.Run(provider, func(t *testing.T) {
			isolateHome(t)
			cache := t.TempDir()
			ctx, cancel := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
			defer cancel()

			var got nativeCacheEntry
			switch provider {
			case "copilot":
				ctx = WithCopilotAccess(ctx, CopilotAccess{Allowed: true})
				got = collectCopilot(ctx, nil, cache, claudeTestNow)
			case "antigravity":
				ctx = WithAntigravityAccess(ctx, AntigravityAccess{Allowed: true})
				got = collectAntigravity(ctx, nil, cache, claudeTestNow)
			case "zai":
				ctx = WithZaiConfigAccess(ctx, ZaiConfigAccess{Allowed: true})
				got = collectZaiConfig(ctx, nil, cache, claudeTestNow)
			}
			if got.Status != "error" || got.ErrorCode != "timeout" {
				t.Fatalf("expired context with valid consent: status=%q code=%q", got.Status, got.ErrorCode)
			}
		})
	}
}
