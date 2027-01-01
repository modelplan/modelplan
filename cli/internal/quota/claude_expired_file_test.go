// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/keychain"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

const (
	expiredFileToken  = "synthetic-file-token"
	keychainFileToken = "synthetic-keychain-token"
)

// expiredFileFixture is a default Claude profile with a saved-login file, a Keychain whose reads
// are counted, and a provider where each login is its own account (#2706).
type expiredFileFixture struct {
	paths    Paths
	root     string
	reads    int             // Keychain reads
	value    []byte          // what the Keychain item holds
	status   string          // or why it cannot be read
	sent     []string        // tokens the provider received, one per request
	onUsage  func()          // runs while the usage request is open
	accounts map[string]bool // tokens the provider knows
}

func newExpiredFileFixture(t *testing.T, fileExpiry time.Time) *expiredFileFixture {
	t.Helper()
	f := &expiredFileFixture{paths: claudeTestPaths(t), accounts: map[string]bool{expiredFileToken: true, keychainFileToken: true}}
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	home, _ := os.UserHomeDir()
	f.root = filepath.Join(home, ".claude")
	if err := os.MkdirAll(f.root, 0o700); err != nil {
		t.Fatal(err)
	}
	writeClaudeCredential(t, f.root, expiredFileToken, fileExpiry)
	f.value = claudeCredentialJSON(t, keychainFileToken, claudeTestNow.Add(48*time.Hour))
	f.grant(func(g *ReaderGrant) {
		g.Profiles = []ReaderProfile{{Root: f.root}}
		g.Keychain, g.KeychainPriorGrant, g.KeychainConsent = true, true, "allowed"
		g.Credential = func(context.Context) ([]byte, string) {
			f.reads++
			if f.status != "" {
				return nil, f.status
			}
			return append([]byte(nil), f.value...), ""
		}
	})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		f.sent = append(f.sent, token)
		if !f.accounts[token] {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if r.URL.Path == "/api/oauth/profile" {
			_ = json.NewEncoder(w).Encode(map[string]any{"account": map[string]any{"uuid": "account-" + token}})
			return
		}
		if f.onUsage != nil {
			f.onUsage()
		}
		used := 20
		if token == keychainFileToken {
			used = 70
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"five_hour": map[string]any{"utilization": used}})
	}))
	old := nativeClient
	nativeClient = readerFixtureClient(t, srv, "api.anthropic.com")
	t.Cleanup(func() { srv.Close(); nativeClient = old })
	return f
}

func (f *expiredFileFixture) grant(edit func(*ReaderGrant)) {
	g := f.paths.ReaderAccess.Grants["claude"]
	edit(&g)
	f.paths.ReaderAccess.Grants["claude"] = g
}

// refresh reads at a time and returns the stored entry; the wall clock follows the read.
func (f *expiredFileFixture) refresh(t *testing.T, now time.Time) readerEntry {
	t.Helper()
	claudeClock = func() time.Time { return now }
	if err := RefreshNative(context.Background(), f.paths, now); err != nil {
		t.Fatal(err)
	}
	return f.entry(t)
}

func (f *expiredFileFixture) entry(t *testing.T) readerEntry {
	t.Helper()
	s, err := loadReaderState(f.paths.Cache, "claude")
	if err != nil || len(s.Entries) != 1 {
		t.Fatalf("Claude state: %v, %+v", err, s)
	}
	return s.Entries[0]
}

func usedPercent(e readerEntry) float64 {
	if e.Account == nil || len(e.Account.Windows) != 1 || e.Account.Windows[0].UsedPercent == nil {
		return -1
	}
	return *e.Account.Windows[0].UsedPercent
}

func requireRefreshHint(t *testing.T, e readerEntry) {
	t.Helper()
	if e.Status != "expired" || e.Notice != "Open Claude Code to refresh" || e.CredentialReadState != "" || e.ErrorCode == "not_signed_in" {
		t.Fatalf("the refresh hint is gone: %+v", e)
	}
}

