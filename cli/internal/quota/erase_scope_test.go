// SPDX-License-Identifier: MIT
package quota

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

func TestAccountScopeCleanupKeepsIndependentKeyValuesAndBudget(t *testing.T) {
	for _, forget := range []bool{false, true} {
		t.Run(map[bool]string{false: "deny", true: "forget"}[forget], func(t *testing.T) {
			t.Setenv("HOME", t.TempDir())
			cache := t.TempDir()
			p := Paths{Cache: cache}
			now := time.Now().UTC()
			loginRef := assignSubscription(cache, "kimi-code-login:china", "synthetic-login", now)
			keyRef := assignSubscription(cache, "api-key", "synthetic-explicit-key", now)
			if loginRef == "" || keyRef == "" {
				t.Fatal("identity setup failed")
			}
			state := &readerState{SchemaVersion: 1, Provider: "kimi", NextAttemptAt: now.Add(time.Hour), Entries: []readerEntry{{ProfileKey: "synthetic", Status: "ok", Account: &Account{Subscription: &Binding{Ref: loginRef, Status: "verified", Basis: "kimi-code-login:china"}}}}}
			if err := saveReaderState(cache, state); err != nil {
				t.Fatal(err)
			}
			native, _ := json.Marshal(nativeSnap{SchemaVersion: 1, Providers: []nativeCacheEntry{{Provider: "kimi", Status: "ok", SubscriptionRef: keyRef}}})
			path := filepath.Join(cache, "observed", "native.json")
			if err := writeAtomic(path, native); err != nil {
				t.Fatal(err)
			}
			if err := reserveReaderAttempt(cache, "kimi", state.NextAttemptAt); err != nil {
				t.Fatal(err)
			}
			if err := EraseScope(p, consent.ScopeKimiAccountUsageSavedLogin, forget); err != nil {
				t.Fatal(err)
			}
			if _, err := os.Stat(readerPath(cache, "kimi")); !os.IsNotExist(err) {
				t.Fatal("saved-login capture survived", err)
			}
			after, _ := os.ReadFile(path)
			if string(after) != string(native) {
				t.Fatal("saved-login revoke erased independent key reading")
			}
			if readerAttemptDue(cache, "kimi", now.Add(10*time.Minute)) {
				t.Fatal("cleanup reset shared budget")
			}
			if ref := lookupSubscription(cache, "api-key", "synthetic-explicit-key"); ref != keyRef {
				t.Fatal("other scope identity erased")
			}
			ref := lookupSubscription(cache, "kimi-code-login:china", "synthetic-login")
			if forget && ref != "" || !forget && ref != loginRef {
				t.Fatal("deny/Forget identity semantics", ref, forget)
			}
		})
	}
}

func TestRetiredScopeErasesCachesWithoutCompiledReader(t *testing.T) {
	for _, forget := range []bool{false, true} {
		t.Run(map[bool]string{false: "deny", true: "forget"}[forget], func(t *testing.T) {
			t.Setenv("HOME", t.TempDir())
			cache := t.TempDir()
			now := time.Now().UTC()
			ref := assignSubscription(cache, "retired-auth", "synthetic-retired-account", now)
			s := &readerState{SchemaVersion: 1, Provider: "retired-tool", NextAttemptAt: now.Add(time.Hour), Entries: []readerEntry{{Status: "ok", Account: &Account{Subscription: &Binding{Ref: ref, Status: "verified", Basis: "retired-auth"}}}}}
			if err := saveReaderState(cache, s); err != nil {
				t.Fatal(err)
			}
			native, _ := json.Marshal(nativeSnap{SchemaVersion: 1, Providers: []nativeCacheEntry{{Provider: "retired-tool", SubscriptionRef: ref}, {Provider: "copilot", Status: "ok"}}})
			if err := writeAtomic(nativePath(cache), native); err != nil {
				t.Fatal(err)
			}
			if err := EraseScope(Paths{Cache: cache}, "retired-tool.account_usage.saved_login", forget); err != nil {
				t.Fatal(err)
			}
			if _, err := os.Stat(readerPath(cache, "retired-tool")); !os.IsNotExist(err) {
				t.Fatal("retired reader capture survived", err)
			}
			remaining := loadNative(cache)
			if remaining == nil || len(remaining.Providers) != 1 || remaining.Providers[0].Provider != "copilot" {
				t.Fatal("retired aggregate capture survived or other provider erased", remaining)
			}
			if readerAttemptDue(cache, "retired-tool", now.Add(10*time.Minute)) {
				t.Fatal("retired cache cleanup lost reservation")
			}
			identity := lookupSubscription(cache, "retired-auth", "synthetic-retired-account")
			if forget && identity != "" || !forget && identity != ref {
				t.Fatal("retired identity cleanup semantics", identity, forget)
			}
		})
	}
	t.Run("local", func(t *testing.T) {
		t.Setenv("HOME", t.TempDir())
		cache := t.TempDir()
		dir := filepath.Join(cache, "observed")
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		stale := filepath.Join(dir, "history-v1-retired-tool-"+strings.Repeat("a", 64)+".json")
		other := filepath.Join(dir, "history-v1-codex-"+strings.Repeat("a", 64)+".json")
		for _, file := range []string{stale, other} {
			if err := os.WriteFile(file, []byte(`{}`), 0600); err != nil {
				t.Fatal(err)
			}
		}
		if err := EraseScope(Paths{Cache: cache}, "retired-tool.local_history", true); err != nil {
			t.Fatal(err)
		}
		if _, err := os.Stat(stale); !os.IsNotExist(err) {
			t.Fatal("retired local history survived", err)
		}
		if _, err := os.Stat(other); err != nil {
			t.Fatal("other tool history erased", err)
		}
	})
}

