// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

const hiddenRef = "0123456789abcdef"

func excludeList(ids ...string) wire.ReadExclusions {
	return wire.ReadExclusions{Members: append([]string{}, ids...)}
}

// newExclusionRig is the schedule rig with one known subscription of its provider.
func newExclusionRig(t *testing.T) *scheduleRig {
	r := newScheduleRig(t)
	ref := hiddenRef
	r.backend.view.Projection.Rows = []rows.Row{{ID: "kimi", State: rows.StateFresh, Accounts: []rows.Account{{Route: rows.RouteSavedLoginAPI, SubscriptionRef: &ref}}}}
	return r
}

// exclude sends the list as the app does after the handshake.
func (r *scheduleRig) exclude(ids ...string) {
	r.t.Helper()
	raw, _ := json.Marshal(excludeList(ids...))
	if _, err := r.s.ExclusionsHandler().Handle(context.Background(), raw, r.backend.view.Stamp); err != nil {
		r.t.Fatal(err)
	}
	r.settle()
}

func TestAScheduledReadSkipsAHiddenSubscriptionUntilItIsShown(t *testing.T) {
	r := newExclusionRig(t)
	r.engine()
	r.want(0)
	r.exclude(hiddenRef)
	r.at(6 * time.Minute)
	r.at(20 * time.Minute)
	r.want(0)
	if last := r.s.Decisions(); last[len(last)-1].Reason != wire.DecisionWithheld {
		t.Fatalf("the skipped read has no reason: %+v", last)
	}
	r.exclude() // shown again: read at once, without waiting for the next pass or a new consent
	r.want(0, 20*time.Minute)
	r.at(26 * time.Minute)
	r.want(0, 20*time.Minute, 26*time.Minute)
}

// Without a list an engine reads as before, and so it does for a list that names someone else.
func TestAnEngineWithoutAListReadsEverything(t *testing.T) {
	r := newExclusionRig(t)
	r.engine()
	r.at(6 * time.Minute)
	r.want(0, 6*time.Minute)
	r.exclude("fedcba9876543210")
	r.at(12 * time.Minute)
	r.want(0, 6*time.Minute, 12*time.Minute)
}

// The menu's Refresh, every Retry and the Dock card's button send this one request without a scope.
func TestAGeneralRefreshSkipsAHiddenSubscription(t *testing.T) {
	r := newExclusionRig(t)
	r.engine()
	r.want(0)
	r.exclude(hiddenRef)
	r.clock.set(r.start.Add(6 * time.Minute))
	for _, params := range []wire.RefreshRequestParams{{}, {Scopes: []string{scheduleScope}}} {
		result, _, err := r.s.Request(context.Background(), params)
		if err != nil || len(result) != 1 || result[0].DisabledReason == nil || *result[0].DisabledReason != wire.RefreshWithheld {
			t.Fatalf("a hidden subscription was scheduled: %+v %v", result, err)
		}
	}
	r.settle()
	r.want(0)
}

// The user's refresh of the one subscription by name is an explicit act and may read it.
func TestAMemberRefreshStillReadsTheNamedSubscription(t *testing.T) {
	backend, paths, _, member := memberFixture(t)
	read := make(chan string, 1)
	s := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths,
		Run: func(_ context.Context, _ quota.Paths, scope string, _ time.Time) error { read <- scope; return nil }})
	defer s.Close()
	s.Exclude(excludeList(member.SubscriptionRef))
	if result, _, err := s.RequestMember(context.Background(), member); err != nil || result.Outcome != wire.MemberRefreshStarted {
		t.Fatalf("refused: %+v %v", result, err)
	}
	expectScope(t, read, consent.ScopeCodexRuntimeUsage)
}

func expectScope(t *testing.T, read chan string, want string) {
	t.Helper()
	select {
	case got := <-read:
		if got != want {
			t.Fatalf("read %s, want %s", got, want)
		}
	case <-time.After(20 * time.Second):
		t.Fatalf("%s was not read", want)
	}
}

// The list changes after the job left the queue and was checked: the last check before the provider
// sees the new list.
func TestAHideThatOvertakesAPreparedReadStopsIt(t *testing.T) {
	r := newExclusionRig(t)
	r.planned = func() { r.s.Exclude(excludeList(hiddenRef)) }
	r.engine()
	r.want()
	r.exclude()
	r.want(0)
}

