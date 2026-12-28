// SPDX-License-Identifier: MIT
package appserver

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// grantRig wires the engine as the app's server does: a committed grant returns the Keychain need,
// SharedBackend hands the app's answer to CredentialBroker, and the broker reads through the
// scheduler's UserRead with the production readers. Only the network is replaced.
type grantRig struct {
	t         *testing.T
	tool      string
	cache     string
	shared    *SharedBackend
	scheduler *RefreshScheduler
	clock     *syntheticRefreshClock
	grants    int

	mu   sync.Mutex
	sent []string
}

func newGrantRig(t *testing.T, tool string, reply func(path string) string) *grantRig {
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_READERS", "")
	for _, name := range []string{"CLAUDE_CONFIG_DIR", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "Z_AI_API_KEY"} {
		t.Setenv(name, "")
	}
	r := &grantRig{t: t, tool: tool, cache: t.TempDir(), clock: &syntheticRefreshClock{now: time.Now().UTC()}}
	transport := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = transport })
	http.DefaultTransport = credentialTestTransport{func(req *http.Request) (*http.Response, error) {
		r.mu.Lock()
		r.sent = append(r.sent, req.URL.Path)
		r.mu.Unlock()
		return &http.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(reply(req.URL.Path))), Request: req}, nil
	}}
	broker := &CredentialBroker{PathsFor: func(a consent.Admission) quota.Paths {
		return quota.ProductionPathsWithAdmission(r.cache, "1.0.0", a)
	}}
	shared, err := NewSharedBackend(SharedConfig{
		Detect: func() detect.Report {
			return detect.Report{Tools: []detect.Tool{{Entry: detect.Entry{ProviderID: tool, Preferred: "native", ReaderID: "native:" + tool}, Detected: true}}}
		},
		now:   r.clock.read,
		Paths: broker.Paths,
		Cleanup: func(scope string, forget bool, guard consent.EraseGuard) error {
			return quota.EraseScopeGuarded(quota.ProductionPaths(r.cache, "1.0.0"), scope, forget, guard)
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	r.shared = shared
	r.scheduler = NewRefreshScheduler(context.Background(), RefreshConfig{Backend: shared, Paths: broker.Paths, Run: quota.ExecuteScopeRefresh, Now: r.clock.read})
	t.Cleanup(r.scheduler.Close)
	shared.CredentialSink, broker.Changed, broker.UserRead = broker, shared.Notify, r.scheduler.UserRead
	return r
}

func (r *grantRig) consent(p wire.ConsentGrantParams) GrantResult {
	r.t.Helper()
	r.grants++
	state := consent.Capture().State()
	p.RequestID, p.ExpectStoreEpoch, p.ExpectGeneration, p.TextVersion = fmt.Sprintf("grant-%d", r.grants), state.StoreEpoch, state.Generation, consent.TextVersion
	result, err := r.shared.Grant(context.Background(), p)
	if err != nil {
		r.t.Fatal(err)
	}
	return result
}

// allow grants scope with its Keychain choice, answers the Keychain need with value and returns
// the path of every request the read after it sent.
func (r *grantRig) allow(scope, value string) []string {
	r.t.Helper()
	result := r.consent(wire.ConsentGrantParams{Allow: []string{scope}, Deny: []string{}, Keychain: map[string]wire.KeychainChoice{scope: wire.KeychainAllow}})
	if len(result.Credentials) != 1 {
		r.t.Fatalf("the grant asked for %d Keychain reads", len(result.Credentials))
	}
	r.mu.Lock()
	r.sent = nil
	r.mu.Unlock()
	expires := time.Now().Add(time.Hour)
	if err := r.shared.AcceptCredential(context.Background(), result.Stamp, result.Credentials[0],
		wire.CredentialResult{OperationID: "op", Outcome: wire.OutcomeOK, AccessToken: &value, ExpiresAt: &expires}); err != nil {
		r.t.Fatal(err)
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.Clone(r.sent)
}

// revoke withdraws the access without Forget, so the subscription reference stays.
func (r *grantRig) revoke(scope string) {
	r.t.Helper()
	r.consent(wire.ConsentGrantParams{Allow: []string{}, Deny: []string{scope}})
	// Past the provider's floor, so the next grant's read is due.
	r.clock.set(r.clock.read().Add(30 * time.Minute))
}

// account is the tool's one account as the app is shown it.
func (r *grantRig) account() rows.Account {
	r.t.Helper()
	view, err := r.shared.Get(context.Background())
	if err != nil {
		r.t.Fatal(err)
	}
	for _, row := range view.Projection.Rows {
		if row.ID == r.tool && len(row.Accounts) == 1 {
			return row.Accounts[0]
		}
	}
	r.t.Fatalf("no single %s account: %+v", r.tool, view.Projection.Rows)
	return rows.Account{}
}

// shownOnlyTheReference checks that the app is shown nothing but the reference of a hidden account.
func (r *grantRig) shownOnlyTheReference(ref string) {
	r.t.Helper()
	shown := r.account()
	if shown.SubscriptionRef == nil || *shown.SubscriptionRef != ref || len(shown.Windows) != 0 || shown.Credits != nil || shown.Plan.ID != "unknown" ||
		shown.ResetCards != nil && (shown.ResetCards.Count != nil || len(shown.ResetCards.Sources) != 0) {
		r.t.Fatalf("shown more than the reference: %+v", shown)
	}
}

// Claude: the read after a Keychain Allow carries the do-not-read list. It may ask whose login the
// token is, and no more for a hidden one.
func TestTheReadAfterAKeychainGrantAsksNoUsageForAHiddenClaudeAccount(t *testing.T) {
	const scope = consent.ScopeClaudeAccountUsageSavedLogin
	const usage, profile = "/api/oauth/usage", "/api/oauth/profile"
	for _, when := range []string{"before grant", "during profile", "empty list"} {
		t.Run(when, func(t *testing.T) {
			var hideDuringProfile func()
			r := newGrantRig(t, "claude", func(path string) string {
				if path == profile {
					if hideDuringProfile != nil {
						hideDuringProfile()
					}
					return `{"account":{"uuid":"grant-account"},"organization":{"uuid":"grant-org"}}`
				}
				reset := time.Now().Add(6 * time.Hour).UTC().Format(time.RFC3339)
				return fmt.Sprintf(`{"five_hour":{"utilization":25,"resets_at":%q},"seven_day":{"utilization":40,"resets_at":%q}}`, reset, reset)
			})
			home, _ := os.UserHomeDir()
			if err := os.Mkdir(filepath.Join(home, ".claude"), 0o700); err != nil {
				t.Fatal(err)
			}
			if sent := r.allow(scope, "synthetic-grant"); !slices.Contains(sent, usage) {
				t.Fatalf("the first read asked for no usage: %v", sent)
			}
			read := r.account()
			if read.SubscriptionRef == nil || len(read.Windows) == 0 {
				t.Fatalf("the first read named no account: %+v", read)
			}
			switch when {
			case "before grant":
				r.scheduler.Exclude(excludeList(*read.SubscriptionRef))
			case "during profile":
				hideDuringProfile = func() { r.scheduler.Exclude(excludeList(*read.SubscriptionRef)) }
			case "empty list":
				r.scheduler.Exclude(excludeList())
			}
			r.revoke(scope)
			sent := r.allow(scope, "synthetic-grant")
			if when == "empty list" {
				if !slices.Contains(sent, usage) || len(r.account().Windows) == 0 {
					t.Fatalf("a shown account was not read: %v", sent)
				}
				return
			}
			if when == "during profile" && !slices.Equal(sent, []string{profile}) {
				t.Fatalf("the first hide during the profile request allowed %v", sent)
			}
			if len(sent) > 1 || len(sent) == 1 && sent[0] != profile {
				t.Fatalf("a hidden account was asked for more than its identity: %v", sent)
			}
			r.shownOnlyTheReference(*read.SubscriptionRef)
			stored := quota.ReadPermitted(quota.ProductionPaths(r.cache, "1.0.0"), r.clock.read()).Accounts
			if len(stored) != 1 || stored[0].Subscription == nil || stored[0].Subscription.Ref != *read.SubscriptionRef ||
				len(stored[0].Windows) != 0 || stored[0].Plan != "" || stored[0].Credits != nil || stored[0].ResetCards != nil {
				t.Fatalf("stored more than the reference: %+v", stored)
			}
		})
	}
}

// ZCode's saved login names its account from the sign-in files, so nothing at all is sent.
func TestTheReadAfterAKeychainGrantSendsNothingForAHiddenZCodeAccount(t *testing.T) {
	const scope = consent.ScopeZaiAccountUsageSavedLogin
	for _, hide := range []bool{true, false} {
		t.Run(map[bool]string{true: "hidden", false: "empty list"}[hide], func(t *testing.T) {
			r := newGrantRig(t, "zai", func(string) string {
				return fmt.Sprintf(`{"success":true,"code":200,"data":{"limits":[{"type":"TOKENS_LIMIT","unit":3,"number":5,"percentage":40,"nextResetTime":%d}]}}`, time.Now().Add(6*time.Hour).UnixMilli())
			})
			key := writeZCodeKeychainSignIn(t)
			if sent := r.allow(scope, key); len(sent) == 0 {
				t.Fatal("the first read sent nothing")
			}
			read := r.account()
			if read.SubscriptionRef == nil || len(read.Windows) == 0 {
				t.Fatalf("the first read named no account: %+v", read)
			}
			if hide {
				r.scheduler.Exclude(excludeList(*read.SubscriptionRef))
			} else {
				r.scheduler.Exclude(excludeList())
			}
			r.revoke(scope)
			sent := r.allow(scope, key)
			if !hide {
				if len(sent) == 0 || len(r.account().Windows) == 0 {
					t.Fatalf("a shown account was not read: %v", sent)
				}
				return
			}
			if len(sent) != 0 {
				t.Fatalf("a hidden account was read: %v", sent)
			}
			r.shownOnlyTheReference(*read.SubscriptionRef)
			// The stored reading: the reference and the mark, with no usage, plan or credits.
			b, err := os.ReadFile(filepath.Join(r.cache, "observed", "zai-config-v1.json"))
			if err != nil {
				t.Fatal(err)
			}
			var state struct {
				LastGood map[string]any `json:"lastGood"`
			}
			if err := json.Unmarshal(b, &state); err != nil {
				t.Fatal(err)
			}
			if state.LastGood["subscriptionRef"] != *read.SubscriptionRef || state.LastGood["withheld"] != true {
				t.Fatalf("the stored reading is not the withheld one: %v", state.LastGood)
			}
			for name := range state.LastGood {
				if !slices.Contains([]string{"admission", "region", "provider", "status", "observedAt", "subscriptionRef", "withheld"}, name) {
					t.Fatalf("stored more than the reference: %v", state.LastGood)
				}
			}
		})
	}
}

// writeZCodeKeychainSignIn writes a synthetic ZCode sign-in whose credential store is sealed with a
// key held in the Keychain (D380), and returns the value the app would read from that item.
func writeZCodeKeychainSignIn(t *testing.T) string {
	t.Helper()
	key, iv := make([]byte, 32), make([]byte, 12)
	if _, err := rand.Read(key); err != nil {
		t.Fatal(err)
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		t.Fatal(err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		t.Fatal(err)
	}
	enc := base64.RawURLEncoding.EncodeToString
	fingerprint := sha256.Sum256(key)
	seal := func(plain string) string {
		if _, err := rand.Read(iv); err != nil {
			t.Fatal(err)
		}
		sealed := gcm.Seal(nil, iv, []byte(plain), nil)
		body, tag := sealed[:len(sealed)-16], sealed[len(sealed)-16:]
		return "enc:v2:os:" + hex.EncodeToString(fingerprint[:])[:24] + ":" + enc(iv) + "." + enc(tag) + "." + enc(body)
	}
	marshal := func(v any) string {
		b, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(home, ".zcode", "v2")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	for name, body := range map[string]string{
		"setting.json": marshal(map[string]any{"providerFamilyDomain": "zai", "providerFamilyConnectionSelections": map[string]any{"zai": map[string]any{"kind": "individual-coding-plan"}}}),
		"config.json":  marshal(map[string]any{"provider": map[string]any{"builtin:zai-coding-plan": map[string]any{"enabled": true, "options": map[string]any{"apiKey": ""}}}}),
		"credentials.json": marshal(map[string]any{
			"oauth:zai:user_info": seal(`{"user_id":"synthetic-zcode-user"}`),
			"account-provider:coding-plan:account:zai-individual-coding-plan:account:synthetic-zcode-user:api-key": seal("synthetic-zcode-key"),
		}),
		"credential-source": "os\n",
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return enc(key)
}