func TestClaudeExpiredFileWithPermissionReadsKeychain(t *testing.T) {
	f := newExpiredFileFixture(t, claudeTestNow.Add(-time.Minute))
	file := filepath.Join(f.root, ".credentials.json")
	before, _ := os.ReadFile(file)
	e := f.refresh(t, claudeTestNow)
	if e.Status != "ok" || usedPercent(e) != 70 || f.reads != 1 {
		t.Fatalf("the current Keychain login was not read: reads=%d %+v", f.reads, e)
	}
	if strings.Join(f.sent, " ") != keychainFileToken+" "+keychainFileToken {
		t.Fatal("the expired file login was sent, or the request count changed")
	}
	if after, _ := os.ReadFile(file); string(after) != string(before) {
		t.Fatal("the reader rewrote the credentials file")
	}
	_ = filepath.WalkDir(f.paths.Cache, func(path string, d os.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			b, _ := os.ReadFile(path)
			for _, secret := range []string{expiredFileToken, keychainFileToken, "synthetic-refresh"} {
				if strings.Contains(string(b), secret) {
					t.Error("a credential was stored")
				}
			}
		}
		return nil
	})
}

func TestClaudeExpiredFileWithoutPermissionNeverTouchesKeychain(t *testing.T) {
	old := claudeKeychainPlatform
	t.Cleanup(func() { claudeKeychainPlatform = old })
	for _, state := range []string{"unset", "denied", "custom profile", "no Keychain", "revoked before the read"} {
		t.Run(state, func(t *testing.T) {
			claudeKeychainPlatform = func() bool { return state != "no Keychain" }
			f := newExpiredFileFixture(t, claudeTestNow.Add(-time.Minute))
			g := f.paths.ReaderAccess.Grants["claude"]
			switch state {
			case "unset", "denied":
				g.Keychain, g.KeychainPriorGrant, g.KeychainConsent = false, false, state
			case "no Keychain":
				g.Keychain, g.KeychainPriorGrant, g.KeychainConsent = false, false, "unset"
			case "custom profile":
				t.Setenv("CLAUDE_CONFIG_DIR", f.root)
				g.Keychain, g.KeychainPriorGrant, g.KeychainConsent = false, false, "unset"
			case "revoked before the read":
				g.StillValid = func() bool { return false }
			}
			out := collectClaudeAccount(context.Background(), nativeClient, readerContext{Paths: f.paths, Grant: g, Profile: g.Profiles[0], Now: claudeTestNow})
			if state == "custom profile" || state == "no Keychain" {
				requireRefreshHint(t, out.Entry)
			} else {
				want := rows.CodeKeychainDenied
				if state == "unset" {
					want = rows.CodeKeychainUnset
				}
				if out.Entry.Notice != rows.KeychainStep.EN || readerAttemptCode(out.Entry) != string(want) {
					t.Fatalf("expected the shared Keychain step for %s: %+v", want, out.Entry)
				}
			}
			if f.reads != 0 || len(f.sent) != 0 {
				t.Fatal("Keychain or provider reached without a live permission", f.reads, f.sent)
			}
		})
	}
}

func expiredFileBackoff(t *testing.T, choice string) (*expiredFileFixture, time.Time) {
	t.Helper()
	old := claudeKeychainPlatform
	t.Cleanup(func() { claudeKeychainPlatform = old })
	claudeKeychainPlatform = func() bool { return true }
	f := newExpiredFileFixture(t, claudeTestNow.Add(-time.Minute))
	f.grant(func(g *ReaderGrant) {
		g.Keychain, g.KeychainPriorGrant, g.KeychainConsent = false, false, choice
	})
	at := claudeTestNow
	for _, wait := range []time.Duration{0, 10 * time.Minute, 20 * time.Minute, 40 * time.Minute} {
		at = at.Add(wait)
		e := f.refresh(t, at)
		if e.LastFailure == nil || e.LastFailure.Code != "keychain_"+choice || !e.AttemptedAt.Equal(at) {
			t.Fatalf("expected expired file failure at %v: %+v", at, e)
		}
	}
	s, err := loadReaderState(f.paths.Cache, "claude")
	if err != nil || !s.NextAttemptAt.Equal(at.Add(time.Hour)) || f.reads != 0 || len(f.sent) != 0 {
		t.Fatalf("expected an hour of local backoff: %v, deadline=%v, reads=%d, requests=%d", err, s.NextAttemptAt, f.reads, len(f.sent))
	}
	return f, at
}

