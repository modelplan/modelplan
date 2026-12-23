// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/aihotfallback"
	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/publication"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/store"
	"github.com/modelplan/modelplan/cli/internal/testenv"
)

// saveVerifiedPublication stores a synthetic verified publication without resets, checked now.
func saveVerifiedPublication(t *testing.T, st *store.Store, now time.Time, models ...any) {
	t.Helper()
	published := now.Add(-time.Minute).Format(time.RFC3339)
	dummy := strings.Repeat("a", 64)
	component := map[string]any{"schemaVersion": 1, "kind": "client", "dependencies": map[string]string{"models": dummy, "registry": dummy, "rules": dummy, "calendar": dummy}, "data": map[string]any{"units": map[string]string{"ability": "websiteAbility", "cost": "usdPerReferenceTask", "time": "taskTimeCrossModel"}, "models": append([]any{}, models...), "lineups": []any{}, "resets": []any{}, "windows": []any{}}}
	blob, _ := json.Marshal(component)
	hash := syntheticHash(blob)
	refs := map[string]any{}
	for _, name := range []string{"methods", "registry", "models", "plans", "rules", "news", "calendar"} {
		refs[name] = map[string]any{"schemaVersion": 1, "hash": dummy, "bytes": 2}
	}
	refs["client"] = map[string]any{"schemaVersion": 1, "hash": hash, "bytes": len(blob)}
	core := struct {
		SchemaVersion     int               `json:"schemaVersion"`
		ComparisonVersion string            `json:"comparisonVersion"`
		Methods           map[string]string `json:"methods"`
		Components        map[string]any    `json:"components"`
	}{1, "synthetic", map[string]string{"index": "unified-v03-estimator-0.1.0-internal", "recommendation": "balanced-coding-absolute-v4"}, refs}
	coreBytes, _ := json.Marshal(core)
	id := syntheticHash(coreBytes)[:24]
	manifest := append(append([]byte(nil), coreBytes[:len(coreBytes)-1]...), []byte(`,"publicationId":"`+id+`","publishedAt":"`+published+`"}`)...)
	if err := st.PutObject(hash, blob); err != nil {
		t.Fatal(err)
	}
	if err := st.PutManifest(id, manifest); err != nil {
		t.Fatal(err)
	}
	if err := st.SaveState(store.State{PublicationID: id, ManifestHash: syntheticHash(manifest), Component: "client", ComponentHash: hash, CheckedAt: now, VerifiedAt: now}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := publication.Load(st); err != nil {
		t.Fatalf("synthetic publication is not verified: %v", err)
	}
}

// macrev2-1484-3: through the normal app-server constructor, an eligible Codex row whose
// publication state was checked recently but whose verified object is absent gets the AIhot
// fallback (one request to each eligible feed, the Codex one included); a healthy publication, offline and read-only
// engines make none.
func TestAIhotFallbackWhenThePublicationIsUnavailable(t *testing.T) {
	for _, c := range []struct {
		name     string
		options  appServerOptions
		healthy  bool
		eligible bool
	}{
		{"unavailable publication", appServerOptions{}, false, true},
		{"healthy publication", appServerOptions{}, true, false},
		{"never synced", appServerOptions{}, false, false},
		{"offline", appServerOptions{Offline: true}, false, false},
		{"read-only", appServerOptions{ReadOnly: true}, false, false},
	} {
		t.Run(c.name, func(t *testing.T) {
			testenv.IsolateHome(t)
			// A read-only engine switches consent to read-only for the whole process.
			t.Cleanup(func() { consent.SetReadOnlyProcess(false) })
			home := os.Getenv("HOME")
			t.Setenv("MODELPLAN_CACHE", filepath.Join(home, "cache"))
			t.Setenv("MODELPLAN_CODEX_ACCOUNT", "off")
			t.Setenv("MODELPLAN_CODEXBAR", "off")
			t.Setenv("MODELPLAN_READERS", "")
			if err := os.MkdirAll(filepath.Join(home, ".codex"), 0700); err != nil {
				t.Fatal(err)
			}
			if _, err := consent.EnsureStore(consent.Path()); err != nil {
				t.Fatal(err)
			}
			st, err := store.Open()
			if err != nil {
				t.Fatal(err)
			}
			now := time.Now().UTC()
			switch {
			case c.healthy:
				saveVerifiedPublication(t, st, now)
			case c.name == "never synced":
				// Nothing cached and no sync outcome yet: the first sync decides (a failure
				// records LastError and turns the fallback on).
			default:
				// A recent successful check, but the verified object it names is gone.
				if err := st.SaveState(store.State{PublicationID: "0123456789abcdef01234567", ManifestHash: strings.Repeat("c", 64), Component: "client", ComponentHash: strings.Repeat("b", 64), CheckedAt: now.Add(-time.Minute), VerifiedAt: now.Add(-time.Minute)}); err != nil {
					t.Fatal(err)
				}
				if d, _, err := publication.LoadShared(st); err == nil || d != nil {
					t.Fatalf("synthetic publication is usable: %v", err)
				}
			}
			var hits atomic.Int64
			var mu sync.Mutex
			var paths []string
			feed := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				hits.Add(1)
				mu.Lock()
				paths = append(paths, r.URL.Path)
				mu.Unlock()
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"schemaVersion":1,"events":[]}`))
			}))
			defer feed.Close()
			t.Setenv("MODELPLAN_AIHOT_BASE", feed.URL)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			var shared *appserver.SharedBackend
			server, closeBackend, err := newAppServerWithSources(ctx, c.options, appServerSources{
				Built: func(b *appserver.SharedBackend, _ *appserver.RefreshScheduler) { shared = b }})
			if err != nil || server == nil || shared == nil {
				t.Fatalf("app-server: %v", err)
			}
			defer closeBackend()
			view, err := shared.Get(ctx)
			if err != nil {
				t.Fatal(err)
			}
			// One request per feed whose tool row the user has (the Codex row is eligible here).
			want := map[string]bool{}
			if c.eligible {
				for _, feed := range aihotfallback.Feeds {
					for _, row := range view.Projection.Rows {
						if row.ID == feed.Row && row.Kind == rows.KindTool {
							want[feed.Path] = true
						}
					}
				}
				if !want["/api/v1/codex-resets/recent"] {
					t.Fatalf("no eligible Codex row: %+v", view.Projection.Rows)
				}
			}
			for deadline := time.Now().Add(5 * time.Second); hits.Load() < int64(len(want)) && time.Now().Before(deadline); {
				time.Sleep(10 * time.Millisecond)
			}
			time.Sleep(200 * time.Millisecond)
			mu.Lock()
			defer mu.Unlock()
			got := map[string]bool{}
			for _, p := range paths {
				got[p] = true
			}
			if hits.Load() != int64(len(want)) || len(got) != len(want) {
				t.Fatalf("feed requests %v, want one each to %v", paths, want)
			}
			for p := range want {
				if !got[p] {
					t.Fatalf("feed requests %v, want one each to %v", paths, want)
				}
			}
		})
	}
}
