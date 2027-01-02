// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

func handoff(t *testing.T, h map[string]Handler, provider string) wire.ReaderKeyHandoff {
	t.Helper()
	reply, err := h["readerkey/handoff"].Handle(context.Background(), json.RawMessage(`{"provider":"`+provider+`","region":"none","key":""}`), Stamp{})
	if err != nil {
		t.Fatal(err)
	}
	return reply.Data.(wire.ReaderKeyHandoff)
}

func allowKeyScope(t *testing.T, scope string) {
	t.Helper()
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	grant := consent.Grant{RequestID: "allow", ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation, ConsentTextVersion: consent.TextVersion, Allow: []string{scope}, Deny: []string{}}
	if _, err := consent.ApplyGrant(consent.Path(), grant, consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) {
		return consent.Record{Backend: "native"}, nil
	}}); err != nil {
		t.Fatal(err)
	}
}

// decideKeyScope records one more choice in the store allowKeyScope made.
func decideKeyScope(t *testing.T, scope string, allow bool) {
	t.Helper()
	state, err := consent.Load(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	grant := consent.Grant{RequestID: fmt.Sprintf("decide-%d", state.Generation), ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation, ConsentTextVersion: consent.TextVersion, Allow: []string{}, Deny: []string{scope}}
	if allow {
		grant.Allow, grant.Deny = grant.Deny, grant.Allow
	}
	if _, err := consent.ApplyGrant(consent.Path(), grant, consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) {
		return consent.Record{Backend: "native"}, nil
	}, Cleanup: func(string, bool) error { return nil }}); err != nil {
		t.Fatal(err)
	}
}

// Live consent decides at both steps: a denied scope hands nothing over, and a revocation after the
// handoff keeps the file's key. A refusal does not use up the session's one handoff.
func TestDeniedScopeMigratesNothing(t *testing.T) {
	for provider, scope := range manualKeyScopes {
		t.Run(provider, func(t *testing.T) {
			allowKeyScope(t, scope)
			dir := t.TempDir()
			if err := quota.SetManualKey(dir, provider, readerKeyFake, ""); err != nil {
				t.Fatal(err)
			}
			fileHasKey := func() bool {
				b, _ := os.ReadFile(quota.ManualKeyPath(dir))
				return strings.Contains(string(b), readerKeyFake)
			}
			h := ReaderKeyHandlers(ReaderKeyConfig{Dir: dir})
			decideKeyScope(t, scope, false)
			if handoff(t, h, provider).Key != "" {
				t.Error("a denied scope handed the key over")
			}
			h = ReaderKeyHandlers(ReaderKeyConfig{Dir: dir})
			_ = handoff(t, h, provider)
			decideKeyScope(t, scope, true)
			if handoff(t, h, provider).Key != readerKeyFake {
				t.Error("allowed again: the same session hands the key over")
			}
			decideKeyScope(t, scope, false)
			r, _, err := callReaderKey(t, h, "readerkey/moved", `{"provider":"`+provider+`","region":"none","key":""}`)
			if err != nil || r.Outcome != wire.ReaderKeyFailed || r.InKeychain || !fileHasKey() {
				t.Errorf("moved after the revocation = %+v %v", r, err)
			}
		})
	}
}

func TestFileKeyIsHandedOverOnceAndDroppedOnlyWhenMoved(t *testing.T) {
	allowKeyScope(t, consent.ScopeZaiAccountUsageAPIKey)
	dir := t.TempDir()
	if err := quota.SetManualKey(dir, "zai", readerKeyFake, "china"); err != nil {
		t.Fatal(err)
	}
	fileHasKey := func() bool {
		b, _ := os.ReadFile(quota.ManualKeyPath(dir))
		return strings.Contains(string(b), readerKeyFake)
	}
	h := ReaderKeyHandlers(ReaderKeyConfig{Dir: dir})
	body := `{"provider":"zai","region":"none","key":""}`
	if r, _, _ := callReaderKey(t, h, "readerkey/moved", body); r.Outcome != wire.ReaderKeyFailed || !fileHasKey() {
		t.Fatal("nothing was handed over yet")
	}
	if got := handoff(t, h, "zai"); got.Key != readerKeyFake || got.Region != wire.ReaderKeyRegionChina {
		t.Fatal("the file key is handed over")
	}
	if !fileHasKey() || handoff(t, h, "zai").Key != "" {
		t.Fatal("handing over keeps the file and happens once per session")
	}
	// The app stopped here, or could not verify its copy: the next session offers the same key again.
	h = ReaderKeyHandlers(ReaderKeyConfig{Dir: dir})
	if handoff(t, h, "zai").Key != readerKeyFake {
		t.Fatal("a later launch retries")
	}
	r, out, err := callReaderKey(t, h, "readerkey/moved", body)
	if err != nil || r.Outcome != wire.ReaderKeySaved || !r.Present || !r.InKeychain || r.Region != wire.ReaderKeyRegionChina || fileHasKey() || strings.Contains(out, readerKeyFake) {
		t.Fatalf("moved = %+v %v", r, err)
	}
	if handoff(t, ReaderKeyHandlers(ReaderKeyConfig{Dir: dir}), "zai").Key != "" {
		t.Fatal("nothing is left to move")
	}
	for _, c := range []ReaderKeyConfig{{Dir: dir, ReadOnly: true}, {Dir: dir, Offline: true}} {
		if handoff(t, ReaderKeyHandlers(c), "zai").Key != "" {
			t.Fatal("read-only engines hand nothing over")
		}
	}
	// An app without a stable identity saves over the entry: the file holds the new key again.
	if r, _, _ := callReaderKey(t, h, "readerkey/set", `{"provider":"zai","region":"global","key":"`+readerKeyFake+`"}`); r.InKeychain || !fileHasKey() {
		t.Fatalf("set = %+v", r)
	}
}

