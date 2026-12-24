// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// #3001: a tool that was never read once pauses its automatic reading after five failed reads in a row.

var firstReadNow = time.Date(2026, 10, 31, 12, 0, 0, 0, time.UTC)

// neverReadKiro is a kiro-cli that goes away before it answers while broken holds, and reads otherwise.
type neverReadKiro struct {
	t      *testing.T
	log    string
	broken string
	p      Paths
	at     time.Time
}

func newNeverReadKiro(t *testing.T) *neverReadKiro {
	t.Helper()
	isolateHome(t)
	broken := t.TempDir() + "/broken"
	bin, log := kiroArgsScript(t, kiroUsage, `[ -e "`+broken+`" ]`, "")
	t.Setenv("MODELPLAN_KIRO", bin)
	p := nativePaths(t)
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "kiro", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	productionConsent(t, "kiro", true)
	k := &neverReadKiro{t: t, log: log, broken: broken, p: p, at: firstReadNow}
	k.fail(true)
	return k
}

func (k *neverReadKiro) fail(on bool) {
	k.t.Helper()
	var err error
	if on {
		err = os.WriteFile(k.broken, nil, 0o600)
	} else if err = os.Remove(k.broken); os.IsNotExist(err) {
		err = nil
	}
	if err != nil {
		k.t.Fatal(err)
	}
}

func (k *neverReadKiro) starts() int {
	b, err := os.ReadFile(k.log)
	if os.IsNotExist(err) {
		return 0
	}
	if err != nil {
		k.t.Fatal(err)
	}
	return strings.Count(string(b), "args:")
}

// read runs one refresh an hour after the previous one and reports whether it started the program.
func (k *neverReadKiro) read(ctx context.Context) bool {
	k.t.Helper()
	k.at = k.at.Add(time.Hour)
	before := k.starts()
	// A failed reading is published as a failure, not returned as an error.
	_ = RefreshNative(ctx, k.p, k.at)
	return k.starts() > before
}

func (k *neverReadKiro) automaticReads(n int) (started int) {
	k.t.Helper()
	for range n {
		if k.read(context.Background()) {
			started++
		}
	}
	return started
}

func TestNeverReadToolPausesAfterFiveFailedReads(t *testing.T) {
	k := newNeverReadKiro(t)
	if got := k.automaticReads(8); got != 5 {
		t.Fatalf("automatic reads that started kiro-cli = %d, want 5", got)
	}
	if NativeDue(k.p, k.at.Add(48*time.Hour)) {
		t.Fatal("a paused tool is still due")
	}
	plan, err := PlanScopeRefresh(k.p, consent.ScopeKiroRuntimeUsage, k.at.Add(48*time.Hour))
	if err != nil || !plan.Paused {
		t.Fatalf("plan = %+v, %v", plan, err)
	}
}

func TestPausedToolIsReadWhenTheUserAsks(t *testing.T) {
	k := newNeverReadKiro(t)
	k.automaticReads(5)
	// "Try again" needs no hour: five minutes after the last attempt is enough.
	k.at = k.at.Add(-54 * time.Minute)
	if !k.read(WithManualRefresh(context.Background())) {
		t.Fatal("a requested read did not start kiro-cli")
	}
	if k.automaticReads(3) != 0 {
		t.Fatal("a failed Try again resumed automatic reading")
	}
	k.fail(false)
	if !k.read(WithManualRefresh(context.Background())) || k.automaticReads(1) != 1 {
		t.Fatal("a good read did not resume automatic reading")
	}
}

func TestToolReadBeforeIsNotPaused(t *testing.T) {
	k := newNeverReadKiro(t)
	k.fail(false)
	if k.automaticReads(1) != 1 {
		t.Fatal("the first read did not run")
	}
	k.fail(true)
	if got := k.automaticReads(9); got != 9 {
		t.Fatalf("automatic reads after one good read = %d, want 9", got)
	}
}