// A read that was already sent ends as usual; the hide holds for everything after it.
func TestAHideDuringAReadHoldsForTheNextOne(t *testing.T) {
	r := newExclusionRig(t)
	r.during = func() { r.s.Exclude(excludeList(hiddenRef)) }
	r.engine()
	r.want(0)
	r.at(6 * time.Minute)
	r.want(0)
	if got := r.s.Decisions(); got[len(got)-1].Reason != wire.DecisionWithheld {
		t.Fatalf("the next read was not withheld: %+v", got)
	}
}

// The list is not stored: a restarted engine reads nothing hidden because the handshake carries the
// list, ahead of the first automatic read.
func TestARestartedEngineIsToldBeforeItsFirstRead(t *testing.T) {
	r := newExclusionRig(t)
	r.engine()
	r.want(0)
	r.stop()
	r.clock.set(r.start.Add(6 * time.Minute))
	r.hidden = []string{hiddenRef}
	r.engine()
	r.at(12 * time.Minute)
	r.want(0)
}

func TestTheHandshakeListArrivesBeforeTheSession(t *testing.T) {
	var mu sync.Mutex
	var order []string
	started := make(chan struct{})
	c := startClient(t, Config{Backend: newMemoryBackend(),
		Exclude: func(list wire.ReadExclusions) {
			mu.Lock()
			order = append(order, list.Members...)
			mu.Unlock()
		},
		SessionStarted: func() {
			mu.Lock()
			order = append(order, "session")
			mu.Unlock()
			close(started)
		}})
	c.readMessages()
	hello := func(id int, list any) map[string]json.RawMessage {
		c.send(t, id, "initialize", map[string]any{"sessionId": "s", "protocolVersion": "1.0", "appVersion": "test", "capabilities": []string{}, "doNotRead": list})
		return c.next(t, func(m map[string]json.RawMessage) bool { return string(m["id"]) == string(rune('0'+id)) })
	}
	if m := hello(1, map[string]any{"members": []string{""}}); m["error"] == nil {
		t.Fatal("an empty id was accepted")
	}
	if m := hello(2, map[string]any{"members": []string{hiddenRef}}); m["error"] != nil {
		t.Fatalf("initialize: %s", m["error"])
	}
	select {
	case <-started:
	case <-time.After(20 * time.Second):
		t.Fatal("no session")
	}
	mu.Lock()
	defer mu.Unlock()
	if !slices.Equal(order, []string{hiddenRef, "session"}) {
		t.Fatalf("order: %v", order)
	}
}

// A refresh sent after a list must see it, though each request runs on its own goroutine.
func TestARefreshDoesNotOvertakeAnEarlierList(t *testing.T) {
	entered, release := make(chan struct{}), make(chan struct{})
	applied, refreshed := make(chan struct{}), make(chan bool, 1)
	c := startClient(t, Config{Backend: newMemoryBackend(), Handlers: map[string]Handler{
		"reads/exclude": {Control: true, Handle: func(context.Context, json.RawMessage, Stamp) (Reply, error) {
			close(entered)
			<-release
			close(applied)
			return Reply{Data: wire.Empty{}}, nil
		}},
		"refresh/request": {Handle: func(context.Context, json.RawMessage, Stamp) (Reply, error) {
			select {
			case <-applied:
				refreshed <- true
			default:
				refreshed <- false
			}
			return Reply{Data: wire.Empty{}}, nil
		}},
	}})
	c.initialize(t)
	c.send(t, 2, "reads/exclude", excludeList(hiddenRef))
	<-entered
	c.send(t, 3, "refresh/request", map[string]any{})
	select {
	case <-refreshed:
		t.Fatal("the refresh overtook the list")
	case <-time.After(200 * time.Millisecond):
	}
	close(release)
	if !<-refreshed {
		t.Fatal("the refresh ran before the list was applied")
	}
}

