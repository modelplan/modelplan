// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/surfaces"
)

// b8-owner-61 (owner, 2026-12-02): an established ZCode subscription vanished from the widget and the
// cockpit (no tab, no ring, no grey line) after its reading stopped joining the current sign-in.
//
// Invariant (D943): an established subscription has its place with a reading, with a stale reading, or
// with "?" when the user must act. Without a reading and with nothing to do it is in Settings, with a reason. This file drives the engine end to end (reader, report, rows wire) through a
// good read, a sign-in change (a Keychain reseal, a provider-file rewrite) and a failed read, and
// writes what each step leaves in the rows to ../../desktop/tests/shared/b8-owner-61-zcode-vanish.json.
// The cockpit page test (b8-owner-61-zcode-vanish.test.mjs) holds the cockpit members, the widget's show
// rule and the grey line to the same file. Regenerate: MODELPLAN_UPDATE_B861=1 go test -run TestB8Owner61 ./internal/quota/
//
// Reference: Pulse@8f56b6fc AppSettings+Accounts.swift shownAccounts (membership is the user's, not the
// reading's), UsageCache.swift maximumAge (24 h), UsageStore.swift start (.unavailable(reason) slot).

type b861Account struct {
	Route       string `json:"route"`
	ValueState  string `json:"valueState"`
	Verified    bool   `json:"verified"`
	LastFailure string `json:"lastFailure,omitempty"`
	Windows     int    `json:"windows"`
}

type b861Step struct {
	Step     string        `json:"step"`
	Dock     bool          `json:"dock"`
	Reason   string        `json:"reason"`
	Accounts []b861Account `json:"accounts"`
}

type b861Scenario struct {
	Name  string     `json:"name"`
	Steps []b861Step `json:"steps"`
}

// b861Observe builds the rows the app server builds (shared_backend.go: AppendReportRows plus the
// established membership) and returns the ZCode row's facts.
func b861Observe(t *testing.T, cache, step string, at time.Time) b861Step {
	t.Helper()
	for _, row := range b861Projection(t, cache, at).Rows {
		if row.ID != "zai" {
			continue
		}
		s := b861Step{Step: step, Reason: string(row.Reason.Code), Accounts: []b861Account{}}
		for _, surface := range row.Surfaces {
			s.Dock = s.Dock || surface == rows.SurfaceDock
		}
		for _, a := range row.Accounts {
			f := b861Account{Route: string(a.Route), ValueState: string(a.ValueState), Verified: a.SubscriptionRef != nil, Windows: len(a.Windows)}
			if a.LastFailure != nil {
				f.LastFailure = string(a.LastFailure.Code)
			}
			s.Accounts = append(s.Accounts, f)
		}
		return s
	}
	t.Fatalf("%s: no ZCode row", step)
	return b861Step{}
}

func b861Projection(t *testing.T, cache string, at time.Time) rows.Projection {
	t.Helper()
	p := ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
	r := ReadPermitted(p, at)
	in := rows.Input{Now: at, ConsentGeneration: 1,
		Catalogue: []rows.CatalogueEntry{{ToolID: "zai", Detected: true, ReaderExists: true}},
		Consents:  []rows.ConsentRecord{{ToolID: "zai", Generation: 1, State: rows.ConsentAllowed}}}
	AppendManagedRows(&in, p)
	AppendReportRows(&in, r, false)
	in.Established = r.Established
	out := rows.Build(in)
	if err := rows.Validate(in, out); err != nil {
		t.Fatalf("rows contract: %v", err)
	}
	return out
}

// b861Visible is the engine half of the invariant (D943): the row keeps its place while it has a value, or while its cause
// needs the user; for any other cause it is in Settings until the next good reading. A place says why it has no value.
func b861Visible(t *testing.T, s b861Step) {
	t.Helper()
	want := len(s.Accounts) == 0 && rows.Describe(rows.Code(s.Reason)).Class == rows.ClassUserMustAct
	for _, a := range s.Accounts {
		want = want || a.ValueState != string(rows.ValueStateNone) || rows.Describe(rows.Code(a.LastFailure)).Class == rows.ClassUserMustAct
	}
	if s.Dock != want || want && len(s.Accounts) == 0 {
		t.Fatalf("%s: on the Dock %t, want %t: %+v", s.Step, s.Dock, want, s)
	}
	if !want {
		return
	}
	for _, a := range s.Accounts {
		if a.ValueState == string(rows.ValueStateNone) && a.LastFailure == "" {
			t.Fatalf("%s: no reading and no reason: %+v", s.Step, s)
		}
	}
}

