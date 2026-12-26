// SPDX-License-Identifier: MIT
package publication_test

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/advise"
	"github.com/modelplan/modelplan/cli/internal/contracttest"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/publication"
	"github.com/modelplan/modelplan/cli/internal/store"
)

func calJSON(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}
func calHash(b []byte) string { return fmt.Sprintf("%x", sha256.Sum256(b)) }

// calendarTables replaces the two record tables of calendarServer.
type calendarTables struct{ rules, calendar string }

func calendarServer(t *testing.T, mode string, tables ...calendarTables) (*httptest.Server, time.Time, string, *atomic.Int32) {
	t.Helper()
	d, at := contracttest.WeekdayCalendar()
	placeholder := strings.Repeat("a", 64)
	ruleData := contracttest.WeekdayRules
	if mode == "aliases" || mode == "unscoped" {
		ruleData = strings.ReplaceAll(ruleData, `"planIds":["synthetic-pro"],`, "")
	}
	if mode == "aliases" {
		d.Multipliers[0].Generations = []string{"legacy-v2"}
		d.PlanMetering = &digest.PlanMetering{Revision: "synthetic", Plans: []digest.MeteredPlan{{PlanID: "synthetic-pro", Generation: "legacy-v2", Basis: digest.BasisRequest, TimeRules: []string{"base", "weekday-peak"}}}}
	}
	version := 1
	calendarData := contracttest.WeekdayIntervals
	if mode == "compact" || mode == "columns" || mode == "unknown" {
		version = 2
		ruleData = `{"format":"record-table-v1","shapes":[["rules"],["id","provider","kind","models","clients","generations","planIds","region","timezone","priority"]],"texts":["weekday-peak","zai","Asia/Shanghai"],"records":[{"o":[1,{"s":0},{"s":1},"peak",["GLM-5.3"],[],[],["synthetic-pro"],"global",{"s":2},10]}],"data":{"o":[0,[{"r":0}]]}}`
		calendarData = `{"format":"record-table-v1","shapes":[["from","to","providers"],["zai"],["en"],["provider","timezone","from","to","events"],["start","end","kind","multiplier","status","eligibility","ruleIds"]],"texts":["2026-10-31","2026-11-04","zai","UTC","weekday-peak"],"records":[{"o":[4,"2026-11-02T06:00:00Z","2026-11-02T10:00:00Z","peak",3,"CONFIRMED","eligible",[{"s":4}]]}],"data":{"o":[0,"2026-10-31T00:00:00Z","2026-11-04T00:00:00Z",{"o":[1,{"o":[2,{"o":[3,{"s":2},{"s":3},{"s":0},{"s":1},[{"r":0}]]}]}]}]}}`
	}
	if mode == "columns" {
		ruleData = strings.Replace(ruleData, "record-table-v1", "record-table-v2", 1)
		ruleData = strings.Replace(ruleData, `[{"r":0}]`, `{"t":[1,[1,null,{"k":{"s":0}},{"k":{"s":1}},["peak"],[["GLM-5.3"]],[[]],[[]],[["synthetic-pro"]],["global"],[{"s":2}],[10]]]}`, 1)
		calendarData = strings.Replace(calendarData, "record-table-v1", "record-table-v2", 1)
		calendarData = strings.Replace(calendarData, `[{"r":0}]`, `{"t":[1,[4,null,["2026-11-02T06:00:00Z"],["2026-11-02T10:00:00Z"],["peak"],[3],["CONFIRMED"],["eligible"],[[{"s":4}]]]]}`, 1)
	}
	if mode == "unknown" {
		calendarData = strings.Replace(calendarData, "record-table-v1", "record-table-v3", 1)
	}
	for _, table := range tables {
		version, ruleData, calendarData = 2, table.rules, table.calendar
	}
	rules := calJSON(t, map[string]any{"schemaVersion": version, "kind": "rules", "dependencies": map[string]string{"plans": placeholder}, "data": json.RawMessage(ruleData)})
	ruleHash := calHash(rules)
	dependency := ruleHash
	if mode == "dependency" {
		dependency = placeholder
	}
	calendar := calJSON(t, map[string]any{"schemaVersion": version, "kind": "calendar", "dependencies": map[string]string{"plans": placeholder, "rules": dependency}, "data": json.RawMessage(calendarData)})
	calendarHash := calHash(calendar)
	client := calJSON(t, map[string]any{"schemaVersion": 1, "kind": "client", "dependencies": map[string]string{"models": placeholder, "registry": placeholder, "rules": ruleHash, "calendar": calendarHash}, "data": d})
	clientHash := calHash(client)
	type reference struct {
		SchemaVersion int    `json:"schemaVersion"`
		Hash          string `json:"hash"`
		Bytes         int    `json:"bytes"`
	}
	refs := map[string]reference{}
	for _, name := range []string{"methods", "registry", "models", "plans", "rules", "news", "calendar", "client"} {
		refs[name] = reference{1, placeholder, 2}
	}
	refs["client"], refs["rules"], refs["calendar"] = reference{1, clientHash, len(client)}, reference{version, ruleHash, len(rules)}, reference{version, calendarHash, len(calendar)}
	if mode == "budget" {
		refs["calendar"] = reference{1, calendarHash, (8 << 20) + 1}
	}
	core := struct {
		SchemaVersion     int                  `json:"schemaVersion"`
		ComparisonVersion string               `json:"comparisonVersion"`
		Methods           map[string]string    `json:"methods"`
		Components        map[string]reference `json:"components"`
	}{1, "synthetic-calendar", map[string]string{"index": "unified-v03-estimator-0.1.0-internal", "recommendation": "balanced-coding-absolute-v4"}, refs}
	coreBody := calJSON(t, core)
	id := calHash(coreBody)[:24]
	manifest := append(append([]byte(nil), coreBody[:len(coreBody)-1]...), []byte(`,"publicationId":"`+id+`","publishedAt":"2026-10-31T02:00:00Z"}`)...)
	pointer := calJSON(t, map[string]any{"schemaVersion": 1, "publicationId": id, "manifestHash": calHash(manifest)})
	if mode == "hash" {
		calendar = []byte(strings.ReplaceAll(string(calendar), `"multiplier":3`, `"multiplier":9`))
	}
	objects := map[string][]byte{clientHash: client, ruleHash: rules, calendarHash: calendar}
	hits := &atomic.Int32{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" || r.URL.RawQuery != "" {
			t.Error("public request included account data")
		}
		switch r.URL.Path {
		case "/publications/current.json":
			if r.Header.Get("If-None-Match") == `"calendar"` {
				w.WriteHeader(http.StatusNotModified)
				return
			}
			w.Header().Set("ETag", `"calendar"`)
			_, _ = w.Write(pointer)
		case "/publications/releases/" + id + "/manifest.json":
			_, _ = w.Write(manifest)
		default:
			hash := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/publications/objects/"), ".json")
			if body, ok := objects[hash]; ok {
				_, _ = w.Write(body)
			} else {
				http.NotFound(w, r)
			}
		}
	}))
	t.Cleanup(srv.Close)
	return srv, at, calendarHash, hits
}

