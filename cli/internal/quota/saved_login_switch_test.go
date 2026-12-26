// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/readers"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

func switchFixture(t *testing.T, provider string) (Paths, time.Time, func()) {
	t.Helper()
	mode, hits := "ok", 0
	var paths []string
	switch provider {
	case "claude":
		p := claudeTestPaths(t)
		status := 200
		claudeTestServer(t, &status, &paths)
		return p, claudeTestNow, func() {
			writeClaudeCredential(t, p.ReaderAccess.Grants[provider].Profiles[0].Root, "synthetic-other-login", claudeTestNow.Add(24*time.Hour))
		}
	case "cursor":
		p, token := cursorAdmittedPaths(t)
		cursorPeriodServer(t, token, &mode, &paths)
		return p, cursorNow, func() {
			cursorDB(t, syntheticCursorToken("synthetic-other-user", cursorNow.Add(24*time.Hour)), false)
		}
	case "gemini":
		p := geminiTestPaths(t)
		geminiServer(t, &mode, &paths)
		return p, geminiNow, func() {
			file := filepath.Join(p.ReaderAccess.Grants[provider].Profiles[0].Root, "oauth_creds.json")
			if err := os.WriteFile(file, []byte(`{"access_token":"synthetic-other-login","expiry_date":`+fmt.Sprint(geminiNow.Add(24*time.Hour).UnixMilli())+`}`), 0600); err != nil {
				t.Fatal(err)
			}
		}
	case "grok":
		p := grokTestPaths(t)
		grokTestServer(t, &mode, &hits)
		return p, grokNow, func() {
			writeGrokAuth(t, p.ReaderAccess.Grants[provider].Profiles[0].Root, grokAuth{Key: "synthetic-other-login", Mode: "oidc", User: "synthetic-other-user", Issuer: "https://auth.x.ai", Client: grokDefaultClient, Expires: grokNow.Add(24 * time.Hour).Format(time.RFC3339)})
		}
	case "kimi":
		p, token := kimiLoginTestPaths(t)
		kimiLoginServer(t, token, &mode, &hits)
		return p, kimiNow, func() {
			file := kimiLoginFiles(p.ReaderAccess.Grants[provider].Profiles[0])[0]
			if err := os.WriteFile(file, []byte(fmt.Sprintf(`{"access_token":"synthetic-other-login","expires_at":%d}`, kimiNow.Add(24*time.Hour).Unix())), 0600); err != nil {
				t.Fatal(err)
			}
		}
	}
	t.Fatal("unknown fixture")
	return Paths{}, time.Time{}, nil
}

func TestSavedLoginSwitchBeforeRestart(t *testing.T) {
	for _, provider := range []string{"claude", "cursor", "gemini", "grok", "kimi"} {
		t.Run(provider, func(t *testing.T) {
			p, now, replace := switchFixture(t, provider)
			if err := RefreshNative(context.Background(), p, now); err != nil {
				t.Fatal(err)
			}
			project := func() (rows.Input, Report) {
				in := rows.Input{Now: now.Add(time.Minute)}
				AppendManagedRows(&in, p)
				var report Report
				applyManaged(&report, p, provider, in.Now)
				return in, report
			}
			before, report := project()
			if len(before.Accounts) != 1 || before.Accounts[0].SubscriptionRef == nil || len(report.Accounts) != 1 {
				t.Fatal("missing first account")
			}
			replace()
			p.ReaderAccess = &ReaderAccess{Grants: map[string]ReaderGrant{provider: p.ReaderAccess.Grants[provider]}}
			after, report := project()
			if len(after.Accounts) != 0 || len(report.Accounts) != 0 {
				t.Errorf("old figures after restart in rows=%d report=%d", len(after.Accounts), len(report.Accounts))
			}
		})
	}
}

func TestReportOmitsInactiveClaudeProfiles(t *testing.T) {
	p, now, _ := switchFixture(t, "claude")
	if err := RefreshNative(context.Background(), p, now); err != nil {
		t.Fatal(err)
	}
	g := p.ReaderAccess.Grants["claude"]
	g.Profiles = []ReaderProfile{{Root: t.TempDir()}}
	p.ReaderAccess.Grants["claude"] = g
	var report Report
	applyNative(&report, p, now.Add(time.Minute))
	if len(report.Accounts) != 0 {
		t.Fatal("CLI listed the inactive profile")
	}
}

func onFixtureReply(path string, action func()) {
	next := nativeClient.Transport
	nativeClient.Transport = readerFixtureRoundTripper(func(req *http.Request) (*http.Response, error) {
		resp, err := next.RoundTrip(req)
		if err == nil && req.URL.Path == path {
			action()
		}
		return resp, err
	})
}

func TestSavedLoginSwitchDuringModels(t *testing.T) {
	for provider, path := range map[string]string{"kimi": "/coding/v1/models", "grok": "/v1/models"} {
		t.Run(provider, func(t *testing.T) {
			p, now, replace := switchFixture(t, provider)
			switched := false
			onFixtureReply(path, func() {
				replace()
				switched = true
			})
			if err := RefreshNative(context.Background(), p, now); err != nil {
				t.Fatal(err)
			}
			s, err := loadReaderState(p.Cache, provider)
			if err != nil || !switched || len(s.Entries) != 1 {
				t.Fatal("model lookup did not finish")
			}
			if e := s.Entries[0]; e.Account != nil || len(e.ReportedModels) != 0 || !e.LoginChanged {
				t.Fatal("published the old login after the model lookup")
			}
		})
	}
}

func TestCursorRecheckAfterWithdrawal(t *testing.T) {
	p, now, _ := switchFixture(t, "cursor")
	g := p.ReaderAccess.Grants["cursor"]
	allowed := true
	g.StillValid = func() bool { return allowed }
	onFixtureReply("/aiserver.v1.DashboardService/GetCurrentPeriodUsage", func() {
		cursorDB(t, syntheticCursorToken("synthetic-cursor-account", cursorNow.Add(72*time.Hour)), false)
		allowed = false
	})
	ctx := readers.WithLiveAdmission(context.Background(), g.StillValid)
	out := collectCursorAccount(ctx, nativeClient, readerContext{Paths: p, Profile: g.Profiles[0], Grant: g, Now: now})
	if allowed || out.Entry.ErrorCode != "consent_required" || out.Entry.Account != nil {
		t.Fatal("a changed store was rechecked after withdrawal")
	}
}

func TestGeminiWithdrawalDuringRenewal(t *testing.T) {
	p := geminiTestPaths(t)
	geminiExpiredLogin(t, p)
	mode := "ok"
	var paths []string
	geminiRefreshServer(t, &mode, &paths)
	allowed := true
	g := p.ReaderAccess.Grants["gemini"]
	g.TokenRefresh = true
	g.StillValid = func() bool { return allowed }
	p.ReaderAccess.Grants["gemini"] = g
	onFixtureReply("/token", func() { allowed = false })
	if err := refreshManaged(context.Background(), p, "gemini", geminiNow); err == nil || allowed || len(paths) != 1 {
		t.Fatal("renewal was not interrupted by withdrawal")
	}
	geminiTokens.Lock()
	defer geminiTokens.Unlock()
	if len(geminiTokens.values) != 0 {
		t.Fatal("withdrawn renewal left a credential in memory")
	}
}
