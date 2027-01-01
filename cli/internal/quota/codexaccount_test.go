package quota

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

var acctNow = time.Date(2026, 10, 16, 8, 0, 0, 0, time.UTC)

const acctResponse = `{"ordinaryUsageAllowed":true,"accountId":"acct-secret","rateLimits":null,
 "rateLimitsByLimitId":{"codex":{"limitId":"codex","planType":"pro",
   "primary":{"usedPercent":12,"windowDurationMins":300,"resetsAt":1792148400},
   "secondary":{"usedPercent":48,"windowDurationMins":10080,"resetsAt":1792649570}}},
 "rateLimitResetCredits":{"availableCount":2,"credits":[
   {"id":"cr-secret-1","resetType":"codexRateLimits","status":"available","grantedAt":1791000000,"expiresAt":1793299977,"title":"Full reset","description":null},
   {"id":"cr-secret-2","resetType":"codexRateLimits","status":"available","grantedAt":1791000000,"expiresAt":1793987862,"title":"Full reset","description":null},
   {"id":"cr-secret-3","resetType":"codexRateLimits","status":"redeemed","grantedAt":1790000000,"expiresAt":null,"title":null,"description":null}]}}`

// fakeCodex answers initialize and account/rateLimits/read like `codex app-server` and records
// every method it was asked for.
func TestIssue3906CodexDuplicateReset(t *testing.T) {
	credits := codexResetCredits([]byte(`{"available_count":2,"credits":[
		{"id":"a","status":"available","expires_at":"2027-01-01T00:00:00Z"},
		{"id":"a","status":"available","expires_at":"2027-01-01T00:00:00Z"},
		{"id":"b","status":"available","expires_at":"2027-01-01T00:00:00Z"}
	]}`))
	s := snapFrom(&rlResponse{RateLimitResetCredit: credits}, acctNow)
	if s.Credits == nil {
		t.Fatal("missing reset credits")
	}
	cards := creditCards(s.Credits.Count, s.Credits.Expiries)
	if len(cards) != 1 || cards[0].ExpiresAt == nil || cards[0].Count == nil || *cards[0].Count != 2 {
		t.Fatalf("want two resets on one date, got %+v", cards)
	}
}

func fakeCodex(t *testing.T, result string) (bin, log string) {
	dir := t.TempDir()
	bin, log = filepath.Join(dir, "codex"), filepath.Join(dir, "calls")
	script := `#!/bin/sh
[ ! -f "$HOME/.modelplan-test-tool-env" ] || . "$HOME/.modelplan-test-tool-env"
[ "$1" = app-server ] || exit 2
email=${MODELPLAN_TEST_CODEX_EMAIL:-Someone@Example.com}
while IFS= read -r line; do
  m=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p'); echo "$m" >> "` + log + `"
  case "$line" in
    *'"id":1,'*) echo '{"id":1,"result":{"userAgent":"x"}}' ;;
    *'"method":"account/read"'*) printf '{"id":3,"result":{"account":{"type":"chatgpt","email":"%s","planType":"pro"},"requiresOpenaiAuth":true}}\n' "$email" ;;
    *'"method":"model/list"'*)
      case "$line" in
        *'"cursor"'*) echo "$line" | sed -n 's/.*"id":\([0-9]*\).*/{"id":\1,"result":{"data":[{"id":"p3","model":"native-c","hidden":false}],"nextCursor":null}}/p' ;;
        *) echo "$line" | sed -n 's/.*"id":\([0-9]*\).*/{"id":\1,"result":{"data":[{"id":"p1","model":"native-b","hidden":false},{"id":"p2","model":"native-hidden","hidden":true},{"id":"p1","model":"native-b","hidden":false},{"id":"p4","model":"native-a","hidden":false}],"nextCursor":"next"}}/p' ;;
      esac ;;
    *'"method":"account/rateLimits/read"'*) printf '{"id":2,"result":%s}\n' '` + strings.ReplaceAll(result, "\n", "") + `' ;;
  esac
done
`
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return bin, log
}

func TestRefreshReadsTheAccountWithoutIdsAndNeverConsumes(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	bin, log := fakeCodex(t, acctResponse)
	if !AccountDue(cache, acctNow) {
		t.Fatal("no reading yet: due")
	}
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
		t.Fatal(err)
	}
	calls, _ := os.ReadFile(log)
	if got := strings.Fields(string(calls)); strings.Join(got, ",") != "initialize,initialized,account/read,account/rateLimits/read,account/read,model/list,model/list" {
		t.Fatalf("calls = %v", got)
	}
	b, _ := os.ReadFile(accountPath(cache))
	m, _ := os.ReadFile(subscriptionsPath(cache))
	for _, f := range [][]byte{b, m} {
		if strings.Contains(strings.ToLower(string(f)), "secret") || strings.Contains(strings.ToLower(string(f)), "example.com") {
			t.Fatalf("ids cached: %s", f)
		}
	}
	ref := loadAccount(cache).SubscriptionRef
	if len(ref) != 16 {
		t.Fatalf("subscription = %q", ref)
	}
	s := loadAccount(cache)
	if s.Status != "ok" || s.Plan != "pro" || len(s.Windows) != 2 || s.Credits.Count != 2 || len(s.Credits.Expiries) != 2 {
		t.Fatalf("snap = %+v", s)
	}
	// D98: the models Codex lists for the account, ids only, paged, hidden and duplicate ones dropped.
	if got := strings.Join(s.ReportedModels, ","); got != "native-a,native-b,native-c" {
		t.Fatalf("reportedModels = %q", got)
	}
	if AccountDue(cache, acctNow.Add(4*time.Minute)) || !AccountDue(cache, acctNow.Add(5*time.Minute)) {
		t.Fatal("refresh at most every 5 minutes")
	}
	// The same account keeps its reference; the report carries it as verified.
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow.Add(2*time.Hour)); err != nil || loadAccount(cache).SubscriptionRef != ref {
		t.Fatal("the reference is stable")
	}
	if got, since := CodexSessionBinding(cache, acctNow.Add(2*time.Hour)); got != ref || !since.Equal(acctNow) {
		t.Fatalf("same subscription moved the session cutoff to %v", since)
	}
	r := Report{}
	applyAccount(&r, cache, acctNow.Add(2*time.Hour))
	if got := strings.Join(r.Accounts[0].ReportedModels, ","); got != "native-a,native-b,native-c" {
		t.Fatalf("account reportedModels = %q", got)
	}
	if s := r.Accounts[0].Subscription; s == nil || s.Ref != ref || s.Status != "verified" || s.Basis != "codex-account" {
		t.Fatalf("binding = %+v", s)
	}
}

func TestFailedRefreshWaitsLongerAndOffMeansOff(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	if err := save(cache, &accountSnap{SchemaVersion: 1, ObservedAt: acctNow.Add(-time.Hour), Status: "ok"}); err != nil {
		t.Fatal(err)
	}
	if err := RefreshCodexAccount(context.Background(), cache, "", acctNow); err != nil {
		t.Fatal(err)
	}
	if loadAccount(cache).Status != "error" || AccountDue(cache, acctNow.Add(10*time.Minute)) || !AccountDue(cache, acctNow.Add(31*time.Minute)) {
		t.Fatal("a failure is retried after half an hour")
	}
	t.Setenv("MODELPLAN_CODEX_ACCOUNT", "off")
	if AccountDue(t.TempDir(), acctNow) {
		t.Fatal("off is off")
	}
}

func TestIssue4489CodexPlanChangeAfterRepeatedRPCFailures(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	ctx := context.Background()
	old, _ := fakeCodex(t, strings.Replace(acctResponse, `"usedPercent":12`, `"usedPercent":100`, 1))
	if err := RefreshCodexAccount(ctx, cache, old, acctNow); err != nil {
		t.Fatal(err)
	}
	failing := rpcErrorCodex(t, "something went wrong")
	now := acctNow
	for i := 0; i < 4; i++ {
		now = now.Add(AccountEvery)
		if !AccountDue(cache, now) {
			t.Fatalf("read %d skipped at the five-minute boundary", i+1)
		}
		_ = RefreshCodexAccount(ctx, cache, failing, now)
		if s := loadAccount(cache); s == nil || s.failureCode() != "rpc_error" || !s.ObservedAt.Equal(now) {
			t.Fatalf("failure %d: %+v", i+1, s)
		}
	}
	due := now.Add(AccountEvery)
	before := due.Add(-time.Second)
	if AccountDue(cache, before) {
		t.Fatal("read due early")
	}
	var retained Report
	applyAccount(&retained, cache, before)
	if len(retained.Accounts) != 1 || len(retained.Accounts[0].Windows) == 0 {
		t.Fatalf("missing retained quota: %+v", retained.Accounts)
	}
	a := &retained.Accounts[0]
	Evaluate(a, before)
	if !a.Stale || a.Plan != "pro" || !a.ObservedAt.Equal(acctNow) || *a.Windows[0].UsedPercent != 100 {
		t.Fatalf("retained reading: %+v", a)
	}
	changed, _ := fakeCodex(t, strings.Replace(acctResponse, `"planType":"pro"`, `"planType":"plus"`, 1))
	if err := RefreshCodexAccount(ctx, cache, changed, due); err != nil {
		t.Fatal(err)
	}
	var fresh Report
	applyAccount(&fresh, cache, due)
	if len(fresh.Accounts) != 1 || len(fresh.Accounts[0].Windows) == 0 {
		t.Fatalf("missing new quota: %+v", fresh.Accounts)
	}
	a = &fresh.Accounts[0]
	Evaluate(a, due)
	if a.Stale || a.Plan != "plus" || !a.ObservedAt.Equal(due) || *a.Windows[0].UsedPercent != 12 {
		t.Fatalf("new reading: %+v", a)
	}
}

