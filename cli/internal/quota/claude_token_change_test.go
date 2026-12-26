package quota

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

const claudeRenewedToken = "synthetic-renewed-token"

// claudeSwitch answers like the provider while the saved login changes from one token to another.
type claudeSwitch struct {
	paths         Paths
	profile       string // what the provider says about the renewed token's owner; "" fails
	usageStatus   int
	usage         string
	onUsage       func()
	requests      []string // "<path> <token>"
	first, reread time.Time
}

func claudeProfileJSON(account, org string) string {
	b, _ := json.Marshal(map[string]any{"account": map[string]any{"uuid": account}, "organization": map[string]any{"uuid": org}})
	return string(b)
}

func newClaudeSwitch(t *testing.T, p Paths) *claudeSwitch {
	t.Helper()
	f := &claudeSwitch{paths: p, usageStatus: http.StatusOK, usage: `{"five_hour":{"utilization":20,"resets_at":"2026-10-27T16:00:00Z"}}`,
		first: claudeTestNow, reread: claudeTestNow.Add(5 * time.Minute)}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		f.requests = append(f.requests, r.URL.Path+" "+token)
		if r.URL.Path == "/api/oauth/profile" {
			body := claudeProfileJSON("synthetic-account-001", "synthetic-org-001")
			if token == claudeRenewedToken {
				body = f.profile
			}
			if body == "" {
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			_, _ = w.Write([]byte(body))
			return
		}
		if f.onUsage != nil {
			f.onUsage()
		}
		w.WriteHeader(f.usageStatus)
		_, _ = w.Write([]byte(f.usage))
	}))
	old := nativeClient
	nativeClient = readerFixtureClient(t, srv, "api.anthropic.com")
	t.Cleanup(func() { srv.Close(); nativeClient = old })
	return f
}

// read refreshes at a time and returns the stored entry and what the card is built from.
func (f *claudeSwitch) read(t *testing.T, now time.Time) (readerEntry, rows.Input) {
	t.Helper()
	claudeClock = func() time.Time { return now }
	if err := RefreshNative(context.Background(), f.paths, now); err != nil {
		t.Fatal(err)
	}
	s, err := loadReaderState(f.paths.Cache, "claude")
	if err != nil || len(s.Entries) != 1 {
		t.Fatalf("Claude state: %v, %+v", err, s)
	}
	in := rows.Input{Now: now}
	AppendManagedRows(&in, f.paths)
	return s.Entries[0], in
}

func requireClaudeCard(t *testing.T, in rows.Input, used float64, observedAt time.Time) {
	t.Helper()
	if len(in.Accounts) != 1 || len(in.Accounts[0].Windows) != 1 {
		t.Fatalf("the card lost its numbers: %+v", in.Accounts)
	}
	w := in.Accounts[0].Windows[0]
	if w.RemainingPercent == nil || *w.RemainingPercent != 100-used || w.ObservedAt == nil || !w.ObservedAt.Equal(observedAt) {
		t.Fatalf("the card shows another reading: %+v", w)
	}
}

// #3220: a token renewal followed by a failed usage read keeps the last reading when the profile has
// just proven the same account and organization, still dated as the old reading it is.
func TestClaudeRenewedTokenOfTheProvenAccountKeepsItsReading(t *testing.T) {
	for name, failure := range map[string]struct {
		status int
		body   string
	}{
		"rate limited":  {http.StatusTooManyRequests, ""},
		"server error":  {http.StatusBadGateway, ""},
		"unknown shape": {http.StatusOK, `{"limits":[{"kind":"new_pool","percent":70}]}`},
	} {
		t.Run(name, func(t *testing.T) {
			f := newClaudeSwitch(t, claudeTestPaths(t))
			root := f.paths.ReaderAccess.Grants["claude"].Profiles[0].Root
			_, in := f.read(t, f.first)
			requireClaudeCard(t, in, 20, f.first)

			writeClaudeCredential(t, root, claudeRenewedToken, claudeTestNow.Add(48*time.Hour))
			good := f.usage
			f.profile = claudeProfileJSON("synthetic-account-001", "synthetic-org-001")
			f.usageStatus, f.usage = failure.status, failure.body
			e, in := f.read(t, f.reread)
			if e.Status == "ok" || e.LastFailure == nil || e.LoginChanged {
				t.Fatalf("the failed read was not recorded as one of the same login: %+v", e)
			}
			requireClaudeCard(t, in, 20, f.first)

			// The proof holds for the renewed token: a second failure asks for no profile, so a
			// failing profile cannot take the reading away.
			f.profile, f.requests = "", nil
			_, in = f.read(t, f.reread.Add(2*time.Hour))
			if !slices.Equal(f.requests, []string{"/api/oauth/usage " + claudeRenewedToken}) {
				t.Fatalf("requests after the proof: %q", f.requests)
			}
			requireClaudeCard(t, in, 20, f.first)

			f.usageStatus, f.usage = http.StatusOK, strings.Replace(good, "20,", "35,", 1)
			at := f.reread.Add(3 * time.Hour)
			e, in = f.read(t, at)
			if e.Status != "ok" {
				t.Fatalf("the reader did not recover: %+v", e)
			}
			requireClaudeCard(t, in, 35, at)
			assertClaudeCachePrivate(t, f.paths.Cache)
		})
	}
}