func TestTheListIsChecked(t *testing.T) {
	s := NewRefreshScheduler(context.Background(), RefreshConfig{})
	defer s.Close()
	many, _ := json.Marshal(wire.ReadExclusions{Members: slices.Repeat([]string{"a"}, wire.MaxReadExclusions+1)})
	for _, raw := range []string{`{}`, `{"members":null}`, `{"members":[""]}`, `{"members":["a"],"other":1}`, string(many)} {
		if _, err := s.ExclusionsHandler().Handle(context.Background(), json.RawMessage(raw), Stamp{}); err == nil {
			t.Fatalf("accepted %.60s", raw)
		}
	}
}

// A credential the app hands over after the hide is not read with.
func TestACredentialThatArrivesAfterAHideIsNotReadWith(t *testing.T) {
	const scope = consent.ScopeClaudeAccountUsageSavedLogin
	for _, member := range []bool{false, true} {
		backend, paths, _ := claudeGrantFixture(t)
		ref := hiddenRef
		backend.view.Projection.Rows = []rows.Row{{ID: "claude", Accounts: []rows.Account{{Route: rows.RouteSavedLoginAPI, SubscriptionRef: &ref}}}}
		reads := 0
		s := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths,
			Plan: func(_ quota.Paths, _ string, at time.Time) (quota.ScopeRefreshPlan, error) {
				return quota.ScopeRefreshPlan{Admitted: true, BudgetKnown: true, At: at}, nil
			},
			Run:     func(context.Context, quota.Paths, string, time.Time) error { reads++; return nil },
			Outcome: func(quota.Paths, string, time.Time) string { return "succeeded" }})
		defer s.Close()
		s.Exclude(excludeList(ref))
		token := "synthetic-grant"
		err := s.AcceptCredential(context.Background(), backend.view.Stamp, CredentialNeed{Provider: "claude", Scope: scope, manualRefresh: true, member: member},
			wire.CredentialResult{OperationID: "op", Outcome: wire.OutcomeOK, AccessToken: &token})
		if err != nil || (reads == 1) != member {
			t.Fatalf("member=%v: %d reads, %v", member, reads, err)
		}
	}
}

func TestWithheldNeedsEveryAccountOfTheReadHidden(t *testing.T) {
	a, b := hiddenRef, "fedcba9876543210"
	const scope = consent.ScopeCodexRuntimeUsage
	live := func(ref *string) rows.Account { return rows.Account{Route: rows.RouteRuntimeRPC, SubscriptionRef: ref} }
	local := rows.Account{Route: rows.RouteLocalLog}
	for name, c := range map[string]struct {
		accounts []rows.Account
		hidden   []string
		scope    string
		want     bool
	}{
		"hidden":                        {[]rows.Account{live(&a)}, []string{a}, scope, true},
		"one of two":                    {[]rows.Account{live(&a), live(&b)}, []string{a}, scope, false},
		"both":                          {[]rows.Account{live(&a), live(&b)}, []string{a, b}, scope, true},
		"another route is shown":        {[]rows.Account{live(&a), local}, []string{a}, scope, true},
		"only another route, hidden":    {[]rows.Account{local}, []string{"codex#local_log"}, scope, true},
		"only another route, shown":     {[]rows.Account{local}, []string{a}, scope, false},
		"unverified":                    {[]rows.Account{live(nil)}, []string{"codex#runtime_rpc"}, scope, true},
		"unverified accounts, no id":    {[]rows.Account{live(nil), live(nil)}, []string{"codex#runtime_rpc"}, scope, false},
		"nothing known yet":             {nil, []string{a}, scope, false},
		"local logs are never withheld": {[]rows.Account{local}, []string{"codex#local_log"}, consent.ScopeCodexLocalHistory, false},
	} {
		excluded := map[string]bool{}
		for _, id := range c.hidden {
			excluded[id] = true
		}
		view := View{Projection: rows.Projection{Rows: []rows.Row{{ID: "codex", Accounts: c.accounts}}}}
		if got := withheld(view, c.scope, excluded); got != c.want {
			t.Errorf("%s: withheld %v", name, got)
		}
	}
}