func TestClaudeChangedExpiredFileRetriesAtFloor(t *testing.T) {
	for _, choice := range []string{"unset", "denied"} {
		for _, mode := range []string{"automatic", "manual"} {
			t.Run(choice+"/"+mode, func(t *testing.T) {
				f, at := expiredFileBackoff(t, choice)
				f.accounts["synthetic-new-login"] = true
				writeClaudeCredential(t, f.root, "synthetic-new-login", at.Add(time.Hour))
				ctx := context.Background()
				if mode == "manual" {
					ctx = WithManualRefresh(ctx)
				}
				floor := at.Add(5 * time.Minute)
				for _, now := range []time.Time{floor.Add(-time.Second), floor} {
					claudeClock = func() time.Time { return now }
					if err := RefreshNative(ctx, f.paths, now); err != nil {
						t.Fatal(err)
					}
					if now.Before(floor) && len(f.sent) != 0 {
						t.Fatal("provider reached before the floor")
					}
				}
				e := f.entry(t)
				if e.LastFailure != nil || usedPercent(e) != 20 || f.reads != 0 || len(f.sent) != 2 {
					t.Fatalf("expected fresh quota at the floor: reads=%d, requests=%d, entry=%+v", f.reads, len(f.sent), e)
				}
			})
		}
	}
}

func TestClaudeUnchangedExpiredFileKeepsBackoff(t *testing.T) {
	for _, choice := range []string{"unset", "denied"} {
		t.Run(choice, func(t *testing.T) {
			f, at := expiredFileBackoff(t, choice)
			now := at.Add(time.Hour - time.Second)
			claudeClock = func() time.Time { return now }
			if err := RefreshNative(WithManualRefresh(context.Background()), f.paths, now); err != nil {
				t.Fatal(err)
			}
			if e := f.entry(t); !e.AttemptedAt.Equal(at) || f.reads != 0 || len(f.sent) != 0 {
				t.Fatal("manual refresh interrupted the pause")
			}
			if e := f.refresh(t, now); !e.AttemptedAt.Equal(at) || f.reads != 0 || len(f.sent) != 0 {
				t.Fatal("automatic refresh interrupted the pause")
			}
		})
	}
}

