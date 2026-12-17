// SPDX-License-Identifier: MIT
package localusage

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

func applyCopilotScope(t *testing.T, scope string, allow bool) {
	t.Helper()
	state, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	grant := consent.Grant{RequestID: fmt.Sprintf("copilot-otel-%s-%t-%d", scope, allow, state.Generation), ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation, ConsentTextVersion: consent.TextVersion}
	if allow {
		grant.Allow = []string{scope}
	} else {
		grant.Deny = []string{scope}
	}
	if _, err := consent.ApplyGrant(consent.Path(), grant, consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) {
		return consent.Record{ReaderID: "native:copilot", Backend: "native"}, nil
	}}); err != nil {
		t.Fatal(err)
	}
}

// macrev2-1386-1: an OTel-only Copilot export (no session-state directory) becomes readable
// through the production refresh only after copilot.local_history is granted; that path must
// create the installation key and profile reference. A quota-only grant still reads nothing.
func TestProductionCopilotOTelOnlyHistoryNeedsLocalGrant(t *testing.T) {
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	t.Setenv("MODELPLAN_HISTORY", "")
	home, _ := os.UserHomeDir()
	cache := t.TempDir()
	root := productionHistoryRoot(home, "copilot")
	sec := testNow.Unix() - 3600
	fixtureFile(t, filepath.Join(filepath.Dir(root), "otel", "spans.jsonl"), fmt.Sprintf(`{"type":"span","traceId":"trace-1","spanId":"span-1","name":"chat otel-test","endTime":[%d,0],"attributes":{"gen_ai.operation.name":"chat","gen_ai.conversation.id":"session-1","gen_ai.response.model":"otel-test","gen_ai.response.id":"response-1","gen_ai.usage.input_tokens":10,"gen_ai.usage.output_tokens":2}}`+"\n", sec))
	if _, err := os.Lstat(root); !os.IsNotExist(err) {
		t.Fatal("fixture must have no session-state directory", err)
	}
	if !HistoryDetected("copilot", root) {
		t.Fatal("OTel-only store not detected")
	}

	// A first-run store: an undecided scope is not admitted by default.
	if err := consent.Change(consent.Path(), func(s *consent.State) error { s.RequireConsent = true; return nil }); err != nil {
		t.Fatal(err)
	}
	before := ProductionHistory(home, cache, "copilot", false, testNow)
	if before.Availability != "consent_required" || before.BytesRead != 0 || len(before.Rows) != 0 {
		t.Fatal("OTel export read without consent", before)
	}
	// Control: the account-usage grant alone does not admit local history.
	applyCopilotScope(t, consent.ScopeCopilotRuntimeUsage, true)
	quotaOnly := ProductionHistory(home, cache, "copilot", false, testNow)
	if quotaOnly.BytesRead != 0 || len(quotaOnly.Rows) != 0 || quotaOnly.Availability == "ok" {
		t.Fatal("quota-only grant read the OTel export", quotaOnly)
	}
	if _, a := ProductionHistoryAccess(home, "copilot", false); a.Allowed || len(a.Key) != 0 {
		t.Fatal("quota-only grant admitted local history", a.Allowed, len(a.Key))
	}

	applyCopilotScope(t, consent.ScopeCopilotLocalHistory, true)
	if !ProductionHistoryDue(home, cache, testNow) {
		t.Fatal("granted OTel-only history never due")
	}
	r := ProductionHistory(home, cache, "copilot", false, testNow)
	if r.Availability != "ok" || len(r.Rows) != 1 || r.Rows[0].Model != "otel-test" || r.Rows[0].Input == nil || *r.Rows[0].Input != 10 {
		t.Fatalf("granted OTel-only export not read: %+v", r)
	}
	_, a := ProductionHistoryAccess(home, "copilot", false)
	if !a.Allowed || len(a.Key) != 32 || len(a.ProfileRef) != 64 || a.StillValid == nil {
		t.Fatal("production key/profile handoff missing for OTel-only store")
	}

	// Control: denying the history scope again stops the read, though the export stays.
	applyCopilotScope(t, consent.ScopeCopilotLocalHistory, false)
	denied := ProductionHistory(home, cache, "copilot", false, testNow)
	if denied.BytesRead != 0 || len(denied.Rows) != 0 || denied.Availability == "ok" {
		t.Fatal("denied history scope read the OTel export", denied)
	}
	if a.StillValid() {
		t.Fatal("old history access survived the denial")
	}
}