func TestIssue4489CodexSavedBackoff(t *testing.T) {
	isolateHome(t)
	for _, code := range []string{"rpc_error", "timeout"} {
		t.Run(code, func(t *testing.T) {
			cache := t.TempDir()
			if err := save(cache, &accountSnap{SchemaVersion: 1, Status: "error", ErrorCode: code, ObservedAt: acctNow}); err != nil {
				t.Fatal(err)
			}
			hold := acctNow.Add(accountRetryAfter)
			budget := readerAttempt{SchemaVersion: 1, AttemptAt: &acctNow, NextAttemptAt: hold}
			if err := writeReaderAttempt(cache, "codex", budget); err != nil {
				t.Fatal(err)
			}
			due := acctNow.Add(AccountEvery)
			if AccountDue(cache, due.Add(-time.Second)) || !AccountDue(cache, due) {
				t.Fatal("saved local backoff changed the account interval")
			}
			budget.ServerUntil = &hold
			if err := writeReaderAttempt(cache, "codex", budget); err != nil {
				t.Fatal(err)
			}
			if AccountDue(cache, due) || !AccountDue(cache, hold) {
				t.Fatal("server deadline lost")
			}
		})
	}
}

func TestAccountReadingMergesWithLogsAndAddsCredits(t *testing.T) {
	isolateHome(t)
	var resp rlResponse
	if err := json.Unmarshal([]byte(acctResponse), &resp); err != nil {
		t.Fatal(err)
	}
	cache := t.TempDir()
	boundSnap := func(r *rlResponse) *accountSnap {
		s := snapFrom(r, acctNow)
		s.SubscriptionRef = "0123456789abcdef"
		return s
	}
	binding := func() *Binding { return &Binding{Ref: "0123456789abcdef", Status: "verified"} }
	if err := save(cache, boundSnap(&resp)); err != nil {
		t.Fatal(err)
	}
	old := acctNow.Add(-2 * time.Hour)
	r := Report{Accounts: []Account{{Source: "codex", Subscription: binding(), Plan: "pro", ObservedAt: old, Harness: &Harness{Model: "gpt-6-astra"},

		Windows: []Window{{Kind: "five_hour", UsedPercent: ptr(70.0), WindowMinutes: 300, ObservedAt: old}}}},
		Sources: []SourceStatus{{Source: "codex", Status: "ok"}}}
	applyAccount(&r, cache, acctNow)
	a := r.Accounts[0]
	if len(a.Windows) != 2 || *a.Windows[0].UsedPercent != 12 || *a.Windows[1].UsedPercent != 48 || a.Via != "codex-account" || a.Harness.Model != "gpt-6-astra" {
		t.Fatalf("merged = %+v", a)
	}
	if len(a.Cards) != 2 || a.Cards[0].Kind != "full" || *a.Cards[0].Count != 1 || !a.Cards[0].ExpiresAt.Equal(time.Unix(1793299977, 0)) {
		t.Fatalf("cards = %+v", a.Cards)
	}

	// No logs at all: the reading stands alone and the source says why.
	alone := Report{Sources: []SourceStatus{{Source: "codex", Status: "missing"}}}
	applyAccount(&alone, cache, acctNow)
	if len(alone.Accounts) != 1 || alone.Sources[0].Status != "ok" || len(alone.Accounts[0].Windows) != 2 {
		t.Fatalf("alone = %+v", alone)
	}
	// D692: the age alone cannot erase a still-current weekly window.
	stale := Report{}
	at := acctNow.Add(7 * time.Hour)
	applyAccount(&stale, cache, at)
	if len(stale.Accounts) != 1 || len(stale.Accounts[0].Windows) != 1 || stale.Accounts[0].Windows[0].Kind != "weekly" {
		t.Fatalf("expected only the unexpired weekly reading: %+v", stale.Accounts)
	}
	Evaluate(&stale.Accounts[0], at)
	if !stale.Accounts[0].Stale {
		t.Fatal("the weekly reading appeared fresh")
	}
}

func TestUsageCreditsFromAccountAndLogs(t *testing.T) {
	isolateHome(t)
	withCredits := strings.Replace(acctResponse, `"planType":"pro",`, `"planType":"pro","credits":{"hasCredits":true,"unlimited":false,"balance":"73172.5"},`, 1)
	var resp rlResponse
	if err := json.Unmarshal([]byte(withCredits), &resp); err != nil {
		t.Fatal(err)
	}
	cache := t.TempDir()
	boundSnap := func(r *rlResponse) *accountSnap {
		s := snapFrom(r, acctNow)
		s.SubscriptionRef = "0123456789abcdef"
		return s
	}
	binding := func() *Binding { return &Binding{Ref: "0123456789abcdef", Status: "verified"} }
	if err := save(cache, boundSnap(&resp)); err != nil {

		t.Fatal(err)
	}
	// The logs' older balance gives way to the newer account reading.
	old := acctNow.Add(-time.Hour)
	r := Report{Accounts: []Account{{Source: "codex", Subscription: binding(), Plan: "pro", ObservedAt: old, Credits: &Credits{Balance: ptr(80000), ObservedAt: old}}}}

	applyAccount(&r, cache, acctNow)
	c := r.Accounts[0].Credits
	if c == nil || c.Balance == nil || *c.Balance != 73172.5 || !c.ObservedAt.Equal(acctNow) {
		t.Fatalf("credits = %+v", c)
	}
	Evaluate(&r.Accounts[0], acctNow.Add(20*time.Minute))
	if *c.AgeMinutes != 20 {
		t.Fatalf("age = %d", *c.AgeMinutes)
	}

	// A reading without the field (older Codex) leaves the logs' balance alone; one that says
	// there are none clears it.
	none := strings.Replace(acctResponse, `"planType":"pro",`, `"planType":"pro","credits":{"hasCredits":false,"unlimited":false,"balance":null},`, 1)
	var older rlResponse
	_ = json.Unmarshal([]byte(acctResponse), &older)
	_ = save(cache, boundSnap(&older))
	r = Report{Accounts: []Account{{Source: "codex", Subscription: binding(), ObservedAt: old, Credits: &Credits{Balance: ptr(5), ObservedAt: old}}}}

	applyAccount(&r, cache, acctNow)
	if r.Accounts[0].Credits == nil {
		t.Fatal("a reading without the field keeps the logs' balance")
	}
	var empty rlResponse
	_ = json.Unmarshal([]byte(none), &empty)
	_ = save(cache, boundSnap(&empty))

	applyAccount(&r, cache, acctNow)
	if r.Accounts[0].Credits != nil {
		t.Fatal("no credits now: cleared")
	}

	// Session logs: the latest turn's balance; unlimited without a figure; bad figures dropped.
	dir := t.TempDir()
	p := filepath.Join(dir, "rollout-2026-10-16T07-00-00-x.jsonl")
	line := func(ts, credits string) string {
		return `{"timestamp":"` + ts + `","type":"event_msg","payload":{"type":"token_count","rate_limits":{"limit_id":"codex","primary":{"used_percent":100,"window_minutes":10080,"resets_at":1792649570},"credits":` + credits + `,"plan_type":"plus"}}}` + "\n"
	}
	_ = os.WriteFile(p, []byte(line("2026-10-16T07:00:00Z", `{"has_credits":true,"unlimited":false,"balance":"900"}`)+
		line("2026-10-16T07:30:00Z", `{"has_credits":true,"unlimited":false,"balance":"880.25"}`)), 0o600)
	if got := scanRollout(p, codexRolloutFence()).credits; got == nil || *got.Balance != 880.25 {
		t.Fatalf("log credits = %+v", got)
	}
	for credits, want := range map[string]string{
		`{"has_credits":false,"unlimited":false,"balance":null}`: "none",
		`{"has_credits":true,"unlimited":true,"balance":null}`:   "unlimited",
		`{"has_credits":true,"unlimited":false,"balance":"-3"}`:  "none",
		`{"has_credits":true,"unlimited":false,"balance":12.5}`:  "12.5",
	} {
		_ = os.WriteFile(p, []byte(line("2026-10-16T07:00:00Z", credits)), 0o600)
		got, c := "none", scanRollout(p, codexRolloutFence()).credits
		switch {
		case c != nil && c.Unlimited:
			got = "unlimited"
		case c != nil:
			got = strconv.FormatFloat(*c.Balance, 'f', -1, 64)
		}
		if got != want {
			t.Errorf("%s: got %s want %s", credits, got, want)
		}
	}
}

func TestCreditsWithoutDetailsAreCounted(t *testing.T) {
	isolateHome(t)
	cards := creditCards(3, nil)
	if len(cards) != 1 || *cards[0].Count != 3 || cards[0].ExpiresAt != nil {
		t.Fatalf("cards = %+v", cards)
	}
}

func ptr(v float64) *float64 { return &v }