// An installation that read the tool before this rule has no record of it; its cached reading is the proof.
func TestReadingFromBeforeTheRuleCounts(t *testing.T) {
	k := newNeverReadKiro(t)
	k.fail(false)
	k.automaticReads(1)
	if err := os.Remove(firstReadPath(k.p.Cache, "kiro")); err != nil {
		t.Fatal(err)
	}
	k.fail(true)
	if got := k.automaticReads(9); got != 9 {
		t.Fatalf("automatic reads = %d, want 9", got)
	}
}

func TestSwitchingOffAndForgetting(t *testing.T) {
	k := newNeverReadKiro(t)
	k.automaticReads(5)
	productionConsent(t, "kiro", false)
	if k.automaticReads(2) != 0 || k.read(WithManualRefresh(context.Background())) {
		t.Fatal("a tool that is off was started")
	}
	if err := EraseScope(k.p, consent.ScopeKiroRuntimeUsage, false); err != nil {
		t.Fatal(err)
	}
	productionConsent(t, "kiro", true)
	if got := k.automaticReads(8); got != 5 {
		t.Fatalf("automatic reads after off and on = %d, want 5 again", got)
	}
	if err := EraseScope(k.p, consent.ScopeKiroRuntimeUsage, true); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(firstReadPath(k.p.Cache, "kiro")); !os.IsNotExist(err) {
		t.Fatal("Forget kept the record:", err)
	}
}

// Nothing was asked of the provider, so it is no failed read.
func TestOnlyReadsThatAskedCount(t *testing.T) {
	cache := t.TempDir()
	for _, code := range []string{"runtime_missing", "not_found", "consent_required", "keychain_unset", "keychain_temporarily_unavailable", "no_key", "policy_pending"} {
		for range 9 {
			noteFirstRead(cache, "kiro", code)
		}
		if firstReadPaused(cache, "kiro") {
			t.Fatal("paused by", code)
		}
	}
	for range 5 {
		noteFirstRead(cache, "kiro", "closed")
	}
	if !firstReadPaused(cache, "kiro") {
		t.Fatal("five failed reads did not pause")
	}
}

func TestNeverReadCodexPauses(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	bin := failingCodex(t)
	at := acctNow
	for range 8 {
		at = at.Add(24 * time.Hour)
		_ = RefreshCodexAccount(context.Background(), cache, bin, at)
	}
	if s := loadAccount(cache); s == nil || !s.ObservedAt.Equal(acctNow.Add(5*24*time.Hour)) {
		t.Fatalf("the last automatic read should be the fifth: %+v", s)
	}
	asked := at.Add(24 * time.Hour)
	_ = RefreshCodexAccount(WithManualRefresh(context.Background()), cache, bin, asked)
	if s := loadAccount(cache); !s.ObservedAt.Equal(asked) {
		t.Fatalf("a requested read did not run: %v", s.ObservedAt)
	}
}

