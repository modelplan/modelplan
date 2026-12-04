// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/readers/readertest"
)

func copilotLoginCall(t *testing.T, h map[string]Handler, method, id string) wire.CopilotLoginResult {
	t.Helper()
	handler, ok := h[method]
	if !ok || handler.Capability != "copilot_login" {
		t.Fatalf("missing %s", method)
	}
	raw, _ := json.Marshal(wire.CopilotLoginParams{LoginID: id})
	reply, err := handler.Handle(context.Background(), raw, Stamp{})
	if err != nil {
		t.Fatal(err)
	}
	return reply.Data.(wire.CopilotLoginResult)
}

// D563: start, throttled polls, one token answer, then nothing.
func TestCopilotLoginHandlersAnswerTheTokenOnce(t *testing.T) {
	const token = "gho_handlerCANARY_0123456789"
	rec := readertest.NewTransport(
		readertest.Response{StatusCode: 200, Body: `{"device_code":"3584d83530557fdd1f46af8289938c8ef79f9dc5","user_code":"WDJB-MJHT","verification_uri":"https://github.com/login/device","expires_in":900,"interval":5}`},
		readertest.Response{StatusCode: 200, Body: `{"error":"authorization_pending"}`},
		readertest.Response{StatusCode: 200, Body: `{"access_token":"` + token + `","token_type":"bearer","scope":"read:user"}`},
	)
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	h := CopilotLoginHandlers(CopilotLoginConfig{Client: &http.Client{Transport: rec}, Admitted: func() bool { return true }, Now: func() time.Time { return now }})
	start := copilotLoginCall(t, h, "copilotlogin/start", "")
	if start.Outcome != wire.CopilotLoginStarted || start.UserCode != "WDJB-MJHT" || start.VerificationURI != "https://github.com/login/device" || len(start.LoginID) != 32 || start.AccessToken != "" {
		t.Fatalf("start %#v", start.Outcome)
	}
	// Too early: no request.
	if r := copilotLoginCall(t, h, "copilotlogin/poll", start.LoginID); r.Outcome != wire.CopilotLoginPending || len(rec.Requests()) != 1 {
		t.Fatalf("early poll sent a request: %v", rec.Requests())
	}
	now = now.Add(5 * time.Second)
	if r := copilotLoginCall(t, h, "copilotlogin/poll", start.LoginID); r.Outcome != wire.CopilotLoginPending || r.AccessToken != "" || len(rec.Requests()) != 2 {
		t.Fatalf("pending poll: %s", r.Outcome)
	}
	if r := copilotLoginCall(t, h, "copilotlogin/poll", "someone-elses-login"); r.Outcome != wire.CopilotLoginExpired || len(rec.Requests()) != 2 {
		t.Fatal("a foreign login id polled")
	}
	now = now.Add(5 * time.Second)
	ok := copilotLoginCall(t, h, "copilotlogin/poll", start.LoginID)
	if ok.Outcome != wire.CopilotLoginOK || ok.AccessToken != token {
		t.Fatalf("ok poll: %s", ok.Outcome)
	}
	// Formatting and logging never show the token.
	for _, s := range []string{fmt.Sprint(ok), fmt.Sprintf("%v %+v %#v", ok, ok, ok)} {
		if strings.Contains(s, "CANARY") {
			t.Fatal("token in formatted result")
		}
	}
	now = now.Add(time.Minute)
	if again := copilotLoginCall(t, h, "copilotlogin/poll", start.LoginID); again.Outcome != wire.CopilotLoginExpired || again.AccessToken != "" || len(rec.Requests()) != 3 {
		t.Fatal("token answered twice")
	}
	for _, r := range rec.Requests() {
		if r.Method != http.MethodPost || r.Host != "github.com" {
			t.Fatalf("off-list request %+v", r)
		}
	}
}

func TestCopilotLoginCancelAndOffline(t *testing.T) {
	rec := readertest.NewTransport(readertest.Response{StatusCode: 200, Body: `{"device_code":"3584d83530557fdd1f46af8289938c8ef79f9dc5","user_code":"WDJB-MJHT","verification_uri":"https://github.com/login/device","expires_in":900,"interval":5}`})
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	h := CopilotLoginHandlers(CopilotLoginConfig{Client: &http.Client{Transport: rec}, Admitted: func() bool { return true }, Now: func() time.Time { return now }})
	start := copilotLoginCall(t, h, "copilotlogin/start", "")
	if r := copilotLoginCall(t, h, "copilotlogin/cancel", start.LoginID); r.Outcome != wire.CopilotLoginCanceled {
		t.Fatal(r.Outcome)
	}
	now = now.Add(time.Minute)
	if r := copilotLoginCall(t, h, "copilotlogin/poll", start.LoginID); r.Outcome != wire.CopilotLoginExpired || len(rec.Requests()) != 1 {
		t.Fatal("canceled sign-in polled")
	}
	refused := CopilotLoginHandlers(CopilotLoginConfig{Client: &http.Client{Transport: rec}, Admitted: func() bool { return false }})
	if r := copilotLoginCall(t, refused, "copilotlogin/start", ""); r.Outcome != wire.CopilotLoginConsentRequired || len(rec.Requests()) != 1 {
		t.Fatal("sign-in started without the device-login consent")
	}
	off := CopilotLoginHandlers(CopilotLoginConfig{Offline: true, Client: &http.Client{Transport: rec}, Admitted: func() bool { return true }})
	if r := copilotLoginCall(t, off, "copilotlogin/start", ""); r.Outcome != wire.CopilotLoginUnavailable || len(rec.Requests()) != 1 {
		t.Fatal("offline engine started a sign-in")
	}
}

// D563: the broker asks the app for the Copilot token only under the device-login scope's own
// Keychain choice; without it the reader gets a closed status and no operation is opened.
func TestCredentialBrokerCopilotNeedsTheDeviceLoginChoice(t *testing.T) {
	asked := 0
	b := &CredentialBroker{
		PathsFor: func(consent.Admission) quota.Paths {
			return quota.Paths{ReaderAccess: &quota.ReaderAccess{Grants: map[string]quota.ReaderGrant{"copilot": {SavedLogin: true, Generation: "g"}}}}
		},
		Request: func(_ context.Context, need CredentialNeed) (wire.CredentialResult, error) {
			asked++
			if need.Provider != "copilot" || need.Scope != consent.ScopeCopilotAccountUsageDeviceLogin || need.Interactive {
				t.Errorf("need %+v", need)
			}
			return wire.CredentialResult{}, nil
		},
	}
	p := b.Paths(consent.Admission{})
	g, ok := p.ReaderAccessGrant("copilot")
	if !ok || g.Credential == nil {
		t.Fatal("copilot grant has no credential callback")
	}
	if value, status := g.Credential(context.Background()); value != nil || status != "app_required" || asked != 0 {
		t.Fatalf("token requested without the scope's Keychain choice: %q %d", status, asked)
	}
}