func TestResetCreditCountRequiresExplicitNumber(t *testing.T) {
	for _, tc := range []struct {
		name, payload string
		wantPresent   bool
	}{
		{"absent object", `{}`, false},
		{"missing count", `{"rateLimitResetCredits":{}}`, false},
		{"null count", `{"rateLimitResetCredits":{"availableCount":null}}`, false},
		{"explicit zero", `{"rateLimitResetCredits":{"availableCount":0}}`, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var response rlResponse
			if err := json.Unmarshal([]byte(tc.payload), &response); err != nil {
				t.Fatal(err)
			}
			got := snapFrom(&response, acctNow).Credits
			if (got != nil) != tc.wantPresent {
				t.Fatalf("unexpected reset-credit availability: %+v", got)
			}
			if got != nil && got.Count != 0 {
				t.Fatalf("expected zero, got %d", got.Count)
			}
		})
	}
}

func TestResetCardsUseOpaqueDeduplicatedIDsAndReportCap(t *testing.T) {
	isolateHome(t)
	var response rlResponse
	if err := json.Unmarshal([]byte(acctResponse), &response); err != nil {
		t.Fatal(err)
	}
	cache := t.TempDir()
	snap := snapFrom(&response, acctNow)
	attachResetCardIdentities(snap, &response, cache)
	if snap.Credits == nil || !snap.Credits.IdentityComplete || len(snap.Credits.Items) != 2 {
		t.Fatalf("missing identities: %+v", snap.Credits)
	}
	encoded, err := json.Marshal(snap)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(encoded), "cr-secret") {
		t.Fatal("provider ID leaked into cache")
	}
	again := snapFrom(&response, acctNow)
	attachResetCardIdentities(again, &response, cache)
	if again.Credits.Items[0].ID != snap.Credits.Items[0].ID {
		t.Fatal("identity was not stable")
	}
	response.RateLimitResetCredit.Credits = append(response.RateLimitResetCredit.Credits, response.RateLimitResetCredit.Credits[0])
	duplicate := snapFrom(&response, acctNow)
	attachResetCardIdentities(duplicate, &response, cache)
	if len(duplicate.Credits.Items) != 2 {
		t.Fatal("duplicate ID was not removed")
	}
	for len(response.RateLimitResetCredit.Credits) < 65 {
		response.RateLimitResetCredit.Credits = append(response.RateLimitResetCredit.Credits, response.RateLimitResetCredit.Credits[0])
	}
	capped := snapFrom(&response, acctNow)
	attachResetCardIdentities(capped, &response, cache)
	if !capped.Credits.Truncated || capped.Credits.IdentityComplete {
		t.Fatal("truncated input asserted completeness")
	}
}

func TestResetCardsForgetRemovesCapturedFacts(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	bin, _ := fakeCodex(t, acctResponse)
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
		t.Fatal(err)
	}
	before := Report{}
	applyAccount(&before, cache, acctNow)
	if len(before.Accounts) != 1 || before.Accounts[0].ResetCards == nil || len(before.Accounts[0].ResetCards.Items) != 2 {
		t.Fatalf("missing admitted facts: %+v", before.Accounts)
	}
	if err := ForgetTool(Paths{Cache: cache}, "codex"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(accountPath(cache)); !os.IsNotExist(err) {
		t.Fatalf("cache survived forget: %v", err)
	}
	after := Report{}
	applyAccount(&after, cache, acctNow)
	if len(after.Accounts) != 0 {
		t.Fatal("forgotten cards resurrected")
	}
}

func TestCachedResetCountPresence(t *testing.T) {
	isolateHome(t)
	for _, tc := range []struct {
		name, value string
		known       bool
		count       int
	}{
		{"missing", "", false, 0}, {"null", `"count":null,`, false, 0},
		{"malformed", `"count":"zero",`, false, 0}, {"zero", `"count":0,`, true, 0},
		{"positive", `"count":1,`, true, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cache := t.TempDir()
			if err := os.MkdirAll(filepath.Dir(accountPath(cache)), 0700); err != nil {
				t.Fatal(err)
			}
			raw := `{"schemaVersion":1,"status":"ok","observedAt":"2026-10-16T08:00:00Z","credits":{` + tc.value + `"identityObserved":true,"identityComplete":true}}`
			if err := writeAtomic(accountPath(cache), []byte(raw)); err != nil {
				t.Fatal(err)
			}
			report := Report{}
			applyAccount(&report, cache, acctNow)
			if len(report.Accounts) != 1 || report.Accounts[0].ResetCards == nil {
				t.Fatalf("missing account/facts: %+v", report)
			}
			facts := report.Accounts[0].ResetCards
			if !tc.known && facts.State != rows.ResetCardUnknown {
				t.Fatalf("invalid count accepted: %+v", facts)
			}
			if tc.known && (facts.Count == nil || *facts.Count != tc.count) {
				t.Fatalf("valid count lost: %+v", facts)
			}
		})
	}
}

func TestAccountMergeRequiresVerifiedMatchingBinding(t *testing.T) {
	isolateHome(t)
	for _, tc := range []struct {
		name, ref, status string
		want              int
	}{
		{"matching", "0123456789abcdef", "verified", 1},
		{"different", "fedcba9876543210", "verified", 2},
		{"unverified", "0123456789abcdef", "unverified", 2},
		// An unbound session-log account is not a second source while the live reading is
		// available (owner decision 2026-11-06, G3-20 option B).
		{"missing", "", "", 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cache := t.TempDir()
			snap := &accountSnap{SchemaVersion: 1, Status: "ok", ObservedAt: acctNow, SubscriptionRef: "0123456789abcdef"}
			if err := save(cache, snap); err != nil {
				t.Fatal(err)
			}
			a := Account{Source: "codex", ObservedAt: acctNow}
			if tc.ref != "" {
				a.Subscription = &Binding{Ref: tc.ref, Status: tc.status}
			}
			report := Report{Accounts: []Account{a}}
			applyAccount(&report, cache, acctNow)
			if len(report.Accounts) != tc.want {
				t.Fatalf("got %d accounts, want %d", len(report.Accounts), tc.want)
			}
		})
	}
}

func TestOldResetReadingDoesNotBorrowAccountFreshness(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	old, expiry := acctNow.Add(-2*time.Hour), acctNow.Add(time.Hour)
	snap := &accountSnap{SchemaVersion: 1, Status: "ok", ObservedAt: old, SubscriptionRef: "0123456789abcdef", Credits: &accountResetCredits{Count: 1, IdentityObserved: true, IdentityComplete: true, Items: []resetCardIdentity{{ID: strings.Repeat("a", 64), ExpiresAt: &expiry}}}}
	if err := save(cache, snap); err != nil {
		t.Fatal(err)
	}
	report := Report{Accounts: []Account{{Source: "codex", ObservedAt: acctNow, Subscription: &Binding{Ref: snap.SubscriptionRef, Status: "verified"}, Windows: []Window{{Kind: "weekly", ObservedAt: acctNow}}}}}
	applyAccount(&report, cache, acctNow)
	if len(report.Accounts) != 1 {
		t.Fatalf("matching binding failed: %+v", report.Accounts)
	}
	a := report.Accounts[0]
	if a.ResetCards == nil || len(a.ResetCards.Sources) != 1 || !a.ResetCards.Sources[0].ObservedAt.Equal(old) {
		t.Fatalf("lost reader observation: %+v", a.ResetCards)
	}
	until := acctNow.Add(time.Hour)
	ref := snap.SubscriptionRef
	in := rows.Input{Now: acctNow, ConsentGeneration: 1,
		Catalogue: []rows.CatalogueEntry{{ToolID: "codex", Detected: true, ReaderExists: true}},
		Consents:  []rows.ConsentRecord{{ToolID: "codex", Generation: 1, State: rows.ConsentAllowed}},
		Profiles:  []rows.ProfileState{{ToolID: "codex", ProfileKey: "synthetic", LatestAttempt: rows.AttemptResultSucceeded, ObservedAt: &a.ObservedAt, WithinFreshness: true, FreshUntil: &until}},
		Accounts:  []rows.AccountInput{{ToolID: "codex", ProfileKey: "synthetic", Route: rows.RouteRuntimeRPC, SubscriptionRef: &ref, ResetCards: a.ResetCards}},
	}
	p := rows.Build(in)
	if err := rows.Validate(in, p); err != nil {
		t.Fatal(err)
	}
	for _, r := range p.Rows {
		for _, a := range r.Accounts {
			if a.ResetCards != nil && a.ResetCards.State != rows.ResetCardUnknown {
				t.Fatalf("old cards admitted: %+v", a.ResetCards)
			}
		}
	}
}

func TestCodexRuntimeNeverMergesUnverifiedOrDifferentAccount(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	var resp rlResponse
	if err := json.Unmarshal([]byte(acctResponse), &resp); err != nil {
		t.Fatal(err)
	}
	snap := snapFrom(&resp, acctNow)
	snap.SubscriptionRef = "0123456789abcdef"
	if err := save(cache, snap); err != nil {
		t.Fatal(err)
	}
	for _, binding := range []*Binding{nil, {Ref: snap.SubscriptionRef, Status: "unverified"}, {Ref: "fedcba9876543210", Status: "verified"}} {
		r := Report{Accounts: []Account{{Source: "codex", Subscription: binding, ObservedAt: acctNow.Add(-time.Hour), Windows: []Window{{Kind: "weekly", ObservedAt: acctNow.Add(-time.Hour)}}}}}
		applyAccount(&r, cache, acctNow)
		if binding == nil {
			// Owner decision B: an unbound session-log reading is not shown beside the live
			// reading and gives it nothing.
			if len(r.Accounts) != 1 || r.Accounts[0].Via != "codex-account" || len(r.Accounts[0].Windows) != 2 {
				t.Fatalf("live reading with an unbound log: %+v", r.Accounts)
			}
			continue
		}
		if len(r.Accounts) != 2 || r.Accounts[0].Via == "codex-account" || r.Accounts[1].Via != "codex-account" {
			t.Fatalf("unbound readings were combined: %+v", r.Accounts)

		}
	}
}

