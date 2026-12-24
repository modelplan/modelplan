// SPDX-License-Identifier: MIT

package main

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/publication"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/store"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

type journeyCase struct {
	Fixture          string
	Reader           string
	Scope            string
	RemainingPercent *float64
}

func readerJourneyCases(t *testing.T) []journeyCase {
	t.Helper()
	var registry struct {
		Routes []struct {
			ID, Reader, Scope string
			Journey           struct {
				Cases  []journeyCase
				Reason string
			}
		}
		SupplementaryJourneys []journeyCase
	}
	data, err := os.ReadFile("../../internal/quota/routes.registry.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &registry); err != nil {
		t.Fatal(err)
	}
	if len(registry.Routes) == 0 {
		t.Fatal("empty route registry")
	}
	var cases []journeyCase
	for _, route := range registry.Routes {
		hasCases := len(route.Journey.Cases) > 0
		hasReason := strings.TrimSpace(route.Journey.Reason) != ""
		if hasCases == hasReason {
			t.Fatalf("%s must declare journey cases or a missing-coverage reason", route.ID)
		}
		for _, fixture := range route.Journey.Cases {
			fixture.Reader, fixture.Scope = route.Reader, route.Scope
			cases = append(cases, fixture)
		}
	}
	if len(cases) == 0 {
		t.Fatal("no registered routes have journeys")
	}
	cases = append(cases, registry.SupplementaryJourneys...)
	seen := make(map[string]bool)
	for _, fixture := range cases {
		if fixture.Fixture == "" || fixture.Reader == "" || fixture.Scope == "" ||
			fixture.RemainingPercent == nil || *fixture.RemainingPercent < 0 || *fixture.RemainingPercent > 100 || seen[fixture.Fixture] {
			t.Fatalf("invalid or duplicate journey fixture: %+v", fixture)
		}
		seen[fixture.Fixture] = true
	}
	return cases
}

