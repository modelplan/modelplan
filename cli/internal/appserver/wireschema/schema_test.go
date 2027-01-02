// SPDX-License-Identifier: MIT
package wireschema_test

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/appserver/wireschema"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/santhosh-tekuri/jsonschema/v6"
)

func schema(t *testing.T, name string) *jsonschema.Schema {
	t.Helper()
	_, file, _, _ := runtime.Caller(0)
	root := filepath.Clean(filepath.Join(filepath.Dir(file), "../../../.."))
	generated, err := wireschema.Generate(root)
	if err != nil {
		t.Fatal(err)
	}
	checked, err := os.ReadFile(filepath.Join(root, "schema/app-cli/app-server.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(generated, checked) {
		t.Fatal("schema drift: regenerate from Go DTOs")
	}
	doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(generated))
	if err != nil {
		t.Fatal(err)
	}
	c := jsonschema.NewCompiler()
	c.AssertFormat()
	const id = "https://modelplan.ai/schema/app-cli/app-server.json"
	if err := c.AddResource(id, doc); err != nil {
		t.Fatal(err)
	}
	s, err := c.Compile(id + "#/$defs/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func validate(t *testing.T, s *jsonschema.Schema, value any) error {
	t.Helper()
	b, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(b))
	if err != nil {
		t.Fatal(err)
	}
	return s.Validate(doc)
}