// A brief hold on the consent lock must not lose a finished reading: the failed save used
// to leave no snapshot and pushed the next read out by the failure wait.
func TestRefreshKeepsTheReadingThroughABriefConsentLock(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	bin, _ := fakeCodex(t, acctResponse)
	state, _ := consent.Current()
	held, done := make(chan struct{}), make(chan error, 1)
	go func() {
		done <- consent.Publish(state.Fence(), func() error { close(held); time.Sleep(700 * time.Millisecond); return nil })
	}()
	<-held
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
		t.Fatalf("a brief consent lock lost the reading: %v", err)
	}
	if s := loadAccount(cache); s == nil || s.Status != "ok" {
		t.Fatalf("snapshot = %+v", s)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

// D98: a Codex that never answers model/list (or answers with an error) still gives the quota reading.
func TestModelListIsBestEffort(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	dir := t.TempDir()
	bin := filepath.Join(dir, "codex")
	script := `#!/bin/sh
[ ! -f "$HOME/.modelplan-test-tool-env" ] || . "$HOME/.modelplan-test-tool-env"
while IFS= read -r line; do
  case "$line" in
    *'"id":1,'*) echo '{"id":1,"result":{}}' ;;
    *'"method":"account/rateLimits/read"'*) printf '{"id":2,"result":%s}\n' '` + strings.ReplaceAll(acctResponse, "\n", "") + `' ;;
    *'"method":"account/read"'*) echo '{"id":3,"result":{"account":{"type":"apiKey"}}}' ;;
    *'"method":"model/list"'*) echo '{"id":4,"error":{"code":-32601,"message":"method not found"}}' ;;
  esac
done
`
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
		t.Fatal(err)
	}
	if d := time.Since(start); d > 15*time.Second {
		t.Fatalf("refresh took %s: the fake must answer every request, so a model/list error must not wait for a timeout", d)
	}
	if s := loadAccount(cache); s.Status != "ok" || len(s.Windows) != 2 || len(s.ReportedModels) != 0 {
		t.Fatalf("snap = %+v", s)
	}
}

// D98 (macrevd P2): the reported list is all or nothing. When page one lists a model and a cursor but
// a later page errors, is malformed or never comes (the app-server exits), the partial list is not
// advertised (the cockpit falls back to the published plan list) and the quota reading stays ok.
func TestModelListLaterPageFailureAdvertisesNoPartialList(t *testing.T) {
	page1 := `{"id":4,"result":{"data":[{"id":"p1","model":"native-a","hidden":false}],"nextCursor":"next"}}`
	for name, page2 := range map[string]string{
		"error":     `echo '{"id":5,"error":{"code":-32603,"message":"internal"}}'`,
		"malformed": `echo '{"id":5,"result":{"data":"not-a-list"}}'`,
		"no data":   `echo '{"id":5,"result":{}}'`,
		"null data": `echo '{"id":5,"result":{"data":null}}'`,
		"null":      `echo '{"id":5,"result":null}'`,
		"eof":       `exit 0`,
	} {
		t.Run(name, func(t *testing.T) {
			isolateHome(t)
			cache := t.TempDir()
			bin := filepath.Join(t.TempDir(), "codex")
			script := `#!/bin/sh
[ ! -f "$HOME/.modelplan-test-tool-env" ] || . "$HOME/.modelplan-test-tool-env"
while IFS= read -r line; do
  case "$line" in
    *'"id":1,'*) echo '{"id":1,"result":{}}' ;;
    *'"method":"account/rateLimits/read"'*) printf '{"id":2,"result":%s}\n' '` + strings.ReplaceAll(acctResponse, "\n", "") + `' ;;
    *'"method":"account/read"'*) echo '{"id":3,"result":{"account":{"type":"apiKey"}}}' ;;
    *'"method":"model/list"'*'"cursor"'*) ` + page2 + ` ;;
    *'"method":"model/list"'*) echo '` + page1 + `' ;;
  esac
done
`
			if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
				t.Fatal(err)
			}
			s := loadAccount(cache)
			if s == nil || s.Status != "ok" || len(s.Windows) != 2 {
				t.Fatalf("the quota reading must survive: snap = %+v", s)
			}
			if len(s.ReportedModels) != 0 {
				t.Fatalf("incomplete list advertised instead of fallback: %v", s.ReportedModels)
			}
			r := Report{}
			applyAccount(&r, cache, acctNow)
			if len(r.Accounts) == 0 || len(r.Accounts[0].ReportedModels) != 0 {
				t.Fatalf("report carries a partial list: %+v", r.Accounts)
			}
		})
	}
}

// The list longer than the caps is not advertised either: a truncated list would hide models.
func TestModelListOverTheCapsIsNotAdvertised(t *testing.T) {
	page := func(p int, n int, next bool) json.RawMessage {
		var d []map[string]any
		for i := 0; i < n; i++ {
			d = append(d, map[string]any{"id": "x", "model": "m-" + strconv.Itoa(p) + "-" + strconv.Itoa(i)})
		}
		r := map[string]any{"data": d, "nextCursor": nil}
		if next {
			r["nextCursor"] = "c"
		}
		b, _ := json.Marshal(r)
		return b
	}
	send := func(any) error { return nil }
	// Every page has a cursor: the page cap runs out before the list ends.
	if got := askCodexModels(send, func(id int) (json.RawMessage, error) { return page(id, 1, true), nil }); got != nil {
		t.Fatalf("page cap: %v", got)
	}
	// One page with more ids than the size cap.
	if got := askCodexModels(send, func(id int) (json.RawMessage, error) { return page(id, modelListMax+1, false), nil }); got != nil {
		t.Fatalf("size cap: %d ids", len(got))
	}
	// An explicit empty data array is a legitimate page; a page without one is malformed.
	if got := askCodexModels(send, func(id int) (json.RawMessage, error) {
		if id == 4 {
			return page(id, 1, true), nil
		}
		return json.RawMessage(`{"data":[],"nextCursor":null}`), nil
	}); strings.Join(got, ",") != "m-4-0" {
		t.Fatalf("empty last page = %v", got)
	}
	if got := askCodexModels(send, func(int) (json.RawMessage, error) { return json.RawMessage(`{"nextCursor":null}`), nil }); got != nil {
		t.Fatalf("page without data = %v", got)
	}
	// A complete two-page list is kept.
	if got := askCodexModels(send, func(id int) (json.RawMessage, error) { return page(id, 2, id == 4), nil }); strings.Join(got, ",") != "m-4-0,m-4-1,m-5-0,m-5-1" {
		t.Fatalf("complete list = %v", got)
	}
}

// fakeCodexLaunches (#2474) records the arguments of every app-server start, one line each. onFlag runs only in
// a start that carries the plugins flag, before the ordinary fakeCodex conversation.
func fakeCodexLaunches(t *testing.T, onFlag string) (bin string, launches func() []string) {
	t.Helper()
	inner, _ := fakeCodex(t, acctResponse)
	dir := t.TempDir()
	log := filepath.Join(dir, "launches")
	bin = filepath.Join(dir, "codex")
	script := "#!/bin/sh\n[ \"$1\" != app-server ] || echo \"$*\" >> '" + log + "'\ncase \"$*\" in *features.plugins*)\n:\n" + onFlag + "\n;; esac\nexec '" + inner + "' \"$@\"\n"
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return bin, func() []string {
		b, _ := os.ReadFile(log)
		return strings.FieldsFunc(string(b), func(r rune) bool { return r == '\n' })
	}
}

const (
	codexPluginsOffLaunch = "app-server -c features.plugins=false"
	codexPlainLaunch      = "app-server"
)

func wantLaunches(t *testing.T, got []string, want ...string) {
	t.Helper()
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("launches = %q, want %q", got, want)
	}
}

// #2474: both reads start the app-server with plugins off. A CLI that exits with a failure on the
// flag, before it answers initialize, is started once more without it.
func TestCodexAppServerStartsWithPluginsOff(t *testing.T) {
	for _, c := range []struct {
		name, onFlag string
		want         []string
	}{
		{"flag accepted", "", []string{codexPluginsOffLaunch}},
		{"flag refused", "exit 2", []string{codexPluginsOffLaunch, codexPlainLaunch}},
		{"flag refused after reading the request", "read -r line; exit 1", []string{codexPluginsOffLaunch, codexPlainLaunch}},
	} {
		t.Run(c.name+"/limits", func(t *testing.T) {
			isolateHome(t)
			bin, launches := fakeCodexLaunches(t, c.onFlag)
			cache := t.TempDir()
			if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
				t.Fatal(err)
			}
			if s := loadAccount(cache); s == nil || s.Status != "ok" || len(s.Windows) != 2 || len(s.ReportedModels) != 3 {
				t.Fatalf("snap = %+v", s)
			}
			wantLaunches(t, launches(), c.want...)
		})
		t.Run(c.name+"/models only", func(t *testing.T) {
			isolateHome(t)
			bin, launches := fakeCodexLaunches(t, c.onFlag)
			if got := strings.Join(askCodexModelsOnly(context.Background(), bin), ","); got != "native-a,native-b,native-c" {
				t.Fatalf("models = %q", got)
			}
			wantLaunches(t, launches(), c.want...)
		})
	}
}