func TestKeptKeyIsRecordedWithoutTheKey(t *testing.T) {
	dir := t.TempDir()
	h := ReaderKeyHandlers(ReaderKeyConfig{Dir: dir})
	r, _, _ := callReaderKey(t, h, "readerkey/kept", `{"provider":"opencodego","region":"none","key":""}`)
	if r.Outcome != wire.ReaderKeySaved || !r.Present || !r.InKeychain {
		t.Fatalf("kept = %+v", r)
	}
	if r, _, _ := callReaderKey(t, h, "readerkey/kept", `{"provider":"zai","region":"none","key":"`+readerKeyFake+`"}`); r.Outcome != wire.ReaderKeyFailed || r.Present {
		t.Fatal("this method takes no key")
	}
	if r, _, _ := callReaderKey(t, h, "readerkey/remove", `{"provider":"opencodego","region":"none","key":""}`); r.Outcome != wire.ReaderKeyRemoved || r.Present || r.InKeychain {
		t.Fatalf("remove = %+v", r)
	}
	if _, err := os.Stat(quota.ManualKeyPath(dir)); !os.IsNotExist(err) {
		t.Fatal("an empty set leaves no file")
	}
}

// The status answer tells a recorded save from one that was not, also with the same region (#4292).
func TestStatusTellsWhetherASaveWasRecorded(t *testing.T) {
	testenv.IsolateHome(t)
	dir := t.TempDir()
	h := ReaderKeyHandlers(ReaderKeyConfig{Dir: dir})
	status := func() uint64 {
		t.Helper()
		r, text, err := callReaderKey(t, h, "readerkey/status", `{"provider":"zai","region":"none","key":""}`)
		if err != nil || r.SavedGeneration == nil || !strings.Contains(text, `"savedGeneration":`) {
			t.Fatalf("status = %s, %v", text, err)
		}
		return *r.SavedGeneration
	}
	last := status()
	if last != 0 {
		t.Fatalf("no entry has the count %d", last)
	}
	for _, region := range []string{"global", "global", "china"} {
		if r, _, err := callReaderKey(t, h, "readerkey/kept", `{"provider":"zai","region":"`+region+`","key":""}`); err != nil || r.Outcome != wire.ReaderKeySaved {
			t.Fatalf("kept = %+v, %v", r, err)
		}
		now := status()
		if now == last || now != status() {
			t.Fatalf("count %d after %d", now, last)
		}
		last = now
	}
	refused := ReaderKeyHandlers(ReaderKeyConfig{Dir: dir, ReadOnly: true})
	if r, _, err := callReaderKey(t, refused, "readerkey/kept", `{"provider":"zai","region":"china","key":""}`); err != nil || r.Outcome != wire.ReaderKeyFailed || status() != last {
		t.Fatalf("a refused save = %+v, %v", r, err)
	}
	if err := os.Chmod(quota.ManualKeyPath(dir), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, text, err := callReaderKey(t, h, "readerkey/status", `{"provider":"zai","region":"none","key":""}`); err != nil || strings.Contains(text, "savedGeneration") {
		t.Fatalf("an unreadable record states a count: %s, %v", text, err)
	}
}

func TestHandoffFormatsWithoutTheKey(t *testing.T) {
	h := wire.ReaderKeyHandoff{Key: readerKeyFake}
	for _, text := range []string{fmt.Sprint(h), fmt.Sprintf("%+v %#v %s", h, h, h), h.LogValue().String()} {
		if strings.Contains(text, readerKeyFake) {
			t.Fatal("the key was formatted")
		}
	}
}

func ownKeyServer(t *testing.T, capabilities []string, state wire.ConsentState) *pipeClient {
	t.Helper()
	backend := newMemoryBackend()
	backend.view.Consent.Scopes = append(backend.view.Consent.Scopes, wire.ConsentScope{Scope: consent.ScopeZaiAccountUsageAPIKey, Tool: "zai", State: state})
	c := startClient(t, Config{Backend: backend, Handlers: ReaderKeyHandlers(ReaderKeyConfig{Dir: t.TempDir()})})
	c.initializeWith(t, capabilities)
	return c
}

// The pasted key's read is never interactive, needs its own allowed scope and the app's capability.
func TestOwnKeyCredentialAdmission(t *testing.T) {
	need := CredentialNeed{Provider: "zai", Scope: consent.ScopeZaiAccountUsageAPIKey}
	c := ownKeyServer(t, []string{CapabilityReaderKeyVault}, wire.ConsentAllowed)
	done := make(chan credentialReply, 1)
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		r, err := c.server.ReadCredential(ctx, need)
		done <- credentialReply{result: r, err: err}
	}()
	request := credentialRequestOf(t, c)
	if request.Data.Interactive || request.Data.Scope != need.Scope {
		t.Fatal("background, under the key's own scope")
	}
	c.send(t, 2, "credentials/result", wire.CredentialResult{OperationID: request.Data.OperationID, Outcome: wire.OutcomeInteractionRequired})
	if r := <-done; r.err != nil || r.result.Outcome != wire.OutcomeInteractionRequired || r.result.AccessToken != nil {
		t.Fatalf("outcome = %v", r.result.Outcome)
	}
	for name, refused := range map[string]func() error{
		"interactive": func() error {
			n := need
			n.Interactive = true
			_, err := c.server.openCredential(context.Background(), n, true, nil, nil)
			return err
		},
		"another provider's scope": func() error {
			_, err := c.server.ReadCredential(context.Background(), CredentialNeed{Provider: "opencodego", Scope: need.Scope})
			return err
		},
		"a sign-in without its own capability": func() error {
			_, err := c.server.ReadCredential(context.Background(), CredentialNeed{Provider: "claude", Scope: testScope})
			return err
		},
		"denied scope": func() error {
			_, err := ownKeyServer(t, []string{CapabilityReaderKeyVault}, wire.ConsentDenied).server.ReadCredential(context.Background(), need)
			return err
		},
		"undeclared vault": func() error {
			_, err := ownKeyServer(t, []string{"credentials"}, wire.ConsentAllowed).server.ReadCredential(context.Background(), need)
			return err
		},
	} {
		if refused() == nil {
			t.Fatal("admitted: " + name)
		}
	}
}