// Every profile that is still granted is hidden, while an account of an earlier one is still listed as
// shown. The request must find nothing left, as its job would: a job that is queued and dropped again
// would be planned again at once, forever.
func TestARequestAndItsJobAgreeWhenOnlyHiddenProfilesAreLeft(t *testing.T) {
	const scope = consent.ScopeClaudeAccountUsageSavedLogin
	backend, pathsFor, _ := claudeGrantFixture(t)
	now := time.Date(2026, 12, 15, 8, 0, 0, 0, time.UTC)
	paths := pathsFor(consent.Capture())
	// The real reader gives the granted profile its locator. There is no sign-in, so it sends nothing.
	_ = quota.ExecuteScopeRefresh(context.Background(), paths, scope, now)
	input := rows.Input{Now: now}
	quota.AppendManagedRows(&input, paths)
	if len(input.Profiles) != 1 || input.Profiles[0].AccountLocator == nil {
		t.Fatalf("the fixture has no profile: %+v", input.Profiles)
	}
	current, old := *input.Profiles[0].AccountLocator, "fedcba9876543210"
	backend.view.Scopes = []string{scope}
	backend.view.Projection.Rows = []rows.Row{{ID: "claude", Accounts: []rows.Account{
		{Route: rows.RouteSavedLoginAPI, SubscriptionRef: &current, AccountLocator: &current},
		{Route: rows.RouteSavedLoginAPI, SubscriptionRef: &old},
	}}}
	s := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: pathsFor, Now: func() time.Time { return now },
		Plan: func(_ quota.Paths, _ string, at time.Time) (quota.ScopeRefreshPlan, error) {
			return quota.ScopeRefreshPlan{Admitted: true, BudgetKnown: true, At: at}, nil
		},
		Run: func(context.Context, quota.Paths, string, time.Time) error { t.Error("read"); return nil }})
	defer s.Close()
	s.Exclude(excludeList(current))
	result, _, err := s.Request(context.Background(), wire.RefreshRequestParams{})
	if err != nil || len(result) != 1 || result[0].DisabledReason == nil || *result[0].DisabledReason != wire.RefreshWithheld {
		t.Fatalf("queued a read its job would drop: %+v %v", result, err)
	}
}

// The rows name no account yet, so the job must run. Its reader gets the list and can stop once it
// knows whose login it is; the user's refresh of one named subscription gets none.
func TestAReadOfAnUnknownAccountCarriesTheList(t *testing.T) {
	r := newExclusionRig(t)
	known := r.backend.view.Projection.Rows
	r.backend.view.Projection.Rows = nil
	r.hidden = []string{hiddenRef}
	var stops []bool
	r.inspect = func(ctx context.Context) { stops = append(stops, quota.HiddenAccount(ctx, hiddenRef)) }
	r.engine()
	r.want(0)
	if len(stops) != 1 || !stops[0] {
		t.Fatalf("the reader was not told: %v", stops)
	}
	// It named the hidden account: the next read is withheld by the rows.
	r.backend.view.Projection.Rows = known
	r.at(6 * time.Minute)
	r.want(0)

	backend, paths, _, member := memberFixture(t)
	told := make(chan bool, 1)
	s := NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: paths,
		Run: func(ctx context.Context, _ quota.Paths, _ string, _ time.Time) error {
			told <- quota.HiddenAccount(ctx, member.SubscriptionRef)
			return nil
		}})
	defer s.Close()
	s.Exclude(excludeList(member.SubscriptionRef))
	if _, _, err := s.RequestMember(context.Background(), member); err != nil {
		t.Fatal(err)
	}
	select {
	case got := <-told:
		if got {
			t.Fatal("the named refresh was told to stop")
		}
	case <-time.After(20 * time.Second):
		t.Fatal("the named refresh did not run")
	}
}

