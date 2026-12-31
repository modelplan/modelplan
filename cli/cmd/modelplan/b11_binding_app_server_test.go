// SPDX-License-Identifier: MIT
package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// b11-owner-4 and b11-owner-7 (D632) through the real app-server process, one case per ZCode route:
// with a verified reading of the account ZCode names, a running ZCode turn lights that account's row
// and the session read from ZCode's database is listed under the same account.
func TestB11OwnerReportsThroughTheAppServer(t *testing.T) {
	binary := buildObserverBinary(t)
	for _, route := range []string{"zcode.provider_file_key", "zcode.signin"} {
		t.Run(route, func(t *testing.T) {
			now := time.Now().UTC()
			const ref = b11Ref
			home, cache, put := b11RouteHome(t, route, "global", now)

			time.Sleep(1100 * time.Millisecond) // the ledger counts only work started after the local-history grant
			start := time.Now().UTC()
			db, err := sql.Open("sqlite", "file:"+speed.ZCodeDB(home))
			if err == nil {
				err = os.MkdirAll(filepath.Dir(speed.ZCodeDB(home)), 0o700)
			}
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			for _, q := range []string{
				`CREATE TABLE model_usage (id TEXT PRIMARY KEY, session_id TEXT, turn_id TEXT, model_id TEXT, started_at INTEGER,
					completed_at INTEGER, duration_ms INTEGER, input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER,
					cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER, agent TEXT, mode TEXT)`,
				`CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, path TEXT, title TEXT, project_id TEXT)`,
				`INSERT INTO session VALUES ('synthetic', '/work/one', '', 't', 'prj-1')`,
				fmt.Sprintf(`INSERT INTO model_usage (id, session_id, turn_id, model_id, started_at, completed_at, input_tokens, output_tokens, cache_read_input_tokens)
					VALUES ('r1', 'synthetic', 't0', 'glm-5.4', %d, %d, 9000, 300, 7000)`, start.UnixMilli(), start.UnixMilli()+50),
			} {
				if _, err := db.Exec(q); err != nil {
					t.Fatal(err)
				}
			}
			log := filepath.Join(home, ".zcode", "cli", "log", "synthetic.jsonl")
			put(log, fmt.Sprintf(`{"timestamp":%q,"event":"turn.started","sessionId":"synthetic","turnId":"a"}`+"\n", start.Format(time.RFC3339Nano)))
			if err := os.Chtimes(log, start, start); err != nil {
				t.Fatal(err)
			}

			c := startQueryBinaryCaps(t, binary, []string{"rows", "cockpit", "cockpitDetailsV1"})
			lit, filed, last := false, false, ""
			for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline) && !(lit && filed); time.Sleep(200 * time.Millisecond) {
				var envelope wire.Envelope[wire.CockpitData]
				if err := json.Unmarshal(c.call("cockpit/query", map[string]any{})["result"], &envelope); err != nil {
					t.Fatal(err)
				}
				for _, row := range envelope.Data.Projection.Rows {
					for _, account := range row.Accounts {
						for _, a := range account.Activity {
							lit = lit || row.ID == "zai" && a.BindingVerified && string(a.Phase) == "model" && a.SubscriptionRef == ref && account.SubscriptionRef != nil && *account.SubscriptionRef == ref
						}
					}
				}
				if l, ok := speed.LoadPerf(cache); ok {
					last = ""
					for _, s := range l.Sessions {
						if s.Source == "zcode" {
							last += fmt.Sprintf("session under %q; ", s.SubscriptionRef)
							filed = filed || s.SubscriptionRef == ref
						}
					}
				}
			}
			if !lit {
				t.Errorf("b11-owner-4: the running ZCode turn never lit the account's row")
			}
			if !filed {
				t.Errorf("b11-owner-7: the ZCode session is not filed under its account (%s)", last)
			}
		})
	}
}

const b11Ref = "fedcba9876543210"

// b11RouteHome is a home signed in to ZCode on one route, with ZCode's local history allowed, a GLM endpoint and a
// verified reading of b11Ref at now. put writes a file as of half an hour before.
func b11RouteHome(t *testing.T, route, region string, now time.Time) (home, cache string, put func(path, body string)) {
	return b11RouteBase(t, route, region, now, "")
}

