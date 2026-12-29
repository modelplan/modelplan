// SPDX-License-Identifier: MIT
package historysource_test

import (
	"encoding/json"
	"os"
	"reflect"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/historysource"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/toolid"
)

func TestLegacyParserIdentities(t *testing.T) {
	for parser, want := range map[string]string{
		"codex-rollout/1": "codex", "claude-transcript/1": "claude-code", "zcode-db/1": "zcode",
		"": "", "zcode-db/2": "", "native:zai": "", "opencode": "",
	} {
		if got := historysource.LegacySource(parser); got != want {
			t.Errorf("legacy parser %q resolved to %q, want %q", parser, got, want)
		}
	}
}

func TestHistorySourceRegistryCoverage(t *testing.T) {
	body, err := os.ReadFile("../quota/testdata/history-sources.registry.json")
	if err != nil {
		t.Fatal(err)
	}
	var mirror []historysource.HistorySourceSpec
	if err := json.Unmarshal(body, &mirror); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(historysource.All(), mirror) {
		t.Fatal("history registry mirror differs")
	}
	seen := map[string]bool{}
	for _, s := range historysource.All() {
		if seen[s.ID] {
			t.Fatalf("duplicate %s", s.ID)
		}
		seen[s.ID] = true
		if s.MappingVersion < 1 || s.Format == "" || s.AccountingBasis == "" || len(s.BindingEvidence) == 0 {
			t.Fatalf("incomplete declaration: %s", s.ID)
		}
		if _, err := os.Stat("../" + s.Parser); err != nil {
			t.Fatalf("source parser %s: %v", s.Parser, err)
		}
		if def, ok := consent.Definition(s.Scope); !ok || def.Class != consent.Local || def.Tool != s.Owner {
			t.Fatalf("unknown scope %s", s.Scope)
		}
		if toolid.Canonical(s.ID) != s.Owner {
			t.Fatalf("incorrect owner: %s", s.ID)
		}
		if s.Storage == "ledger" && toolid.LedgerTool(s.ID) != s.Owner {
			t.Fatalf("invalid ledger source: %s", s.ID)
		}
	}
	countSources := map[string]bool{}
	for _, id := range localusage.HistoryProviders() {
		countSources[id] = true
	}
	for _, spec := range historysource.All() {
		if spec.Storage == "counts" && !countSources[spec.ID] {
			t.Fatalf("declared count source has no production reader: %s", spec.ID)
		}
	}
	for _, id := range append(toolid.LedgerSources(), localusage.HistoryProviders()...) {
		if !seen[id] {
			t.Fatalf("missing source %s", id)
		}
	}
}

// Adapter levels track proof progress. A met claim must have a declared supported
// implementation; a partial claim needs at least partial support. Missing proof
// can lag newly working code, without turning it into a proof claim.
func TestAdapterLevelsHistoryCapabilities(t *testing.T) {
	body, err := os.ReadFile("../../../docs/adapters/levels.json")
	if err != nil {
		t.Fatal(err)
	}
	type level struct{ Status string }
	var inventory struct {
		Tools []struct {
			Tool         string
			Levels       map[string]level
			Capabilities map[string]level
		}
	}
	if err := json.Unmarshal(body, &inventory); err != nil {
		t.Fatal(err)
	}
	for _, tool := range inventory.Tools {
		id := tool.Tool
		if id == "claude" {
			id = "claude-code"
		}
		spec, ok := historysource.Lookup(id)
		check := func(capability, status, support string) {
			t.Helper()
			if status == "met" && (!ok || support != "supported") || status == "partial" && (!ok || support == "unsupported") {
				t.Errorf("%s %s claim %s conflicts with registry support %s", tool.Tool, capability, status, support)
			}
		}
		check("L2", tool.Levels["L2"].Status, spec.Capabilities.Counts)
		check("session", tool.Capabilities["session"].Status, spec.Capabilities.Session)
		check("title", tool.Capabilities["title"].Status, spec.Capabilities.Title)
		check("speed", tool.Capabilities["speed"].Status, spec.Capabilities.Speed)
	}
}

func TestActivitySignalDeclarationsMatchExistingScanner(t *testing.T) {
	for _, signal := range speed.ActivitySignals {
		spec, ok := historysource.Lookup(signal.Tool)
		if !ok {
			if signal.Implemented {
				t.Fatalf("missing implemented activity source %s", signal.Tool)
			}
			continue
		}
		found := false
		for _, declared := range spec.ActivitySignals {
			if declared.Kind == signal.Kind && declared.Implemented == signal.Implemented {
				found = true
			}
		}
		if !found {
			t.Errorf("activity declaration differs for %s", signal.Tool)
		}
	}
}
