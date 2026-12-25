// SPDX-License-Identifier: MIT
package quota

import (
	"fmt"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// Issue #3191: a permission that adds a read path must not blank a reading whose own permission did
// not change. A refusal of that permission still removes its reading.

var permissionSteps int

// grantStep is one Settings confirmation, sent the way the app-server sends it.
func grantStep(t *testing.T, allow, deny []string) {
	t.Helper()
	s, err := consent.EnsureStore(consent.Path())
	if err != nil {
		t.Fatal(err)
	}
	permissionSteps++
	receipt, err := consent.ApplyGrant(consent.Path(), consent.Grant{RequestID: fmt.Sprintf("keep-reading-%d", permissionSteps),
		ExpectStoreEpoch: s.StoreEpoch, ExpectGeneration: s.Generation, ConsentTextVersion: consent.TextVersion, Allow: allow, Deny: deny},
		consent.GrantHooks{Admit: func(d consent.ScopeDefinition) (consent.Record, error) {
			return consent.Record{ReaderID: "native:" + d.Tool, Backend: BackendNative}, nil
		}, Cleanup: func(string, bool) error { return nil }})
	if err != nil || !receipt.Committed {
		t.Fatalf("grant allow=%v deny=%v: %+v %v", allow, deny, receipt, err)
	}
}

type keptCase struct {
	tool, scope, history string
	setup                func(t *testing.T) lcDriver
}

func keptCases() []keptCase {
	// Claude Code's saved login read by default (D27): no recorded Claude decision at all.
	claudeDefault := func(t *testing.T) lcDriver {
		at, _ := productionManagedTests["claude"](t)
		t.Setenv("MODELPLAN_HISTORY", "off")
		// The app establishes the store before the first read; its reading key is generation 0.
		if _, err := consent.EnsureStore(consent.Path()); err != nil {
			t.Fatal(err)
		}
		return lcDriver{at: at, source: "native:claude", refresh: lcRefreshNative, fault: lcHTTPFaults(t)}
	}
	return []keptCase{
		{"claude", consent.ScopeClaudeAccountUsageSavedLogin, consent.ScopeClaudeLocalHistory, lcManaged("claude")},
		{"claude", consent.ScopeClaudeAccountUsageSavedLogin, consent.ScopeClaudeLocalHistory, claudeDefault},
		{"antigravity", consent.ScopeAntigravityRuntimeUsage, consent.ScopeAntigravityLocalHistory, lcAntigravityFlags("")},
		// Kiro has no local-history scope: only another tool's permission applies.
		{"kiro", consent.ScopeKiroRuntimeUsage, "", lcKiro},
		{"copilot", consent.ScopeCopilotRuntimeUsage, consent.ScopeCopilotLocalHistory, lcCopilot},
	}
}

// keptRead arranges one fresh reading and returns a cache-only look at it a minute later.
func keptRead(t *testing.T, c keptCase) (lcDriver, string, func(time.Duration) lcObserve) {
	t.Helper()
	lcElapse()
	d := c.setup(t)
	cache := t.TempDir()
	if err := d.refresh(lcPaths(cache), d.at); err != nil {
		t.Fatal(err)
	}
	observe := func(after time.Duration) lcObserve {
		return lcObserveAt(lcPaths(cache), c.tool, d.source, d.at.Add(after))
	}
	if o := observe(time.Minute); o.account == nil || len(o.account.Windows) == 0 {
		t.Fatalf("fixture: no reading (%+v)", o.sources)
	}
	return d, cache, observe
}

func requireKept(t *testing.T, step string, c keptCase, cache string, at time.Time, o lcObserve) {
	t.Helper()
	if o.account == nil || len(o.account.Windows) == 0 {
		t.Fatalf("%s: the reading is gone (%+v)", step, o.sources)
	}
	if o.row == nil || len(o.row.Accounts) == 0 || len(o.row.Accounts[0].Windows) == 0 {
		t.Fatalf("%s: the row lost its windows (%+v)", step, o.row)
	}
	for _, diag := range ReaderDiagnostics(lcPaths(cache), at) {
		if diag.Provider == c.tool && diag.State == readingLostState {
			t.Fatalf("%s: doctor reports a lost reading", step)
		}
	}
}

func TestAddedPermissionKeepsTheReading(t *testing.T) {
	for i, c := range keptCases() {
		grants := map[string]string{"another tool's history": consent.ScopeQwenLocalHistory, "another tool's usage": consent.ScopeDeepSeekAccountUsageAPIKey}
		if c.history != "" {
			grants["its own history"] = c.history
		}
		for name, scope := range grants {
			t.Run(fmt.Sprintf("%d %s/%s", i, c.tool, name), func(t *testing.T) {
				d, cache, observe := keptRead(t, c)
				grantStep(t, []string{scope}, nil)
				requireKept(t, "after the grant", c, cache, d.at.Add(2*time.Minute), observe(2*time.Minute))
				// The next sweep runs inside the reader's five-minute floor: it must keep it too.
				if err := d.refresh(lcPaths(cache), d.at.Add(3*time.Minute)); err != nil {
					t.Fatal(err)
				}
				requireKept(t, "after the sweep inside the floor", c, cache, d.at.Add(4*time.Minute), observe(4*time.Minute))
			})
		}
	}
}

// A refusal of the reading's own permission removes it, and allowing it again never brings the
// earlier reading back, also after a permission was added in between.
func TestRefusalRemovesTheReading(t *testing.T) {
	for i, c := range keptCases() {
		t.Run(fmt.Sprintf("%d %s", i, c.tool), func(t *testing.T) {
			d, cache, observe := keptRead(t, c)
			grantStep(t, []string{consent.ScopeQwenLocalHistory}, nil)
			requireKept(t, "another tool allowed", c, cache, d.at.Add(2*time.Minute), observe(2*time.Minute))
			grantStep(t, nil, []string{c.scope})
			if o := observe(3 * time.Minute); o.account != nil {
				t.Fatalf("refused: the reading is still shown (%+v)", o.sources)
			}
			grantStep(t, []string{c.scope}, nil)
			if o := observe(4 * time.Minute); o.account != nil {
				t.Fatalf("allowed again: the earlier reading is back (%+v)", o.sources)
			}
		})
	}
}