func TestClaudeRenewedTokenKeepsWeeklyOnlyWithinTheSamePlan(t *testing.T) {
	for _, plan := range []string{"Max", "Pro"} {
		t.Run("Pro to "+plan, func(t *testing.T) {
			f := newClaudeSwitch(t, claudeTestPaths(t))
			root := f.paths.ReaderAccess.Grants["claude"].Profiles[0].Root
			expiry := f.first.Add(48 * time.Hour)
			writeLogin := func(token, plan string) {
				t.Helper()
				login := claudeCredentialJSON(t, token, expiry)
				login = bytes.Replace(login, []byte(`"max"`), []byte(`"`+strings.ToLower(plan)+`"`), 1)
				if err := os.WriteFile(filepath.Join(root, ".credentials.json"), login, 0o600); err != nil {
					t.Fatal(err)
				}
			}
			writeLogin("synthetic-access-token", "Pro")
			f.usage = `{"five_hour":{"utilization":20,"resets_at":"2026-10-27T16:00:00Z"},"seven_day":{"utilization":40,"resets_at":"2026-10-30T12:00:00Z"}}`
			e, in := f.read(t, f.first)
			if e.Account == nil || e.Account.Plan != "Pro" || len(in.Accounts) != 1 || len(in.Accounts[0].Windows) != 2 {
				t.Fatalf("expected both Pro windows: %+v", in.Accounts)
			}

			writeLogin(claudeRenewedToken, plan)
			f.profile = claudeProfileJSON("synthetic-account-001", "synthetic-org-001")
			f.usageStatus, f.usage = http.StatusBadGateway, ""
			e, _ = f.read(t, f.reread)
			if e.LastFailure == nil || e.LoginChanged || e.Metadata.Plan != plan || e.Account == nil || e.Account.Plan != "Pro" || len(e.Account.Windows) != 2 {
				t.Fatalf("expected the proven login to keep the Pro reading: %+v", e)
			}

			at := f.reread.Add(2 * time.Hour)
			f.usageStatus = http.StatusOK
			f.usage = `{"five_hour":{"utilization":35,"resets_at":"2026-10-27T16:00:00Z"}}`
			e, in = f.read(t, at)
			if e.Status != "ok" || e.Account == nil || e.Account.Plan != plan {
				t.Fatalf("expected a fresh %s reading: %+v", plan, e)
			}
			if plan == "Max" {
				if len(e.Account.Windows) != 1 {
					t.Fatalf("the Max reading retained the Pro weekly window: %+v", e.Account.Windows)
				}
				requireClaudeCard(t, in, 35, at)
				return
			}
			if len(in.Accounts) != 1 || len(in.Accounts[0].Windows) != 2 {
				t.Fatalf("expected both windows after renewing Pro: %+v", in.Accounts)
			}
			weekly := in.Accounts[0].Windows[1]
			if weekly.Kind != "weekly" || weekly.RemainingPercent == nil || *weekly.RemainingPercent != 60 ||
				weekly.ResetsAt == nil || !weekly.ResetsAt.Equal(f.first.Add(72*time.Hour)) {
				t.Fatalf("expected the original weekly percentage and reset: %+v", weekly)
			}
		})
	}
}

// Anything short of that proof drops the reading: it may belong to someone else.
func TestClaudeChangedTokenWithoutProofDropsTheReading(t *testing.T) {
	for name, tt := range map[string]struct {
		profile string
		replace bool
	}{
		"another account":             {profile: claudeProfileJSON("synthetic-account-002", "synthetic-org-001")},
		"another organization":        {profile: claudeProfileJSON("synthetic-account-001", "synthetic-org-002")},
		"organization not named":      {profile: claudeProfileJSON("synthetic-account-001", "")},
		"account not named":           {profile: claudeProfileJSON("", "synthetic-org-001")},
		"profile failed":              {},
		"login replaced in the usage": {profile: claudeProfileJSON("synthetic-account-001", "synthetic-org-001"), replace: true},
	} {
		t.Run(name, func(t *testing.T) {
			f := newClaudeSwitch(t, claudeTestPaths(t))
			root := f.paths.ReaderAccess.Grants["claude"].Profiles[0].Root
			_, in := f.read(t, f.first)
			requireClaudeCard(t, in, 20, f.first)

			writeClaudeCredential(t, root, claudeRenewedToken, claudeTestNow.Add(48*time.Hour))
			f.profile, f.usageStatus = tt.profile, http.StatusTooManyRequests
			if tt.replace {
				f.onUsage = func() {
					writeClaudeCredential(t, root, "synthetic-third-token", claudeTestNow.Add(48*time.Hour))
				}
			}
			e, in := f.read(t, f.reread)
			if e.Account != nil || e.Metadata != (readerMetadata{}) || !e.LoginChanged || len(in.Accounts) != 0 {
				t.Fatalf("an unproven login kept the reading: %+v, %+v", e, in.Accounts)
			}
		})
	}
}

// The renewed login may be in the Keychain while the file still holds the expired one (#2706).
func TestClaudeRenewedKeychainLoginOfTheProvenAccountKeepsItsReading(t *testing.T) {
	k := newExpiredFileFixture(t, claudeTestNow.Add(4*time.Minute))
	k.value = claudeCredentialJSON(t, claudeRenewedToken, claudeTestNow.Add(48*time.Hour))
	f := newClaudeSwitch(t, k.paths)
	f.read(t, f.first)
	f.profile, f.usageStatus = claudeProfileJSON("synthetic-account-001", "synthetic-org-001"), http.StatusBadGateway
	e, in := f.read(t, f.reread)
	if e.LoginChanged || !e.Metadata.FromKeychain {
		t.Fatalf("the reading is not bound to the proven Keychain login: %+v", e)
	}
	requireClaudeCard(t, in, 20, f.first)
	// The Keychain item is gone: only the file's old login is left, and nothing proves it now.
	k.status = "not_found"
	if e, in = f.read(t, f.reread.Add(2*time.Hour)); e.Account != nil || !e.LoginChanged || len(in.Accounts) != 0 {
		t.Fatalf("a removed Keychain login kept its reading: %+v", e)
	}
}