func TestHistoryForgetPreservesHyphenatedNeighbor(t *testing.T) {
	for _, tool := range []string{"retired", "grok"} {
		t.Run(tool, func(t *testing.T) {
			t.Setenv("HOME", t.TempDir())
			cache := t.TempDir()
			dir := filepath.Join(cache, "observed")
			if err := os.MkdirAll(dir, 0700); err != nil {
				t.Fatal(err)
			}
			hash := strings.Repeat("a", 64)
			target := filepath.Join(dir, "history-v1-"+tool+"-"+hash+".json")
			neighbor := filepath.Join(dir, "history-v1-"+tool+"-other-"+hash+".json")
			for _, file := range []string{target, neighbor} {
				if err := os.WriteFile(file, []byte(`{}`), 0600); err != nil {
					t.Fatal(err)
				}
			}
			if err := EraseScope(Paths{Cache: cache}, tool+".local_history", true); err != nil {
				t.Fatal(err)
			}
			if _, err := os.Stat(target); !os.IsNotExist(err) {
				t.Fatal("target history survived", err)
			}
			if _, err := os.Stat(neighbor); err != nil {
				t.Fatal("neighboring tool history erased", err)
			}
		})
	}
}

func TestHistoryScopeCleanupErasesOnlyItsPerformanceRecords(t *testing.T) {
	for _, forget := range []bool{false, true} {
		t.Run(map[bool]string{false: "revoke", true: "forget"}[forget], func(t *testing.T) {
			t.Setenv("HOME", t.TempDir())
			cache := t.TempDir()
			dir := filepath.Join(cache, "observed")
			if err := os.MkdirAll(dir, 0700); err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(dir, "perf.json")
			b := []byte(`{"schemaVersion":1,"since":"2026-11-01T00:00:00Z","rows":[{"source":"codex"},{"source":"claude-code"}],"shed":[{"day":"2026-11-01","source":"codex"}],"live":[{"source":"codex"},{"source":"claude-code"}]}`)
			if err := os.WriteFile(path, b, 0600); err != nil {
				t.Fatal(err)
			}
			if err := EraseScope(Paths{Cache: cache}, consent.ScopeCodexLocalHistory, forget); err != nil {
				t.Fatal(err)
			}
			after, err := os.ReadFile(path)
			if err != nil || strings.Contains(string(after), `"codex"`) || !strings.Contains(string(after), `"claude-code"`) {
				t.Fatalf("wrong source cleanup: %s (%v)", after, err)
			}
		})
	}
}

func TestHistoryLedgerRewriteFailureLeavesOriginal(t *testing.T) {
	path := filepath.Join(t.TempDir(), "perf.json")
	before := []byte(`{"rows":[{"source":"codex"},{"source":"claude-code"}]}`)
	if err := os.WriteFile(path, before, 0600); err != nil {
		t.Fatal(err)
	}
	err := filterCachedSourceWithWriter(path, "perf.json", "codex", true, nil, func(string, []byte) error { return errors.New("simulated failure before atomic rename") })
	if err == nil {
		t.Fatal("rewrite failure was ignored")
	}
	after, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(after, before) {
		t.Fatalf("failed rewrite changed original: %s, %v", after, err)
	}
}

