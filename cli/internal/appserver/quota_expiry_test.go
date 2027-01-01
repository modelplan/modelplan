// SPDX-License-Identifier: MIT
package appserver

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

func TestQuotaExpirySurvivesAppServerSnapshot(t *testing.T) {
	testenv.IsolateHome(t)
	t.Setenv("MODELPLAN_READERS", "automatic")
	t.Setenv("MODELPLAN_NATIVE", "")
	t.Setenv("MODELPLAN_CODEXBAR", "off")
	home := os.Getenv("HOME")
	cache := filepath.Join(home, "cache")
	root := filepath.Join(home, ".claude")
	start := time.Now().UTC().Truncate(time.Second)
	reset := start.Add(time.Minute)
	clock := &syntheticRefreshClock{now: start}
	scope := consent.ScopeClaudeAccountUsageSavedLogin
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		s.Scopes[scope] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	state := consent.Capture().State()
	write := func(name string, value any) {
		t.Helper()
		path := filepath.Join(cache, "observed", name)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		data, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	const generation = "synthetic-grant"
	key := make([]byte, 32)
	readerKey := func(domain, value string) string {
		mac := hmac.New(sha256.New, key)
		mac.Write([]byte("reader:claude:" + domain + "\x00" + value))
		return hex.EncodeToString(mac.Sum(nil))
	}
	write("subscriptions.json", map[string]any{"schemaVersion": 1, "key": hex.EncodeToString(key), "refs": map[string]any{}})
	write("readers/claude.json", map[string]any{
		"schemaVersion": 1, "provider": "claude", "grantKey": readerKey("grant", generation),
		"entries": []any{map[string]any{
			"admission": state.CaptureStamp(scope), "profileKey": readerKey("profile", root+"\x00"), "status": "ok",
			"account": map[string]any{"source": "claude", "plan": "max", "observedAt": start, "windows": []any{
				map[string]any{"kind": "weekly", "usedPercent": 25, "windowMinutes": 10080, "scopeKnown": true, "resetsAt": reset, "observedAt": start},
			}},
		}},
	})
	backend, err := NewSharedBackend(SharedConfig{
		now: clock.read,
		Detect: func() detect.Report {
			return detect.Report{Tools: []detect.Tool{{Entry: detect.Entry{ProviderID: "claude", ReaderID: "native:claude", Preferred: "native"}, Detected: true}}}
		},
		Paths: func(a consent.Admission) quota.Paths {
			return quota.Paths{Cache: cache, Admission: &a, ReaderAccess: &quota.ReaderAccess{Grants: map[string]quota.ReaderGrant{
				"claude": {Generation: generation, SavedLogin: true, Profiles: []quota.ReaderProfile{{Root: root}}},
			}}}
		},
		Cleanup: func(string, bool, consent.EraseGuard) error { return nil },
	})
	if err != nil {
		t.Fatal(err)
	}

	subscribe := func(id int) rows.Row {
		t.Helper()
		client := startClient(t, Config{Backend: backend})
		client.readMessages()
		client.send(t, 1, "initialize", wire.InitializeParams{SessionID: "quota-expiry", ProtocolVersion: wire.ProtocolVersion, AppVersion: "test", Capabilities: []string{"rows", CapabilityQuotaDisplayV1}})
		if response := client.response(t, 1); response["error"] != nil {
			t.Fatalf("initialize: %s", response["error"])
		}
		client.send(t, id, "rows/subscribe", wire.Empty{})
		response := client.response(t, id)
		var snapshot wire.Envelope[wire.RowsSnapshot]
		if err := json.Unmarshal(response["result"], &snapshot); err != nil {
			t.Fatalf("rows/subscribe: %v %s", err, response["error"])
		}
		for _, row := range snapshot.Data.Projection.Rows {
			if row.ID == "claude" {
				return row
			}
		}
		t.Fatal("Claude row missing")
		return rows.Row{}
	}

	fresh := subscribe(2)
	if len(fresh.Accounts) != 1 || len(fresh.Accounts[0].QuotaDisplay) == 0 || !fresh.Accounts[0].QuotaDisplay[0].Available {
		t.Fatalf("fixture did not show a current reading: %+v", fresh)
	}
	clock.set(reset)
	expired := subscribe(3)
	if len(expired.Accounts) != 1 {
		t.Fatalf("expired account missing: %+v", expired)
	}
	account := expired.Accounts[0]
	if len(account.QuotaDisplay) == 0 {
		t.Fatal("expired account has no quota display")
	}
	display := account.QuotaDisplay[0]
	if display.Available || display.AvailabilityNotice == nil || display.AvailabilityNotice.Heading.EN != "Readings are out of date" ||
		!slices.Contains(expired.Surfaces, rows.SurfaceDock) || account.ValueState != rows.ValueStateNone || len(account.Windows) != 0 {
		t.Fatalf("rebuilt snapshot lost expiry evidence or exposed expired values: surfaces=%v, account=%+v, notice=%+v", expired.Surfaces, account, display.AvailabilityNotice)
	}
}
