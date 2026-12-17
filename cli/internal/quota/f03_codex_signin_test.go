package quota

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// F03: a Codex wallet is carried across a transient failure on its original clock, but a
// definitive "sign-in required" answer from the runtime withdraws it, even when the local
// login generation did not change.
func authFailingCodex(t *testing.T) string {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "codex")
	script := `#!/bin/sh
[ "$1" = app-server ] || exit 2
while IFS= read -r line; do
  case "$line" in
    *'"id":1,'*) echo '{"id":1,"result":{"userAgent":"x"}}' ;;
    *'"method":"account/read"'*) echo '{"id":3,"result":{"account":{"type":"chatgpt","email":"Someone@Example.com","planType":"pro"},"requiresOpenaiAuth":true}}' ;;
    *'"method":"account/rateLimits/read"'*) echo '{"id":2,"error":{"code":-32600,"message":"codex account authentication required to read rate limits"}}' ;;
  esac
done
`
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return bin
}

func TestF03CodexNotSignedInWithdrawsWalletButTransientFailureKeepsIt(t *testing.T) {
	for _, tc := range []struct {
		name     string
		bin      func(*testing.T) string
		wantKept bool
	}{
		{"transient", failingCodex, true},
		{"not_signed_in", authFailingCodex, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			isolateHome(t)
			cache := t.TempDir()
			walletAt := acctNow.Add(23 * time.Hour)
			good, _ := fakeCodex(t, acctResponse)
			if err := RefreshCodexAccount(context.Background(), cache, good, acctNow); err != nil {
				t.Fatal(err)
			}
			balanceOnly := `{"rateLimitsByLimitId":{"codex":{"limitId":"codex","planType":"pro","credits":{"hasCredits":true,"unlimited":false,"balance":"37.5"}}}}`
			balanceRead, _ := fakeCodex(t, balanceOnly)
			if err := RefreshCodexAccount(context.Background(), cache, balanceRead, walletAt); err != nil {
				t.Fatal(err)
			}
			failedAt := acctNow.Add(24 * time.Hour)
			if err := RefreshCodexAccount(context.Background(), cache, tc.bin(t), failedAt); err == nil {
				t.Fatal("a failing Codex reported success")
			}
			// A second failure must not bring the wallet back from the retained copy.
			failedAgain := failedAt.Add(time.Hour)
			if err := RefreshCodexAccount(context.Background(), cache, tc.bin(t), failedAgain); err == nil {
				t.Fatal("a failing Codex reported success")
			}
			var report Report
			applyAccount(&report, cache, failedAgain)
			kept := len(report.Accounts) == 1 && report.Accounts[0].Credits != nil &&
				report.Accounts[0].Credits.Balance != nil && *report.Accounts[0].Credits.Balance == 37.5
			if kept != tc.wantKept {
				t.Fatalf("wallet kept=%v, want %v: %+v", kept, tc.wantKept, report.Accounts)
			}
			if tc.wantKept && !report.Accounts[0].Credits.ObservedAt.Equal(walletAt) {
				t.Fatalf("transient failure renewed the wallet clock: %v", report.Accounts[0].Credits.ObservedAt)
			}
		})
	}
}