// Audit D finding 4: revoking or forgetting one tool's history also drops that tool's imported
// coverage (dates and grant), so the import status no longer reports it; the other tool's stays.
func TestHistoryScopeCleanupErasesItsImportedCoverage(t *testing.T) {
	for _, forget := range []bool{false, true} {
		t.Run(map[bool]string{false: "revoke", true: "forget"}[forget], func(t *testing.T) {
			t.Setenv("HOME", t.TempDir())
			cache := t.TempDir()
			dir := filepath.Join(cache, "observed")
			if err := os.MkdirAll(dir, 0700); err != nil {
				t.Fatal(err)
			}
			span := `{"from":"2026-10-01T00:00:00Z","through":"2026-10-31T00:00:00Z","epoch":{"storeEpoch":"e","revokedGeneration":0}}`
			b := []byte(`{"schemaVersion":1,"coverage":{"codex":` + span + `,"claude-code":` + span + `},"rows":[{"source":"codex","day":"2026-10-02"},{"source":"claude-code","day":"2026-10-02"}]}`)
			if err := os.WriteFile(filepath.Join(dir, "imported.json"), b, 0600); err != nil {
				t.Fatal(err)
			}
			if err := EraseScope(Paths{Cache: cache}, consent.ScopeCodexLocalHistory, forget); err != nil {
				t.Fatal(err)
			}
			st := speed.ImportStatus(cache)
			if st.Rows != 1 || len(st.Coverage) != 1 || st.Coverage[0].Source != "claude-code" {
				t.Fatalf("codex import left behind: %+v", st)
			}
		})
	}
}

func TestHistoryClearZCodeCoverage(t *testing.T) {
	cache, home := t.TempDir(), t.TempDir()
	now := time.Now().UTC()
	seedPerfLedger(t, cache, now.Add(-time.Hour))
	path := filepath.Join(home, "usage.db")
	zcodeBatchDB(t, path, "old", 1, now.Add(-48*time.Hour))
	sessions := filepath.Join(home, "sessions")
	if err := os.MkdirAll(sessions, 0700); err != nil {
		t.Fatal(err)
	}
	appendFile(t, filepath.Join(sessions, "rollout-synthetic.jsonl"), codexLines(t, now.Add(-48*time.Hour), 100))
	state := consent.Empty()
	state.StoreEpoch = "0123456789abcdef0123456789abcdef"
	for _, scope := range []string{consent.ScopeZaiLocalHistory, consent.ScopeCodexLocalHistory} {
		state.Scopes[scope] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
	}
	adm := consent.NewAdmission(state, consent.Automatic)
	_, err := speed.Import(t.Context(), cache, speed.ImportOptions{Days: 30, Now: now, Admission: &adm,
		Codex: &speed.ImportRoot{Dir: home}, ZCode: &speed.ImportRoot{Dir: path}})
	if err != nil {
		t.Fatal(err)
	}
	if st := speed.ImportStatus(cache); st.Rows != 2 || len(st.Coverage) != 2 {
		t.Fatalf("import status before Forget: %+v", st)
	}
	if err := EraseScope(Paths{Cache: cache}, "zai.local_history", true); err != nil {
		t.Fatal(err)
	}
	st := speed.ImportStatus(cache)
	if st.Rows != 1 || len(st.Coverage) != 1 || st.Coverage[0].Source != "codex" {
		t.Fatalf("import status after Forget: %+v", st)
	}
}