func b861Quota(at time.Time) string {
	return fmt.Sprintf(`{"success":true,"code":200,"data":{"limits":[{"type":"TOKENS_LIMIT","unit":3,"number":5,"percentage":25,"nextResetTime":%d}]}}`, at.Add(5*time.Hour).UnixMilli())
}

func TestZCodePastedKeyTimeoutKeepsDeckGlanceAndWidget(t *testing.T) {
	h := newB121(t)
	// A fixed clock: the surfaces say "yesterday" for a reading taken on an earlier UTC day.
	h.t0 = time.Date(2026, 11, 21, 0, 5, 0, 0, time.UTC)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprintf(w, `{"success":true,"code":200,"data":{"limits":[{"type":"TOKENS_LIMIT","unit":3,"number":5,"percentage":25,"nextResetTime":%d},{"type":"TOKENS_LIMIT","unit":6,"number":1,"percentage":45,"nextResetTime":%d}]}}`,
			h.t0.Add(5*time.Hour).UnixMilli(), h.t0.Add(7*24*time.Hour).UnixMilli())
	}))
	t.Cleanup(server.Close)
	useClient(t, server, "api.z.ai")
	fault := lcHTTPFaults(t)
	for _, step := range []struct {
		name     string
		state    rows.ValueState
		failure  rows.Code
		display  rows.QuotaState
		offset   time.Duration
		fault    lcFault
		observed time.Duration
	}{
		{name: "good", state: rows.ValueStateCurrent, display: rows.QuotaStateNormal},
		{name: "timeout", state: rows.ValueStateRetained, failure: rows.CodeTimeout, display: rows.QuotaStateStale, offset: NativeEvery, fault: lcTimeout},
		{name: "recovered", state: rows.ValueStateCurrent, display: rows.QuotaStateNormal, offset: NativeEvery + time.Minute, observed: NativeEvery + time.Minute},
	} {
		at := h.t0.Add(step.offset)
		fault(step.fault)
		h.refresh(WithManualRefresh(context.Background()), at)
		checkAt := at.Add(time.Second)
		projection := b861Projection(t, h.cache, checkAt)
		if len(projection.Rows) != 1 || len(projection.Rows[0].Accounts) != 1 {
			t.Fatalf("%s: expected one ZCode account: %+v", step.name, projection.Rows)
		}
		account := projection.Rows[0].Accounts[0]
		if account.Route != rows.RouteAPIKeyAPI || account.SubscriptionRef == nil || account.ValueState != step.state ||
			len(account.Windows) != 2 || account.ObservedAt == nil || !account.ObservedAt.Equal(h.t0.Add(step.observed)) {
			t.Fatalf("%s: observation time changed unexpectedly: %+v", step.name, account)
		}
		if step.failure == "" && account.LastFailure != nil ||
			step.failure != "" && (account.LastFailure == nil || account.LastFailure.Code != step.failure) {
			t.Fatalf("%s: failure = %+v", step.name, account.LastFailure)
		}
		for _, window := range account.Windows {
			if window.ObservedAt == nil || !window.ObservedAt.Equal(h.t0.Add(step.observed)) {
				t.Fatalf("%s: window age changed: %+v", step.name, window)
			}
		}
		deck := account.QuotaDisplay[0]
		if deck.State != step.display || len(deck.Windows) != 2 ||
			deck.Cells[0].WindowID == "" || deck.Cells[1].WindowID == "" {
			t.Errorf("%s: Deck did not show both windows with the expected state: %+v", step.name, deck)
		}
		out := surfaces.Build(surfaces.Input{Projection: projection, Now: checkAt, Zone: time.UTC,
			Params: wire.SurfacesQueryParams{Basis: wire.SurfaceBasisUsed}})
		glance, widget := out.Glance.Rows[0], out.Widget.Rows[0]
		if glance.MemberID != *account.SubscriptionRef || glance.Lane == nil || !glance.Lane.Bands[0].Usable ||
			len(glance.Lane.Resets) != 1 || glance.Bar == nil {
			t.Errorf("%s: Glance lost the reading or time-strip lane: %+v", step.name, glance)
		}
		if widget.MemberID != *account.SubscriptionRef || widget.Bar == nil || widget.Tile == wire.SurfaceTileUnreadable {
			t.Errorf("%s: widget lost the reading: %+v", step.name, widget)
		}
		read := h.t0.In(time.UTC).Format("15:04")
		if step.failure != "" && (glance.Plan.EN != "Can't read · last "+read || glance.Plan.ZH != "读不到 · 上次 "+read ||
			!strings.Contains(widget.Spoken.EN, "can't read · last ok "+read) ||
			!strings.Contains(widget.Spoken.ZH, "读不到 · 上次成功 "+read)) {
			t.Errorf("timeout: surfaces must say the read failed and when the reading was taken: Glance %+v, widget %+v", glance.Plan, widget.Spoken)
		}
		if step.failure != "" {
			snapshot := loadNative(h.cache)
			if snapshot == nil || len(snapshot.Providers) != 1 {
				t.Fatalf("timeout: expected a cached ZCode attempt: %+v", snapshot)
			}
			due, err := zaiRefreshDeadlines(h.paths(), snapshot.Providers[0])
			auto, manual := due.auto, due.manual
			if err != nil || !auto.Equal(at.Add(nativeRetryAfter)) || !manual.Equal(at.Add(explicitReaderSpacing)) {
				t.Errorf("timeout: automatic retry %v, manual retry %v, error %v", auto.Sub(at), manual.Sub(at), err)
			}
		}
	}
}

