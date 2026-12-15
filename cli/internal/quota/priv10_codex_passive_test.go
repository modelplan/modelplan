// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// PRIV-10: Passive mode never admits the saved-sign-in scope, so a saved-sign-in reading captured
// earlier in Automatic mode is neither projected nor counted as a live runtime reading while
// MODELPLAN_READERS=passive is in force. Automatic mode still shows it (the grant is unchanged).
func TestPRIV10PassiveModeWithholdsCachedSavedSignInReading(t *testing.T) {
	home, _, bin, _ := codexOAuthFixture(t)
	writeCodexAuth(t, home, codexSignedIn(t, acctNow.Add(240*time.Hour)))
	cache := t.TempDir()
	if err := RefreshCodexAccount(context.Background(), cache, bin, acctNow); err != nil {
		t.Fatal(err)
	}
	if s := loadAccount(cache); s == nil || s.Route != "oauth" || s.Status != "ok" {
		t.Fatalf("no saved-sign-in reading: %+v", s)
	}
	state := consent.Capture().State()
	automatic := consent.NewAdmission(state, consent.Automatic)
	passive := consent.NewAdmission(state, consent.Passive)
	at := acctNow.Add(time.Minute)

	r := Report{}
	applyAccount(&r, cache, at, automatic)
	if len(r.Accounts) != 1 || !CodexRuntimeAvailable(cache, automatic, at) {
		t.Fatalf("automatic mode lost the granted reading: %d", len(r.Accounts))
	}
	r = Report{}
	applyAccount(&r, cache, at, passive)
	if len(r.Accounts) != 0 {
		t.Fatalf("passive mode projected the saved-sign-in reading: %+v", r.Accounts)
	}
	if CodexRuntimeAvailable(cache, passive, at) {
		t.Fatal("passive mode counted the saved-sign-in reading as live (local fallback skipped)")
	}

	// The same reading retained behind a later failed refresh is withheld too.
	s := loadAccount(cache)
	good := *s
	failed := accountSnap{SchemaVersion: 1, Status: "error", Error: "timeout", ObservedAt: at, Route: "app-server", Admission: state.CaptureStamp(consent.ScopeCodexRuntimeUsage), Good: &good}
	if err := save(cache, &failed); err != nil {
		t.Fatal(err)
	}
	r = Report{}
	applyAccount(&r, cache, at, passive)
	if len(r.Accounts) != 0 {
		t.Fatalf("passive mode projected the retained saved-sign-in reading: %+v", r.Accounts)
	}
	r = Report{}
	applyAccount(&r, cache, at, automatic)
	if len(r.Accounts) != 1 {
		t.Fatalf("automatic mode lost the retained reading: %d", len(r.Accounts))
	}
}