func TestVerifiedCalendarSyncAndCacheOnlySaturday(t *testing.T) {
	for _, mode := range []string{"direct", "aliases", "compact", "columns"} {
		t.Run(mode, func(t *testing.T) {
			t.Setenv("MODELPLAN_CACHE", t.TempDir())
			st, err := store.Open()
			if err != nil {
				t.Fatal(err)
			}
			srv, at, calendarHash, hits := calendarServer(t, mode)
			client, err := publication.New(srv.URL, st, "test")
			if err != nil {
				t.Fatal(err)
			}
			client.Now = func() time.Time { return at }
			client.Jitter = func() time.Duration { return 0 }
			if _, err := client.Sync(context.Background(), true); err != nil {
				t.Fatal(err)
			}
			before := hits.Load()
			normal, _, err := publication.Load(st)
			if err != nil || len(normal.CalendarIntervals) != 0 {
				t.Fatal("ordinary reads parsed the supplement", err)
			}
			d, state, err := publication.LoadWindows(st)
			if err != nil || d.PublicationID != state.PublicationID || len(d.CalendarIntervals) != 1 {
				t.Fatal("verified calendar unavailable", err)
			}
			groups := advise.Windows(d, advise.WindowFilter{Provider: "zai"}, at)
			if len(groups) != 1 || len(groups[0].Series) != 1 || groups[0].Series[0].Next == nil || *groups[0].Series[0].Next.Multiplier != 3 {
				t.Fatal(groups)
			}
			if hits.Load() != before {
				t.Fatal("cache-only calendar view used the network")
			}
			// A migrated cache can backfill its optional calendar on a 304 response.
			if err := os.Remove(st.ObjectPath(calendarHash)); err != nil {
				t.Fatal(err)
			}
			missing, _, err := publication.LoadWindows(st)
			if err != nil || len(missing.CalendarIntervals) != 0 {
				t.Fatal("missing calendar did not abstain", err)
			}
			if _, err := client.Sync(context.Background(), true); err != nil {
				t.Fatal(err)
			}
			d, _, err = publication.LoadWindows(st)
			if err != nil || len(d.CalendarIntervals) != 1 {
				t.Fatal("304 did not backfill calendar", err)
			}
			// Locally altered future data cannot bypass the hash binding.
			if err := os.WriteFile(st.ObjectPath(calendarHash), []byte(`{"altered":true}`), 0600); err != nil {
				t.Fatal(err)
			}
			d, _, err = publication.LoadWindows(st)
			if err != nil || len(d.CalendarIntervals) != 0 {
				t.Fatal("corrupt calendar was trusted", err)
			}

		})
	}
}

