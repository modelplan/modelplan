// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/base64"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

func d943Projection(tool string, surfaces []rows.Surface, state rows.ValueState, refs ...string) rows.Projection {
	row := rows.Row{ID: tool, Kind: rows.KindTool, Surfaces: surfaces}
	for i := range refs {
		row.Accounts = append(row.Accounts, rows.Account{SubscriptionRef: &refs[i], ValueState: state})
	}
	return rows.Projection{Rows: []rows.Row{row}}
}

var d943Dock = []rows.Surface{rows.SurfaceDock, rows.SurfaceSettings}

// The same when the first read of the other account succeeds and no view draws it.
func TestD943AnotherAccountsReadingErasesTheReferences(t *testing.T) {
	p, token := kimiLoginTestPaths(t)
	mode, hits := "ok", 0
	kimiLoginServer(t, token, &mode, &hits)
	if err := RefreshNative(context.Background(), p, kimiNow); err != nil {
		t.Fatal(err)
	}
	if err := writeReadBefore(readBeforePath(p.Cache, "kimi"), readBefore{SubscriptionRefs: []string{"00000000000000a1"}}); err != nil {
		t.Fatal(err)
	}
	other := "e30." + base64.RawURLEncoding.EncodeToString([]byte(`{"sub":"synthetic-other-account"}`)) + ".synthetic-signature"
	path := filepath.Join(p.ReaderAccess.Grants["kimi"].Profiles[0].Root, "credentials", "kimi-code.json")
	if err := os.WriteFile(path, []byte(`{"access_token":"`+other+`","expires_at":4102444800}`), 0o600); err != nil {
		t.Fatal(err)
	}
	kimiLoginServer(t, other, &mode, &hits)
	if err := RefreshNative(context.Background(), p, kimiNow.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	s, _ := loadReaderState(p.Cache, "kimi")
	if e, ok := loadReadBefore(p.Cache, "kimi"); hits != 2 || s.Entries[0].Status != "ok" || !ok || len(e.SubscriptionRefs) != 0 {
		t.Fatalf("after another account's reading: hits %d, %s, %+v %t", hits, s.Entries[0].Status, e, ok)
	}
}

// A reader that sees another login stores that the recorded references may not be its account's: the next failed read
// no longer says the login changed.
func TestD943ALoginChangeErasesTheReferencesForGood(t *testing.T) {
	const ref = "00000000000000a1"
	for _, switched := range []bool{true, false} {
		p, token := kimiLoginTestPaths(t)
		mode, hits := "ok", 0
		kimiLoginServer(t, token, &mode, &hits)
		refresh := func(after time.Duration) {
			t.Helper()
			if err := RefreshNative(context.Background(), p, kimiNow.Add(after)); err != nil {
				t.Fatal(err)
			}
		}
		refresh(0)
		if err := writeReadBefore(readBeforePath(p.Cache, "kimi"), readBefore{SubscriptionRefs: []string{ref}, ReadAt: map[string]time.Time{ref: kimiNow}}); err != nil {
			t.Fatal(err)
		}
		mode = "rejected"
		if switched {
			path := filepath.Join(p.ReaderAccess.Grants["kimi"].Profiles[0].Root, "credentials", "kimi-code.json")
			if err := os.WriteFile(path, []byte(`{"access_token":"synthetic-other-expired","expires_at":1}`), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		for _, after := range []time.Duration{time.Hour, 3 * time.Hour} {
			refresh(after)
			in := rows.Input{Consents: []rows.ConsentRecord{{ToolID: "kimi"}}}
			AddReadBefore(&in, p.Cache)
			e, ok := in.Established["kimi"]
			if !ok || switched && (len(e.SubscriptionRefs) != 0 || len(e.ReadAt) != 0) || !switched && !slices.Equal(e.SubscriptionRefs, []string{ref}) {
				t.Fatalf("switched=%t, after %v: %+v %t", switched, after, e, ok)
			}
		}
		if s, _ := loadReaderState(p.Cache, "kimi"); len(s.Entries) != 1 || s.Entries[0].LoginChanged {
			t.Fatalf("switched=%t: the second failure was to say no change: %+v", switched, s.Entries)
		}
	}
}

// D943: every withdrawal of any scope of a tool, its local history included, erases "read before on this
// Mac" with the history it is derived from, and leaves other tools' facts alone.
func TestD943EveryWithdrawalErasesReadBefore(t *testing.T) {
	const ref = "00000000000000a1"
	for _, definition := range consent.Definitions() {
		for _, forget := range []bool{false, true} {
			if definition.Class == consent.Local && !forget {
				continue
			}
			t.Run(definition.ID+map[bool]string{false: "/deny", true: "/forget"}[forget], func(t *testing.T) {
				isolateHome(t)
				cache := t.TempDir()
				fence := consent.Capture().Fence()
				RememberReadBefore(cache, d943Projection(definition.Tool, d943Dock, rows.ValueStateCurrent, ref), fence)
				RememberReadBefore(cache, d943Projection("no-such-tool-kept", d943Dock, rows.ValueStateCurrent, ref), fence)
				if e, ok := loadReadBefore(cache, definition.Tool); !ok || !slices.Equal(e.SubscriptionRefs, []string{ref}) {
					t.Fatalf("not recorded: %+v %t", e, ok)
				}
				if err := EraseScope(Paths{Cache: cache}, definition.ID, forget); err != nil {
					t.Fatal(err)
				}
				if _, ok := loadReadBefore(cache, definition.Tool); ok {
					t.Fatal("the fact survived a withdrawal that reported success")
				}
				if _, ok := loadReadBefore(cache, "no-such-tool-kept"); !ok {
					t.Fatal("another tool's fact was erased")
				}
			})
		}
	}
}

func TestD943ReadBeforeIsWrittenOnlyFromAPlacedReadingUnderItsConsent(t *testing.T) {
	isolateHome(t)
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	cache := t.TempDir()
	a, b := "00000000000000a1", "00000000000000b2"
	fence := consent.Capture().Fence()
	refs := func() []string { e, _ := loadReadBefore(cache, "kimi"); return e.SubscriptionRefs }

	RememberReadBefore(cache, d943Projection("kimi", d943Dock, rows.ValueStateNone, a), fence)
	if _, ok := loadReadBefore(cache, "kimi"); ok {
		t.Fatal("a failed first read was recorded")
	}
	RememberReadBefore(cache, d943Projection("kimi", []rows.Surface{rows.SurfaceSettings}, rows.ValueStateCurrent, a), fence)
	if _, ok := loadReadBefore(cache, "kimi"); ok {
		t.Fatal("a reading without a place was recorded")
	}
	RememberReadBefore(cache, d943Projection("kimi", d943Dock, rows.ValueStateRetained, a, b), fence)
	if got := refs(); !slices.Equal(got, []string{a, b}) {
		t.Fatalf("recorded %v", got)
	}
	// A failed read keeps the record as it is; one account that fails beside another keeps its reference.
	RememberReadBefore(cache, d943Projection("kimi", d943Dock, rows.ValueStateNone, a), fence)
	mixed := d943Projection("kimi", d943Dock, rows.ValueStateCurrent, a, b)
	mixed.Rows[0].Accounts[1].ValueState = rows.ValueStateNone
	RememberReadBefore(cache, mixed, fence)
	if got := refs(); !slices.Equal(got, []string{a, b}) {
		t.Fatalf("a failure changed the record: %v", got)
	}
	// Another account took over: the old reference goes.
	RememberReadBefore(cache, d943Projection("kimi", d943Dock, rows.ValueStateCurrent, b), fence)
	if got := refs(); !slices.Equal(got, []string{b}) {
		t.Fatalf("the previous account stayed: %v", got)
	}
	if raw, _ := os.ReadFile(readBeforePath(cache, "kimi")); strings.TrimSpace(string(raw)) != `{"subscriptionRefs":["`+b+`"]}` {
		t.Fatalf("the record holds more than references: %s", raw)
	}

	// The time of the last good reading stands beside its reference; a failed read and an older reading leave it.
	at := time.Now().UTC().Truncate(time.Second).Add(-time.Hour)
	readAt := func(state rows.ValueState, observed time.Time) {
		p := d943Projection("kimi", d943Dock, state, b)
		p.Rows[0].Accounts[0].ObservedAt = &observed
		RememberReadBefore(cache, p, fence)
	}
	readAt(rows.ValueStateCurrent, at)
	readAt(rows.ValueStateNone, at.Add(time.Minute))
	readAt(rows.ValueStateRetained, at.Add(-time.Hour))
	if e, _ := loadReadBefore(cache, "kimi"); len(e.ReadAt) != 1 || !e.ReadAt[b].Equal(at) {
		t.Fatalf("last read at %v, want %v", e.ReadAt, at)
	}
	stands := rows.Input{Consents: []rows.ConsentRecord{{ToolID: "kimi"}}, Established: map[string]rows.Established{"kimi": {SubscriptionRefs: []string{b}}, "claude": {}}}
	AddReadBefore(&stands, cache)
	if !stands.Established["kimi"].ReadAt[b].Equal(at) {
		t.Fatalf("an account the report proved lost its time: %+v", stands.Established)
	}

	// A changed login or grant proves nothing about the account: the place stays, the reference does not.
	input := rows.Input{Consents: []rows.ConsentRecord{{ToolID: "kimi"}}, Profiles: []rows.ProfileState{{ToolID: "kimi", LoginChanged: true}}}
	AddReadBefore(&input, cache)
	if e, ok := input.Established["kimi"]; !ok || len(e.SubscriptionRefs) != 0 || len(e.ReadAt) != 0 {
		t.Fatalf("after a login change: %+v %t", e, ok)
	}

	// The tool moved to a plan without a place: nothing is left to keep.
	RememberReadBefore(cache, d943Projection("kimi", []rows.Surface{rows.SurfaceSettings}, rows.ValueStateCurrent, b), fence)
	if _, ok := loadReadBefore(cache, "kimi"); ok {
		t.Fatal("a tool without a place kept the fact")
	}

	// A view built before a consent change writes nothing after it.
	state := consent.Capture().State()
	if _, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "d943-withdraw", ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation,
		ConsentTextVersion: consent.TextVersion, Deny: []string{consent.ScopeKimiAccountUsageSavedLogin}},
		consent.GrantHooks{Cleanup: func(string, bool) error { return nil }}); err != nil {
		t.Fatal(err)
	}
	RememberReadBefore(cache, d943Projection("kimi", d943Dock, rows.ValueStateCurrent, a), fence)
	if _, ok := loadReadBefore(cache, "kimi"); ok {
		t.Fatal("a view from before the withdrawal wrote the fact back")
	}

	fence = consent.Capture().Fence()
	RememberReadBefore(cache, d943Projection("claude", d943Dock, rows.ValueStateCurrent, a), fence)
	if err := EraseAllReadSchedules(cache); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Dir(readBeforePath(cache, "claude"))); !os.IsNotExist(err) {
		t.Fatalf("a reset kept the fact: %v", err)
	}
}

// Every error a reader can report has a class, so none can fall outside the display rule.
func TestD943EveryReaderErrorHasAClass(t *testing.T) {
	for _, code := range readerErrorCodes {
		outcome, known := rows.MapSignal(rows.SignalError, code)
		if !known || outcome.Class == "" || outcome.Class == rows.ClassReading {
			t.Errorf("%s: %+v, known %t", code, outcome, known)
		}
	}
}
