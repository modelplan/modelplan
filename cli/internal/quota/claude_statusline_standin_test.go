// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// Issue #3232: after a failed login read, a status-line reading of the same account that is newer
// than the retained login reading stands in for it (Pulse ClaudeCodeUsageService.fetch). The login
// reading stays first in every other case.

type standIn struct {
	t        *testing.T
	p        Paths
	status   int
	requests []string
}

func newStandIn(t *testing.T) *standIn {
	t.Helper()
	s := &standIn{t: t, p: claudeTestPaths(t), status: 200}
	t.Setenv("MODELPLAN_HISTORY", "off")
	// The app establishes the consent store before the first read.
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	claudeTestServer(t, &s.status, &s.requests, fmt.Sprintf(`{"five_hour":{"utilization":20,"resets_at":%q},"seven_day":{"utilization":40,"resets_at":%q}}`,
		claudeTestNow.Add(5*time.Hour).Format(time.RFC3339), claudeTestNow.Add(72*time.Hour).Format(time.RFC3339)))
	return s
}

// at is an instant relative to the first login read.
func (s *standIn) at(d time.Duration) time.Time { return claudeTestNow.Add(d) }

// login is one saved-login read answered with the given HTTP status.
func (s *standIn) login(d time.Duration, status int) {
	s.t.Helper()
	s.status = status
	claudeClock = func() time.Time { return s.at(d) }
	before := len(s.requests)
	if err := RefreshNative(context.Background(), s.p, s.at(d)); err != nil && status == 200 {
		s.t.Fatal(err)
	}
	if len(s.requests) == before {
		s.t.Fatalf("the read at %s sent no request", d)
	}
}

// statusLine is one render of the Claude Code status line.
func (s *standIn) statusLine(d time.Duration, endpoint string) {
	s.t.Helper()
	raw, _ := json.Marshal(map[string]any{"session_id": "synthetic-session", "model": map[string]string{"id": "synthetic-model"}, "rate_limits": map[string]any{
		"five_hour": map[string]any{"used_percentage": 55, "resets_at": s.at(5 * time.Hour).Unix()},
		"seven_day": map[string]any{"used_percentage": 60, "resets_at": s.at(72 * time.Hour).Unix()},
	}})
	var in StatuslineInput
	if err := json.Unmarshal(raw, &in); err != nil {
		s.t.Fatal(err)
	}
	in.Endpoint = endpoint
	if err := RecordClaudeCode(s.p.Cache, in, s.at(d)); err != nil {
		s.t.Fatal(err)
	}
}

// signedIn rewrites the account Claude Code names as signed in.
func (s *standIn) signedIn(account string) {
	s.t.Helper()
	file := s.p.ReaderAccess.Grants["claude"].Profiles[0].AccountFile
	if err := os.WriteFile(file, []byte(`{"oauthAccount":{"accountUuid":"`+account+`","organizationUuid":"synthetic-org-001"}}`), 0o600); err != nil {
		s.t.Fatal(err)
	}
}

// shown checks the one Claude reading of the report and of the app's row: its five-hour share and
// its own time.
func (s *standIn) shown(look time.Duration, used float64, observed time.Duration) (Account, rows.Account) {
	s.t.Helper()
	before := len(s.requests)
	report := ReadPermitted(s.p, s.at(look))
	var accounts []Account
	for _, a := range report.Accounts {
		if a.Source == "claude-code" {
			accounts = append(accounts, a)
		}
	}
	if len(accounts) != 1 {
		s.t.Fatalf("report accounts = %+v", report.Accounts)
	}
	a := accounts[0]
	five := -1.0
	for _, w := range a.Windows {
		if w.Kind == "five_hour" && w.UsedPercent != nil {
			five = *w.UsedPercent
			if !w.ObservedAt.Equal(s.at(observed)) {
				s.t.Errorf("report window time = %s, want %s", w.ObservedAt, s.at(observed))
			}
		}
	}
	if five != used || !a.ObservedAt.Equal(s.at(observed)) {
		s.t.Errorf("report shows %v%% of %s, want %v%% of %s", five, a.ObservedAt, used, s.at(observed))
	}

	in := rows.Input{Now: s.at(look), ConsentGeneration: 1,
		Catalogue: []rows.CatalogueEntry{{ToolID: "claude", Detected: true, ReaderExists: true}},
		Consents:  []rows.ConsentRecord{{ToolID: "claude", Generation: 1, State: rows.ConsentAllowed}}}
	// The app server's order (SharedBackend.buildView).
	AppendManagedRows(&in, s.p)
	AppendReportRows(&in, report, false)
	var row []rows.Account
	for _, r := range rows.Build(in).Rows {
		if r.ID == "claude" {
			row = r.Accounts
		}
	}
	if len(row) != 1 {
		s.t.Fatalf("row accounts = %+v", row)
	}
	left := -1.0
	for _, w := range row[0].Windows {
		if w.DurationSeconds != nil && *w.DurationSeconds == 5*3600 && w.RemainingPercent != nil {
			left = *w.RemainingPercent
		}
	}
	if left != 100-used || row[0].ObservedAt == nil || !row[0].ObservedAt.Equal(s.at(observed)) {
		s.t.Errorf("row shows %v%% left of %v, want %v%% left of %s", left, row[0].ObservedAt, 100-used, s.at(observed))
	}
	if len(s.requests) != before {
		s.t.Errorf("looking sent requests: %v", s.requests[before:])
	}
	return a, row[0]
}