func TestHistoryClearRemovesRequestHashesAndCumulativeTotals(t *testing.T) {
	for _, tool := range []string{"codex", "claude"} {
		t.Run(tool, func(t *testing.T) {
			t.Setenv("HOME", t.TempDir())
			t.Setenv("CODEX_HOME", t.TempDir())
			cache := t.TempDir()
			dir := filepath.Join(cache, "observed")
			if err := os.MkdirAll(dir, 0700); err != nil {
				t.Fatal(err)
			}
			ledger := `{"schemaVersion":1,"since":"2026-11-01T00:00:00Z","rows":[],"files":{"f1":{"offset":9,"seen":"2026-11-12","source":"codex","total":{"input":777}},"legacycursor":{"offset":5,"seen":"2026-11-12"}},"counted":[{"id":"hashclaude1","file":"f1"}],"stores":{"opencode:s1":{"sig":"x","seen":{"hashopen1":1}},"codex:s2":{"sig":"y","seen":{"hashcodex1":1}}}}`
			for _, name := range []string{"speed.json", "perf.json"} {
				if err := os.WriteFile(filepath.Join(dir, name), []byte(ledger), 0600); err != nil {
					t.Fatal(err)
				}
			}
			if err := EraseScope(Paths{Cache: cache}, tool+".local_history", true); err != nil {
				t.Fatal(err)
			}
			// A cursor without a source (an earlier build's) that nothing attributes goes: it may be
			// the cleared tool's, and its key, offset and date would be that tool's history.
			for _, name := range []string{"speed.json", "perf.json"} {
				b, _ := os.ReadFile(filepath.Join(dir, name))
				got := string(b)
				if strings.Contains(got, "legacycursor") {
					t.Fatalf("%s kept an unattributed log cursor: %s", name, got)
				}
				switch tool {
				case "claude":
					if strings.Contains(got, "hashclaude1") {
						t.Fatalf("%s kept counted request hashes: %s", name, got)
					}
					if !strings.Contains(got, "777") || !strings.Contains(got, "hashopen1") || !strings.Contains(got, "hashcodex1") {
						t.Fatalf("%s lost other tools' state: %s", name, got)
					}
				case "codex":
					if strings.Contains(got, "777") || strings.Contains(got, "hashcodex1") {
						t.Fatalf("%s kept codex totals or hashes: %s", name, got)
					}
					if !strings.Contains(got, "hashclaude1") || !strings.Contains(got, "hashopen1") {
						t.Fatalf("%s lost other tools' state: %s", name, got)
					}
				}
			}
		})
	}
}

// HIST-IMP-10: revoking or forgetting one tool's history also deletes that tool's imported project
// folder names; the other tool's stay.
func TestHistoryScopeCleanupErasesItsImportedProjectNames(t *testing.T) {
	for _, forget := range []bool{false, true} {
		t.Run(map[bool]string{false: "revoke", true: "forget"}[forget], func(t *testing.T) {
			t.Setenv("HOME", t.TempDir())
			cache := t.TempDir()
			dir := filepath.Join(cache, "observed")
			if err := os.MkdirAll(dir, 0700); err != nil {
				t.Fatal(err)
			}
			b := []byte(`{"schemaVersion":1,"rows":[],"projects":[{"day":"2026-10-02","source":"codex","name":"codexproj","observedOutputTokens":5,"turns":1},{"day":"2026-10-02","source":"claude-code","name":"claudeproj","observedOutputTokens":5,"turns":1}]}`)
			if err := os.WriteFile(filepath.Join(dir, "imported.json"), b, 0600); err != nil {
				t.Fatal(err)
			}
			if err := EraseScope(Paths{Cache: cache}, consent.ScopeCodexLocalHistory, forget); err != nil {
				t.Fatal(err)
			}
			after, _ := os.ReadFile(filepath.Join(dir, "imported.json"))
			if strings.Contains(string(after), "codexproj") || !strings.Contains(string(after), "claudeproj") {
				t.Fatalf("wrong project cleanup: %s", after)
			}
		})
	}
}

// What Claude Code's subagents used on older days goes with Claude Code's history (#4282).
func TestHistoryClearRemovesTheLongHistoryOfSubagents(t *testing.T) {
	for tool, want := range map[string]string{"claude": `[]`, "codex": `[{"day":"2026-10-02","model":"m","source":"claude-code"}]`} {
		t.Setenv("HOME", t.TempDir())
		cache := t.TempDir()
		if err := os.MkdirAll(filepath.Join(cache, "observed"), 0700); err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(cache, "observed", "daily-long.json")
		if err := os.WriteFile(path, []byte(`{"schemaVersion":1,"since":"2026-10-01T00:00:00Z","rows":[],"subagents":[{"source":"claude-code","day":"2026-10-02","model":"m"}]}`), 0600); err != nil {
			t.Fatal(err)
		}
		if err := EraseScope(Paths{Cache: cache}, tool+".local_history", true); err != nil {
			t.Fatal(err)
		}
		b, _ := os.ReadFile(path)
		var doc map[string]json.RawMessage
		if err := json.Unmarshal(b, &doc); err != nil {
			t.Fatal(err)
		}
		if got := string(doc["subagents"]); got != want {
			t.Errorf("clearing %s leaves %s, want %s", tool, got, want)
		}
	}
}

