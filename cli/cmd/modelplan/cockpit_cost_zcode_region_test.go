// SPDX-License-Identifier: MIT
package main

import (
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

func zcodeRegionalCostFixture(t *testing.T) (*digest.Digest, speed.PerfView) {
	t.Helper()
	now := time.Date(2026, 12, 9, 15, 0, 0, 0, time.Local)
	blob := []byte(`{"schemaVersion":1,"kind":"client","data":{
		"projectionVersion":"client-v1.6","priceUnit":"usd-per-1m-tokens",
		"units":{"ability":"websiteAbility","cost":"usdPerReferenceTask","time":"taskTimeCrossModel"},
		"models":[{"id":"glm-test","name":"GLM Test","developerId":"zhipuai","harnessIds":{"zcode":["glm-test"]},
			"price":{"input":1,"output":1,"source":"modelsdev","asOf":"2026-12-01"},
			"pricesByProvider":{
				"zai":{"input":4,"output":4,"source":"modelsdev","asOf":"2026-12-02"},
				"zhipuai":{"input":2,"output":2,"source":"modelsdev","asOf":"2026-12-03"}
			}}],
		"lineups":[],"resets":[],"windows":[],"multipliers":[],
		"multiplierHorizon":{"selection":"highest-priority-no-stacking"}}}`)
	d, err := digest.Parse("client", blob)
	if err != nil {
		t.Fatal(err)
	}

	cache, home := t.TempDir(), t.TempDir()
	t.Setenv("MODELPLAN_ZCODE_DB", "")
	if err := os.MkdirAll(filepath.Join(cache, "observed"), 0700); err != nil {
		t.Fatal(err)
	}
	initial, err := json.Marshal(speed.PerfLedger{SchemaVersion: 2, Since: now.Add(-48 * time.Hour), Rows: []speed.PerfRow{}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(speed.PerfPath(cache), initial, 0600); err != nil {
		t.Fatal(err)
	}
	path := speed.ZCodeDB(home)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, err = db.Exec(`CREATE TABLE model_usage(id TEXT, session_id TEXT, model_id TEXT, started_at INTEGER,
		completed_at INTEGER, output_tokens INTEGER, input_tokens INTEGER,
		cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER, provider_id TEXT);
		CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, project_id TEXT)`)
	if err != nil {
		t.Fatal(err)
	}
	project := filepath.Join(home, "sample-project")
	if err := os.Mkdir(project, 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("INSERT INTO session VALUES ('global-session', ?, 'sample-project'), ('china-session', ?, 'sample-project')", project, project); err != nil {
		t.Fatal(err)
	}
	for i, provider := range []any{"account:zai-individual-coding-plan", "account:bigmodel-individual-coding-plan", nil, "account:zai-custom"} {
		at := now.Add(time.Duration(i-5) * time.Hour)
		session := []string{"global-session", "china-session"}[i%2]
		if _, err = db.Exec("INSERT INTO model_usage VALUES (?, ?, 'glm-test', ?, ?, 0, 1000000, 0, 0, ?)",
			i, session, at.UnixMilli(), at.Add(time.Second).UnixMilli(), provider); err != nil {
			t.Fatal(err)
		}
	}
	if err := speed.ObserveZCode(cache, home, speed.Ingest{}, now); err != nil {
		t.Fatal(err)
	}
	l, ok := speed.LoadPerf(cache)
	if !ok {
		t.Fatal("ledger unreadable")
	}
	return d, speed.PerfView{Ledger: l, OK: true, Recording: true, Now: now}
}

func TestD658ZCodeCostUsesRecordedEndpoint(t *testing.T) {
	d, v := zcodeRegionalCostFixture(t)
	got := cockpitCost(v, map[string]bool{"zcode": true}, d.Models, nil, v.Now)
	if got == nil || len(got.Daily) != 1 || len(got.Hourly) != 4 {
		t.Fatalf("want one daily bucket and four hourly buckets, got %+v", got)
	}
	for i, want := range []wireBucket{{4, 1_000_000, 0}, {2, 1_000_000, 0}, {0, 0, 1_000_000}, {0, 0, 1_000_000}} {
		b := got.Hourly[i]
		if b.EstimatedUsd != want.usd || b.PricedTokens != want.priced || b.UnpricedTokens != want.unpriced {
			t.Errorf("hour %d = %+v, want %+v", i, b, want)
		}
	}
	b := got.Daily[0]
	if b.EstimatedUsd != 6 || b.PricedTokens != 2_000_000 || b.UnpricedTokens != 2_000_000 ||
		got.PricesAsOf == nil || *got.PricesAsOf != "2026-12-03" {
		t.Fatalf("daily = %+v, price date = %v", b, got.PricesAsOf)
	}
}

func TestMP06ZCodeEndpointPricesReachSessionsAndProjects(t *testing.T) {
	d, v := zcodeRegionalCostFixture(t)
	got := cockpitUsage(v, map[string]bool{"zcode": true}, nil, false, d.Models, nil).Today
	if got.SessionCount != 2 || len(got.Sessions) != 2 || got.ProjectCount != 1 || len(got.Projects) != 1 {
		t.Fatalf("expected two sessions in one project bucket: %+v", got)
	}
	prices := map[float64]bool{}
	for _, s := range got.Sessions {
		if s.CostUsd == nil || s.CostState != "partial" || s.Tokens.Total != 2_000_000 {
			t.Errorf("regional dollars and unpriced tokens must both reach the session: %+v", s)
		} else {
			prices[*s.CostUsd] = true
		}
	}
	if len(prices) != 2 || !prices[4] || !prices[2] {
		t.Errorf("same-model sessions must use their own regional prices: %v", prices)
	}
	project := got.Projects[0]
	if project.Kind == "none" || project.CostUsd == nil || *project.CostUsd != 6 || project.CostState != "partial" || project.Tokens.Total != 4_000_000 {
		t.Errorf("project must sum the two regional sessions exactly once: %+v", project)
	}
}