func TestCalendarSupplementFailureKeepsVerifiedClient(t *testing.T) {
	for _, mode := range []string{"hash", "dependency", "budget", "unscoped", "unknown"} {
		t.Run(mode, func(t *testing.T) {
			t.Setenv("MODELPLAN_CACHE", t.TempDir())
			st, err := store.Open()
			if err != nil {
				t.Fatal(err)
			}
			srv, at, _, _ := calendarServer(t, mode)
			client, err := publication.New(srv.URL, st, "test")
			if err != nil {
				t.Fatal(err)
			}
			client.Now = func() time.Time { return at }
			if _, err := client.Sync(context.Background(), true); err != nil {
				t.Fatal("optional failure discarded client", err)
			}
			d, _, err := publication.LoadWindows(st)
			if err != nil || len(d.CalendarIntervals) != 0 {
				t.Fatal("invalid calendar trusted", err)
			}
			if mode == "unknown" && (d.CalendarRefusal != publication.CalendarUnreadable || publication.CalendarRefusalText(d.CalendarRefusal, "en") == "") {
				t.Fatal("missing refusal for unknown format", d.CalendarRefusal)
			}
			groups := advise.Windows(d, advise.WindowFilter{Provider: "zai"}, at)
			if len(groups) != 1 || groups[0].Series[0].Next != nil || *groups[0].Series[0].Now.Multiplier != 1 {
				t.Fatal("current verified rate lost or future invented", groups)
			}
		})
	}
}

func TestLoadSharedWindowsReusesTheVerifiedSupplementAndFollowsReplacement(t *testing.T) {
	t.Setenv("MODELPLAN_CACHE", t.TempDir())
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	srv, now, calendarHash, hits := calendarServer(t, "compact")
	client, err := publication.New(srv.URL, st, "test")
	if err != nil {
		t.Fatal(err)
	}
	client.Now = func() time.Time { return now }
	ctx := context.Background()
	if _, err := client.Sync(ctx, true); err != nil {
		t.Fatal(err)
	}
	// The checksum memo deliberately rechecks files with recent timestamps.
	past := time.Now().Add(-time.Hour)
	if err := filepath.WalkDir(st.Dir, func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		return os.Chtimes(path, past, past)
	}); err != nil {
		t.Fatal(err)
	}
	before := hits.Load()
	base, _, err := publication.LoadShared(st)
	if err != nil || len(base.CalendarIntervals) != 0 {
		t.Fatal("read client digest", err)
	}
	first, _, err := publication.LoadSharedWindows(st)
	if err != nil || len(first.CalendarIntervals) != 1 {
		t.Fatal("read verified supplement", err)
	}
	again, _, err := publication.LoadSharedWindows(st)
	if err != nil || first != again || len(base.CalendarIntervals) != 0 {
		t.Fatal("verified supplement should be reused separately from client digest", err)
	}
	if hits.Load() != before {
		t.Fatal("cockpit cache read used the network")
	}
	path := st.ObjectPath(calendarHash)
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	missing, _, err := publication.LoadSharedWindows(st)
	if err != nil || len(missing.CalendarIntervals) != 0 {
		t.Fatal("removed supplement survived cache invalidation", err)
	}
	if _, err := client.Sync(ctx, true); err != nil {
		t.Fatal(err)
	}
	restored, _, err := publication.LoadSharedWindows(st)
	if err != nil || len(restored.CalendarIntervals) != 1 {
		t.Fatal("304 did not restore the supplement", err)
	}
	if err := os.WriteFile(path, []byte(`{"altered":true}`), 0600); err != nil {
		t.Fatal(err)
	}
	damaged, _, err := publication.LoadSharedWindows(st)
	if err != nil || len(damaged.CalendarIntervals) != 0 {
		t.Fatal("altered supplement survived cache invalidation", err)
	}
}
