// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/logindex"
	"github.com/modelplan/modelplan/cli/internal/profile"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// #1641 ZC-5 (ghsol round 2; coordinator ruling 1641b). Invariant: a ZCode turn started before the
// current endpoint (or sign-in) cutoff never reaches the GLM row, whether it would bind through the
// current ZCode account or through its session's ledger reference; a turn started after it does.
// Replayed through the production activity observer (appActivityClock): GLM -> non-GLM -> GLM, once
// with the session bound in a populated ledger and once with no ledger binding and the quota gate
// closed across both endpoint changes.
func TestB11ZC5EndpointSwitchThroughTheProductionObserver(t *testing.T) {
	home := setupQueryHome(t)
	t.Setenv("MODELPLAN_CODEX_ACCOUNT", "off")
	providers := filepath.Join(home, ".zcode", "v2", "provider_config.json")
	if err := os.MkdirAll(filepath.Dir(providers), 0o700); err != nil {
		t.Fatal(err)
	}
	config := `{"schemaVersion":1,"config":{"providerConfigRules":{"providerRules":[{"providerId":"glm-plan","templateId":"zai-api","enabled":true,"config":{"access":{"type":"zhipu-coding-plan-api-key","apiKey":"synthetic-canary"}}}]},"modelConfigRules":{"providerModelRules":[],"manualProviderModelRules":[]},"defaultModelSelection":{"providerId":"glm-plan","modelId":"glm-5"}}}`
	if err := os.WriteFile(providers, []byte(config), 0o600); err != nil {
		t.Fatal(err)
	}
	// The user allowed ZCode's local history.
	store, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "zc5-local-history", ExpectStoreEpoch: store.StoreEpoch, ExpectGeneration: store.Generation,
		ConsentTextVersion: consent.TextVersion, Allow: []string{consent.ScopeZaiLocalHistory}}, consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) {
		return consent.Record{ReaderID: "native:zai", Backend: "native"}, nil
	}}); err != nil {
		t.Fatal(err)
	}
	cache := filepath.Join(home, "cache")
	grant, ok := quota.ProductionPathsWithAdmission(cache, version, consent.Capture()).ReaderAccessGrant("zai")
	if !ok || grant.ConfigSource == nil {
		t.Skip("ZCode route not admitted by this profile")
	}
	base := time.Now().UTC().Add(time.Minute).Truncate(time.Second)
	at := func(d time.Duration) time.Time { return base.Add(d) }
	const ref = "fedcba9876543210"
	good := map[string]any{"admission": grant.Admission, "provider": "zai", "source": "api", "status": "ok", "region": "global", "observedAt": base, "subscriptionRef": ref,
		"windows": []map[string]any{{"kind": "five_hour", "windowMinutes": 300, "usedPercent": 25.0, "resetsAt": base.Add(time.Hour), "observedAt": base}}}
	generation := fmt.Sprintf("%x", sha256.Sum256([]byte("modelplan/consent/"+grant.Generation)))
	writeObserved(t, filepath.Join(cache, "observed", "zai-config-v1.json"), map[string]any{"schemaVersion": 1, "attemptAt": base, "nextAt": base.Add(time.Hour), "availability": "ok",
		"loginGeneration": generation, "goodGeneration": generation, "lastGood": good})
	writeObserved(t, filepath.Join(cache, "observed", "native.json"), map[string]any{"schemaVersion": 1, "observedAt": base, "providers": []any{good}})
	touch := func(path string, when time.Time) {
		t.Helper()
		if err := os.Chtimes(path, when, when); err != nil {
			t.Fatal(err)
		}
	}
	cliConfig := filepath.Join(home, ".zcode", "cli", "config.json")
	endpoint := func(base string, when time.Time) {
		t.Helper()
		body := fmt.Sprintf(`{"model":{"main":"glm/glm-5.4"},"provider":{"glm":{"options":{"baseURL":%q}}}}`, base)
		if err := os.WriteFile(cliConfig, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		touch(cliConfig, when)
	}
	const glm, other = "https://api.z.ai/api/coding/paas/v4", "https://api.example.test/v1"
	if err := os.MkdirAll(filepath.Dir(cliConfig), 0o700); err != nil {
		t.Fatal(err)
	}
	endpoint(glm, at(0))

	// A populated ledger: ZCode session sess_1 is bound to the GLM subscription.
	dbPath := speed.ZCodeDB(home)
	if err := os.MkdirAll(filepath.Dir(dbPath), 0o700); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", "file:"+dbPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	for _, q := range []string{
		`CREATE TABLE model_usage (id TEXT PRIMARY KEY, session_id TEXT, turn_id TEXT, model_id TEXT, started_at INTEGER,
			completed_at INTEGER, duration_ms INTEGER, input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER,
			cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER, agent TEXT, mode TEXT)`,
		`CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, path TEXT, title TEXT, project_id TEXT)`,
		`INSERT INTO session VALUES ('sess_1', '/work/one', '', 't', 'prj-1')`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	if err := speed.ObserveZCode(cache, home, speed.Ingest{}, at(0)); err != nil { // the ledger starts
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO model_usage (id, session_id, turn_id, model_id, started_at, completed_at, input_tokens, output_tokens, cache_read_input_tokens)
		VALUES ('r1', 'sess_1', 'turn_0', 'glm-5.4', ?, ?, 9000, 300, 7000)`, at(5*time.Second).UnixMilli(), at(10*time.Second).UnixMilli()); err != nil {
		t.Fatal(err)
	}
	touch(dbPath, at(10*time.Second))
	if err := speed.ObserveZCode(cache, home, speed.Ingest{Subscription: ref, SubscriptionSince: at(0)}, at(40*time.Second)); err != nil {
		t.Fatal(err)
	}
	bound := false
	for _, b := range speed.ExistingActivityBindings(cache, consent.Capture()) {
		bound = bound || b.Source == "zcode" && b.SubscriptionRef == ref
	}
	if !bound {
		t.Fatal("setup: the ledger has no ZCode session bound to the subscription")
	}

	logPath := filepath.Join(home, ".zcode", "cli", "log", "synthetic.jsonl")
	if err := os.MkdirAll(filepath.Dir(logPath), 0o700); err != nil {
		t.Fatal(err)
	}
	body := ""
	logLine := func(event, session, turn string, when time.Time) {
		t.Helper()
		body += fmt.Sprintf(`{"timestamp":%q,"event":%q,"sessionId":%q,"turnId":%q}`, when.Format(time.RFC3339Nano), event, session, turn) + "\n"
		if err := os.WriteFile(logPath, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		touch(logPath, when)
	}
	logLine("turn.completed", "sess_0", "turn_init", at(time.Second))
	// Each sample is past the discovery interval, so a log written between samples is found.
	tick := time.Now()
	observe := appActivityClock(cache, func() time.Time { tick = tick.Add(time.Hour); return tick }, nil)
	running := func(now time.Time) bool {
		t.Helper()
		for _, v := range observe(context.Background(), consent.Capture(), logindex.Ticket{}, now) {
			if v.ToolID == "zai" && v.Phase != rows.ActivityPhaseFinished {
				return true
			}
		}
		return false
	}
	connections := profile.ConfigFile(home, "connections.json")
	closeGate := func(closed bool) {
		t.Helper()
		if !closed {
			_ = os.Remove(connections)
			return
		}
		// Another GLM source selected in ModelPlan: production no longer selects ZCode (ZC-2).
		_ = os.MkdirAll(filepath.Dir(connections), 0o700)
		if err := os.WriteFile(connections, []byte(`{"schemaVersion":1,"quotaSources":[{"provider":"zai","backend":"native","enabled":true}]}`), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	if root, r, since := quota.ZCodeActivity(cache, consent.Capture(), at(41*time.Second)); root == "" || r != ref {
		t.Fatalf("setup: the ZCode gate is closed (root %q, ref %q, since %v)", root, r, since)
	}
	// 1. Ledger binding: sess_1 runs a turn on another provider, then the main model goes back to GLM.
	if running(at(42 * time.Second)) {
		t.Fatal("setup: activity before any turn")
	}
	endpoint(other, at(50*time.Second))
	_ = running(at(51 * time.Second))
	logLine("turn.started", "sess_1", "turn_other", at(55*time.Second))
	if running(at(56 * time.Second)) {
		t.Fatal("a turn on a non-GLM endpoint lights the GLM row")
	}
	endpoint(glm, at(60*time.Second))
	if running(at(62 * time.Second)) {
		t.Fatal("ZC-5: switching back to GLM lit a turn started on another provider through its session's ledger reference")
	}
	logLine("turn.started", "sess_1", "turn_glm", at(65*time.Second))
	if !running(at(67 * time.Second)) {
		t.Fatal("a turn started on GLM after the switch back does not light")
	}
	logLine("turn.completed", "sess_1", "turn_glm", at(70*time.Second))
	logLine("turn.completed", "sess_1", "turn_other", at(71*time.Second))
	if running(at(75 * time.Second)) {
		t.Fatal("setup: completed turns still run")
	}

	// 2. No ledger binding, gate closed across both endpoint changes.
	closeGate(true)
	if running(at(80 * time.Second)) {
		t.Fatal("setup: the closed gate still lights")
	}
	endpoint(other, at(85*time.Second))
	logLine("turn.started", "sess_2", "turn_other2", at(90*time.Second))
	endpoint(glm, at(95*time.Second))
	closeGate(false)
	if running(at(97 * time.Second)) {
		t.Fatal("ZC-5: a turn started on another provider while the gate was closed lights the GLM row after the switch back")
	}
	logLine("turn.started", "sess_2", "turn_glm2", at(100*time.Second))
	if !running(at(102 * time.Second)) {
		t.Fatal("a turn started on GLM after the gate reopened does not light")
	}
	logLine("turn.completed", "sess_2", "turn_glm2", at(103*time.Second))
	logLine("turn.completed", "sess_2", "turn_other2", at(104*time.Second))

	// 3. The turn's start has left the 2 MiB tail behind a heartbeat flood (connector finding on 28450a67). Its later
	// records are no start: unseen before the switch back, the turn stays unbound; seen when it started, it keeps lighting.
	flood := func(when time.Time) {
		t.Helper()
		beat := fmt.Sprintf(`{"timestamp":%q,"event":"process.heartbeat","message":%q}`, when.Format(time.RFC3339Nano), strings.Repeat("x", 4000)) + "\n"
		body += strings.Repeat(beat, (3<<20)/len(beat))
	}
	endpoint(other, at(110*time.Second))
	logLine("turn.started", "sess_3", "turn_other3", at(112*time.Second))
	flood(at(113 * time.Second))
	endpoint(glm, at(120*time.Second))
	logLine("tool.call.started", "sess_3", "turn_other3", at(125*time.Second))
	if running(at(127 * time.Second)) {
		t.Fatal("ZC-5: a later record of a turn started on another provider counts as its start and lights the GLM row")
	}
	logLine("turn.completed", "sess_3", "turn_other3", at(128*time.Second))
	logLine("turn.started", "sess_4", "turn_glm4", at(130*time.Second))
	if !running(at(131 * time.Second)) {
		t.Fatal("setup: the GLM turn does not light")
	}
	flood(at(132 * time.Second))
	logLine("tool.call.started", "sess_4", "turn_glm4", at(135*time.Second))
	if !running(at(137 * time.Second)) {
		t.Fatal("a long GLM turn goes dark once its start has left the tail, although this process saw it start")
	}
}