func b11RouteBase(t *testing.T, route, region string, now time.Time, base string) (home, cache string, put func(path, body string)) {
	t.Helper()
	home = setupQueryHome(t)
	t.Setenv("ZCODE_DATA_BASE_DIR", base)
	if base == "" {
		base = home
	}
	cache = filepath.Join(home, "cache")
	before := now.Add(-30 * time.Minute) // ZCode's own files are older than its work
	dir := filepath.Join(base, ".zcode", "v2")
	put = func(path, body string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, before, before); err != nil {
			t.Fatal(err)
		}
	}
	allow, keychain := []string{consent.ScopeZaiLocalHistory}, map[string]string(nil)
	if route == "zcode.signin" {
		const secret = "synthetic-machine-secret"
		t.Setenv("ZCODE_CREDENTIAL_SECRET", secret)
		t.Setenv("Z_AI_API_KEY", "")
		put(filepath.Join(dir, "setting.json"), `{"providerFamilyDomain":"zai","providerFamilyConnectionSelections":{"zai":{"kind":"individual-coding-plan"}}}`)
		put(filepath.Join(dir, "config.json"), `{"provider":{"builtin:zai-coding-plan":{"enabled":true,"options":{"apiKey":""}}}}`)
		store, _ := json.Marshal(map[string]string{
			"oauth:zai:user_info": b11Seal(t, `{"user_id":"synthetic-user"}`, secret),
			"account-provider:coding-plan:account:zai-individual-coding-plan:account:synthetic-user:api-key": b11Seal(t, "synthetic-canary", secret),
		})
		put(filepath.Join(dir, "credentials.json"), string(store))
		allow = append(allow, consent.ScopeZaiAccountUsageSavedLogin)
		keychain = map[string]string{consent.ScopeZaiAccountUsageSavedLogin: "allow"}
	} else {
		template := "zai-api"
		if region == "bigmodel-cn" {
			template = "bigmodel-api"
		}
		put(filepath.Join(dir, "provider_config.json"), fmt.Sprintf(`{"schemaVersion":1,"config":{"providerConfigRules":{"providerRules":[{"providerId":"glm-plan","templateId":%q,"enabled":true,"config":{"access":{"type":"zhipu-coding-plan-api-key","apiKey":"synthetic-canary"}}}]},"modelConfigRules":{"providerModelRules":[],"manualProviderModelRules":[]},"defaultModelSelection":{"providerId":"glm-plan","modelId":"glm-5"}}}`, template))
	}
	put(filepath.Join(base, ".zcode", "cli", "config.json"), `{"model":{"main":"glm/glm-5.4"},"provider":{"glm":{"options":{"baseURL":"https://api.z.ai/api/coding/paas/v4"}}}}`)
	s, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: "b11-app-server", ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation,
		ConsentTextVersion: consent.TextVersion, Allow: allow, Keychain: keychain}, consent.GrantHooks{Admit: func(consent.ScopeDefinition) (consent.Record, error) {
		return consent.Record{ReaderID: "native:zai", Backend: "native"}, nil
	}}); err != nil {
		t.Fatal(err)
	}
	grant, ok := quota.ProductionPathsWithAdmission(cache, version, consent.Capture()).ReaderAccessGrant("zai")
	if !ok || grant.ConfigSource == nil {
		t.Fatalf("setup: the %s route is not selected", route)
	}
	if route == "zcode.signin" {
		// The reference an earlier read gave the sign-in.
		path := filepath.Join(cache, "observed", "subscriptions.json")
		raw, err := os.ReadFile(path)
		m := map[string]any{}
		if err != nil || json.Unmarshal(raw, &m) != nil {
			t.Fatalf("setup: no subscription map: %v", err)
		}
		refs, _ := m["refs"].(map[string]any)
		if refs == nil {
			refs = map[string]any{}
		}
		refs["synthetic"] = map[string]any{"ref": b11Ref, "basis": "zcode-login:zai", "lastAt": now}
		m["refs"] = refs
		writeObserved(t, path, m)
	}
	good := map[string]any{"admission": grant.Admission, "provider": "zai", "source": "api", "status": "ok", "observedAt": now, "subscriptionRef": b11Ref, "region": region,
		"windows": []map[string]any{{"kind": "five_hour", "windowMinutes": 300, "usedPercent": 25.0, "resetsAt": now.Add(time.Hour), "observedAt": now}}}
	generation := fmt.Sprintf("%x", sha256.Sum256([]byte("modelplan/consent/"+grant.Generation)))
	if route == "zcode.signin" {
		good["zcodeLoginGeneration"] = generation
	}
	writeObserved(t, filepath.Join(cache, "observed", "zai-config-v1.json"), map[string]any{"schemaVersion": 1, "attemptAt": now, "nextAt": now.Add(time.Hour), "availability": "ok",
		"loginGeneration": generation, "attemptGeneration": generation, "goodGeneration": generation, "lastGood": good})
	writeObserved(t, filepath.Join(cache, "observed", "native.json"), map[string]any{"schemaVersion": 1, "observedAt": now, "providers": []any{good}})
	writeObserved(t, speed.PerfPath(cache), map[string]any{"schemaVersion": 1, "since": now.Add(-time.Hour), "rows": []any{}})
	return home, cache, put
}

// b11Seal writes ZCode's "enc:v1:" envelope (quota.zcodeDecrypt).
func b11Seal(t *testing.T, plain, secret string) string {
	t.Helper()
	key := sha256.Sum256([]byte(secret))
	block, err := aes.NewCipher(key[:])
	if err != nil {
		t.Fatal(err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		t.Fatal(err)
	}
	iv := make([]byte, 12)
	_, _ = rand.Read(iv)
	sealed := gcm.Seal(nil, iv, []byte(plain), nil)
	enc := base64.RawURLEncoding.EncodeToString
	n := len(sealed) - 16
	return "enc:v1:" + enc(iv) + "." + enc(sealed[n:]) + "." + enc(sealed[:n])
}