// Signing in rewrites Codex's sign-in file. A paused Codex is then read once for that sign-in.
func TestNeverReadCodexPausesUntilANewSignIn(t *testing.T) {
	isolateHome(t)
	home := t.TempDir()
	t.Setenv("CODEX_HOME", home)
	p := nativePaths(t)
	p.CodexHome = home
	bin := failingCodex(t)
	auth := filepath.Join(home, "auth.json")
	signIn := func(body string) {
		t.Helper()
		if err := os.WriteFile(auth, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	at := acctNow
	// read runs one automatic read a day later and reports whether it was made and recorded.
	read := func() bool {
		at = at.Add(24 * time.Hour)
		_ = RefreshCodexAccount(context.Background(), p.Cache, bin, at)
		s := loadAccount(p.Cache)
		return s != nil && s.ObservedAt.Equal(at)
	}
	paused := func() bool {
		t.Helper()
		plan, err := PlanScopeRefresh(p, consent.ScopeCodexRuntimeUsage, at)
		if err != nil || !plan.Admitted {
			t.Fatalf("plan = %+v, %v", plan, err)
		}
		return plan.Paused
	}
	for range FirstReadLimit {
		read()
	}
	if !paused() || read() {
		t.Fatal("five failed reads with no sign-in file did not pause")
	}
	for _, body := range []string{"{}", `{"again":true}`} {
		signIn(body)
		if paused() {
			t.Fatal("a new sign-in is planned as paused:", body)
		}
		if !read() {
			t.Fatal("a new sign-in was not read:", body)
		}
		if !paused() || read() {
			t.Fatal("one sign-in was read more than once:", body)
		}
	}
	if err := os.Remove(auth); err != nil {
		t.Fatal(err)
	}
	if !paused() || read() {
		t.Fatal("signing out resumed reading")
	}
	signIn(`{"third":true}`)
	productionConsent(t, "codex", false)
	if read() {
		t.Fatal("a tool that is off was read")
	}
}

func TestNeverReadSavedSignInPausesUntilANewSignIn(t *testing.T) {
	p := grokTestPaths(t)
	root := p.ReaderAccess.Grants["grok"].Profiles[0].Root
	auth := grokAuth{Key: "synthetic-grok-access", Mode: "oidc", User: "synthetic-grok-user", Issuer: "https://auth.x.ai", Client: grokDefaultClient, Expires: grokNow.Add(-time.Hour).Format(time.RFC3339)}
	writeGrokAuth(t, root, auth)
	touchGrokAuth(t, root, grokNow.Add(-time.Hour))
	mode, hits := "ok", 0
	grokTestServer(t, &mode, &hits)
	p = g3103Desktop(t, "grok", p)
	at := grokNow
	for range 8 {
		at = at.Add(2 * time.Hour)
		_ = refreshManaged(context.Background(), p, "grok", at)
	}
	if got := loadFirstRead(p.Cache, "grok").Failures; got != FirstReadLimit {
		t.Fatalf("failed reads = %d, want %d", got, FirstReadLimit)
	}
	if managedDue(p, "grok", at.Add(12*time.Hour)) {
		t.Fatal("a paused tool is still due")
	}
	auth.Expires = grokNow.Add(72 * time.Hour).Format(time.RFC3339)
	writeGrokAuth(t, root, auth)
	touchGrokAuth(t, root, at)
	at = at.Add(10 * time.Minute)
	if !managedDue(p, "grok", at) {
		t.Fatal("a new sign-in is not due")
	}
	if err := refreshManaged(context.Background(), p, "grok", at); err != nil {
		t.Fatal(err)
	}
	if hits != 1 || firstReadPaused(p.Cache, "grok") || !loadFirstRead(p.Cache, "grok").Read {
		t.Fatalf("the new sign-in was not read: hits=%d", hits)
	}
}

// The pause is the tool's, not one source's: the source that takes over from a refused GLM key (#2986) is read once.
func TestPausedToolReadsTheSourceThatTakesOverFromARefusedKey(t *testing.T) {
	r := newRefusedKeyRig(t)
	r.login(refusedKeyScanLogin)
	r.paste()
	grantZCodeKeychain(t, "allow")
	r.status[fakeZaiKey] = 401
	r.status[zcodeAccountCanary] = 503
	for range FirstReadLimit - 1 {
		noteFirstRead(r.cache, "zai", "network")
	}
	if got := r.read(); got != fakeZaiKey || !FirstReadPaused(r.paths(), "zai") {
		t.Fatalf("the refused key's read sent %q, paused=%v", got, FirstReadPaused(r.paths(), "zai"))
	}
	scope := SelectedZaiAccountScope(r.paths())
	if plan, err := PlanScopeRefresh(r.paths(), scope, r.now); err != nil || plan.Paused {
		t.Fatalf("the new source is planned as paused: %+v, %v", plan, err)
	}
	if !NativeDue(r.paths(), r.now.Add(time.Hour)) {
		t.Fatal("the new source is not due")
	}
	if got := r.read(); got != zcodeAccountCanary {
		t.Fatalf("the source that took over was not read: sent %q", got)
	}
	// It failed too: one try, and the pause holds.
	if got := r.read(); got != "" {
		t.Fatalf("a paused tool sent %q", got)
	}
	if plan, err := PlanScopeRefresh(r.paths(), SelectedZaiAccountScope(r.paths()), r.now); err != nil || !plan.Paused {
		t.Fatalf("not paused after the one try: %+v, %v", plan, err)
	}
}