// #2474: only a failed exit before the initialize answer earns the second start, and only one.
func TestCodexAppServerPluginsRetryIsBounded(t *testing.T) {
	for _, c := range []struct {
		name, body string
		timeout    time.Duration
		starts     int
	}{
		{"fails with and without the flag", "exit 2", 0, 2},
		{"clean exit", "exit 0", 0, 1},
		{"initialize answered with an error", `read -r line; echo '{"id":1,"error":{"code":-32000,"message":"no"}}'; exit 1`, 0, 1},
		{"exit after initialize", `read -r line; echo '{"id":1,"result":{}}'; read -r line; exit 1`, 0, 1},
		{"output closed while still running", "exec >&-; exec sleep 20", 0, 1},
		{"deadline", "exec sleep 20", 300 * time.Millisecond, 1},
	} {
		t.Run(c.name, func(t *testing.T) {
			isolateHome(t)
			log := filepath.Join(t.TempDir(), "launches")
			bin := codexScript(t, "echo \"$*\" >> '"+log+"'\n"+c.body+"\n")
			ctx := context.Background()
			if c.timeout > 0 {
				var cancel context.CancelFunc
				ctx, cancel = context.WithTimeout(ctx, c.timeout)
				defer cancel()
			}
			if _, err := askCodex(ctx, bin); err == nil {
				t.Fatal("a failed runtime reported success")
			}
			b, _ := os.ReadFile(log)
			if n := strings.Count(string(b), "\n"); n != c.starts {
				t.Fatalf("%d starts, want %d:\n%s", n, c.starts, b)
			}
		})
	}
}

// #2474: a process the refused start left in its group is stopped before the read goes on.
func TestCodexAppServerPluginsRetryLeavesNoProcess(t *testing.T) {
	isolateHome(t)
	late := filepath.Join(t.TempDir(), "late")
	bin, launches := fakeCodexLaunches(t, "(sleep 1; : > '"+late+"') >/dev/null 2>&1 </dev/null &\nexit 2")
	if _, err := askCodex(context.Background(), bin); err != nil {
		t.Fatal(err)
	}
	wantLaunches(t, launches(), codexPluginsOffLaunch, codexPlainLaunch)
	time.Sleep(1500 * time.Millisecond)
	if _, err := os.Stat(late); err == nil {
		t.Fatal("a process of the refused start outlived it")
	}
}

// #2474: consent withdrawn while the first start runs. The retry must not start a second process,
// and nothing is recorded.
func TestCodexConsentWithdrawnBeforePluginsRetryStartsNothingMore(t *testing.T) {
	isolateHome(t)
	grantCodexRuntime(t)
	release := filepath.Join(t.TempDir(), "release")
	bin, launches := fakeCodexLaunches(t, "while [ ! -e '"+release+"' ]; do sleep 0.05; done; exit 2")
	cache := t.TempDir()
	done := make(chan error, 1)
	go func() { done <- RefreshCodexAccount(context.Background(), cache, bin, acctNow) }()
	for deadline := time.Now().Add(10 * time.Second); len(launches()) == 0; time.Sleep(20 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the first start never ran")
		}
	}
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		return consent.Set(s, "codex", false, "", "", acctNow)
	}); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(release, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		if !errors.Is(err, errCodexLaunchRevoked) {
			t.Fatalf("err = %v", err)
		}
	case <-time.After(20 * time.Second):
		t.Fatal("the read did not end")
	}
	wantLaunches(t, launches(), codexPluginsOffLaunch)
	if s := loadAccount(cache); s != nil && s.Status == "ok" {
		t.Fatalf("a reading was recorded after the revocation: %+v", s)
	}
}

func TestCodexSessionBindingAfterAccountReadAndQuotaFailure(t *testing.T) {
	for _, tc := range []struct {
		name, reply string
		keep        bool
	}{
		{"signed out", `{"id":3,"result":{"account":null}}`, false},
		{"API key", `{"id":3,"result":{"account":{"type":"apiKey"}}}`, false},
		{"identity error", `{"id":3,"error":{"code":-32000,"message":"synthetic"}}`, true},
		{"identity timeout", `{"id":3,"error":{"code":-32000,"message":"timeout"}}`, true},
		{"missing account field", `{"id":3,"result":{}}`, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			isolateHome(t)
			cache := t.TempDir()
			t.Setenv("CODEX_HOME", t.TempDir())
			writeCodexAuth(t, CodexHome(), map[string]any{})
			ctx := context.Background()
			good, _ := fakeCodex(t, acctResponse)
			if err := RefreshCodexAccount(ctx, cache, good, acctNow); err != nil {
				t.Fatal(err)
			}
			ref := CodexSubscription(cache, acctNow)
			if ref == "" {
				t.Fatal("missing initial account")
			}
			bad := codexStub(t, filepath.Join(t.TempDir(), "codex"), "", codexInitOK,
				`{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":"invalid"}}}}`, "")
			script, err := os.ReadFile(bad)
			if err != nil {
				t.Fatal(err)
			}
			reply := strings.Replace(string(script), `{"id":3,"result":{"account":null}}`, tc.reply, 1)
			if err := os.WriteFile(bad, []byte(reply), 0o755); err != nil {
				t.Fatal(err)
			}
			at := acctNow.Add(time.Hour)
			if err := RefreshCodexAccount(ctx, cache, bad, at); err == nil || loadAccount(cache).ErrorCode != "schema_changed" {
				t.Fatal("expected failed quota read")
			}
			got, since := CodexSessionBinding(cache, at)
			if tc.keep && (got != ref || !since.Equal(acctNow)) || !tc.keep && (got != "" || !since.IsZero()) {
				t.Errorf("during failure: account %q since %v", got, since)
			}
			at = at.Add(time.Hour)
			if err := RefreshCodexAccount(ctx, cache, good, at); err != nil {
				t.Fatal(err)
			}
			wantSince := at
			if tc.keep {
				wantSince = acctNow
			}
			if got, since := CodexSessionBinding(cache, at); got != ref || !since.Equal(wantSince) {
				t.Errorf("after recovery: account %q since %v, want %q since %v", got, since, ref, wantSince)
			}
		})
	}
}

func TestCodexSessionBindingAcrossFailedReading(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	t.Setenv("CODEX_HOME", t.TempDir())
	writeCodexAuth(t, CodexHome(), map[string]any{})
	good, _ := fakeCodex(t, acctResponse)
	bad, _ := fakeCodex(t, `{"rateLimits":{"primary":{"usedPercent":"lots"}}}`)
	start := acctNow
	if err := RefreshCodexAccount(context.Background(), cache, good, start); err != nil {
		t.Fatal(err)
	}
	want, since := CodexSessionBinding(cache, start)
	if want == "" || !since.Equal(start) {
		t.Fatalf("initial binding %q since %v", want, since)
	}
	sessions := []speed.BindingDecision{speed.BindingOutcome(want, ""), {}}
	failedAt := start.Add(time.Hour)
	turns := []time.Time{start, failedAt}
	if err := RefreshCodexAccount(context.Background(), cache, bad, failedAt); err == nil {
		t.Fatal("expected failed reading")
	}
	if s := loadAccount(cache); s.Status == "ok" || s.ErrorCode != "schema_changed" {
		t.Fatalf("expected schema_changed, got %s / %s", s.Status, s.ErrorCode)
	}
	for _, at := range []time.Time{failedAt, failedAt.Add(time.Hour)} {
		if at != failedAt {
			if err := RefreshCodexAccount(context.Background(), cache, good, at); err != nil {
				t.Fatal(err)
			}
		}
		ref, cutoff := CodexSessionBinding(cache, at)
		if ref != want || !cutoff.Equal(start) {
			t.Errorf("at %v: binding %q since %v, want %q since %v", at, ref, cutoff, want, start)
		}
		for i, session := range sessions {
			sessions[i] = speed.ApplyBinding(speed.BindingPolicyFor("codex"), session.SubscriptionRef, session.Reason, ref, turns[i].Before(cutoff))
			if sessions[i].SubscriptionRef != want || sessions[i].State != speed.BindingBound {
				t.Errorf("at %v: session %d: %+v", at, i, sessions[i])
			}
		}
	}
}

func TestCodexSessionBindingOutlivesWindowsButNotVerification(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	t.Setenv("CODEX_HOME", t.TempDir())
	writeCodexAuth(t, CodexHome(), map[string]any{})
	good, _ := fakeCodex(t, g320PrimaryOnly("pro", acctNow.Add(time.Minute)))
	bad, _ := fakeCodex(t, `{"rateLimits":{"primary":{"usedPercent":"lots"}}}`)
	if err := RefreshCodexAccount(context.Background(), cache, good, acctNow); err != nil {
		t.Fatal(err)
	}
	ref := CodexSubscription(cache, acctNow)
	if ref == "" {
		t.Fatal("missing initial account")
	}
	for _, at := range []time.Time{acctNow.Add(time.Hour), acctNow.Add(2 * time.Hour)} {
		if err := RefreshCodexAccount(context.Background(), cache, bad, at); err == nil {
			t.Fatal("expected failure")
		}
		if s := loadAccount(cache); s.Good != nil || s.Status == "ok" {
			t.Fatal("expired windows survived the failure")
		}
		// Reopen the file without any in-memory evidence, as on restart.
		forgetCacheMemo()
		b := loadAccount(cache).FailedReadBinding
		if b == nil || !b.Observed.Equal(acctNow) || !b.Since.Equal(acctNow) {
			t.Fatalf("failed read changed the verification: %+v", b)
		}
		if got, since := CodexSessionBinding(cache, at); got != ref || !since.Equal(acctNow) {
			t.Fatalf("binding %q since %v", got, since)
		}
	}
	if got := CodexSubscription(cache, acctNow.Add(accountKeep)); got != "" {
		t.Fatalf("failed readings renewed verification for %q", got)
	}
}