// ZCode's provider file with a Coding Plan key (G3-21): the d507-zcode-keyfile-rewrite replay. A
// same-content rewrite moves the file's revision; the projection cannot tell the key without opening
// the file, so the numbers stay hidden (G3-21 privacy) and with them the place, and a read is due at once. That read, even failing, proves the same key, so the
// last reading comes back stale; the next good read makes it current. A refused key keeps the place with its verified
// reference and "?" once the last reading has run out.
func b861KeyFile(t *testing.T) b861Scenario {
	isolateHome(t)
	t.Setenv("Z_AI_API_KEY", "")
	t.Setenv("MODELPLAN_HISTORY", "off")
	home, _ := os.UserHomeDir()
	writeZCodeProviders(t, home, zcodeTemplateProvider)
	t0 := time.Now().UTC().Truncate(time.Second).Add(-2 * time.Hour)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(b861Quota(t0))) }))
	t.Cleanup(server.Close)
	useClient(t, server, "api.z.ai")
	fault := lcHTTPFaults(t)
	cache := t.TempDir()
	paths := func() Paths { return ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture()) }
	read := func(at time.Time) {
		t.Helper()
		lcElapse()
		if err := ExecuteScopeRefresh(context.Background(), paths(), consent.ScopeZaiAccountUsageAPIKey, at); err != nil {
			t.Fatal(err)
		}
	}
	sc := b861Scenario{Name: "ZCode provider file with a Coding Plan key"}
	read(t0)
	sc.Steps = append(sc.Steps, b861Observe(t, cache, "good read", t0.Add(time.Minute)))
	file := ZCodeProviderConfig(home)
	b, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, b, 0o600); err != nil {
		t.Fatal(err)
	}
	later := time.Now().Add(2 * time.Second)
	_ = os.Chtimes(file, later, later)
	sc.Steps = append(sc.Steps, b861Observe(t, cache, "provider file rewritten", t0.Add(2*time.Minute)))
	if !zcodeGenerationRetryDue(paths(), t0.Add(2*time.Minute)) {
		t.Fatal("the rewrite did not make a read due at once")
	}
	fault(lcHTTP5xx)
	read(t0.Add(3 * time.Minute))
	sc.Steps = append(sc.Steps, b861Observe(t, cache, "failed read", t0.Add(4*time.Minute)))
	fault("")
	read(t0.Add(40 * time.Minute)) // after the failed read's 30-minute retry reservation
	sc.Steps = append(sc.Steps, b861Observe(t, cache, "recovered", t0.Add(41*time.Minute)))
	fault(lcHTTP401)
	read(t0.Add(80 * time.Minute))
	read(t0.Add(26*time.Hour - time.Minute))
	refused := b861Observe(t, cache, "key refused, no reading left", t0.Add(26*time.Hour))
	if !refused.Dock || len(refused.Accounts) != 1 || refused.Accounts[0].ValueState != string(rows.ValueStateNone) || !refused.Accounts[0].Verified {
		t.Fatalf("a refused key lost its place: %+v", refused)
	}
	sc.Steps = append(sc.Steps, refused)
	return sc
}

