// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// The reply shapes follow CodexBar's GeminiAPITestHelpers (f432b5218, MIT): Google answers the
// June 2026 consumer shutdown with an HTTP 200 loadCodeAssist body that lists the free tier under
// ineligibleTiers, then refuses the quota with a 403 that carries no migration wording. Every
// value is synthetic.
func geminiShutdownListing(currentTier, paidTier string) string {
	body := map[string]any{
		"cloudaicompanionProject": "synthetic-project-001",
		"ineligibleTiers": []map[string]any{{
			"reasonCode":    "UNSUPPORTED_CLIENT",
			"reasonMessage": "This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products",
			"tierId":        "free-tier",
		}},
	}
	if currentTier != "" {
		body["currentTier"] = map[string]any{"id": currentTier}
	}
	if paidTier != "" {
		body["paidTier"] = map[string]any{"name": paidTier}
	}
	b, _ := json.Marshal(body)
	return string(b)
}

const geminiSubscriptionRequired = `{"error":{"code":403,"message":"You do not have a valid license of this product. Please contact your administrator to request a license. (#3501)","status":"PERMISSION_DENIED","details":[{"@type":"type.googleapis.com/google.rpc.ErrorInfo","reason":"SUBSCRIPTION_REQUIRED","domain":"cloudaicompanion.googleapis.com"}]}}`

const geminiShutdownError = `{"error":{"code":403,"message":"IneligibleTierError / UNSUPPORTED_CLIENT: This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products.","status":"PERMISSION_DENIED"}}`

type geminiTierReplies struct {
	assist string
	quota  int // HTTP status of retrieveUserQuota
	calls  []string
}

func geminiTierServer(t *testing.T, replies *geminiTierReplies) {
	t.Helper()
	quota, err := os.ReadFile(filepath.Join("testdata", "gemini", "quota.json"))
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		replies.calls = append(replies.calls, r.URL.Path)
		switch r.URL.Path {
		case "/v1internal:loadCodeAssist":
			_, _ = w.Write([]byte(replies.assist))
		case "/v1internal:retrieveUserQuota":
			if replies.quota != http.StatusOK {
				w.WriteHeader(replies.quota)
				_, _ = w.Write([]byte(geminiSubscriptionRequired))
				return
			}
			_, _ = w.Write(quota)
		case "/token":
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(geminiShutdownError))
		default:
			t.Error("unexpected endpoint " + r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	oldClient := nativeClient
	nativeClient = readerFixtureClient(t, srv, "cloudcode-pa.googleapis.com", "oauth2.googleapis.com")
	t.Cleanup(func() { srv.Close(); nativeClient = oldClient })
}

// geminiHostedLogin rewrites the synthetic login's ID token with a Workspace hd claim.
func geminiHostedLogin(t *testing.T, p Paths) {
	t.Helper()
	claims, _ := json.Marshal(map[string]any{"iss": "https://accounts.google.com", "sub": "synthetic-google-subject", "hd": "example.com", "exp": geminiNow.Add(48 * time.Hour).Unix()})
	credential, _ := json.Marshal(map[string]any{"access_token": "synthetic-google-access", "expiry_date": geminiNow.Add(48 * time.Hour).UnixMilli(), "id_token": "e30." + base64.RawURLEncoding.EncodeToString(claims) + ".synthetic-signature"})
	root := p.ReaderAccess.Grants["gemini"].Profiles[0].Root
	if err := os.WriteFile(filepath.Join(root, "oauth_creds.json"), credential, 0o600); err != nil {
		t.Fatal(err)
	}
}

func geminiTierEntry(t *testing.T, p Paths, at time.Time) readerEntry {
	t.Helper()
	if err := RefreshNative(context.Background(), p, at); err != nil {
		t.Fatal(err)
	}
	s, _ := loadReaderState(p.Cache, "gemini")
	return s.Entries[0]
}

func geminiShutdownNamed(e readerEntry) bool {
	return e.Status == "unavailable" && e.ErrorCode == "unsupported_client" && e.Notice == geminiConsumerTierNotice
}

// CodexBar f432b5218 makeCodeAssistStatus and fetchViaAPI: a licensed tier, a named paid tier and a
// hosted account keep their quota although Google lists an ineligible consumer tier.
func TestGeminiIneligibleListingKeepsCoveredAccounts(t *testing.T) {
	for _, tc := range []struct {
		name, tier, paid string
		hosted           bool
	}{
		{name: "standard tier", tier: "standard-tier"},
		{name: "named paid tier", tier: "free-tier", paid: "Synthetic Paid Plan"},
		{name: "hosted account", tier: "free-tier", hosted: true},
		// The listing alone does not end a reading: only the quota refusal does.
		{name: "free tier whose quota still answers", tier: "free-tier"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := geminiTestPaths(t)
			if tc.hosted {
				geminiHostedLogin(t, p)
			}
			replies := &geminiTierReplies{assist: geminiShutdownListing(tc.tier, tc.paid), quota: http.StatusOK}
			geminiTierServer(t, replies)
			e := geminiTierEntry(t, p, geminiNow)
			if e.Status != "ok" || e.Account == nil || len(e.Account.Windows) != 2 || len(replies.calls) != 2 {
				t.Fatalf("covered account lost its quota: %+v calls %v", e, replies.calls)
			}
		})
	}
}