func withdrawCodexConsent(t *testing.T, cache string) {
	t.Helper()
	s, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	request := consent.Grant{RequestID: "withdraw", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation, ConsentTextVersion: consent.TextVersion, Deny: []string{consent.ScopeCodexRuntimeUsage}}
	hooks := consent.GrantHooks{Cleanup: func(scope string, forget bool) error {
		return EraseScope(Paths{Cache: cache}, scope, forget)
	}}
	if _, err := consent.ApplyGrant(consent.Path(), request, hooks); err != nil {
		t.Fatal(err)
	}
}

func regrantCodexConsent(t *testing.T) {
	t.Helper()
	s, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	request := consent.Grant{RequestID: "regrant", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation, ConsentTextVersion: consent.TextVersion, Allow: []string{consent.ScopeCodexRuntimeUsage}}
	hooks := consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) {
		return consent.Record{ReaderID: "native:codex", Backend: "native"}, nil
	}}
	if receipt, err := consent.ApplyGrant(consent.Path(), request, hooks); err != nil || len(receipt.CleanupPending) != 0 {
		t.Fatalf("regrant: %v %+v", err, receipt)
	}
}

func TestCodexSessionBindingEndsAfterFailure(t *testing.T) {
	for _, boundary := range []string{"signed out", "login changed", "different account", "consent withdrawn", "hidden", "expired", "unknown login", "identity off", "conflicting identity"} {
		t.Run(boundary, func(t *testing.T) {
			isolateHome(t)
			cache := t.TempDir()
			t.Setenv("CODEX_HOME", t.TempDir())
			if boundary != "unknown login" {
				writeCodexAuth(t, CodexHome(), map[string]any{})
			}
			if boundary == "consent withdrawn" {
				codexGrant(t, consent.ScopeCodexRuntimeUsage)
			}
			good, _ := fakeCodex(t, acctResponse)
			bad, _ := fakeCodex(t, `{"rateLimits":{"primary":{"usedPercent":"lots"}}}`)
			ctx := context.Background()
			start := acctNow
			if err := RefreshCodexAccount(ctx, cache, good, start); err != nil {
				t.Fatal(err)
			}
			ref := CodexSubscription(cache, start)
			if ref == "" {
				t.Fatal("missing initial account")
			}
			at := start.Add(time.Hour)
			if err := RefreshCodexAccount(ctx, cache, bad, at); err == nil {
				t.Fatal("expected failure")
			}
			if boundary != "unknown login" && CodexSubscription(cache, at) != ref {
				t.Fatal("lost account before boundary")
			}
			at = at.Add(time.Hour)
			switch boundary {
			case "signed out":
				out := codexStub(t, filepath.Join(t.TempDir(), "codex"), "", `{"id":1,"error":{"code":-32603,"message":"codex account authentication required to read rate limits"}}`, "", "")
				if err := RefreshCodexAccount(ctx, cache, out, at); err == nil || loadAccount(cache).ErrorCode != "not_signed_in" {
					t.Fatal("expected sign-out")
				}
			case "login changed":
				writeCodexAuth(t, CodexHome(), map[string]any{"changed": true})
			case "different account":
				good = fakeCodexLogin(t, "other@example.com", acctResponse)
			case "identity off":
				t.Setenv("MODELPLAN_IDENTITY", "off")
				if CodexSubscription(cache, at) != "" {
					t.Fatal("identity off exposed the memoized binding")
				}
				if err := RefreshCodexAccount(ctx, cache, bad, at); err == nil {
					t.Fatal("expected failed reading")
				}
				t.Setenv("MODELPLAN_IDENTITY", "")
			case "conflicting identity":
				other := fakeCodexLogin(t, "other@example.com", `{"rateLimits":{"primary":{"usedPercent":"lots"}}}`)
				if err := RefreshCodexAccount(ctx, cache, other, at); err == nil {
					t.Fatal("expected failed reading")
				}
			case "consent withdrawn":
				withdrawCodexConsent(t, cache)
			case "hidden":
				if err := RefreshCodexAccount(hiding(cache, ref), cache, good, at); err != nil || !loadAccount(cache).Withheld {
					t.Fatal("expected hidden snapshot")
				}
			case "expired":
				at = start.Add(accountKeep + time.Minute)
			}
			if boundary != "different account" {
				if got, since := CodexSessionBinding(cache, at); got != "" || !since.IsZero() {
					t.Fatalf("retained %q since %v", got, since)
				}
			}
			if boundary == "consent withdrawn" {
				regrantCodexConsent(t)
				if got := CodexSubscription(cache, at); got != "" {
					t.Fatalf("regrant revived %q", got)
				}
			}
			at = at.Add(time.Hour)
			if err := RefreshCodexAccount(ctx, cache, good, at); err != nil {
				t.Fatal(err)
			}
			got, since := CodexSessionBinding(cache, at)
			if got == "" || !since.Equal(at) || (got != ref) != (boundary == "different account") {
				t.Fatalf("new binding %q since %v, previous %q", got, since, ref)
			}
		})
	}
}

func TestCodexSessionBindingLateTurnAfterRecovery(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	t.Setenv("CODEX_HOME", t.TempDir())
	writeCodexAuth(t, CodexHome(), map[string]any{})
	good, _ := fakeCodex(t, acctResponse)
	bad, _ := fakeCodex(t, `{"rateLimits":{"primary":{"usedPercent":"lots"}}}`)
	ctx := context.Background()
	if err := RefreshCodexAccount(ctx, cache, good, acctNow); err != nil {
		t.Fatal(err)
	}
	want := loadAccount(cache).SubscriptionRef
	if want == "" {
		t.Fatal("missing initial account")
	}
	gap := acctNow.Add(time.Hour)
	if err := RefreshCodexAccount(ctx, cache, bad, gap); err == nil || loadAccount(cache).ErrorCode != "schema_changed" {
		t.Fatal("expected failed reading")
	}
	// No observer ran between the failure and recovery.
	recovered := gap.Add(time.Hour)
	if err := RefreshCodexAccount(ctx, cache, good, recovered); err != nil {
		t.Fatal(err)
	}
	ref, cutoff := CodexSessionBinding(cache, recovered)
	if ref != want || !cutoff.Equal(acctNow) || gap.Before(cutoff) {
		t.Fatalf("late turn at %v: binding %q since %v, want %q since %v", gap, ref, cutoff, want, acctNow)
	}
}

func TestCodexSessionBindingChangesWithRuntimeAccount(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	bin, _ := fakeCodex(t, acctResponse)
	var previous string
	for i, email := range []string{"a@example.com", "b@example.com", "a@example.com"} {
		testenv.SetToolFixture(t, "MODELPLAN_TEST_CODEX_EMAIL", email)
		at := acctNow.Add(time.Duration(i) * time.Hour)
		if err := RefreshCodexAccount(context.Background(), cache, bin, at); err != nil {
			t.Fatal(err)
		}
		ref, since := CodexSessionBinding(cache, at)
		if ref == "" || ref == previous || !since.Equal(at) {
			t.Fatalf("switch %d: reference %q, cutoff %v", i, ref, since)
		}
		previous = ref
	}
}