// A reader with two profiles takes them in turn. The read after one is shown again goes to that one, and never to a
// profile that was hidden again meanwhile.
func TestShowingAProfileReadsThatProfile(t *testing.T) {
	const scope = consent.ScopeClaudeAccountUsageSavedLogin
	backend, pathsFor, _ := claudeGrantFixture(t)
	roots := []string{t.TempDir(), t.TempDir()}
	two := func(admission consent.Admission) quota.Paths {
		p := pathsFor(admission)
		grant := p.ReaderAccess.Grants["claude"]
		grant.Profiles = []quota.ReaderProfile{{Root: roots[0]}, {Root: roots[1]}}
		p.ReaderAccess = &quota.ReaderAccess{Grants: map[string]quota.ReaderGrant{"claude": grant}}
		return p
	}
	now := time.Date(2026, 12, 15, 8, 0, 0, 0, time.UTC)
	// One turn each gives both profiles their locator. There is no sign-in, so nothing is sent.
	for i := range roots {
		_ = quota.ExecuteScopeRefresh(context.Background(), two(consent.Capture()), scope, now.Add(time.Duration(i)*2*time.Hour))
	}
	input := rows.Input{Now: now}
	quota.AppendManagedRows(&input, two(consent.Capture()))
	if len(input.Profiles) != 2 || input.Profiles[0].AccountLocator == nil || input.Profiles[1].AccountLocator == nil {
		t.Fatalf("the fixture has no two profiles: %+v", input.Profiles)
	}
	refs := []string{}
	for _, root := range roots {
		for _, locator := range []string{*input.Profiles[0].AccountLocator, *input.Profiles[1].AccountLocator} {
			narrowed, ok := quota.NarrowMemberPaths(two(consent.Capture()), "claude", locator, "")
			if ok && narrowed.ReaderAccess.Grants["claude"].Profiles[0].Root == root {
				refs = append(refs, locator)
			}
		}
	}
	if len(refs) != 2 {
		t.Fatalf("no locator for each profile: %v", refs)
	}
	backend.view.Scopes = []string{scope}
	backend.view.Projection.Rows = []rows.Row{{ID: "claude", Accounts: []rows.Account{
		{Route: rows.RouteSavedLoginAPI, SubscriptionRef: &refs[0], AccountLocator: &refs[0]},
		{Route: rows.RouteSavedLoginAPI, SubscriptionRef: &refs[1], AccountLocator: &refs[1]},
	}}}
	read := make(chan []string, 4)
	start := func() *RefreshScheduler {
		return NewRefreshScheduler(context.Background(), RefreshConfig{Backend: backend, Paths: two,
			Now: func() time.Time { return now.Add(24 * time.Hour) },
			Plan: func(_ quota.Paths, _ string, at time.Time) (quota.ScopeRefreshPlan, error) {
				return quota.ScopeRefreshPlan{Admitted: true, BudgetKnown: true, At: at}, nil
			},
			Run: func(_ context.Context, p quota.Paths, _ string, _ time.Time) error {
				got := []string{}
				for _, profile := range p.ReaderAccess.Grants["claude"].Profiles {
					got = append(got, profile.Root)
				}
				read <- got
				return nil
			}})
	}
	next := func() []string {
		t.Helper()
		select {
		case got := <-read:
			return got
		case <-time.After(20 * time.Second):
			t.Fatal("nothing was read")
			return nil
		}
	}
	s := start()
	defer s.Close()
	s.Exclude(excludeList(refs[1]))
	raw, _ := json.Marshal(excludeList())
	if _, err := s.ExclusionsHandler().Handle(context.Background(), raw, backend.view.Stamp); err != nil {
		t.Fatal(err)
	}
	if got := next(); !slices.Equal(got, roots[1:]) {
		t.Fatalf("showing the second profile read %v", got)
	}

	hidden := start()
	defer hidden.Close()
	hidden.prefer(scope, backend.view.Projection.Rows[0].Accounts[1])
	hidden.Exclude(excludeList(refs[1]))
	if _, _, err := hidden.Request(context.Background(), wire.RefreshRequestParams{Scopes: []string{scope}}); err != nil {
		t.Fatal(err)
	}
	if got := next(); !slices.Equal(got, roots[:1]) {
		t.Fatalf("a profile hidden again was read: %v", got)
	}
}

// orderedCredentials reports whether the list was applied when the result of a Keychain grant reached the backend,
// which is where its read starts.
type orderedCredentials struct {
	*memoryBackend
	applied chan struct{}
	read    chan bool
}

func (b *orderedCredentials) AcceptCredential(context.Context, Stamp, CredentialNeed, wire.CredentialResult) error {
	select {
	case <-b.applied:
		b.read <- true
	default:
		b.read <- false
	}
	return nil
}