func TestGeminiIneligibleListingNamesTheShutdown(t *testing.T) {
	for _, tc := range []struct {
		name, tier string
		calls      int
	}{
		{name: "no current tier", calls: 1},
		{name: "free tier refused at the quota", tier: "free-tier", calls: 2},
		{name: "legacy tier refused at the quota", tier: "legacy-tier", calls: 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := geminiTestPaths(t)
			replies := &geminiTierReplies{assist: geminiShutdownListing(tc.tier, ""), quota: http.StatusForbidden}
			geminiTierServer(t, replies)
			e := geminiTierEntry(t, p, geminiNow)
			if !geminiShutdownNamed(e) || e.Account != nil || len(replies.calls) != tc.calls {
				t.Fatalf("shutdown not named: %+v calls %v", e, replies.calls)
			}
		})
	}
}

// A covered account's quota 403 stays a plain refusal, and a paid account with no current tier is
// an unsupported shape here, never the consumer shutdown.
func TestGeminiCoveredAccountsAreNeverCalledShutDown(t *testing.T) {
	for _, tc := range []struct {
		name, tier, paid, status, code string
		hosted                         bool
	}{
		{name: "standard tier refused", tier: "standard-tier", status: "denied", code: "http_403"},
		{name: "paid tier refused", tier: "free-tier", paid: "Synthetic Paid Plan", status: "denied", code: "http_403"},
		{name: "hosted account refused", tier: "free-tier", hosted: true, status: "denied", code: "http_403"},
		{name: "paid tier without current tier", paid: "Synthetic Paid Plan", status: "unavailable", code: "schema_changed"},
		{name: "hosted account without current tier", hosted: true, status: "unavailable", code: "schema_changed"},
		// CodexBar names the shutdown only without a tier ID; an unknown ID fails closed here.
		{name: "unknown current tier", tier: "synthetic-tier", status: "unavailable", code: "schema_changed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := geminiTestPaths(t)
			if tc.hosted {
				geminiHostedLogin(t, p)
			}
			replies := &geminiTierReplies{assist: geminiShutdownListing(tc.tier, tc.paid), quota: http.StatusForbidden}
			geminiTierServer(t, replies)
			e := geminiTierEntry(t, p, geminiNow)
			if e.Status != tc.status || e.ErrorCode != tc.code || e.Notice == geminiConsumerTierNotice {
				t.Fatalf("%+v calls %v", e, replies.calls)
			}
		})
	}
}

// A warm read asks for the quota only, so the listing from the cold read still decides its 403.
func TestGeminiWarmQuotaRefusalKeepsTheListing(t *testing.T) {
	p := geminiTestPaths(t)
	replies := &geminiTierReplies{assist: geminiShutdownListing("free-tier", ""), quota: http.StatusOK}
	geminiTierServer(t, replies)
	if e := geminiTierEntry(t, p, geminiNow); e.Status != "ok" {
		t.Fatalf("cold read %+v calls %v", e, replies.calls)
	}
	replies.quota = http.StatusForbidden
	e := geminiTierEntry(t, p, geminiNow.Add(5*time.Minute))
	if !geminiShutdownNamed(e) || len(replies.calls) != 3 {
		t.Fatalf("warm refusal %+v calls %v", e, replies.calls)
	}
}

// CodexBar f432b5218 refreshAccessToken: the token endpoint can carry the shutdown signal too.
func TestGeminiRefreshRefusalNamesTheShutdown(t *testing.T) {
	p := geminiTestPaths(t)
	g := p.ReaderAccess.Grants["gemini"]
	g.TokenRefresh = true
	p.ReaderAccess.Grants["gemini"] = g
	geminiExpiredLogin(t, p)
	geminiTokens.Lock()
	geminiTokens.values = map[string]geminiToken{}
	geminiTokens.Unlock()
	replies := &geminiTierReplies{}
	geminiTierServer(t, replies)
	e := geminiTierEntry(t, p, geminiNow)
	if !geminiShutdownNamed(e) || len(replies.calls) != 1 {
		t.Fatalf("refresh refusal %+v calls %v", e, replies.calls)
	}
	assertGeminiCachePrivate(t, p.Cache)
}