// Adapted from CodexBar 51d986f22, CodexUsageFetcherFallbackTests.swift:111-144.
// Add valid windows and leave team_pool without an explicit ID to exercise the map key.
func TestCodexRPCKeyStyles(t *testing.T) {
	for _, tc := range []struct{ name, body string }{
		{"camel", `{
			"rateLimits":{"planType":"team"},
			"rateLimitsByLimitId":{
				"codex":{"limitId":"codex","planType":"team","rateLimitReachedType":"rate_limit_reached",
					"primary":{"usedPercent":12,"windowDurationMins":300,"resetsAt":1792148400},
					"secondary":{"usedPercent":48,"windowDurationMins":10080,"resetsAt":1792649570}},
				"extra":{"limitName":"gpt-reserve","spendControlReached":true,
					"primary":{"usedPercent":20,"windowDurationMins":300}},
				"team_pool":{"limitName":"Team pool","primary":{"usedPercent":30,"windowDurationMins":300},
					"individualLimit":{"limit":"400","used":100,"remainingPercent":75,"resetsAt":1793987862}}
			},
			"rateLimitResetCredits":{"availableCount":1,"credits":[{"id":"a","status":"available","expiresAt":1793299977}]}
		}`},
		{"snake", `{
			"rate_limits":{"plan_type":"team"},
			"rate_limits_by_limit_id":{
				"codex":{"limit_id":"codex","plan_type":"team","rate_limit_reached_type":"rate_limit_reached",
					"primary":{"used_percent":12,"window_duration_mins":300,"resets_at":1792148400},
					"secondary":{"used_percent":48,"window_duration_mins":10080,"resets_at":1792649570}},
				"extra":{"limit_name":"gpt-reserve","spend_control_reached":true,
					"primary":{"used_percent":20,"window_duration_mins":300}},
				"team_pool":{"limit_name":"Team pool","primary":{"used_percent":30,"window_duration_mins":300},
					"individual_limit":{"limit":"400","used":100,"remaining_percent":75,"resets_at":1793987862}}
			},
			"rate_limit_reset_credits":{"available_count":1,"credits":[{"id":"a","status":"available","expires_at":1793299977}]}
		}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			isolateHome(t)
			codexGrant(t, consent.ScopeCodexRuntimeUsage)
			bin, _ := fakeCodex(t, tc.body)
			cache := t.TempDir()
			if err := RefreshCodexAccount(t.Context(), cache, bin, acctNow); err != nil {
				t.Fatal(err)
			}
			s := loadAccount(cache)
			if s == nil || s.Plan != "team" || s.SubscriptionRef == "" || s.UsageRead || s.Usage != nil {
				t.Fatalf("account or wallet: %+v", s)
			}
			if s.Credits == nil || s.Credits.Count != 1 || len(s.Credits.Expiries) != 1 ||
				s.Credits.Expiries[0] == nil || s.Credits.Expiries[0].Unix() != 1793299977 {
				t.Fatalf("reset cards: %+v", s.Credits)
			}
			want := []struct {
				limit   string
				used    float64
				minutes int
				reset   int64
			}{
				{"", 12, 300, 1792148400},
				{"", 100, 10080, 1792649570},
				{"reserve", 100, 300, 0},
				{"team_pool", 30, 300, 0},
				{"credits", 25, 0, 1793987862},
			}
			if len(s.Windows) != len(want) {
				t.Fatalf("windows: %+v", s.Windows)
			}
			for i, expected := range want {
				w := s.Windows[i]
				var reset int64
				if w.ResetsAt != nil {
					reset = w.ResetsAt.Unix()
				}
				if w.Limit != expected.limit || w.UsedPercent == nil || *w.UsedPercent != expected.used ||
					w.WindowMinutes != expected.minutes || reset != expected.reset {
					t.Errorf("window %d: %+v, want %+v", i, w, expected)
				}
			}

			var report Report
			applyAccount(&report, cache, acctNow)
			if len(report.Accounts) != 1 {
				t.Fatalf("missing account: %+v", report.Accounts)
			}
			Evaluate(&report.Accounts[0], acctNow)
			row := replayRow(t, report, "codex", acctNow)
			if row == nil || len(row.Accounts) != 1 {
				t.Fatalf("missing account row: %+v", row)
			}
			// The snapshot keeps team_pool. Rows use the public label for unreviewed limits.
			found := false
			for _, w := range row.Accounts[0].Windows {
				if w.LimitKey == "other" && w.Label.EN == "Other limit" && w.RemainingPercent != nil && *w.RemainingPercent == 70 {
					found = true
				}
			}
			if !found {
				t.Fatalf("missing team_pool window: %+v", row.Accounts[0].Windows)
			}

			bad, _ := fakeCodex(t, `{"rate_limits":{"primary":{"used_percent":"oops","window_duration_mins":300}}}`)
			later := acctNow.Add(10 * time.Minute)
			if err := RefreshCodexAccount(t.Context(), cache, bad, later); err == nil {
				t.Fatal("malformed refresh succeeded")
			}
			failed := loadAccount(cache)
			if failed == nil || failed.ErrorCode != "schema_changed" || failed.Good == nil || failed.Good.SubscriptionRef != s.SubscriptionRef {
				t.Fatalf("failed refresh lost the prior account: %+v", failed)
			}
		})
	}
}

func TestCodexRPCSingleBucketKeyStyles(t *testing.T) {
	for _, body := range []string{
		`{"ordinaryUsageAllowed":false,"rateLimits":{"limitId":"named_pool","planType":"pro",
			"primary":{"usedPercent":31,"windowDurationMins":300},"credits":{"hasCredits":true,"balance":"18"}}}`,
		`{"ordinary_usage_allowed":false,"rate_limits":{"limit_id":"named_pool","plan_type":"pro",
			"primary":{"used_percent":31,"window_duration_mins":300},"credits":{"has_credits":true,"balance":"18"}}}`,
	} {
		var r rlResponse
		if err := json.Unmarshal([]byte(body), &r); err != nil {
			t.Fatal(err)
		}
		s := snapFrom(&r, acctNow)
		if s.Plan != "pro" || len(s.Windows) != 1 || s.Windows[0].Limit != "named_pool" ||
			s.Windows[0].UsedPercent == nil || *s.Windows[0].UsedPercent != 100 {
			t.Fatalf("account-wide limit: %+v", s)
		}
		if !s.UsageRead || s.Usage == nil || s.Usage.Balance == nil || *s.Usage.Balance != 18 {
			t.Fatalf("wallet: %+v", s.Usage)
		}
	}
}

func TestCodexRPCRejectsMalformedKeyStyles(t *testing.T) {
	for _, body := range []string{
		`{"rateLimits":{"primary":{"usedPercent":"oops"},"secondary":{"usedPercent":25,"windowDurationMins":10080}}}`,
		`{"rate_limits":{"primary":{"used_percent":"oops"},"secondary":{"used_percent":25,"window_duration_mins":10080}}}`,
		`{"rate_limits_by_limit_id":{"team_pool":{"primary":{"window_duration_mins":"300"}}}}`,
		`{"rate_limits":{"primary":{"usedPercent":10,"used_percent":20}}}`,
		`{"rate_limits":{"limit_id":42}}`,
		`{"rate_limit_reset_credits":{"available_count":"1"}}`,
	} {
		var r rlResponse
		if err := json.Unmarshal([]byte(body), &r); err == nil {
			t.Errorf("accepted invalid RPC result: %s", body)
		}
	}
}

func TestCodexSavedLoginMonthlyOnly(t *testing.T) {
	for _, tc := range []struct {
		name, body string
	}{
		{"root", `{"plan_type":"team","individual_limit":{"limit":200,"used":50,"resets_at":1793987862}}`},
		{"rate limit", `{"plan_type":"team","rate_limit":{"primary_window":null,"individualLimit":{"limit":"200","remainingPercent":75,"resetsAt":1793987862}}}`},
		{"spend control", `{"plan_type":"team","rate_limit":{},"spend_control":{"individual_limit":{"limit":200,"remaining_percent":"75","resets_at":1793987862}}}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			limits := codexUsageLimits([]byte(tc.body), acctNow)
			if limits == nil {
				t.Fatal("saved login rejected a monthly-only response")
			}
			s := snapFrom(&rlResponse{RateLimitsByLimitID: limits}, acctNow)
			if s.Plan != "team" || s.UsageRead || s.Usage != nil || len(s.Windows) != 1 {
				t.Fatalf("unexpected account: %+v", s)
			}
			w := s.Windows[0]
			if w.Kind != "monthly" || w.Limit != "credits" || w.UsedPercent == nil || *w.UsedPercent != 25 ||
				!w.DurationUnreported || w.WindowMinutes != 0 || w.ResetMode != "fixed" || w.ResetsAt == nil || w.ResetsAt.Unix() != 1793987862 {
				t.Fatalf("unexpected monthly window: %+v", w)
			}
		})
	}
}

func TestCodexMonthlyCreditsBeatOlderLogs(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	var reply rlResponse
	if err := json.Unmarshal([]byte(`{"rateLimits":{"individualLimit":{"used":0}}}`), &reply); err != nil {
		t.Fatal(err)
	}
	if err := save(cache, snapFrom(&reply, acctNow)); err != nil {
		t.Fatal(err)
	}
	old := acctNow.Add(-time.Minute)
	report := Report{Accounts: []Account{{Source: "codex", ObservedAt: old,
		Windows: []Window{{Kind: "weekly", UsedPercent: ptr(30.0), ObservedAt: old}}}}}
	applyAccount(&report, cache, acctNow)
	if len(report.Accounts) != 1 || report.Accounts[0].Via != "codex-account" ||
		!CodexRuntimeAvailable(cache, consent.Capture(), acctNow) {
		t.Fatalf("fresh zero credits lost to logs: %+v", report.Accounts)
	}
}

func TestCodexMonthlyCreditsReset(t *testing.T) {
	for _, body := range []string{
		`{"rateLimits":{"individualLimit":{"used":12.5,"resetsAt":1793987862}}}`,
		`{"individual_limit":{"used":12.5,"resets_at":1793987862}}`,
	} {
		e := (codexAdapter{}).ParseWindows(json.RawMessage(body), acctNow)
		a := Account{Windows: e.Windows, ObservedAt: acctNow}
		Evaluate(&a, time.Unix(1793987862, 0))
		if len(a.Windows) != 1 || a.Windows[0].UnknownReason != "reset_passed" || a.Windows[0].UsedCredits != nil {
			t.Fatalf("monthly credits survived reset: %+v", a.Windows)
		}
	}
}

func TestCodexMonthlyCreditsDesktop(t *testing.T) {
	e := (codexAdapter{}).ParseWindows(json.RawMessage(`{"individual_limit":{"used":12.5}}`), acctNow)
	a := Account{Source: "codex", Via: "codex-account", Windows: e.Windows, ObservedAt: acctNow}
	Evaluate(&a, acctNow)
	row := replayRow(t, Report{Accounts: []Account{a}}, "codex", acctNow)
	if row == nil || len(row.Accounts) != 1 || len(row.Accounts[0].Windows) != 1 {
		t.Fatalf("missing monthly credits: %+v", row)
	}
	w := row.Accounts[0].Windows[0]
	if w.UsedCredits == nil || *w.UsedCredits != 12.5 || w.RemainingPercent != nil || row.Accounts[0].Credits != nil {
		t.Fatalf("wrong monthly credits: %+v", w)
	}
}

