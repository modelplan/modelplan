// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

const testStoredBody = `{"provider":"zai","region":"none","key":""}`

// oneAttempt marks a synthetic transport as one the reader client accepts.
type oneAttempt struct{ roundTripFunc }

func (oneAttempt) ReaderSingleAttempt() {}

// quotaHost answers every request as the official host would for a working key and keeps what was sent.
func quotaHost(sent *[]string) *http.Client {
	return &http.Client{Transport: oneAttempt{roundTripFunc(func(r *http.Request) (*http.Response, error) {
		*sent = append(*sent, r.Header.Get("Authorization"))
		body := `{"code":200,"success":true,"data":{"planName":"GLM Coding Pro","limits":[{"type":"TOKENS_LIMIT","unit":3,"number":5,"percentage":61}]}}`
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
	})}}
}

// Test of a key in the file: a refused or revoked scope, or readers turned off, neither reads nor sends it.
func TestStoredFileKeyIsNotTestedWithoutConsent(t *testing.T) {
	for name, refuse := range map[string]func(*testing.T){
		"revoked":     func(t *testing.T) { decideKeyScope(t, consent.ScopeZaiAccountUsageAPIKey, false) },
		"readers off": func(t *testing.T) { t.Setenv("MODELPLAN_READERS", "off") },
	} {
		t.Run(name, func(t *testing.T) {
			allowKeyScope(t, consent.ScopeZaiAccountUsageAPIKey)
			dir, sent := t.TempDir(), []string{}
			if err := quota.SetManualKey(dir, "zai", readerKeyFake, "global"); err != nil {
				t.Fatal(err)
			}
			h := ReaderKeyHandlers(ReaderKeyConfig{Dir: dir, Client: quotaHost(&sent)})
			if r, _, err := callReaderKey(t, h, "readerkey/test", testStoredBody); err != nil || r.Outcome != "ok" || len(sent) != 1 {
				t.Fatalf("allowed = %s %v, %d requests", r.Outcome, err, len(sent))
			}
			refuse(t)
			if r, _, err := callReaderKey(t, h, "readerkey/test", testStoredBody); err != nil || r.Outcome != "not_allowed" || len(sent) != 1 {
				t.Fatalf("refused = %s %v, %d requests", r.Outcome, err, len(sent)-1)
			}
			// Consent is asked first: an unreadable file is not even noticed.
			if err := os.Chmod(quota.ManualKeyPath(dir), 0o644); err != nil {
				t.Fatal(err)
			}
			if r, _, _ := callReaderKey(t, h, "readerkey/test", testStoredBody); r.Outcome != "not_allowed" {
				t.Fatalf("the file was read first: %s", r.Outcome)
			}
		})
	}
}

// Test of a key the app keeps in the Keychain, over the real server and broker: the engine asks the app for it
// only while its scope is allowed. The server's own view stays "allowed", so the live check alone decides here.
func TestStoredKeychainKeyIsNotAskedForWithoutConsent(t *testing.T) {
	allowKeyScope(t, consent.ScopeZaiAccountUsageAPIKey)
	dir, sent := t.TempDir(), []string{}
	if err := quota.KeepManualKeyInKeychain(dir, "zai", "global"); err != nil {
		t.Fatal(err)
	}
	broker := &CredentialBroker{}
	asked := 0
	config := ReaderKeyConfig{Dir: dir, Client: quotaHost(&sent), AskApp: func(ctx context.Context, provider string) (string, string) {
		asked++
		return broker.ManualKey(ctx, provider)
	}}
	backend := newMemoryBackend()
	backend.view.Consent.Scopes = append(backend.view.Consent.Scopes, wire.ConsentScope{Scope: consent.ScopeZaiAccountUsageAPIKey, Tool: "zai", State: wire.ConsentAllowed})
	c := startClient(t, Config{Backend: backend, Handlers: ReaderKeyHandlers(config)})
	broker.Request = c.server.ReadCredential
	c.initializeWith(t, []string{"reader_key", CapabilityReaderKeyVault})
	outcome := func(id int) wire.ReaderKeyOutcome {
		t.Helper()
		m := c.response(t, id)
		var r wire.Envelope[wire.ReaderKeyResult]
		if err := json.Unmarshal(m["result"], &r); err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(m["result"]), readerKeyFake) {
			t.Fatal("the result carries the key")
		}
		return r.Data.Outcome
	}
	test := func(id int) { c.send(t, id, "readerkey/test", json.RawMessage(testStoredBody)) }

	test(10)
	key := readerKeyFake
	c.send(t, 11, "credentials/result", wire.CredentialResult{OperationID: credentialRequestOf(t, c).Data.OperationID, Outcome: wire.OutcomeOK, AccessToken: &key})
	if got := outcome(10); got != wire.ReaderKeyOK || asked != 1 || len(sent) != 1 || sent[0] != "Bearer "+readerKeyFake {
		t.Fatalf("allowed = %s, asked %d, %d requests", got, asked, len(sent))
	}
	// Revoked while the app reads its item: the answer is dropped, nothing is sent.
	test(12)
	request := credentialRequestOf(t, c)
	decideKeyScope(t, consent.ScopeZaiAccountUsageAPIKey, false)
	c.send(t, 13, "credentials/result", wire.CredentialResult{OperationID: request.Data.OperationID, Outcome: wire.OutcomeOK, AccessToken: &key})
	if got := outcome(12); got != wire.ReaderKeyNotAllowed || len(sent) != 1 {
		t.Fatalf("revoked during the read = %s, %d requests", got, len(sent)-1)
	}
	// Refused: the app is not even asked.
	test(14)
	if got := outcome(14); got != wire.ReaderKeyNotAllowed || asked != 2 || len(sent) != 1 {
		t.Fatalf("refused = %s, asked %d more, %d requests", got, asked-2, len(sent)-1)
	}
}