func TestCodexDisconnectUnreadablePerformance(t *testing.T) {
	const ledger = `{"schemaVersion":99,"sessions":[{"source":"codex","held":{"ref":"held-account"}},{"source":"claude-code","key":"other"}],"rows":[{"source":"codex"},{"source":"claude-code"}]}`
	for _, damaged := range []bool{false, true} {
		name := "newer"
		if damaged {
			name = "damaged"
		}
		t.Run(name, func(t *testing.T) {
			isolateHome(t)
			p := Paths{Cache: t.TempDir()}
			path := speed.PerfPath(p.Cache)
			if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
				t.Fatal(err)
			}
			write := func(data string) {
				t.Helper()
				if err := os.WriteFile(path, []byte(data), 0600); err != nil {
					t.Fatal(err)
				}
			}
			if damaged {
				const broken = `{"schemaVersion":4,"sessions":[`
				write(broken)
				if err := ForgetTool(p, "codex"); err == nil || err.Error() != "cached readings invalid" {
					t.Fatalf("expected a retryable parse error, got %v", err)
				}
				if got, err := os.ReadFile(path); err != nil || string(got) != broken {
					t.Fatalf("damaged file changed: %v", err)
				}
				write(strings.Replace(ledger, `"schemaVersion":99`, `"schemaVersion":4,"since":"2026-01-01T00:00:00Z"`, 1))
			} else {
				write(ledger)
			}
			if err := ForgetTool(p, "codex"); err != nil {
				t.Fatal(err)
			}
			got, err := os.ReadFile(path)
			if err != nil || bytes.Contains(got, []byte("codex")) || bytes.Contains(got, []byte("held-account")) ||
				bytes.Count(got, []byte("claude-code")) != 2 || !bytes.Contains(got, []byte("other")) {
				t.Fatalf("wrong remaining history: %s (%v)", got, err)
			}
		})
	}
}

func TestCodexCleanupWithLegacyPerformance(t *testing.T) {
	const legacy = `{"schemaVersion":1,"stores":{"zcode:a":{"rowid":42},"opencode:b":{"rowid":70}}}`
	for _, action := range []string{"runtime withdrawal", "saved login forget"} {
		for name, contents := range map[string]string{
			"legacy":       legacy,
			"damaged":      `{"schemaVersion":1,"stores":`,
			"unknown hold": `{"schemaVersion":1,"stores":{},"sessions":[{"source":"codex","held":{"future":"account"}}]}`,
		} {
			t.Run(action+"/"+name, func(t *testing.T) {
				isolateHome(t)
				cache := t.TempDir()
				state, err := consent.EnsureStore(consent.Path())
				if err != nil {
					t.Fatal(err)
				}
				grant := consent.Grant{RequestID: "withdraw", ExpectStoreEpoch: state.StoreEpoch,
					ExpectGeneration: state.Generation, ConsentTextVersion: consent.TextVersion}
				scope, route := consent.ScopeCodexRuntimeUsage, "app-server"
				if action == "saved login forget" {
					scope, route = consent.ScopeCodexAccountUsageSavedLogin, "oauth"
					grant.Forget = []string{scope}
				} else {
					grant.Deny = []string{scope}
				}
				if err := save(cache, &accountSnap{SchemaVersion: 1, Status: "ok", Route: route, ObservedAt: acctNow}); err != nil {
					t.Fatal(err)
				}
				path := speed.PerfPath(cache)
				if err := os.WriteFile(path, []byte(contents), 0600); err != nil {
					t.Fatal(err)
				}
				receipt, err := consent.ApplyGrant(consent.Path(), grant, consent.GrantHooks{
					Cleanup: func(id string, forget bool) error { return EraseScope(Paths{Cache: cache}, id, forget) },
				})
				if err != nil || !receipt.Committed {
					t.Fatalf("withdrawal failed: %+v, %v", receipt, err)
				}
				pending := name != "legacy"
				if consent.Capture().CleanupPending(scope) != pending || (len(receipt.CleanupPending) != 0) != pending {
					t.Fatalf("wrong cleanup state: %+v", receipt)
				}
				if _, err := os.Stat(accountPath(cache)); !pending && !os.IsNotExist(err) {
					t.Fatalf("account reading survived cleanup: %v", err)
				}
				if got, err := os.ReadFile(path); err != nil || string(got) != contents {
					t.Fatalf("cleanup changed performance history: %v", err)
				}
			})
		}
	}
}