// ZCode's QR-code sign-in in a Keychain-bound (enc:v2:os) store (b8-owner-61 cause a): ZCode reseals
// its stored values; the projection cannot open them, so nothing proves another account and the last
// reading stays, stale. A failed read opens the store, finds the same account and keeps it. A day later
// with no good read the reading is gone, and the subscription is in Settings until the next one.
func b861KeychainLogin(t *testing.T) b861Scenario {
	isolateHome(t)
	t.Setenv("Z_AI_API_KEY", "")
	t.Setenv("MODELPLAN_HISTORY", "off")
	home, _ := os.UserHomeDir()
	key, encoded := zcodeTestKey(t)
	dir := writeZCodeKeychainLogin(t, home, zcodeFixture{family: "zai", kind: "individual-coding-plan", accountKey: true}, key)
	newZCodeServer(t, zcodeQuotaBody, 200, "api.z.ai")
	fault := lcHTTPFaults(t)
	grantZCodeKeychain(t, "allow")
	fake := &fakeKeychain{value: encoded}
	t0 := time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	cache := t.TempDir()
	read := func(at time.Time) {
		t.Helper()
		lcElapse()
		p := WithZCodeKeychain(ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture()), fake.key)
		_ = ExecuteScopeRefresh(context.Background(), p, consent.ScopeZaiAccountUsageSavedLogin, at)
	}
	sc := b861Scenario{Name: "ZCode sign-in, Keychain-bound store"}
	read(t0)
	sc.Steps = append(sc.Steps, b861Observe(t, cache, "good read", t0.Add(time.Minute)))
	review1284Edit(t, dir, "credentials.json", func(m map[string]any) {
		profile, _ := json.Marshal(map[string]any{"user_id": zcodeIdentityCanary})
		m["oauth:zai:user_info"] = zcodeTestEncryptV2(t, string(profile), key)
	})
	sc.Steps = append(sc.Steps, b861Observe(t, cache, "store resealed", t0.Add(2*time.Minute)))
	fault(lcHTTP5xx)
	read(t0.Add(3 * time.Minute))
	sc.Steps = append(sc.Steps, b861Observe(t, cache, "failed read", t0.Add(4*time.Minute)))
	sc.Steps = append(sc.Steps, b861Observe(t, cache, "no good read for a day", t0.Add(25*time.Hour)))
	return sc
}

func TestB8Owner61EstablishedSubscriptionStaysVisible(t *testing.T) {
	var scenarios []b861Scenario
	for _, run := range []func(*testing.T) b861Scenario{b861KeyFile, b861KeychainLogin} {
		var sc b861Scenario
		t.Run(fmt.Sprint(len(scenarios)), func(t *testing.T) {
			t.Cleanup(lcRestart)
			sc = run(t)
			for _, s := range sc.Steps {
				b861Visible(t, s)
			}
		})
		scenarios = append(scenarios, sc)
	}
	if t.Failed() {
		return
	}
	for _, sc := range scenarios {
		if sc.Name == "" {
			return // a -run filter ran one scenario (the D507 registry replay commands); the shared file needs both
		}
	}
	b, _ := json.MarshalIndent(map[string]any{
		"comment":   "Generated by TestB8Owner61EstablishedSubscriptionStaysVisible (cli/internal/quota/b8_owner_61_zcode_vanish_test.go); do not edit. b8-owner-61: what the engine's rows say for an established ZCode subscription at each step. The cockpit test b8-owner-61-zcode-vanish.test.mjs holds the cockpit members, the widget show rule and the grey line to it.",
		"scenarios": scenarios,
	}, "", " ")
	b = append(b, '\n')
	path := filepath.Join("..", "..", "..", "desktop", "tests", "shared", "b8-owner-61-zcode-vanish.json")
	if os.Getenv("MODELPLAN_UPDATE_B861") == "1" {
		if err := os.WriteFile(path, b, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	got, err := os.ReadFile(path)
	if err != nil || string(got) != string(b) {
		t.Fatalf("%s is out of date; run MODELPLAN_UPDATE_B861=1 go test -run TestB8Owner61 ./internal/quota/\n%s", path, b)
	}
}