// #4292: save_unconfirmed is an answer for a pasted key alone, from a client that declared it.
func TestUnconfirmedSaveOutcomeNeedsItsCapabilityAndAPastedKey(t *testing.T) {
	checkPastedKeyOutcome(t, wire.OutcomeSaveUnconfirmed, CapabilityKeySaveUnconfirmedV1)
}

func TestUnfinishedRemovalNeedsItsCapabilityAndAPastedKey(t *testing.T) {
	checkPastedKeyOutcome(t, wire.OutcomeRemovalUnfinished, CapabilityKeyRemovalUnfinishedV1)
}

func checkPastedKeyOutcome(t *testing.T, outcome wire.CredentialOutcome, capability string) {
	t.Helper()
	login := CredentialNeed{Provider: "claude", Scope: testScope}
	pasted := CredentialNeed{Provider: "zai", Scope: consent.ScopeZaiAccountUsageAPIKey}
	for name, c := range map[string]struct {
		need     CredentialNeed
		declared bool
		accepted bool
	}{
		"a pasted key":                     {pasted, true, true},
		"a client that did not declare it": {pasted, false, false},
		"another tool's sign-in":           {login, true, false},
	} {
		t.Run(name, func(t *testing.T) {
			capabilities := []string{"rows", "consent", "credentials", CapabilityReaderKeyVault}
			if c.declared {
				capabilities = append(capabilities, capability)
			}
			client := ownKeyServer(t, capabilities, wire.ConsentAllowed)
			op, err := client.server.RequestCredential(c.need)
			if err != nil {
				t.Fatal(err)
			}
			credentialRequestOf(t, client)
			client.send(t, 2, "credentials/result", wire.CredentialResult{OperationID: op, Outcome: outcome})
			if accepted := client.response(t, 2)["error"] == nil; accepted != c.accepted {
				t.Fatalf("accepted = %v", accepted)
			}
		})
	}
}