func TestACredentialResultDoesNotOvertakeAnEarlierList(t *testing.T) {
	entered, release := make(chan struct{}), make(chan struct{})
	backend := &orderedCredentials{memoryBackend: newMemoryBackend(), applied: make(chan struct{}), read: make(chan bool, 1)}
	c := startClient(t, Config{Backend: backend, Handlers: map[string]Handler{
		"reads/exclude": {Control: true, Handle: func(context.Context, json.RawMessage, Stamp) (Reply, error) {
			close(entered)
			<-release
			close(backend.applied)
			return Reply{Data: wire.Empty{}}, nil
		}},
	}})
	c.initialize(t)
	go c.server.requestGrantedCredential(CredentialNeed{Provider: "claude", Scope: testScope, Interactive: true}, c.server.currentStamp(), time.Now().Add(time.Minute))
	request := credentialRequestOf(t, c)
	c.send(t, 2, "reads/exclude", excludeList(hiddenRef))
	<-entered
	token := "synthetic-grant"
	c.send(t, 3, "credentials/result", wire.CredentialResult{OperationID: request.Data.OperationID, Outcome: wire.OutcomeOK, AccessToken: &token})
	select {
	case <-backend.read:
		t.Fatal("the credential result overtook the list")
	case <-time.After(200 * time.Millisecond):
	}
	close(release)
	select {
	case applied := <-backend.read:
		if !applied {
			t.Fatal("the read started before the list was applied")
		}
	case <-time.After(20 * time.Second):
		t.Fatal("the credential result was not accepted")
	}
}

func TestHiddenLoginRewriteDoesNotReopenCredentialsInSnapshot(t *testing.T) {
	_, paths, _ := claudeGrantFixture(t)
	now := time.Now().UTC()
	file := filepath.Join(os.Getenv("HOME"), ".claude", ".credentials.json")
	writeLogin := func(token string) {
		t.Helper()
		data := fmt.Sprintf(`{"claudeAiOauth":{"accessToken":%q,"expiresAt":%d,"scopes":["user:profile"]}}`, token, now.Add(time.Hour).UnixMilli())
		if err := os.WriteFile(file, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	writeLogin("synthetic-first")
	transport := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = transport })
	http.DefaultTransport = credentialTestTransport{func(req *http.Request) (*http.Response, error) {
		body := `{"five_hour":{"utilization":25}}`
		if req.URL.Path == "/api/oauth/profile" {
			body = `{"account":{"uuid":"synthetic-account"}}`
		}
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, nil
	}}
	backend, err := NewSharedBackend(SharedConfig{
		now:   func() time.Time { return now },
		Paths: paths,
		Detect: func() detect.Report {
			return detect.Report{Tools: []detect.Tool{{Entry: detect.Entry{ProviderID: "claude", ReaderID: "native:claude", Preferred: "native"}, Detected: true}}}
		},
		Cleanup: func(string, bool, consent.EraseGuard) error { return nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	s := NewRefreshScheduler(ctx, RefreshConfig{Backend: backend, Paths: paths})
	defer s.Close()
	if err := quota.ExecuteScopeRefresh(ctx, paths(consent.Capture()), consent.ScopeClaudeAccountUsageSavedLogin, now); err != nil {
		t.Fatal(err)
	}
	snapshot := func() View {
		t.Helper()
		view, err := backend.Get(ctx)
		if err != nil {
			t.Fatal(err)
		}
		return view
	}
	first := snapshot()
	if len(first.QuotaReport.Accounts) != 1 || first.QuotaReport.Accounts[0].Subscription == nil {
		t.Fatal("missing initial subscription")
	}
	ref := first.QuotaReport.Accounts[0].Subscription.Ref
	s.Exclude(excludeList(ref))
	writeLogin("synthetic-replacement")
	hidden := snapshot()
	if len(hidden.QuotaReport.Accounts) != 1 || hidden.QuotaReport.Accounts[0].Subscription == nil ||
		hidden.QuotaReport.Accounts[0].Subscription.Ref != ref {
		t.Error("the report inspected the hidden replacement login")
	}
	if !slices.ContainsFunc(hidden.Projection.Rows, func(row rows.Row) bool {
		return row.ID == "claude" && len(row.Accounts) == 1 && row.Accounts[0].SubscriptionRef != nil &&
			*row.Accounts[0].SubscriptionRef == ref && len(row.Accounts[0].Windows) > 0
	}) {
		t.Error("the snapshot dropped the hidden account or its quota")
	}
	s.Exclude(excludeList())
	if len(snapshot().QuotaReport.Accounts) != 0 {
		t.Fatal("the shown account kept the previous login's figures")
	}
}
