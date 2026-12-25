package quota

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestManagedAdaptiveCadence(t *testing.T) {
	p := claudeTestPaths(t)
	old := claudeAccountReader.Managed
	calls := 0
	claudeAccountReader.Managed = func(_ context.Context, _ *http.Client, r readerContext) readerOutcome {
		calls++
		return readerOutcome{Entry: readerEntry{Status: "ok", Account: &Account{Source: "claude-code", ObservedAt: r.Now, Windows: []Window{}}}}
	}
	t.Cleanup(func() { claudeAccountReader.Managed = old })
	// The only signal here is the number read at 0; the interval grows with its age (#3166).
	for _, c := range []struct{ at, wait int }{{0, 5}, {30, 5}, {60, 15}, {240, 30}} {
		now := claudeTestNow.Add(time.Duration(c.at) * time.Minute)
		if err := RefreshNative(context.Background(), p, now); err != nil {
			t.Fatal(err)
		}
		s, _ := loadReaderState(p.Cache, "claude")
		if !s.NextAttemptAt.Equal(now.Add(readerFloor)) {
			t.Fatal("the stored deadline holds more than the floor")
		}
		due := now.Add(time.Duration(c.wait) * time.Minute)
		if NativeDue(p, due.Add(-time.Second)) || !NativeDue(p, due) {
			t.Fatalf("read at +%dm: not due exactly %d minutes later", c.at, c.wait)
		}
	}
	if calls != 4 {
		t.Fatal(calls)
	}
}
func TestManagedProfilesShareBudgetAndDeduplicateNewest(t *testing.T) {
	p := claudeTestPaths(t)
	g := p.ReaderAccess.Grants["claude"]
	g.Profiles = append(g.Profiles, ReaderProfile{Root: filepath.Join(t.TempDir(), "other-account")})
	p.ReaderAccess.Grants["claude"] = g
	old := claudeAccountReader.Managed
	calls := 0
	claudeAccountReader.Managed = func(_ context.Context, _ *http.Client, r readerContext) readerOutcome {
		calls++
		return readerOutcome{Entry: readerEntry{Status: "ok", Account: &Account{Source: "claude-code", ObservedAt: r.Now, Windows: []Window{}, Subscription: &Binding{Ref: "synthetic-common-subscription", Status: "verified"}}}}
	}
	t.Cleanup(func() { claudeAccountReader.Managed = old })
	for _, at := range []int{0, 1, 4, 5} {
		if err := RefreshNative(context.Background(), p, claudeTestNow.Add(time.Duration(at)*time.Minute)); err != nil {
			t.Fatal(err)
		}
	}
	if calls != 2 {
		t.Fatal("accounts bypassed shared five minute floor")
	}
	report := Report{}
	applyManaged(&report, p, "claude", claudeTestNow.Add(6*time.Minute))
	if len(report.Accounts) != 1 || !report.Accounts[0].ObservedAt.Equal(claudeTestNow.Add(5*time.Minute)) {
		t.Fatal("duplicate subscription or older capture selected")
	}
	b, err := os.ReadFile(readerPath(p.Cache, "claude"))
	if err != nil {
		t.Fatal(err)
	}
	for _, profile := range g.Profiles {
		if strings.Contains(string(b), profile.Root) {
			t.Fatal("profile path persisted")
		}
	}
}
func TestManagedRevocationDiscardsInFlightResult(t *testing.T) {
	p := claudeTestPaths(t)
	g := p.ReaderAccess.Grants["claude"]
	allowed := true
	g.StillValid = func() bool { return allowed }
	p.ReaderAccess.Grants["claude"] = g
	old := claudeAccountReader.Managed
	claudeAccountReader.Managed = func(_ context.Context, _ *http.Client, r readerContext) readerOutcome {
		allowed = false
		return readerOutcome{Entry: readerEntry{Status: "ok", Account: &Account{Source: "claude-code", ObservedAt: r.Now}}}
	}
	t.Cleanup(func() { claudeAccountReader.Managed = old })
	if err := RefreshNative(context.Background(), p, claudeTestNow); err == nil {
		t.Fatal("revoked read published")
	}
	s, _ := loadReaderState(p.Cache, "claude")
	if len(s.Entries) != 0 || s.NextAttemptAt.Before(claudeTestNow.Add(5*time.Minute)) {
		t.Fatal("revocation discarded reservation or published result")
	}
}

