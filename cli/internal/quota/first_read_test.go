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

func TestPastReadingCountsCyclesOnly(t *testing.T) {
	cache := t.TempDir()
	path := filepath.Join(cache, "observed", "pace.json")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	const body = `{"schemaVersion":1,"cycles":[{"source":"codex","kind":"weekly"}],"days":[{"source":"claude-code","kind":"five_hour"}]}`
	if err := os.WriteFile(path, []byte(body), 0600); err != nil {
		t.Fatal(err)
	}
	if pastReading(cache, "claude") || !pastReading(cache, "codex") {
		t.Fatal("only the tool with a cycle should count as read")
	}
}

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

func TestHiddenNeverReadToolPausesAfterFiveFailures(t *testing.T) {
	k := newNeverReadKiro(t)
	if k.read(hiding(k.p.Cache, "kiro#runtime_rpc")) {
		t.Fatal("the hidden member started kiro-cli")
	}
	if got := k.automaticReads(FirstReadLimit + 1); got != FirstReadLimit {
		t.Fatalf("automatic reads after showing the member = %d, want %d", got, FirstReadLimit)
	}
	if !FirstReadPaused(k.p, "kiro") {
		t.Fatal("five failures after showing the member did not pause the tool")
	}
}

func TestIdentityOnlyReaderEntryDoesNotCountAsPastReading(t *testing.T) {
	cache := t.TempDir()
	out := hiddenOutcome(readerContext{Now: firstReadNow}, "grok", nil, readerMetadata{})
	state := &readerState{SchemaVersion: 1, Provider: "grok", Entries: []readerEntry{out.Entry}}
	if err := saveReaderState(cache, state); err != nil {
		t.Fatal(err)
	}
	keepPastReading(cache, state.Provider)
	if loadFirstRead(cache, state.Provider).Read {
		t.Fatal("a hidden account counted as a usage reading")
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

// Hooks and status commands refresh Codex through a background worker. It is nobody's request, so a
// paused Codex stays paused for it, and a person's refresh still reads.
func TestPausedCodexIsNotReadByTheBackgroundWorker(t *testing.T) {
	isolateHome(t)
	cache := t.TempDir()
	bin := failingCodex(t)
	at := acctNow
	for range FirstReadLimit {
		at = at.Add(24 * time.Hour)
		_ = RefreshCodexAccount(context.Background(), cache, bin, at)
	}
	fifth := at
	at = at.Add(24 * time.Hour)
	RefreshAccountNow(WithScheduledRefresh(context.Background()), cache, bin, at)
	if s := loadAccount(cache); s == nil || !s.ObservedAt.Equal(fifth) {
		t.Fatalf("the background worker read a paused Codex: %+v", s)
	}
	RefreshAccountNow(context.Background(), cache, bin, at)
	if s := loadAccount(cache); !s.ObservedAt.Equal(at) {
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
	t.Setenv("Z_AI_API_KEY", refusedEnvKey)
	r.paste()
	r.grantKey()
	r.status[fakeZaiKey] = 401
	r.status[refusedEnvKey] = 503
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
	if got := r.read(); got != refusedEnvKey {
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

// The app did not give the pasted key, so nothing was asked of the provider: it is no failed read.
func TestPastedKeyTheKeychainDidNotGiveIsNotCounted(t *testing.T) {
	for _, c := range []struct{ name, provider, key, host, body string }{
		{"GLM", "zai", fakeZaiKey, "api.z.ai", zaiOKBody},
		{"OpenCode Go", "opencodego", fakeGoKey, "opencode.ai", goOKBody},
		{"DeepSeek", "deepseek", fakeDeepSeekKey, "api.deepseek.com", deepseekReplyCNY},
	} {
		// Locked, not answering, refused.
		for _, status := range []string{"temporarily_unavailable", "timeout", "denied"} {
			t.Run(c.name+" "+status, func(t *testing.T) {
				isolateHome(t)
				t.Setenv("Z_AI_API_KEY", "")
				t.Setenv("OPENCODE_API_KEY", "")
				t.Setenv("DEEPSEEK_API_KEY", "")
				ks := &keyServer{body: c.body}
				useClient(t, ks.serve(t), c.host)
				p := nativePaths(t)
				if err := KeepManualKeyInKeychain(p.Cache, c.provider, ""); err != nil {
					t.Fatal(err)
				}
				if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: c.provider, Backend: BackendNative, Enabled: true}); err != nil {
					t.Fatal(err)
				}
				app := &appKeychain{key: c.key, status: status}
				p.ManualKeychain = app.read
				at := time.Now().UTC()
				read := func() {
					at = at.Add(2 * time.Hour)
					_ = RefreshNative(context.Background(), p, at)
				}
				for range FirstReadLimit {
					read()
				}
				if app.asked != FirstReadLimit || len(ks.seen()) != 0 {
					t.Fatalf("locked rounds: the app was asked %d times, %d requests", app.asked, len(ks.seen()))
				}
				app.status = "ok"
				read()
				if a := ks.seen(); len(a) != 1 || a[0] != "Bearer "+c.key {
					t.Fatalf("the round after the unlock did not ask the provider: %d requests", len(a))
				}
			})
		}
	}
}

// A new sign-in or grant ends the pause after any failure, a rate limit too. The provider's Retry-After
// still holds: the read follows at that deadline, not before.
func TestNewSignInEndsThePauseAfterARateLimit(t *testing.T) {
	for _, change := range []string{"sign-in", "grant"} {
		t.Run(change, func(t *testing.T) {
			p := grokTestPaths(t)
			root := p.ReaderAccess.Grants["grok"].Profiles[0].Root
			touchGrokAuth(t, root, grokNow.Add(-time.Hour))
			mode, hits := "limited", 0
			grokTestServer(t, &mode, &hits)
			p = g3103Desktop(t, "grok", p)
			at := grokNow
			read := func(now time.Time) {
				t.Helper()
				if err := refreshManaged(context.Background(), p, "grok", now); err != nil {
					t.Fatal(err)
				}
			}
			for range FirstReadLimit {
				at = at.Add(3 * time.Hour)
				read(at)
			}
			deadline := at.Add(2 * time.Hour) // the server's Retry-After
			plan := func() ScopeRefreshPlan {
				t.Helper()
				plan, err := PlanScopeRefresh(p, consent.ScopeGrokAccountUsageSavedLogin, at.Add(10*time.Minute))
				if err != nil || !plan.Admitted || !plan.BudgetKnown {
					t.Fatalf("plan = %+v, %v", plan, err)
				}
				return plan
			}
			if hits != FirstReadLimit || !plan().Paused || managedDue(p, "grok", deadline) {
				t.Fatalf("five rate limits did not pause: hits=%d", hits)
			}
			if change == "sign-in" {
				touchGrokAuth(t, root, at.Add(time.Minute))
			} else {
				g := p.ReaderAccess.Grants["grok"]
				g.Generation = "synthetic-grant-002"
				p.ReaderAccess.Grants["grok"] = g
			}
			if got := plan(); got.Paused || !got.At.Equal(deadline) {
				t.Fatalf("planned paused=%v at %v, want the deadline %v", got.Paused, got.At, deadline)
			}
			before := deadline.Add(-time.Second)
			if managedDue(p, "grok", before) {
				t.Fatal("due before the provider's deadline")
			}
			read(before)
			if hits != FirstReadLimit {
				t.Fatalf("read before the provider's deadline: hits=%d", hits)
			}
			if !managedDue(p, "grok", deadline) {
				t.Fatal("not due at the deadline")
			}
			read(deadline)
			if hits != FirstReadLimit+1 {
				t.Fatalf("not read at the deadline: hits=%d", hits)
			}
			// It was limited again: one read for that change, and the pause holds.
			read(deadline.Add(3 * time.Hour))
			if hits != FirstReadLimit+1 || managedDue(p, "grok", deadline.Add(3*time.Hour)) {
				t.Fatalf("read again without a new sign-in: hits=%d", hits)
			}
		})
	}
}

// #3105: a changed ZCode generation earns one attempt even without a last good reading.
func TestNeverReadZCodePausesUntilGenerationChanges(t *testing.T) {
	for _, c := range []struct {
		name, key string
		setup     func(*refusedKeyRig)
		change    func(*refusedKeyRig)
	}{
		{"sign-in", zcodeAccountCanary, func(r *refusedKeyRig) {
			dir := r.login(refusedKeyScanLogin)
			b11Touch(r.t, r.now.Add(-time.Minute), filepath.Join(dir, "credentials.json"))
			grantZCodeKeychain(r.t, "allow")
		}, func(r *refusedKeyRig) {
			switchZCodeAccount(r.t, ZCodeLoginDir(r.home), "account-key-after")
		}},
		{"provider file", refusedProviderKey, func(r *refusedKeyRig) {
			writeZCodeProviders(r.t, r.home, zcodeTemplateProvider)
		}, func(r *refusedKeyRig) {
			writeZCodeProviders(r.t, r.home, strings.Replace(zcodeTemplateProvider, refusedProviderKey, "account-key-after", 1))
		}},
		{"pasted key", fakeZaiKey, func(r *refusedKeyRig) {
			writeZCodeProviders(r.t, r.home, zcodeTemplateProvider)
			r.paste()
		}, nil},
	} {
		t.Run(c.name, func(t *testing.T) {
			r := newRefusedKeyRig(t)
			c.setup(r)
			r.status[c.key] = 503
			for i := range FirstReadLimit {
				if got := r.read(); got != c.key {
					t.Fatalf("read %d sent %q", i, got)
				}
			}
			if n := loadFirstRead(r.cache, "zai").Failures; n != FirstReadLimit {
				t.Fatalf("failed reads counted = %d", n)
			}
			p, later := r.paths(), r.now.Add(48*time.Hour)
			scope := SelectedZaiAccountScope(p)
			plan, err := PlanScopeRefresh(p, scope, later)
			if err != nil || !plan.Paused || !FirstReadPaused(p, "zai") || NativeDue(p, later) {
				t.Fatalf("want paused: plan %+v, %v, row %v, due %v", plan, err, FirstReadPaused(p, "zai"), NativeDue(p, later))
			}
			r.sent = nil
			if err := ExecuteScopeRefresh(context.Background(), p, scope, later); err != nil {
				t.Fatal(err)
			}
			if len(r.sent) != 0 {
				t.Fatalf("paused dispatch made %d requests", len(r.sent))
			}
			if c.change != nil {
				c.change(r)
				p = r.paths()
				at := loadZaiConfigState(r.cache).AttemptAt.Add(zcodeGenerationRetryFloor)
				plan, err = PlanScopeRefresh(p, scope, at.Add(-time.Second))
				if err != nil || plan.Paused || !plan.At.Equal(at) || NativeDue(p, at.Add(-time.Second)) || !NativeDue(p, at) {
					t.Fatalf("want retry at %v: plan %+v, %v", at, plan, err)
				}
				r.status["account-key-after"] = 503
				r.now = later
				if got := r.read(); got != "account-key-after" || len(r.sent) != 1 {
					t.Fatalf("changed generation sent %q in %d requests", got, len(r.sent))
				}
				plan, err = PlanScopeRefresh(r.paths(), scope, later)
				if err != nil || !plan.Paused || NativeDue(r.paths(), later) {
					t.Fatalf("want paused after failed retry: plan %+v, %v", plan, err)
				}
			}
			productionConsent(t, "zai", false)
			r.sent = nil
			p = r.paths()
			_ = ExecuteScopeRefresh(WithManualRefresh(context.Background()), p, scope, later)
			_ = RefreshNative(context.Background(), p, later.Add(time.Hour))
			if len(r.sent) != 0 || NativeDue(p, later.Add(time.Hour)) {
				t.Fatalf("switched off: %d requests, due %v", len(r.sent), NativeDue(p, later.Add(time.Hour)))
			}
		})
	}
}

// A new credential for the same account leaves the sign-in generation unchanged.
func TestNeverReadZCodeResumesAfterSigningInAgain(t *testing.T) {
	r := newRefusedKeyRig(t)
	dir := r.login(refusedKeyScanLogin)
	grantZCodeKeychain(t, "allow")
	credentials := filepath.Join(dir, "credentials.json")
	b11Touch(t, r.now.Add(-time.Minute), credentials)
	r.status[zcodeAccountCanary] = 503
	for i := range FirstReadLimit {
		if got := r.read(); got != zcodeAccountCanary {
			t.Fatalf("read %d sent %q", i, got)
		}
	}
	p := r.paths()
	scope := SelectedZaiAccountScope(p)
	plan, err := PlanScopeRefresh(p, scope, r.now)
	if err != nil || !plan.Paused || NativeDue(p, plan.At) {
		t.Fatalf("want paused after five failures: %+v, %v", plan, err)
	}

	replaceZCodeAccountKey(t, dir, "account-key-after")
	b11Touch(t, r.now.Add(time.Second), credentials)
	p = r.paths()
	state := loadZaiConfigState(r.cache)
	if zcodeGenerationMoved(p, state) || !zcodeSignedInSince(p, state.AttemptAt) {
		t.Fatal("fixture must signal a repeated sign-in without changing generation")
	}
	at := r.now.Add(readerFloor)
	plan, err = PlanScopeRefresh(p, scope, r.now.Add(time.Second))
	if err != nil || plan.Paused || !plan.At.Equal(at) || NativeDue(p, at.Add(-time.Second)) || !NativeDue(p, at) {
		t.Fatalf("want retry at %v: plan %+v, %v, due %v", at, plan, err, NativeDue(p, at))
	}
	r.sent = nil
	if err := ExecuteScopeRefresh(context.Background(), p, scope, at.Add(-time.Second)); err != nil {
		t.Fatal(err)
	}
	if len(r.sent) != 0 {
		t.Fatal("dispatched before the retry floor")
	}
	if got := r.read(); got != "account-key-after" || len(r.sent) != 1 || !loadFirstRead(r.cache, "zai").Read {
		t.Fatalf("repeated sign-in sent %q in %d requests", got, len(r.sent))
	}
}

// Codex's saved sign-in is erased on its own path: Forget there drops the record too, a revoke keeps it.
func TestForgettingCodexSavedSignInDropsTheRecord(t *testing.T) {
	for name, kept := range map[string]bool{"no readings kept": false, "readings kept": true} {
		t.Run(name, func(t *testing.T) {
			isolateHome(t)
			p := Paths{Cache: t.TempDir()}
			if kept {
				if err := os.MkdirAll(filepath.Join(p.Cache, "observed"), 0o700); err != nil {
					t.Fatal(err)
				}
			}
			noteFirstRead(p.Cache, "codex", "")
			erase := func(forget bool) {
				t.Helper()
				if err := EraseScope(p, consent.ScopeCodexAccountUsageSavedLogin, forget); err != nil {
					t.Fatal(err)
				}
			}
			erase(false)
			if !loadFirstRead(p.Cache, "codex").Read {
				t.Fatal("a revoke dropped the record")
			}
			erase(true)
			if _, err := os.Stat(firstReadPath(p.Cache, "codex")); !os.IsNotExist(err) {
				t.Fatal("Forget kept the record:", err)
			}
		})
	}
}

// A consent reset can land as soon as a publication releases its lock. Its erase must stay the last
// word, so the read is counted inside the publication.
func TestResetAfterThePublicationLeavesNoRecord(t *testing.T) {
	p := grokTestPaths(t)
	mode, hits := "limited", 0
	grokTestServer(t, &mode, &hits)
	p = g3103Desktop(t, "grok", p)
	g := p.ReaderAccess.Grants["grok"]
	publish := g.Publish
	g.Publish = func(write func() error) error {
		var err error
		if publish != nil {
			err = publish(write)
		} else {
			err = write()
		}
		if e := EraseAllReadSchedules(p.Cache); e != nil {
			t.Fatal(e)
		}
		return err
	}
	p.ReaderAccess.Grants["grok"] = g
	if err := refreshManaged(context.Background(), p, "grok", grokNow); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(firstReadPath(p.Cache, "grok")); hits != 1 || !os.IsNotExist(err) {
		t.Fatalf("hits=%d, the record came back after the reset: %v", hits, err)
	}
}

// An upgraded install may hold only quota history of a tool it read: that too keeps it from pausing.
func TestQuotaHistoryOfAReadingNamesItsTool(t *testing.T) {
	for _, c := range []struct {
		source, tool string
		read         bool
	}{
		{"native:kiro", "kiro", true},
		{"codexbar:kiro", "kiro", true},
		{"claude-code", "claude", true},
		{"codex", "codex", true},
		{"native:grok", "kiro", false},
	} {
		cache := t.TempDir()
		ledger := filepath.Join(cache, "observed", "cycles.json")
		if err := os.MkdirAll(filepath.Dir(ledger), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(ledger, []byte(`{"cycles":[{"source":"`+c.source+`"}]}`), 0o600); err != nil {
			t.Fatal(err)
		}
		keepPastReading(cache, c.tool)
		if got := loadFirstRead(cache, c.tool).Read; got != c.read {
			t.Fatalf("history of %s: %s read = %v", c.source, c.tool, got)
		}
	}
}