func TestClaudeValidOrMalformedFileNeverReadsKeychain(t *testing.T) {
	f := newExpiredFileFixture(t, claudeTestNow.Add(48*time.Hour))
	if e := f.refresh(t, claudeTestNow); e.Status != "ok" || usedPercent(e) != 20 || f.reads != 0 {
		t.Fatalf("a valid file led to the Keychain: reads=%d %+v", f.reads, e)
	}
	// A valid login that the provider refuses is no expired file.
	f.accounts = nil
	if e := f.refresh(t, claudeTestNow.Add(5*time.Minute)); e.Status != "expired" || f.reads != 0 {
		t.Fatalf("a refused file login led to the Keychain: reads=%d %+v", f.reads, e)
	}
	for _, body := range []string{`{`, `{}`, `{"claudeAiOauth":{"accessToken":"x"}}`, `{"claudeAiOauth":{"expiresAt":1}}`} {
		if err := os.WriteFile(filepath.Join(f.root, ".credentials.json"), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		g := f.paths.ReaderAccess.Grants["claude"]
		out := collectClaudeAccount(context.Background(), nativeClient, readerContext{Paths: f.paths, Grant: g, Profile: g.Profiles[0], Now: claudeTestNow})
		if out.Entry.Status == "ok" || f.reads != 0 {
			t.Fatalf("a malformed file switched logins: %s", body)
		}
	}
}

func TestClaudeExpiredFileKeepsRefreshHintWhenKeychainDoesNotHelp(t *testing.T) {
	for _, state := range []string{"expired item", "invalid item", "login_expired", "not_found", "denied", "canceled", "timeout", "app_required", "busy"} {
		t.Run(state, func(t *testing.T) {
			f := newExpiredFileFixture(t, claudeTestNow.Add(4*time.Minute))
			if e := f.refresh(t, claudeTestNow); usedPercent(e) != 20 {
				t.Fatalf("fixture has no earlier reading: %+v", e)
			}
			sent := len(f.sent)
			switch state {
			case "expired item":
				f.value = claudeCredentialJSON(t, keychainFileToken, claudeTestNow.Add(-time.Hour))
			case "invalid item":
				f.value = []byte("{")
			default:
				f.status = state
			}
			now := claudeTestNow.Add(5 * time.Minute)
			e := f.refresh(t, now)
			requireRefreshHint(t, e)
			if f.reads != 1 || len(f.sent) != sent {
				t.Fatal("expected one Keychain read and no request", f.reads, f.sent[sent:])
			}
			// The file account's own reading stays, with its old time and marked retained.
			var r Report
			applyManaged(&r, f.paths, "claude", now)
			if len(r.Accounts) != 1 || !r.Accounts[0].retained || !r.Accounts[0].ObservedAt.Equal(claudeTestNow) {
				t.Fatalf("a stale reading is shown as current: %+v", r.Accounts)
			}
		})
	}
}

// #2760: a temporary Keychain failure is not an expired login. It keeps the short retry and the
// retry after unlock of every other Keychain read, and recovers without the refresh hint.
func TestClaudeExpiredFileRecoversFromATemporaryKeychainFailure(t *testing.T) {
	for _, unlocked := range []bool{false, true} {
		t.Run(map[bool]string{false: "short retry", true: "unlock"}[unlocked], func(t *testing.T) {
			f := newExpiredFileFixture(t, claudeTestNow.Add(-time.Minute))
			if e := f.refresh(t, claudeTestNow); usedPercent(e) != 70 {
				t.Fatalf("fixture has no earlier reading: %+v", e)
			}
			sent, failed := len(f.sent), claudeTestNow.Add(10*time.Minute)
			f.status = "temporarily_unavailable"
			e := f.refresh(t, failed)
			if e.Status != keychainTemporary || e.CredentialReadState != keychainTemporary || e.Notice != "" || e.LastFailure == nil || e.LastFailure.Code != "keychain_temporarily_unavailable" {
				t.Fatalf("a temporary Keychain failure is not named: %+v", e)
			}
			if f.reads != 2 || len(f.sent) != sent || usedPercent(e) != 70 || e.LoginChanged {
				t.Fatalf("the failure asked the provider or dropped the last reading: reads=%d requests=%d %+v", f.reads, len(f.sent)-sent, e)
			}
			if got := ScopeRefreshOutcome(f.paths, consent.ScopeClaudeAccountUsageSavedLogin, failed); got != "recovering" {
				t.Fatalf("the failure is %q", got)
			}
			retry := failed.Add(30 * time.Second)
			if unlocked {
				retry = failed.Add(6 * time.Second)
				f.paths.UnlockedAt = failed.Add(5 * time.Second)
			} else if f.refresh(t, retry.Add(-time.Second)); f.reads != 2 {
				t.Fatal("the retry ran before its wait")
			}
			f.status = ""
			e = f.refresh(t, retry)
			if e.Status != "ok" || usedPercent(e) != 70 || f.reads != 3 || !e.Account.ObservedAt.Equal(retry) {
				t.Fatalf("the retry did not recover: reads=%d %+v", f.reads, e)
			}
			for _, token := range f.sent {
				if token != keychainFileToken {
					t.Fatal("the expired file login was sent")
				}
			}
		})
	}
}

// A retry that finds the Keychain's login expired too reports the expired login, on the ordinary wait.
func TestClaudeExpiredFileReportsExpiredAfterATemporaryKeychainFailure(t *testing.T) {
	f := newExpiredFileFixture(t, claudeTestNow.Add(-time.Minute))
	f.status = "temporarily_unavailable"
	if e := f.refresh(t, claudeTestNow); e.Status != keychainTemporary {
		t.Fatalf("a temporary Keychain failure is not named: %+v", e)
	}
	f.status, f.value = "", claudeCredentialJSON(t, keychainFileToken, claudeTestNow.Add(-time.Hour))
	at := claudeTestNow.Add(30 * time.Second)
	requireRefreshHint(t, f.refresh(t, at))
	s, err := loadReaderState(f.paths.Cache, "claude")
	if err != nil || f.reads != 2 || len(f.sent) != 0 || s.KeychainRetries != 0 || !s.NextAttemptAt.Equal(at.Add(10*time.Minute)) {
		t.Fatalf("an expired login kept the short retry: reads=%d requests=%d %v %+v", f.reads, len(f.sent), err, s)
	}
}

// A temporary failure keeps no reading of a file login that was replaced since.
func TestClaudeExpiredFileTemporaryKeychainFailureDropsAReplacedFileReading(t *testing.T) {
	f := newExpiredFileFixture(t, claudeTestNow.Add(4*time.Minute))
	if e := f.refresh(t, claudeTestNow); usedPercent(e) != 20 {
		t.Fatalf("fixture has no earlier reading: %+v", e)
	}
	writeClaudeCredential(t, f.root, "synthetic-other-token", claudeTestNow.Add(time.Minute))
	f.status = "temporarily_unavailable"
	if e := f.refresh(t, claudeTestNow.Add(5*time.Minute)); e.Status != keychainTemporary || e.Account != nil || !e.LoginChanged {
		t.Fatalf("another login's reading was kept: %+v", e)
	}
}

// The file's account and the Keychain's account share one profile entry. A reading, its plan and
// its subscription reference belong to the login that made them.
func TestClaudeExpiredFileNeverMixesTwoAccounts(t *testing.T) {
	f := newExpiredFileFixture(t, claudeTestNow.Add(4*time.Minute))
	first := f.refresh(t, claudeTestNow)
	second := f.refresh(t, claudeTestNow.Add(5*time.Minute))
	if usedPercent(first) != 20 || usedPercent(second) != 70 || second.Metadata.AccountKey == first.Metadata.AccountKey ||
		second.Account.Subscription == nil || second.Account.Subscription.Ref == first.Account.Subscription.Ref {
		t.Fatalf("two logins share cached values:\n%+v\n%+v", first, second)
	}
	// The Keychain cannot be read for a moment: its account's reading stays, not the file's.
	f.status = "timeout"
	third := f.refresh(t, claudeTestNow.Add(15*time.Minute))
	requireRefreshHint(t, third)
	if usedPercent(third) != 70 || third.LoginChanged {
		t.Fatalf("a failed Keychain read dropped the Keychain account's reading: %+v", third)
	}
	// The Keychain login is gone: its reading does not stay under the file's login.
	f.status = "not_found"
	fourth := f.refresh(t, claudeTestNow.Add(2*time.Hour))
	requireRefreshHint(t, fourth)
	if fourth.Account != nil || !fourth.LoginChanged {
		t.Fatalf("a removed Keychain login kept its reading: %+v", fourth)
	}
}

func TestClaudeExpiredFileRefusedKeychainLoginDropsTheFileReading(t *testing.T) {
	f := newExpiredFileFixture(t, claudeTestNow.Add(4*time.Minute))
	f.refresh(t, claudeTestNow)
	f.accounts = map[string]bool{expiredFileToken: true}
	e := f.refresh(t, claudeTestNow.Add(5*time.Minute))
	if e.Status != "expired" || e.Account != nil || !e.LoginChanged {
		t.Fatalf("the file account's reading was kept for the Keychain login: %+v", e)
	}
}

func TestClaudeExpiredFileReplacedDuringTheReadDiscardsTheReading(t *testing.T) {
	f := newExpiredFileFixture(t, claudeTestNow.Add(-time.Minute))
	f.onUsage = func() { writeClaudeCredential(t, f.root, "synthetic-new-token", claudeTestNow.Add(48*time.Hour)) }
	if e := f.refresh(t, claudeTestNow); e.Status == "ok" || e.Account != nil || len(f.sent) != 2 {
		t.Fatalf("a reading of the replaced login was published: %+v", e)
	}
}

// The read of an expired file's Keychain login shares the reader's deadline: no repeated refresh,
// automatic or asked for by the user, reaches the Keychain before it.
func TestClaudeExpiredFileRepeatedRefreshesReadKeychainOncePerDeadline(t *testing.T) {
	for _, status := range []string{"", "login_expired", "denied", "timeout"} {
		t.Run("keychain "+status, func(t *testing.T) {
			f := newExpiredFileFixture(t, claudeTestNow.Add(-time.Minute))
			f.status = status
			f.refresh(t, claudeTestNow)
			s, err := loadReaderState(f.paths.Cache, "claude")
			if err != nil || f.reads != 1 || !s.NextAttemptAt.After(claudeTestNow) {
				t.Fatalf("the first read set no deadline: reads=%d %v %+v", f.reads, err, s)
			}
			sent, deadline := len(f.sent), s.NextAttemptAt
			for _, at := range []time.Time{claudeTestNow, claudeTestNow.Add(time.Second), claudeTestNow.Add(4 * time.Minute), deadline.Add(-time.Second)} {
				claudeClock = func() time.Time { return at }
				for _, ctx := range []context.Context{context.Background(), WithManualRefresh(context.Background())} {
					if err := RefreshNative(ctx, f.paths, at); err != nil {
						t.Fatal(err)
					}
					if f.reads != 1 || len(f.sent) != sent {
						t.Fatalf("a refresh at %s, before %s, read again: Keychain reads=%d requests=%d", at, deadline, f.reads, len(f.sent)-sent)
					}
				}
			}
			f.refresh(t, deadline)
			if f.reads != 2 {
				t.Fatalf("the due read did not reach the Keychain: reads=%d", f.reads)
			}
		})
	}
}

// Claude Code caches model entitlements beside its own signed-in account, which need not be the
// Keychain login's: they are shown only when both are known to be the same account.
func TestClaudeKeychainReadingShowsOnlyItsOwnAccountsModels(t *testing.T) {
	const models = `"modelAccessCache":[{"apiName":"claude-synthetic","entitled":true}]`
	own := `"oauthAccount":{"accountUuid":"account-` + keychainFileToken + `"}`
	for _, tt := range []struct {
		name, config string
		off, noFile  bool
		want         string
	}{
		{"same account", "{" + own + "," + models + "}", false, false, "claude-synthetic"},
		{"same account, models first", "{" + models + "," + own + "}", false, false, "claude-synthetic"},
		{"same account, no credentials file", "{" + own + "," + models + "}", false, true, "claude-synthetic"},
		{"another account", `{"oauthAccount":{"accountUuid":"account-` + expiredFileToken + `"},` + models + "}", false, false, ""},
		{"another account, no credentials file", `{"oauthAccount":{"accountUuid":"account-` + expiredFileToken + `"},` + models + "}", false, true, ""},
		{"another organization", `{"oauthAccount":{"accountUuid":"account-` + keychainFileToken + `","organizationUuid":"other"},` + models + "}", false, false, ""},
		{"no account", "{" + models + "}", false, false, ""},
		{"unreadable account", `{"oauthAccount":7,` + models + "}", false, false, ""},
		{"identity off", "{" + own + "," + models + "}", true, false, ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f := newExpiredFileFixture(t, claudeTestNow.Add(-time.Minute))
			if tt.off {
				t.Setenv("MODELPLAN_IDENTITY", "off")
			}
			if tt.noFile {
				if err := os.Remove(filepath.Join(f.root, ".credentials.json")); err != nil {
					t.Fatal(err)
				}
			}
			file := filepath.Join(filepath.Dir(f.root), ".claude.json")
			f.grant(func(g *ReaderGrant) { g.Profiles = []ReaderProfile{{Root: f.root, AccountFile: file}} })
			write := func(config string) {
				t.Helper()
				if err := os.WriteFile(file, []byte(config), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			shown := func(now time.Time) string {
				t.Helper()
				if e := f.refresh(t, now); e.Status != "ok" || usedPercent(e) != 70 {
					t.Fatalf("the Keychain reading is affected: %+v", e)
				}
				var r Report
				applyManaged(&r, f.paths, "claude", now)
				if len(r.Accounts) != 1 {
					t.Fatalf("accounts = %+v", r.Accounts)
				}
				return strings.Join(r.Accounts[0].ReportedModels, ",")
			}
			write(tt.config)
			if got := shown(claudeTestNow); got != tt.want {
				t.Fatalf("models = %q, want %q", got, tt.want)
			}
			// Claude Code signs in to another account; the Keychain login's next read is warm.
			write(`{"oauthAccount":{"accountUuid":"someone-else"},` + models + "}")
			if got := shown(claudeTestNow.Add(5 * time.Minute)); got != "" {
				t.Fatalf("another account's models shown after a switch: %q", got)
			}
		})
	}
}

// Allow after an expired file: the earlier failure sent no request, so the read does not wait.
func TestKeychainGrantReadsAtOnceAfterExpiredFile(t *testing.T) {
	old := claudeKeychainPlatform
	t.Cleanup(func() { claudeKeychainPlatform = old })
	claudeKeychainPlatform = func() bool { return true }
	f := newExpiredFileFixture(t, claudeTestNow.Add(-time.Minute))
	f.grant(func(g *ReaderGrant) { g.Keychain = false })
	before := f.refresh(t, claudeTestNow)
	if before.Status != "expired" || before.Notice != rows.KeychainStep.EN || before.CredentialReadState != "unset" || before.ErrorCode == "not_signed_in" || f.reads != 0 || len(f.sent) != 0 {
		t.Fatalf("expected the shared Keychain step and no read: reads=%d requests=%d %+v", f.reads, len(f.sent), before)
	}
	f.grant(func(g *ReaderGrant) { g.Keychain = true })
	if err := KeychainGrantRead(context.Background(), f.paths, "claude", claudeTestNow.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if e := f.entry(t); e.Status != "ok" || usedPercent(e) != 70 || f.reads != 1 {
		t.Fatalf("Allow waited behind a local failure: reads=%d %+v", f.reads, e)
	}
	// A login the provider refused keeps the back-off.
	g := newExpiredFileFixture(t, claudeTestNow.Add(48*time.Hour))
	g.accounts = nil
	g.refresh(t, claudeTestNow)
	sent := len(g.sent)
	if err := KeychainGrantRead(context.Background(), g.paths, "claude", claudeTestNow.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if len(g.sent) != sent {
		t.Fatal("Allow bypassed a provider refusal")
	}
}

// The production constructor, as the CLI, status line and app use it: the recorded permission
// admits the read and its withdrawal ends it.
func TestProductionExpiredClaudeFileFollowsLiveKeychainPermission(t *testing.T) {
	f := newExpiredFileFixture(t, claudeTestNow.Add(-time.Minute))
	calls := 0
	old := claudeSecurity
	t.Cleanup(func() { claudeSecurity = old })
	claudeSecurity = func(context.Context, string, ...string) (keychain.ProcessResult, error) {
		calls++
		return keychain.ProcessResult{Output: f.value}, nil
	}
	productionConsent(t, "claude", true)
	cache := t.TempDir()
	stale := ProductionPaths(cache, "1.0.0")
	if err := RefreshNative(context.Background(), stale, claudeTestNow); err != nil {
		t.Fatal(err)
	}
	if calls != 1 || len(f.sent) != 2 {
		t.Fatal("the allowed Keychain login was not read", calls, len(f.sent))
	}
	if err := consent.Deny(consent.Path(), "claude", "keychain"); err != nil {
		t.Fatal(err)
	}
	// An admission captured before the withdrawal, and a fresh one after it.
	for i, p := range []Paths{stale, ProductionPaths(cache, "1.0.0")} {
		_ = RefreshNative(context.Background(), p, claudeTestNow.Add(time.Duration(i+1)*2*time.Hour))
		if calls != 1 || len(f.sent) != 2 {
			t.Fatal("a revoked permission still reached the Keychain", i, calls, len(f.sent))
		}
	}
}

// #2891: the login file is opened again after the requests, to see whether the sign-in changed.
// A permission withdrawn while the usage request was open ends the read before that.
func TestClaudeFileIsNotReopenedAfterWithdrawalDuringTheRequests(t *testing.T) {
	for name, expiry := range map[string]time.Duration{"valid file": 48 * time.Hour, "expired file": -time.Minute} {
		t.Run(name, func(t *testing.T) {
			f := newExpiredFileFixture(t, claudeTestNow.Add(expiry))
			claudeClock = func() time.Time { return claudeTestNow }
			live := true
			f.onUsage = func() { live = false }
			f.grant(func(g *ReaderGrant) { g.StillValid = func() bool { return live } })
			g := f.paths.ReaderAccess.Grants["claude"]
			out := collectClaudeAccount(context.Background(), nativeClient, readerContext{Paths: f.paths, Grant: g, Profile: g.Profiles[0], Now: claudeTestNow})
			if out.Entry.Account != nil || !out.Invalidate || out.Entry.Notice != "Claude Code access changed during the read" {
				t.Fatalf("the file was opened again after the withdrawal: %+v", out.Entry)
			}
		})
	}
}

func TestClaudeKeychainReadingSurvivesConfigRewrite(t *testing.T) {
	for _, mode := range []string{"missing", "expired"} {
		t.Run(mode, func(t *testing.T) {
			f := newExpiredFileFixture(t, claudeTestNow.Add(-time.Minute))
			if mode == "missing" {
				if err := os.Remove(filepath.Join(f.root, ".credentials.json")); err != nil {
					t.Fatal(err)
				}
			}
			config := filepath.Join(filepath.Dir(f.root), ".claude.json")
			f.grant(func(g *ReaderGrant) { g.Profiles[0].AccountFile = config })
			writeConfig := func(value string) {
				t.Helper()
				if err := os.WriteFile(config, []byte(value), 0600); err != nil {
					t.Fatal(err)
				}
			}
			writeConfig(`{"oauthAccount":{"accountUuid":"account-` + keychainFileToken + `"}}`)
			first := f.refresh(t, claudeTestNow)
			if !first.Metadata.FromKeychain || first.Account == nil || first.Account.Subscription == nil {
				t.Fatal("missing Keychain reading")
			}
			writeConfig(`{"oauthAccount":{"accountUuid":"account-` + keychainFileToken + `"},"numStartups":2}`)
			in := rows.Input{Now: claudeTestNow.Add(time.Minute)}
			AppendManagedRows(&in, f.paths)
			var report Report
			applyManaged(&report, f.paths, "claude", in.Now)
			if len(in.Accounts) != 1 || in.Accounts[0].SubscriptionRef == nil ||
				*in.Accounts[0].SubscriptionRef != first.Account.Subscription.Ref || len(in.Accounts[0].Windows) != 1 {
				t.Error("config rewrite lost the Keychain account in rows")
			}
			if len(report.Accounts) != 1 || len(report.Accounts[0].Windows) != 1 ||
				*report.Accounts[0].Windows[0].UsedPercent != 70 {
				t.Error("config rewrite lost the Keychain quota in the report")
			}
			if f.reads != 1 || len(f.sent) != 2 {
				t.Fatal("projection repeated the Keychain or provider read")
			}
		})
	}
}

func TestClaudeKeychainReadingSurvivesExpiredLoginRewrite(t *testing.T) {
	expired := claudeTestNow.Add(-time.Minute)
	f := newExpiredFileFixture(t, expired)
	config := filepath.Join(filepath.Dir(f.root), ".claude.json")
	f.grant(func(g *ReaderGrant) { g.Profiles[0].AccountFile = config })
	writeConfig := func(value string) {
		t.Helper()
		if err := os.WriteFile(config, []byte(value), 0600); err != nil {
			t.Fatal(err)
		}
	}
	writeConfig(`{"numStartups":1}`)
	first := f.refresh(t, claudeTestNow)
	if !first.Metadata.FromKeychain || usedPercent(first) != 70 {
		t.Fatal("missing initial Keychain reading")
	}
	writeConfig(`{"numStartups":20}`)
	writeClaudeCredential(t, f.root, expiredFileToken, expired)
	file := filepath.Join(f.root, ".credentials.json")
	later := claudeTestNow.Add(time.Minute)
	if err := os.Chtimes(file, later, later); err != nil {
		t.Fatal(err)
	}
	project := func() (rows.Input, Report) {
		in := rows.Input{Now: later}
		AppendManagedRows(&in, f.paths)
		var report Report
		applyManaged(&report, f.paths, "claude", later)
		return in, report
	}
	in, report := project()
	if len(in.Accounts) != 1 || len(report.Accounts) != 1 || !report.Accounts[0].ObservedAt.Equal(first.Account.ObservedAt) {
		t.Error("rewriting the expired file discarded the Keychain reading")
	}
	writeClaudeCredential(t, f.root, "synthetic-replacement-login", later.Add(time.Hour))
	in, report = project()
	if len(in.Accounts) != 0 || len(report.Accounts) != 0 {
		t.Error("a new usable file login kept the previous account")
	}
	if f.reads != 1 || len(f.sent) != 2 {
		t.Fatal("projection repeated the Keychain or provider read")
	}
}