func TestManagedXSubscriptionConsentRetry(t *testing.T) {
	for _, tc := range []struct {
		name, provider string
		sent           bool
	}{
		{name: "cursor_unsent", provider: "cursor"},
		{name: "grok_unsent", provider: "grok"},
		{name: "cursor_sent", provider: "cursor", sent: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var p Paths
			var now time.Time
			if tc.provider == "cursor" {
				p, _ = cursorAdmittedPaths(t)
				now = cursorNow
			} else {
				p = grokTestPaths(t)
				now = grokNow
			}

			ctx := context.Background()
			valid := true
			grant := p.ReaderAccess.Grants[tc.provider]
			grant.StillValid = func() bool { return valid }
			p.ReaderAccess.Grants[tc.provider] = grant
			reader := nativeReaders[tc.provider]
			managed, client := reader.Managed, nativeClient
			t.Cleanup(func() { reader.Managed, nativeClient = managed, client })
			if !tc.sent {
				reader.Managed = func(ctx context.Context, c *http.Client, r readerContext) readerOutcome {
					if xSubscriptionDue(p.Cache, tc.provider, now) {
						t.Fatal("shared floor must be reserved before credential I/O")
					}
					valid = false
					return managed(ctx, c, r)
				}
			}
			requests := 0
			nativeClient = &http.Client{Transport: productionTransport(func(req *http.Request) (*http.Response, error) {
				requests++
				if tc.sent && requests == 1 {
					valid = false
				}
				var fixture string
				switch req.URL.Path {
				case "/api/dashboard/get-plan-info":
					fixture = "cursor/merged-plan.json"
				case "/aiserver.v1.DashboardService/GetCurrentPeriodUsage":
					fixture = "cursor/period-usage.json"
				case "/v1/billing":
					fixture = "grok-quota/unified.json"
				case "/v1/models":
					return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("[]"))}, nil
				default:
					t.Fatalf("unexpected request path %q", req.URL.Path)
				}
				body, err := os.ReadFile(filepath.Join("testdata", fixture))
				if err != nil {
					return nil, err
				}
				return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(bytes.NewReader(body))}, nil
			})}

			if err := RefreshNative(ctx, p, now); err == nil || !strings.Contains(err.Error(), "consent changed") {
				t.Fatalf("first read should be discarded after consent changed, got %v", err)
			}
			firstRequests := 0
			if tc.sent {
				firstRequests = 1
			}
			if requests != firstRequests {
				t.Fatalf("discarded read forwarded %d requests, want %d", requests, firstRequests)
			}

			reader.Managed = managed
			grant.Generation += "-current"
			grant.StillValid = func() bool { return true }
			p.ReaderAccess.Grants[tc.provider] = grant
			retryAt := now.Add(time.Second)
			if err := RefreshNative(ctx, p, retryAt); err != nil {
				t.Fatal(err)
			}
			if tc.sent {
				// Check the other provider's shared floor independently of the provider attempt.
				if requests != firstRequests || xSubscriptionDue(p.Cache, "grok", now.Add(5*time.Minute-time.Second)) {
					t.Fatal("a forwarded Cursor request must keep the Cursor/Grok floor")
				}
				if err := RefreshNative(ctx, p, now.Add(5*time.Minute)); err != nil {
					t.Fatal(err)
				}
			}
			if requests != firstRequests+2 {
				t.Fatalf("retry forwarded %d requests, want %d", requests-firstRequests, 2)
			}
		})
	}
}