func TestProductionEncodingsAndContractMutations(t *testing.T) {
	// Go encodes the real DTO, then the schema validates it and a concrete wire
	// decoder consumes it. This is an interface fixture, not claimed CLI stdout.
	p := rows.Build(rows.Input{Now: time.Now(), ConsentGeneration: 7, DeclaredPlanIDs: []string{"team"}})
	message := wire.Success[wire.RowsSnapshot]{JSONRPC: wire.JSONRPC, ID: json.RawMessage(`7`), Result: wire.Envelope[wire.RowsSnapshot]{SessionID: "s-test", StoreEpoch: "e-test", ConsentGeneration: 7, Scopes: []string{"codex.runtime_usage"}, Data: wire.RowsSnapshot{Sequence: 1, Projection: wire.Project(p)}}}
	s := schema(t, "Response")
	if err := validate(t, s, message); err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(message)
	var decoded wire.Success[wire.RowsSnapshot]
	if err := json.Unmarshal(b, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded.Result.Data.Projection.Rows[0].ID != "declared:team" {
		t.Fatal("production DTO decoder lost rows")
	}
	for _, mutate := range []struct {
		name string
		edit func(map[string]any)
	}{
		{"missing session", func(m map[string]any) { delete(m["result"].(map[string]any), "sessionId") }},
		{"duplicate consent context", func(m map[string]any) {
			m["result"].(map[string]any)["data"].(map[string]any)["projection"].(map[string]any)["consentGeneration"] = 7
		}},
		{"generation type", func(m map[string]any) { m["result"].(map[string]any)["consentGeneration"] = "7" }},
		{"result and error", func(m map[string]any) { m["error"] = map[string]any{"code": -32099} }},
		{"private token on result", func(m map[string]any) { m["result"].(map[string]any)["accessToken"] = "token-canary" }},
		{"recursive expiry", func(m map[string]any) {
			env := m["result"].(map[string]any)
			data := env["data"].(map[string]any)
			projection := data["projection"].(map[string]any)
			r := projection["rows"].([]any)[0].(map[string]any)
			r["stateAfterExpiry"] = map[string]any{"rows": []any{}}
		}},
	} {
		t.Run(mutate.name, func(t *testing.T) {
			var m map[string]any
			_ = json.Unmarshal(b, &m)
			mutate.edit(m)
			if err := validate(t, s, m); err == nil {
				t.Fatal("contract mutation accepted")
			}
		})
	}
}

func TestNullableHistoryAndTokenOnlyCredentialResult(t *testing.T) {
	page := wire.HistoryPage{Items: []wire.HistoryItem{{At: time.Date(2026, 10, 29, 12, 0, 0, 0, time.UTC)}}}
	if err := validate(t, schema(t, "HistoryPage"), page); err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(page)
	if !bytes.Contains(b, []byte(`"model":null`)) || !bytes.Contains(b, []byte(`"tokens":null`)) {
		t.Fatal("nullable history fields disappeared")
	}
	s := schema(t, "CredentialResult")
	token := "synthetic-access-token"
	ok := wire.CredentialResult{OperationID: "op-1", Outcome: wire.OutcomeOK, AccessToken: &token}
	if err := validate(t, s, ok); err != nil {
		t.Fatal(err)
	}
	for _, outcome := range []wire.CredentialOutcome{wire.OutcomeCanceled, wire.OutcomeDenied, wire.OutcomeNotFound, wire.OutcomeInteractionRequired, wire.OutcomeTimeout, wire.OutcomeError, wire.OutcomeLoginExpired, wire.OutcomeTemporarilyUnavailable, wire.OutcomeSaveUnconfirmed, wire.OutcomeRemovalUnfinished} {
		result := wire.CredentialResult{OperationID: "op-1", Outcome: outcome}
		if err := validate(t, s, result); err != nil {
			t.Fatal(err)
		}
		result.AccessToken = &token
		if err := validate(t, s, result); err == nil {
			t.Fatal("token accepted on non-success")
		}
	}
	ok.AccessToken = nil
	if err := validate(t, s, ok); err == nil {
		t.Fatal("success without token accepted")
	}
}

func TestConsentReceiptAndScopeNullability(t *testing.T) {
	gen := uint64(42)
	receipt := wire.ConsentReceipt{RequestID: "retry-1", Committed: true, CommittedGeneration: &gen, CleanupPending: []string{"claude.account_usage.saved_login"}, Code: wire.ReceiptCleanupPending}
	if err := validate(t, schema(t, "ConsentReceipt"), receipt); err != nil {
		t.Fatal(err)
	}
	facts := wire.ConsentFacts{Scopes: []wire.ConsentScope{{Scope: "codex.runtime_usage", Tool: "codex", Route: rows.RouteRuntimeRPC, State: wire.ConsentUnset}}}
	if err := validate(t, schema(t, "ConsentFacts"), facts); err != nil {
		t.Fatal(err)
	}
	request := wire.ConsentGrantParams{RequestID: "r", ExpectStoreEpoch: "e", Allow: []string{}, Deny: []string{}, Keychain: map[string]wire.KeychainChoice{"claude.account_usage.saved_login": wire.KeychainUnset}}
	if err := validate(t, schema(t, "ConsentGrantParams"), request); err == nil {
		t.Fatal("unset is a fact, not a grant choice")
	}
}

func TestErrorIDAndRefreshResultShape(t *testing.T) {
	s := schema(t, "Response")
	failure := wire.Failure{JSONRPC: wire.JSONRPC, ID: json.RawMessage(`null`), Error: wire.RPCError{Code: wire.CodeParseError, Message: "parse_error", Data: wire.ErrorContext{}}}
	if err := validate(t, s, failure); err != nil {
		t.Fatal(err)
	}
	failure.ID = json.RawMessage(`{"invalid":"id"}`)
	if err := validate(t, s, failure); err == nil {
		t.Fatal("object accepted as response id")
	}
	result := wire.Success[[]wire.RefreshScheduled]{JSONRPC: wire.JSONRPC, ID: json.RawMessage(`7`), Result: wire.Envelope[[]wire.RefreshScheduled]{SessionID: "s", StoreEpoch: "e", Data: []wire.RefreshScheduled{{Scope: "codex.runtime_usage", At: time.Date(2026, 10, 29, 12, 0, 0, 0, time.UTC)}}}}
	if err := validate(t, s, result); err != nil {
		t.Fatal(err)
	}
}

func TestRequiredNullableFieldsCannotBecomeOptional(t *testing.T) {
	for _, test := range []struct {
		value any
		keys  []string
	}{
		{wire.HistoryItem{}, []string{"model", "tokens", "window", "value"}},
		{wire.ConsentScope{}, []string{"keychain"}},
		{wire.ConsentReceipt{}, []string{"committedGeneration"}},
		{wire.ScopeDiag{}, []string{"lastRead", "nextDueAt"}},
	} {
		raw, err := json.Marshal(test.value)
		if err != nil {
			t.Fatal(err)
		}
		var fields map[string]json.RawMessage
		_ = json.Unmarshal(raw, &fields)
		for _, key := range test.keys {
			if string(fields[key]) != "null" {
				t.Fatalf("required nullable %T.%s was omitted or lost null: %s", test.value, key, raw)
			}
		}
	}
}

func TestHistoryBoundsAndTypedDisabledReasons(t *testing.T) {
	s := schema(t, "HistoryQueryParams")
	query := wire.HistoryQueryParams{Kind: wire.HistoryTokens, Tool: "codex", Ref: "0123456789abcdef", Limit: 1}
	if err := validate(t, s, query); err != nil {
		t.Fatal(err)
	}
	query.Limit = 500
	if err := validate(t, s, query); err != nil {
		t.Fatal(err)
	}
	for _, limit := range []int{0, 501} {
		query.Limit = limit
		if err := validate(t, s, query); err == nil {
			t.Fatal("out-of-range history limit accepted")
		}
	}
	query.Limit = 1
	query.Ref = "private@example.test"
	if err := validate(t, s, query); err == nil {
		t.Fatal("unbounded history reference accepted")
	}
	query.Ref = "0123456789abcdef"
	query.Kind = wire.HistoryKind("provider-free-text")
	if err := validate(t, s, query); err == nil {
		t.Fatal("untyped history kind accepted")
	}
	disabled := wire.ScopePolicyPending
	facts := wire.ConsentFacts{Scopes: []wire.ConsentScope{{Scope: "gemini.account_usage.saved_login", Tool: "gemini", Route: rows.RouteSavedLoginAPI, State: wire.ConsentUnset, Disabled: &disabled}}}
	if err := validate(t, schema(t, "ConsentFacts"), facts); err != nil {
		t.Fatal(err)
	}
	for _, reason := range []wire.RefreshDisabledReason{wire.RefreshCooldown, wire.RefreshReadOnly, wire.RefreshOffline, wire.RefreshPolicyPending} {
		scheduled := wire.RefreshScheduled{Scope: "codex.runtime_usage", At: time.Date(2026, 10, 29, 12, 0, 0, 0, time.UTC), DisabledReason: &reason}
		if err := validate(t, schema(t, "RefreshScheduled"), scheduled); err != nil {
			t.Fatal(err)
		}
	}
}

func TestFeatureRootsAndPublicationRequest(t *testing.T) {
	if err := validate(t, schema(t, "Request"), wire.Request{JSONRPC: wire.JSONRPC, ID: json.RawMessage(`"typed-publication"`), Method: "publication/get", Params: json.RawMessage(`{}`)}); err != nil {
		t.Fatal("registered publication request missing from generated protocol", err)
	}
	var publication wire.PublicationResult
	if err := json.Unmarshal([]byte(`{"contractVersion":1,"schemaVersion":1,"publicationId":"synthetic","publishedAt":null,"units":{"ability":"websiteAbility","cost":"usdPerReferenceTask","time":"taskTimeCrossModel"},"capabilities":{},"models":[],"lineups":[],"speedTiers":[],"resets":[],"windows":[],"multipliers":null,"multiplierHorizon":null,"planMetering":null}`), &publication); err != nil {
		t.Fatal(err)
	}
	if err := validate(t, schema(t, "PublicationResult"), publication); err != nil {
		t.Fatal(err)
	}
	s := schema(t, "PluginInstallResult")
	result := wire.PluginInstallResult{SchemaVersion: 1, Tool: wire.PluginCodex, Status: wire.PluginPlanned, Commands: [][]string{{"codex", "plugin", "marketplace"}, {"codex", "plugin", "add"}}, Docs: "https://github.com/modelplan/modelplan/tree/main/codex"}
	if err := validate(t, s, result); err != nil {
		t.Fatal(err)
	}
	for _, mutation := range []func(*wire.PluginInstallResult){
		func(r *wire.PluginInstallResult) { r.Status = "future-unknown" },
		func(r *wire.PluginInstallResult) { r.Completed = 3 },
		func(r *wire.PluginInstallResult) { r.Commands = r.Commands[:1] },
	} {
		bad := result
		mutation(&bad)
		if err := validate(t, s, bad); err == nil {
			t.Fatal("invalid installer receipt accepted")
		}
	}
}

func TestRowsSubscribeBusyFixture(t *testing.T) {
	_, file, _, _ := runtime.Caller(0)
	fixture := filepath.Join(filepath.Dir(file), "../../../../schema/app-cli/captures/rows-subscribe-busy.json")
	data, err := os.ReadFile(fixture)
	if err != nil {
		t.Fatal(err)
	}
	doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	if err := schema(t, "Response").Validate(doc); err != nil {
		t.Fatal(err)
	}
	var failure wire.Failure
	if err := json.Unmarshal(data, &failure); err != nil {
		t.Fatal(err)
	}
	if failure.Error.Code != wire.CodeBusy || failure.Error.Message != wire.ErrorName(wire.CodeBusy) {
		t.Fatalf("wrong busy response: %+v", failure.Error)
	}
}

func TestModelScopeContract(t *testing.T) {
	s := schema(t, "Window")
	base := rows.Window{ID: "weekly:604800:other:other", Role: rows.RoleWeekly, Label: rows.Text{EN: "Other limit", ZH: "其他额度"}, LimitKey: "other", PoolKey: "other", ResetMode: rows.ResetModeUnknown}
	for _, scope := range []*rows.ModelScope{nil, {Models: []string{"opus"}}, {Models: []string{"gemini-2.5-pro"}}, {Models: []string{"unknown"}}} {
		base.ModelScope = scope
		if err := validate(t, s, base); err != nil {
			t.Fatalf("valid scope: %v", err)
		}
	}
	for _, models := range [][]string{{}, {"account_token_123"}, {"opus", "opus"}} {
		base.ModelScope = &rows.ModelScope{Models: models}
		if err := validate(t, s, base); err == nil {
			t.Fatalf("invalid models accepted: %v", models)
		}
	}
	base.ModelScope = nil
	b, _ := json.Marshal(base)
	var raw map[string]any
	_ = json.Unmarshal(b, &raw)
	raw["modelScope"] = nil
	if err := validate(t, s, raw); err == nil {
		t.Fatal("null scope accepted")
	}
}

func TestMemberRefreshRequestAndResultContract(t *testing.T) {
	request := map[string]any{"jsonrpc": "2.0", "id": 1, "method": "refresh/request", "params": map[string]any{"member": map[string]any{"rowId": "codex", "route": "runtime_rpc", "subscriptionRef": "0123456789abcdef"}}}
	s := schema(t, "Request")
	if err := validate(t, s, request); err != nil {
		t.Fatal(err)
	}
	params := request["params"].(map[string]any)
	params["scopes"] = []string{}
	if err := validate(t, s, request); err == nil {
		t.Fatal("mixed refresh variants accepted")
	}
	delete(params, "scopes")
	params["member"] = nil
	if err := validate(t, s, request); err == nil {
		t.Fatal("null member accepted")
	}
	response := schema(t, "MemberRefreshResult")
	if err := validate(t, response, wire.MemberRefreshResult{Outcome: wire.MemberRefreshStarted}); err != nil {
		t.Fatal(err)
	}
	reason := wire.MemberRefreshFloor
	if err := validate(t, response, wire.MemberRefreshResult{Outcome: wire.MemberRefreshDeferred, Reason: &reason}); err != nil {
		t.Fatal(err)
	}
	if err := validate(t, response, wire.MemberRefreshResult{Outcome: wire.MemberRefreshDeferred}); err == nil {
		t.Fatal("deferred result without reason accepted")
	}
	if err := validate(t, response, wire.MemberRefreshResult{Outcome: wire.MemberRefreshStarted, Reason: &reason}); err == nil {
		t.Fatal("started result with reason accepted")
	}
}

func TestMemberRefreshGeneratedCapturesValidate(t *testing.T) {
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("source path unavailable")
	}
	root := filepath.Join(filepath.Dir(file), "../../../../schema/app-cli/captures")
	for _, name := range []string{"RefreshMember", "RefreshRequestParams", "MemberRefreshResult"} {
		raw, err := os.ReadFile(filepath.Join(root, "Wire"+name+".json"))
		if err != nil {
			t.Fatal(err)
		}
		var doc any
		if err := json.Unmarshal(raw, &doc); err != nil {
			t.Fatal(err)
		}
		if err := validate(t, schema(t, name), doc); err != nil {
			t.Fatalf("%s capture: %v", name, err)
		}
	}
}