func TestIssue3232NewerStatusLineStandsInAfterFailedLoginRead(t *testing.T) {
	s := newStandIn(t)
	s.login(0, 200)
	login, loginRow := s.shown(time.Minute, 20, 0)
	s.statusLine(10*time.Minute, "")
	// The login read has not failed: it stays first, however new the status line is.
	s.shown(11*time.Minute, 20, 0)

	s.login(40*time.Minute, 500)
	a, row := s.shown(41*time.Minute, 55, 10*time.Minute)
	if a.Subscription == nil || login.Subscription == nil || a.Subscription.Ref != login.Subscription.Ref || a.Plan != login.Plan || a.Plan == "" {
		t.Errorf("the stand-in changed the subscription or plan: %+v %q, login %+v %q", a.Subscription, a.Plan, login.Subscription, login.Plan)
	}
	if row.SubscriptionRef == nil || loginRow.SubscriptionRef == nil || *row.SubscriptionRef != *loginRow.SubscriptionRef {
		t.Errorf("the stand-in changed the row's subscription: %v, login %v", row.SubscriptionRef, loginRow.SubscriptionRef)
	}
	if row.LastFailure == nil {
		t.Error("the row hides that the login read failed")
	}

	s.login(4*time.Hour, 200)
	s.shown(4*time.Hour+time.Minute, 20, 4*time.Hour)
}

func TestIssue3232RetainedLoginReadingStays(t *testing.T) {
	for name, arrange := range map[string]func(*standIn){
		"an older status line": func(s *standIn) {
			s.statusLine(-10*time.Minute, "")
			s.login(0, 200)
		},
		"another account's status line": func(s *standIn) {
			s.login(0, 200)
			s.signedIn("synthetic-account-002")
			s.statusLine(10*time.Minute, "")
		},
		"a status line on a custom endpoint": func(s *standIn) {
			s.login(0, 200)
			s.statusLine(10*time.Minute, "https://proxy.example.invalid")
		},
		"local history refused": func(s *standIn) {
			s.login(0, 200)
			s.statusLine(10*time.Minute, "")
			grantStep(s.t, nil, []string{consent.ScopeClaudeLocalHistory})
		},
	} {
		t.Run(name, func(t *testing.T) {
			s := newStandIn(t)
			arrange(s)
			s.login(40*time.Minute, 500)
			s.shown(41*time.Minute, 20, 0)
		})
	}
}

// A status line recorded before this change names no account keys. Its next render reads the
// account again, so an unchanged Claude Code configuration does not hold the stand-in back.
func TestIssue3232StatusLineRecordedByAnEarlierVersion(t *testing.T) {
	s := newStandIn(t)
	s.login(0, 200)
	s.statusLine(5*time.Minute, "")
	b, err := os.ReadFile(snapshotPath(s.p.Cache))
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	identity := doc["identity"].(map[string]any)
	delete(identity, "accountKey")
	delete(identity, "organizationKey")
	b, _ = json.Marshal(doc)
	if err := os.WriteFile(snapshotPath(s.p.Cache), b, 0o600); err != nil {
		t.Fatal(err)
	}
	s.login(40*time.Minute, 500)
	s.shown(41*time.Minute, 20, 0)
	s.statusLine(42*time.Minute, "")
	s.shown(43*time.Minute, 55, 5*time.Minute)
}

func TestIssue3232RevokedSavedLoginShowsNoLoginReading(t *testing.T) {
	s := newStandIn(t)
	s.login(0, 200)
	s.statusLine(10*time.Minute, "")
	s.login(40*time.Minute, 500)
	grantStep(t, []string{consent.ScopeClaudeLocalHistory}, []string{consent.ScopeClaudeAccountUsageSavedLogin})
	s.p.ReaderAccess = &ReaderAccess{Grants: map[string]ReaderGrant{}}
	report := ReadPermitted(s.p, s.at(41*time.Minute))
	if len(report.Accounts) != 1 || report.Accounts[0].Via != "" || report.Accounts[0].Plan != "" {
		t.Fatalf("accounts = %+v, want the status line's alone", report.Accounts)
	}
}