func TestHandoffIsRefusedToAClientWithoutTheVault(t *testing.T) {
	c := ownKeyServer(t, []string{"rows"}, wire.ConsentAllowed)
	c.send(t, 2, "readerkey/handoff", wire.ReaderKeyParams{Provider: "zai", Region: "none"})
	if errorOf(t, c.response(t, 2)).Code != wire.CodeMethodNotFound {
		t.Fatal("only an app with a vault may receive the key")
	}
}

// The handoff carries a key, so it is a private reply: it names the key's own scope under the stamp the read was
// admitted with, and a revocation between the read and the delivery stops it.
func TestHandoffIsFencedUntilItIsDelivered(t *testing.T) {
	for name, revoked := range map[string]bool{"allowed": false, "revoked after the read": true} {
		t.Run(name, func(t *testing.T) {
			allowKeyScope(t, consent.ScopeZaiAccountUsageAPIKey)
			dir := t.TempDir()
			if err := quota.SetManualKey(dir, "zai", readerKeyFake, "global"); err != nil {
				t.Fatal(err)
			}
			backend := newMemoryBackend()
			handlers := ReaderKeyHandlers(ReaderKeyConfig{Dir: dir})
			handoff := handlers["readerkey/handoff"]
			read, release := make(chan struct{}), make(chan struct{})
			handle := handoff.Handle
			handoff.Handle = func(ctx context.Context, raw json.RawMessage, stamp Stamp) (Reply, error) {
				reply, err := handle(ctx, raw, stamp)
				if data, ok := reply.Data.(wire.ReaderKeyHandoff); !ok || data.Key != readerKeyFake {
					t.Error("the file's key was not read")
				}
				close(read)
				<-release
				return reply, err
			}
			handlers["readerkey/handoff"] = handoff
			c := startClient(t, Config{Backend: backend, Handlers: handlers})
			c.initializeWith(t, []string{CapabilityReaderKeyVault})
			c.send(t, 2, "readerkey/handoff", wire.ReaderKeyParams{Provider: "zai", Region: "none"})
			<-read
			if revoked {
				c.send(t, 3, "consent/grant", deny("revoke-handoff", 1))
				c.response(t, 3)
			}
			close(release)
			response := c.response(t, 2)
			b, _ := json.Marshal(response)
			if revoked {
				if strings.Contains(string(b), readerKeyFake) || errorOf(t, response).Code != wire.CodeConsentChanged {
					t.Fatal("the key left the engine after the revocation")
				}
				return
			}
			var reply wire.Envelope[wire.ReaderKeyHandoff]
			if err := json.Unmarshal(response["result"], &reply); err != nil {
				t.Fatal(err)
			}
			if reply.Data.Key != readerKeyFake || reply.ConsentGeneration != 1 || len(reply.Scopes) != 1 || reply.Scopes[0] != consent.ScopeZaiAccountUsageAPIKey {
				t.Fatalf("generation %d, scopes %v", reply.ConsentGeneration, reply.Scopes)
			}
		})
	}
}

func TestBrokerPassesTheAppsAnswerToTheReader(t *testing.T) {
	token := readerKeyFake
	var asked CredentialNeed
	b := &CredentialBroker{PathsFor: func(consent.Admission) quota.Paths { return quota.Paths{} }}
	read := func() (string, string) {
		return b.Paths(consent.Capture()).ManualKeychain(context.Background(), "opencodego")
	}
	if key, status := read(); key != "" || status != "app_required" {
		t.Fatalf("no app: %s", status)
	}
	b.Request = func(_ context.Context, need CredentialNeed) (wire.CredentialResult, error) {
		asked = need
		return wire.CredentialResult{OperationID: "op", Outcome: wire.OutcomeOK, AccessToken: &token}, nil
	}
	if key, status := read(); key != token || status != "ok" || asked.Scope != consent.ScopeOpenCodeGoAccountUsageAPIKey || asked.Interactive {
		t.Fatalf("status = %s", status)
	}
	b.Request = func(context.Context, CredentialNeed) (wire.CredentialResult, error) {
		return wire.CredentialResult{OperationID: "op", Outcome: wire.OutcomeDenied}, nil
	}
	if key, status := read(); key != "" || status != "denied" {
		t.Fatalf("status = %s", status)
	}
	b.Offline = true
	if _, status := read(); status != "app_required" {
		t.Fatalf("offline: %s", status)
	}
}