func TestD726_ReaderRefreshLeavesPublishedFactsUnchanged(t *testing.T) {
	journeyCases := readerJourneyCases(t)
	if testing.Short() {
		t.Skip("requires building the fixture-enabled app server")
	}
	binary := filepath.Join(t.TempDir(), "modelplan")
	if output, err := exec.Command("go", "build", "-tags", "modelplan_reader_journey", "-o", binary, ".").CombinedOutput(); err != nil {
		t.Fatalf("build journey app server: %v\n%s", err, output)
	}
	for _, tc := range journeyCases {
		t.Run(tc.Fixture, func(t *testing.T) {
			testenv.IsolateHome(t)
			home := os.Getenv("HOME")
			if home == "" {
				t.Fatal("isolated home missing")
			}
			t.Setenv("MODELPLAN_TEST_READER_JOURNEY", tc.Fixture)
			t.Setenv("MODELPLAN_BASE", "http://127.0.0.1:1")
			t.Setenv("MODELPLAN_AIHOT_BASE", "http://127.0.0.1:1")
			t.Setenv("MODELPLAN_READERS", "automatic")
			t.Setenv(consent.VerifyReadersEnv, tc.Reader)
			t.Setenv("PATH", strings.Join([]string{home, "/usr/bin", "/bin"}, string(os.PathListSeparator)))
			cache := filepath.Join(home, "cache")
			t.Setenv("MODELPLAN_CACHE", cache)
			for _, key := range []string{"ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CONFIG_DIR",
				"CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"} {
				t.Setenv(key, "")
			}
			st := &store.Store{Dir: cache}
			saveFixture(t, st, newPublicationFixture(t, journeyPublication), store.State{CheckedAt: time.Now(), Base: "http://127.0.0.1:1"})
			if _, _, err := publication.Load(st); err != nil {
				t.Fatalf("fixture publication: %v", err)
			}
			if _, err := consent.EnsureStore(consent.Path()); err != nil {
				t.Fatal(err)
			}

			p := startQueryBinaryCaps(t, binary, []string{"rows", "consent", "publication", "diagnostics", "refresh", "credentials"})
			publication := func() wire.PublicationResult {
				t.Helper()
				var result wire.Envelope[wire.PublicationResult]
				reply := p.call("publication/get", map[string]any{})
				if err := json.Unmarshal(reply["result"], &result); err != nil || len(result.Data.Models) == 0 {
					t.Fatalf("publication unavailable: %s", reply)
				}
				return result.Data
			}
			before := publication()
			modelsJSON := publicationJSON(t, before.Models)
			if len(before.SpeedTiers) == 0 || len(before.Resets) == 0 || before.Multipliers == nil || len(*before.Multipliers) == 0 ||
				!bytes.Contains(modelsJSON, []byte(`"ability":50`)) || !bytes.Contains(modelsJSON, []byte(`"recommended":"medium"`)) ||
				!bytes.Contains(modelsJSON, []byte(`"asOf":"2026-12-01"`)) {
				t.Fatalf("fixture lacks the published facts under test: %+v", before)
			}

			var facts wire.Envelope[wire.ConsentFacts]
			if err := json.Unmarshal(p.call("consent/get", map[string]any{})["result"], &facts); err != nil {
				t.Fatal(err)
			}
			grant := wire.ConsentGrantParams{RequestID: "d726-journey-grant",
				ExpectStoreEpoch: facts.StoreEpoch, ExpectGeneration: facts.ConsentGeneration, TextVersion: consent.TextVersion,
				Allow: []string{tc.Scope}, Deny: []string{}}
			if tc.Fixture == "claude-statusline" {
				grant.Deny = []string{consent.ScopeClaudeAccountUsageSavedLogin}
			}
			if tc.Fixture == "claude-file" {
				denied := false
				for _, scope := range facts.Data.Scopes {
					if scope.Scope == tc.Scope && scope.State == "denied" {
						denied = true
					}
				}
				if !denied {
					t.Fatal("file journey must begin with saved-login access refused")
				}
			}
			if tc.Fixture == "claude-keychain" {
				grant.Keychain = map[string]wire.KeychainChoice{tc.Scope: wire.KeychainAllow}
			}
			var receipt wire.Envelope[wire.ConsentReceipt]
			reply := p.call("consent/grant", grant)
			if err := json.Unmarshal(reply["result"], &receipt); err != nil || !receipt.Data.Committed ||
				receipt.ConsentGeneration <= facts.ConsentGeneration {
				t.Fatalf("grant did not commit a new consent generation: %s", reply)
			}
			if tc.Fixture == "claude-statusline" {
				cmd := exec.Command(binary, "statusline", "--offline", "--record-only")
				cmd.Stdin = strings.NewReader(string(publicationJSON(t, map[string]any{
					"session_id": "test-d726-statusline", "rate_limits": map[string]any{
						"seven_day": map[string]any{"used_percentage": 45, "resets_at": time.Now().Add(time.Hour).Unix()},
					},
				})))
				if output, err := cmd.CombinedOutput(); err != nil {
					t.Fatalf("statusline capture failed: %v %s", err, output)
				}
			}
			refresh := p.call("refresh/request", wire.RefreshRequestParams{Scopes: []string{tc.Scope}})
			var lastRows []rows.Row
			deadline := time.Now().Add(8 * time.Second)
			found := false
			credentials := map[string]bool{}
			for !found && time.Now().Before(deadline) {
				var result wire.Envelope[wire.RowsSnapshot]
				reply := p.call("rows/subscribe", map[string]any{})
				if err := json.Unmarshal(reply["result"], &result); err != nil {
					t.Fatalf("rows unavailable: %s", reply)
				}
				for _, request := range credentialRequestsIn(p) {
					if tc.Fixture != "claude-keychain" || credentials[request.OperationID] {
						continue
					}
					credentials[request.OperationID] = true
					token, expires := "synthetic-d726-claude", time.Now().Add(time.Hour)
					if reply := p.call("credentials/result", wire.CredentialResult{OperationID: request.OperationID,
						Outcome: wire.OutcomeOK, AccessToken: &token, ExpiresAt: &expires}); reply["error"] != nil {
						t.Fatalf("synthetic credential result rejected: %s", reply["error"])
					}
				}
				lastRows = result.Data.Projection.Rows
				for _, row := range lastRows {
					if row.ID != tc.Reader {
						continue
					}
					for _, account := range row.Accounts {
						for _, w := range account.Windows {
							if w.RemainingPercent != nil && *w.RemainingPercent == *tc.RemainingPercent && w.ResetsAt != nil {
								found = true
							}
						}
					}
				}
				if !found {
					time.Sleep(25 * time.Millisecond)
				}
			}
			if !found {
				t.Fatalf("%s: no published quota and reset. Request: %s. Rows: %+v", tc.Fixture, refresh, lastRows)
			}
			// The native journey uses this same log to detect requests after revocation.
			if tc.Fixture != "claude-statusline" {
				data, err := os.ReadFile(filepath.Join(home, "journey-requests.log"))
				if err != nil || bytes.Count(data, []byte("request\n")) == 0 {
					t.Fatalf("%s: fixture request counter did not record the granted read: %v", tc.Fixture, err)
				}
			}
			if tc.Fixture == "claude-keychain" && len(credentials) == 0 {
				t.Fatal("Keychain journey produced quota without a credential request")
			}
			if after := publication(); !reflect.DeepEqual(before, after) {
				t.Fatal("local refresh changed the published ability, recommendation, tiers, resets, peaks or price")
			}
		})
	}
}

// Add publication-shape fixtures to the existing canonical test graph. The
// values stay opaque to refresh and consent and belong to the publication.
func journeyPublication(envelope map[string]json.RawMessage) {
	var data map[string]json.RawMessage
	_ = json.Unmarshal(envelope["data"], &data)
	models := bytes.Replace(data["models"], []byte(`"id":"z-model"`), []byte(`"id":"z-model","price":{"input":1,"output":2,"source":"modelsdev","asOf":"2026-12-01"}`), 1)
	data["models"] = models
	data["projectionVersion"] = json.RawMessage(`"client-v1.6"`)
	data["priceUnit"] = json.RawMessage(`"usd-per-1m-tokens"`)
	data["multiplierHorizon"] = json.RawMessage(`{"from":"2026-12-10T00:00:00Z","to":"2026-12-13T00:00:00Z","selection":"highest-priority-no-stacking"}`)
	data["resets"] = json.RawMessage(`[{"id":"journey-reset","provider":"openai","eventType":"direct_reset_announced","publishedAt":"2026-12-11T08:00:00Z","status":"upstream-announced"}]`)
	data["multipliers"] = json.RawMessage(`[{"ruleId":"journey-peak","provider":"zai","planIds":["synthetic-plan"],"multiplier":3,"startsAt":"2026-12-11T07:00:00Z","endsAt":"2026-12-11T09:00:00Z","priority":10,"status":"CONFIRMED"}]`)
	envelope["data"], _ = json.Marshal(data)
}