func TestCodexMonthlyCreditsJSON(t *testing.T) {
	e := (codexAdapter{}).ParseWindows(json.RawMessage(`{"individual_limit":{"used":12.5}}`), acctNow)
	data, err := json.Marshal(e.Windows[0])
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]any
	if err := json.Unmarshal(data, &fields); err != nil {
		t.Fatal(err)
	}
	if _, dollars := fields["usedUsd"]; dollars || fields["usedCredits"] != 12.5 {
		t.Fatalf("wrong credits unit: %s", data)
	}
}

func TestCodexUncappedMonthlyCredits(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		want       float64
	}{
		{"saved login", `{"spend_control":{"individual_limit":{"used":"12.5"}}}`, 12.5},
		{"runtime", `{"rateLimits":{"individualLimit":{"limit":null,"used":0}}}`, 0},
		{"zero limit", `{"individual_limit":{"limit":0,"used":8}}`, 8},
		{"inactive", `{"rateLimits":{"individualLimit":{"enforcementMode":"disabled","limit":0,"used":3}}}`, 3},
		{"inactive with configured limit", `{"individual_limit":{"enforcement_mode":"off","limit":100,"used":4}}`, 4},
		{"unreadable", `{"individual_limit":{"used":"NaN"}}`, -1},
		{"bad limit", `{"individual_limit":{"limit":"unknown","used":5}}`, -1},
		{"bad enforcement", `{"individual_limit":{"enforcement_mode":false,"used":5}}`, -1},
		{"wrong unit", `{"individual_limit":{"balance_unit":"usd","used":5}}`, -1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := (codexAdapter{}).ParseWindows(json.RawMessage(tc.body), acctNow)
			if tc.want < 0 && len(e.Windows) == 0 {
				return
			}
			if e.Status != "ok" || len(e.Windows) != 1 {
				t.Fatalf("unexpected reading: %+v", e)
			}
			a := Account{Windows: e.Windows, ObservedAt: acctNow}
			Evaluate(&a, acctNow)
			w := a.Windows[0]
			if w.Kind != "monthly" || w.Limit != "credits" || w.UsedCredits == nil || *w.UsedCredits != tc.want || w.UsedUSD != nil ||
				w.LimitUSD != nil || w.UsedPercent != nil || w.RemainingPercent != nil {
				t.Fatalf("unexpected monthly credits: %+v", w)
			}
		})
	}
}

func TestCodexSavedLoginMonthlyOnlyRejectsInvalidResponses(t *testing.T) {
	for _, body := range []string{
		`{"individual_limit":{"limit":0,"used":0}}`,
		`{"individual_limit":{"limit":100}}`,
		`{"individual_limit":{"limit":100,"remaining_percent":101}}`,
		`{"individual_limit":{"limit":100,"used":"NaN"}}`,
		`{"individual_limit":{"limit":100,"used":25},"rate_limit":{"primary_window":{}}}`,
		`{"individual_limit":{"limit":100,"used":25},"rate_limit":{"secondary_window":"invalid"}}`,
		`{"plan_type":"team","rate_limit":{}}`,
		`{"individual_limit":{"limit":100,"used":25}`,
	} {
		if codexUsageLimits([]byte(body), acctNow) != nil {
			t.Errorf("accepted invalid response: %s", body)
		}
	}
}

func TestCodexMonthlyCreditLimit(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		oauth      bool
		windows    int
	}{
		{"app server", `{"rateLimits":{"individualLimit":{"limit":"200","used":50,"resetsAt":1793987862}},"rateLimitsByLimitId":{"codex":{"primary":{"windowDurationMins":300,"usedPercent":12}}}}`, false, 2},
		{"saved login", `{"plan_type":"team","rate_limit":{"primary_window":{"limit_window_seconds":18000,"used_percent":12}},"spend_control":{"individual_limit":{"limit":200,"remaining_percent":"75","resets_at":1793987862}}}`, true, 2},
		{"saved login monthly only", `{"plan_type":"team","individual_limit":{"limit":200,"used":50,"resets_at":1793987862}}`, true, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			isolateHome(t)
			var bin string
			if tc.oauth {
				home, srv, runtime, _ := codexOAuthFixture(t)
				writeCodexAuth(t, home, codexSignedIn(t, acctNow.Add(240*time.Hour)))
				srv.body = []byte(tc.body)
				bin = runtime
			} else {
				codexGrant(t, consent.ScopeCodexRuntimeUsage)
				bin, _ = fakeCodex(t, tc.body)
			}
			cache := t.TempDir()
			if err := RefreshCodexAccount(t.Context(), cache, bin, acctNow); err != nil {
				t.Fatal(err)
			}
			var report Report
			applyAccount(&report, cache, acctNow)
			Evaluate(&report.Accounts[0], acctNow)
			row := replayRow(t, report, "codex", acctNow)
			if row == nil || len(row.Accounts) != 1 || len(row.Accounts[0].Windows) != tc.windows {
				t.Fatalf("expected %d windows, got %+v", tc.windows, row)
			}
			if tc.oauth {
				s := loadAccount(cache)
				if s == nil || s.Route != "oauth" || s.Credits == nil || s.Credits.Count != 2 {
					t.Fatalf("missing saved-login reset credits: %+v", s)
				}
			}
			for _, w := range row.Accounts[0].Windows {
				if w.Role == rows.RoleMonthly && w.LimitKey == "credits" && w.RemainingPercent != nil && *w.RemainingPercent == 75 && w.ResetsAt != nil && w.ResetsAt.Unix() == 1793987862 {
					return
				}
			}
			t.Fatalf("missing monthly credit limit: %+v", row.Accounts[0].Windows)
		})
	}
}

func TestCodexMonthlyCreditLimitPrecedence(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		want       float64
	}{
		{"root before nested", `{"individual_limit":{"limit":100,"used":15},"rate_limit":{"primary_window":{"limit_window_seconds":18000,"used_percent":12},"individualLimit":{"limit":10,"used":3}},"spend_control":{"individual_limit":{"limit":10,"used":5}}}`, 15},
		{"nested before spend control", `{"rate_limit":{"primary_window":{"limit_window_seconds":18000,"used_percent":12},"individualLimit":{"limit":10,"used":3}},"spend_control":{"individual_limit":{"limit":10,"used":5}}}`, 30},
		{"repeated in buckets", `{"rateLimitsByLimitId":{"codex":{"primary":{"windowDurationMins":300,"usedPercent":12},"individualLimit":{"limit":5,"used":6}},"extra":{"individual_limit":{"limit":5,"used":6}}}}`, 100},
		{"malformed usage", `{"rateLimits":{"primary":{"windowDurationMins":300,"usedPercent":12},"individualLimit":{"limit":5,"used":"NaN"}}}`, -1},
		{"unbounded", `{"rateLimits":{"primary":{"windowDurationMins":300,"usedPercent":12},"individualLimit":{"limit":0,"used":0}}}`, -1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := (codexAdapter{}).ParseWindows(json.RawMessage(tc.body), acctNow)
			if e.Status != "ok" || len(e.Windows) == 0 || e.Windows[0].Kind != "five_hour" {
				t.Fatalf("missing session window: %+v", e)
			}
			if tc.want < 0 && len(e.Windows) == 1 {
				return
			}
			if len(e.Windows) != 2 || e.Windows[1].Kind != "monthly" || *e.Windows[1].UsedPercent != tc.want || e.Windows[1].ResetsAt != nil {
				t.Fatalf("unexpected windows: %+v", e.Windows)
			}
		})
	}
}

func TestRefreshCodexAccountUnreadablePerformance(t *testing.T) {
	for name, contents := range map[string]string{
		"damaged":      `{"schemaVersion":4,"sessions":[`,
		"newer":        `{"schemaVersion":99,"since":"2026-01-01T00:00:00Z","future":true}`,
		"identity off": `{"schemaVersion":99,"since":"2026-01-01T00:00:00Z","sessions":[{"source":"codex","held":{"ref":"old"}}]}`,
	} {
		t.Run(name, func(t *testing.T) {
			isolateHome(t)
			if name == "identity off" {
				t.Setenv("MODELPLAN_IDENTITY", "off")
			}
			cache := t.TempDir()
			bin, _ := fakeCodex(t, acctResponse)
			path := speed.PerfPath(cache)
			if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte(contents), 0600); err != nil {
				t.Fatal(err)
			}
			if _, ok := speed.LoadPerf(cache); ok {
				t.Fatal("fixture is readable")
			}
			err := refreshCodexAccount(context.Background(), ProductionWatchPaths(cache), func(context.Context) string { return bin }, acctNow)
			if got, readErr := os.ReadFile(path); readErr != nil || string(got) != contents {
				t.Fatalf("performance file changed: %v", readErr)
			}
			if err != nil {
				t.Fatal(err)
			}
			s := loadAccount(cache)
			if s == nil || s.Status != "ok" || !s.ObservedAt.Equal(acctNow) || len(s.Windows) != 2 ||
				s.Windows[0].UsedPercent == nil || *s.Windows[0].UsedPercent != 12 {
				t.Fatalf("missing refreshed quota: %+v", s)
			}
		})
	}
}