// A pointer field tagged null:"forbidden" accepts absence or a value and rejects explicit null, as the Go encoder,
// the Swift decoder and this schema (read by the web page) must all agree (macrevb-1024-4).
func TestForbiddenNullPointerFieldsRejectExplicitNull(t *testing.T) {
	s := schema(t, "CockpitSession")
	at := time.Date(2026, 11, 18, 12, 0, 0, 0, time.UTC)
	total, fast, display := int64(3030), true, "Sol 6.2"
	base := wire.CockpitSession{SessionRef: "0000000000000001", Source: "codex", Model: "unknown", LastObservedAt: at, State: "running"}
	if err := validate(t, s, base); err != nil {
		t.Fatalf("absent: %v", err)
	}
	full := base
	full.StartedAt, full.ObservedTotalTokens, full.Fast, full.ModelDisplay = &at, &total, &fast, &display
	if err := validate(t, s, full); err != nil {
		t.Fatalf("valid: %v", err)
	}
	encoded, _ := json.Marshal(full)
	for _, field := range []string{"startedAt", "observedTotalTokens", "fast", "modelDisplay"} {
		var m map[string]any
		_ = json.Unmarshal(encoded, &m)
		m[field] = nil
		if err := validate(t, s, m); err == nil {
			t.Errorf("explicit null accepted for %s", field)
		}
	}
	// A coalesced nullable field still accepts null.
	var m map[string]any
	_ = json.Unmarshal(encoded, &m)
	m["effort"] = nil
	if err := validate(t, s, m); err != nil {
		t.Errorf("coalesced null refused: %v", err)
	}
}

func TestResetArrivalContract(t *testing.T) {
	contract := schema(t, "ResetArrival")
	at := time.Date(2026, 12, 26, 21, 30, 0, 0, time.UTC)
	for _, a := range []rows.ResetArrival{
		{SubscriptionRef: "local", State: "arrived", ArrivedAt: &at},
		{SubscriptionRef: "local", State: "not_arrived"},
		{SubscriptionRef: "local", State: "cannot_tell"},
	} {
		if err := validate(t, contract, a); err != nil {
			t.Fatal(err)
		}
	}
	for _, bad := range []any{
		map[string]any{"subscriptionRef": "local", "state": "confirmed"},
		map[string]any{"subscriptionRef": "local", "state": "cannot_tell", "arrivedAt": nil},
		map[string]any{"subscriptionRef": "local", "state": "arrived", "extra": true},
	} {
		if validate(t, contract, bad) == nil {
			t.Fatalf("accepted %+v", bad)
		}
	}
}
