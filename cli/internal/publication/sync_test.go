package publication

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/store"
)

func hashOf(b []byte) string { h := sha256.Sum256(b); return hex.EncodeToString(h[:]) }

type fakeServer struct {
	pointer, manifest []byte
	objects           map[string][]byte
	etag              string
	resets            string // JSON for the client component's resets; empty means []
	hits              map[string]int
}

func publish(f *fakeServer, label string, ability float64, corrupt bool) string {
	client := []byte(`{"schemaVersion":1,"kind":"client","dependencies":{"models":"` + strings.Repeat("a", 64) + `","registry":"` + strings.Repeat("a", 64) + `","rules":"` + strings.Repeat("a", 64) + `","calendar":"` + strings.Repeat("a", 64) + `"},"evidence":[],"data":{"units":{"ability":"websiteAbility","cost":"usdPerReferenceTask","time":"taskTimeCrossModel"},"models":[{"id":"m1","name":"Claude Opus 9","developerId":"anthropic","recommended":"medium","harnessIds":{"claude-code":["claude-opus-9"],"api":[],"codex":[]},"efforts":[{"effort":"medium","label":"Med","ability":` + jsonNum(ability) + `,"cost":2,"time":null}]}],"lineups":[],"resets":` + resetsJSON(f) + `,"windows":[]}}`)
	return publishClient(f, label, client, 1, corrupt)
}

// publishClient serves one client object under a manifest whose client reference has refVersion.
func publishClient(f *fakeServer, label string, client []byte, refVersion int, corrupt bool) string {
	h := hashOf(client)
	stored := append([]byte(nil), client...)
	if corrupt {
		stored[len(stored)-2] = ' '
	}
	f.objects[h] = stored
	refs := map[string]component{}
	for _, name := range []string{"methods", "registry", "models", "plans", "rules", "news", "calendar"} {
		refs[name] = component{1, strings.Repeat("a", 64), 2}
	}
	refs["client"] = component{refVersion, h, int64(len(client))}
	refsBody := []byte("{")
	for i, name := range []string{"methods", "registry", "models", "plans", "rules", "news", "calendar", "client"} {
		if i > 0 {
			refsBody = append(refsBody, ',')
		}
		key, _ := json.Marshal(name)
		refsBody = append(refsBody, key...)
		refsBody = append(refsBody, ':')
		refsBody = append(refsBody, orderedJSON(refs[name])...)
	}
	refsBody = append(refsBody, '}')
	cv, _ := json.Marshal(label)
	core := orderedJSON(identityCore{json.RawMessage("1"), cv, json.RawMessage(`{"index":"unified-v03-estimator-0.1.0-internal","recommendation":"balanced-coding-absolute-v4"}`), refsBody})
	id := sum(core)[:24]
	f.manifest = append(core[:len(core)-1], []byte(`,"publicationId":"`+id+`","publishedAt":"2026-10-11T00:00:00Z"}`)...)
	f.pointer = canonical(map[string]any{"schemaVersion": 1, "publicationId": id, "manifestHash": hashOf(f.manifest)})
	f.etag = `W/"` + hashOf(f.pointer) + `"`
	return id
}

func jsonNum(v float64) string { b, _ := json.Marshal(v); return string(b) }

func (f *fakeServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.hits[r.URL.Path]++
	switch {
	case r.URL.Path == "/publications/current.json":
		if r.Header.Get("If-None-Match") == f.etag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("ETag", f.etag)
		w.Write(f.pointer)
	case strings.HasSuffix(r.URL.Path, "/manifest.json"):
		w.Write(f.manifest)
	case strings.HasPrefix(r.URL.Path, "/publications/objects/"):
		h := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/publications/objects/"), ".json")
		w.Write(f.objects[h])
	default:
		http.NotFound(w, r)
	}
}

func TestSyncVerifySwitchAndKeepLastGood(t *testing.T) {
	f := &fakeServer{objects: map[string][]byte{}, hits: map[string]int{}}
	first := publish(f, "first", 50, false)
	srv := httptest.NewServer(f)
	defer srv.Close()

	t.Setenv("MODELPLAN_CACHE", t.TempDir())
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	c, err := New(srv.URL, st, "test")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 10, 11, 0, 0, 0, 0, time.UTC)
	c.Now = func() time.Time { return now }
	ctx := context.Background()

	if _, _, err := Load(st); err != ErrNoData {
		t.Fatalf("empty cache: %v", err)
	}
	res, err := c.Sync(ctx, false)
	if err != nil || !res.Switched {
		t.Fatalf("first sync: %+v %v", res, err)
	}
	d, _, err := Load(st)
	if err != nil || *d.Model("m1").Rec().Ability != 50 {
		t.Fatalf("load: %v", err)
	}

	// within the check interval: no request at all
	if res, _ := c.Sync(ctx, false); !res.Skipped || f.hits["/publications/current.json"] != 1 {
		t.Fatalf("expected skip, got %+v hits=%v", res, f.hits)
	}
	// forced: conditional request answers 304
	if res, err := c.Sync(ctx, true); err != nil || !res.NotModified {
		t.Fatalf("expected 304, got %+v %v", res, err)
	}

	// a new publication whose object fails verification must not replace the cache
	publish(f, "bbbbbbbbbbbbbbbbbbbbbbbb", 60, true)
	if _, err := c.Sync(ctx, true); err == nil {
		t.Fatal("corrupt object accepted")
	}
	d, s, _ := Load(st)
	if s.PublicationID != first || *d.Model("m1").Rec().Ability != 50 || s.LastError == "" {
		t.Fatalf("last good not kept: %+v", s)
	}

	// a good one switches
	last := publish(f, "last", 70, false)
	if res, err := c.Sync(ctx, true); err != nil || !res.Switched {
		t.Fatalf("good sync: %+v %v", res, err)
	}
	d, s, _ = Load(st)
	if s.PublicationID != last || *d.Model("m1").Rec().Ability != 70 || s.LastError != "" {
		t.Fatalf("switch: %+v", s)
	}
	if m := d.Match("claude-code", "claude-opus-9"); m == nil || m.ID != "m1" {
		t.Fatal("reviewed harness identifier did not match")
	}
}

func jitterClient(t *testing.T) (*Client, *fakeServer) {
	t.Helper()
	f := &fakeServer{objects: map[string][]byte{}, hits: map[string]int{}}
	publish(f, "jitter", 50, false)
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	t.Setenv("MODELPLAN_CACHE", t.TempDir())
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	c, err := New(srv.URL, st, "test")
	if err != nil {
		t.Fatal(err)
	}
	return c, f
}

func TestSyncJitterBoundsAndPersistedInterval(t *testing.T) {
	for _, delay := range []time.Duration{0, 30 * time.Second, time.Minute} {
		t.Run(delay.String(), func(t *testing.T) {
			c, f := jitterClient(t)
			now := time.Date(2026, 10, 26, 0, 0, 0, 0, time.UTC)
			c.Now = func() time.Time { return now }
			c.Jitter = func() time.Duration { return delay }
			waits := 0
			c.wait = func(context.Context, time.Duration) error {
				t.Fatal("first check waited")
				return nil
			}
			if res, err := c.Sync(context.Background(), false); err != nil || !res.Switched {
				t.Fatalf("first check: %+v %v", res, err)
			}
			state, err := c.Store.State()
			if err != nil || !state.NextCheckAt.Equal(now.Add(MinCheckInterval+delay)) {
				t.Fatalf("next check: %+v %v", state, err)
			}

			// Reopen the client to prove the interval survives separate CLI invocations.
			c, err = New(c.Base, c.Store, "test")
			if err != nil {
				t.Fatal(err)
			}
			c.Now = func() time.Time { return now }
			// The pre-request delay and the following interval use independent draws.
			draws := 0
			c.Jitter = func() time.Duration {
				draws++
				if draws == 1 {
					return delay
				}
				return time.Minute - delay
			}
			c.wait = func(_ context.Context, got time.Duration) error {
				waits++
				if got != delay || f.hits["/publications/current.json"] != 1 {
					t.Fatalf("delay=%v, pointer hits=%v", got, f.hits)
				}
				now = now.Add(got)
				return nil
			}
			now = state.NextCheckAt.Add(-time.Nanosecond)
			if res, err := c.Sync(context.Background(), false); err != nil || !res.Skipped || draws != 0 {
				t.Fatalf("early check: %+v %v draws=%d", res, err, draws)
			}
			now = state.NextCheckAt
			if res, err := c.Sync(context.Background(), false); err != nil || !res.NotModified {
				t.Fatalf("due check/ETag 304: %+v %v", res, err)
			}
			state, err = c.Store.State()
			if err != nil || !state.CheckedAt.Equal(now) || !state.NextCheckAt.Equal(now.Add(MinCheckInterval+time.Minute-delay)) {
				t.Fatalf("rescheduled check: %+v %v", state, err)
			}
			wantWaits := 1
			if delay == 0 {
				wantWaits = 0
			}
			if waits != wantWaits || draws != 2 || f.hits["/publications/current.json"] != 2 {
				t.Fatalf("waits=%d draws=%d hits=%v", waits, draws, f.hits)
			}
		})
	}
}

func TestSyncNoDelayForCacheExplicitAndFirstChecks(t *testing.T) {
	c, f := jitterClient(t)
	now := time.Now()
	c.Now = func() time.Time { return now }
	c.Jitter = func() time.Duration { return time.Minute }
	c.wait = func(context.Context, time.Duration) error {
		t.Fatal("first, explicit or offline/cache read waited")
		return nil
	}
	if _, err := c.Sync(context.Background(), false); err != nil {
		t.Fatal(err)
	}
	now = now.Add(time.Hour)
	before, err := os.ReadFile(c.Store.Dir + "/state.json")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := Load(c.Store); err != nil {
		t.Fatal(err)
	}
	after, err := os.ReadFile(c.Store.Dir + "/state.json")
	if err != nil || !bytes.Equal(before, after) || f.hits["/publications/current.json"] != 1 {
		t.Fatalf("offline/cache read changed state or used network: %v %v", err, f.hits)
	}
	c.NoCheckDelay = true
	if _, err := c.Sync(context.Background(), false); err != nil {
		t.Fatal(err)
	}
	c.NoCheckDelay = false
	if _, err := c.Sync(context.Background(), true); err != nil {
		t.Fatal(err)
	}
}

func TestCheckDelayDeadlineBudget(t *testing.T) {
	now := time.Now()
	for _, tc := range []struct {
		name      string
		remaining time.Duration
		timeout   time.Duration
		want      time.Duration
	}{
		{"ample budget", 2 * time.Minute, 20 * time.Second, time.Minute},
		{"capped", 75 * time.Second, 20 * time.Second, 15 * time.Second},
		{"foreground deadline", 30 * time.Second, 20 * time.Second, 0},
		{"first hook deadline", 3 * time.Second, 20 * time.Second, 0},
		{"exact request budget", time.Minute, 20 * time.Second, 0},
		{"expired", -time.Second, 20 * time.Second, 0},
		{"unbounded HTTP", 2 * time.Minute, 0, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := &Client{HTTP: &http.Client{Timeout: tc.timeout}}
			ctx, cancel := context.WithDeadline(context.Background(), now.Add(tc.remaining))
			defer cancel()
			if got := c.checkDelay(ctx, time.Minute, now); got != tc.want {
				t.Fatalf("delay=%v want=%v", got, tc.want)
			}
		})
	}
	c := &Client{HTTP: &http.Client{Timeout: 20 * time.Second}}
	if got := c.checkDelay(context.Background(), time.Minute, now); got != time.Minute {
		t.Fatalf("no deadline: delay=%v", got)
	}
}

func TestSyncShortDeadlineSkipsDelay(t *testing.T) {
	c, _ := jitterClient(t)
	c.Jitter = func() time.Duration { return time.Minute }
	c.wait = func(context.Context, time.Duration) error {
		t.Fatal("short deadline waited")
		return nil
	}
	if _, err := c.Sync(context.Background(), false); err != nil {
		t.Fatal(err)
	}
	c.Now = func() time.Time { return time.Now().Add(time.Hour) }
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if res, err := c.Sync(ctx, false); err != nil || !res.NotModified {
		t.Fatalf("short deadline check: %+v %v", res, err)
	}
}

func TestSyncLegacyCacheAndCanceledDelay(t *testing.T) {
	c, f := jitterClient(t)
	c.Jitter = func() time.Duration { return time.Minute }
	if _, err := c.Sync(context.Background(), false); err != nil {
		t.Fatal(err)
	}
	state, err := c.Store.State()
	if err != nil {
		t.Fatal(err)
	}
	state.NextCheckAt = time.Time{} // older clients did not persist a jittered interval
	if err := c.Store.SaveState(state); err != nil {
		t.Fatal(err)
	}
	now := state.CheckedAt.Add(MinCheckInterval - time.Nanosecond)
	c.Now = func() time.Time { return now }
	if res, err := c.Sync(context.Background(), false); err != nil || !res.Skipped {
		t.Fatalf("legacy interval: %+v %v", res, err)
	}
	now = now.Add(time.Nanosecond)
	c.wait = func(_ context.Context, delay time.Duration) error {
		if delay != time.Minute {
			t.Fatalf("delay=%v", delay)
		}
		return context.Canceled
	}
	if _, err := c.Sync(context.Background(), false); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled delay: %v", err)
	}
	after, err := c.Store.State()
	if err != nil || !reflect.DeepEqual(after, state) || f.hits["/publications/current.json"] != 1 {
		t.Fatalf("canceled delay changed state or used network: %+v %v %v", after, err, f.hits)
	}
}

func TestWaitForCheckCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := waitForCheck(ctx, time.Minute); !errors.Is(err, context.Canceled) {
		t.Fatalf("wait did not honor cancellation: %v", err)
	}
}

func TestRejectsPlainHTTPExceptLocalhost(t *testing.T) {
	st := &store.Store{Dir: t.TempDir()}
	if _, err := New("http://example.com", st, "t"); err == nil {
		t.Fatal("plain http accepted")
	}
	if _, err := New("http://127.0.0.1:3031", st, "t"); err != nil {
		t.Fatal(err)
	}
}

func TestDependencyAndIdentityVerification(t *testing.T) {
	f := &fakeServer{objects: map[string][]byte{}, hits: map[string]int{}}
	publish(f, "fixture", 50, false)
	var m manifest
	_ = json.Unmarshal(f.manifest, &m)
	ob := f.objects[m.Components["client"].Hash]
	if err := verify(m, ob); err != nil {
		t.Fatal(err)
	}
	bad := m
	bad.PublicationID = strings.Repeat("0", 24)
	if err := verify(bad, ob); err == nil {
		t.Fatal("wrong graph identity accepted")
	}
	var c map[string]any
	_ = json.Unmarshal(ob, &c)
	c["dependencies"].(map[string]any)["models"] = strings.Repeat("b", 64)
	changed := canonical(c)
	refs := map[string]component{}
	for k, v := range m.Components {
		refs[k] = v
	}
	refs["client"] = component{1, hashOf(changed), int64(len(changed))}
	bad = m
	bad.Components = refs
	bad.identityCore = canonical(map[string]any{"schemaVersion": bad.SchemaVersion, "comparisonVersion": bad.ComparisonVersion, "methods": bad.Methods, "components": refs})
	bad.PublicationID = sum(bad.identityCore)[:24]
	if err := verify(bad, changed); err == nil {
		t.Fatal("dependency mismatch accepted")
	}
}

func TestStorageEnvelope(t *testing.T) {
	plain := bytes.Repeat([]byte("x"), 5000)
	var compressed bytes.Buffer
	w := gzip.NewWriter(&compressed)
	_, _ = w.Write(plain)
	_ = w.Close()
	body := append([]byte{'M', 'P', 'G', 'Z', '1', 0, 0, 0, 0, 0}, compressed.Bytes()...)
	binary.BigEndian.PutUint32(body[6:10], 5000)
	out, err := decodeStorageLimit(body, maxObjectBytes)
	if err != nil || !bytes.Equal(out, plain) {
		t.Fatal("compressed body failed", err)
	}
	body[len(body)-1] ^= 1
	if _, err := decodeStorageLimit(body, maxObjectBytes); err == nil {
		t.Fatal("corrupt gzip accepted")
	}
	binary.BigEndian.PutUint32(body[6:10], maxObjectBytes+1)
	if _, err := decodeStorageLimit(body, maxObjectBytes); err == nil {
		t.Fatal("oversized decoded body accepted")
	}
}

func TestRealProducerManifestIdentity(t *testing.T) {
	b, err := os.ReadFile("testdata/manifest-eight-components.json")
	if err != nil {
		t.Fatal(err)
	}
	var m manifest
	if err = json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	if got := manifestIdentity(m); got != m.PublicationID {
		t.Fatalf("producer identity mismatch: got %s want %s", got, m.PublicationID)
	}
}

func TestThinClientAcceptsCompactComponentsAndLazyExtras(t *testing.T) {
	f := &fakeServer{objects: map[string][]byte{}, hits: map[string]int{}}
	publish(f, "compact", 70, false)
	var m manifest
	if err := json.Unmarshal(f.manifest, &m); err != nil {
		t.Fatal(err)
	}
	for name, r := range m.Components {
		if name != "client" {
			r.SchemaVersion = 2
			r.Bytes = 2500000
			m.Components[name] = r
		}
	}
	// The supported calendar cache starts at rules, even when the optional object is missing.
	rules := m.Components["rules"]
	m.Components["display"] = component{2, strings.Repeat("b", 64), 100000}
	m.Components["plan-value"] = component{2, strings.Repeat("c", 64), 1000000}
	// A kind this CLI does not read is accepted and never fetched.
	m.Components["calendar-week-zh"] = component{2, strings.Repeat("d", 64), 300000}
	refs := []byte("{")
	for i, name := range []string{"methods", "registry", "models", "plans", "rules", "news", "calendar", "client", "plan-value", "display", "calendar-week-zh"} {
		if i > 0 {
			refs = append(refs, ',')
		}
		key, _ := json.Marshal(name)
		refs = append(refs, key...)
		refs = append(refs, ':')
		refs = append(refs, orderedJSON(m.Components[name])...)
	}
	refs = append(refs, '}')
	core := orderedJSON(identityCore{json.RawMessage("1"), json.RawMessage(`"compact"`), json.RawMessage(`{"index":"unified-v03-estimator-0.1.0-internal","recommendation":"balanced-coding-absolute-v4"}`), refs})
	id := sum(core)[:24]
	f.manifest = append(core[:len(core)-1], []byte(`,"publicationId":"`+id+`","publishedAt":"2026-10-13T00:00:00Z"}`)...)
	f.pointer = canonical(map[string]any{"schemaVersion": 1, "publicationId": id, "manifestHash": hashOf(f.manifest)})
	srv := httptest.NewServer(f)
	defer srv.Close()
	t.Setenv("MODELPLAN_CACHE", t.TempDir())
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	client, err := New(srv.URL, st, "fixture")
	if err != nil {
		t.Fatal(err)
	}
	result, err := client.Sync(context.Background(), false)
	if err != nil {
		t.Fatal(err)
	}
	if result.PublicationID != id {
		t.Fatalf("wrong publication: %+v", result)
	}
	want := map[string]int{
		"/publications/current.json":                                     1,
		"/publications/releases/" + id + "/manifest.json":                1,
		"/publications/objects/" + m.Components["client"].Hash + ".json": 1,
		"/publications/objects/" + rules.Hash + ".json":                  1,
	}
	if !maps.Equal(f.hits, want) {
		t.Fatalf("thin client should only fetch the client and attempt the optional rules: %+v", f.hits)
	}
}

// A cache from another source is replaced only by a publication verified from the new one.
func TestFailedSyncFromAnotherBaseKeepsVerifiedPublication(t *testing.T) {
	f := &fakeServer{objects: map[string][]byte{}, hits: map[string]int{}}
	first := publish(f, "first", 50, false)
	srv := httptest.NewServer(f)
	defer srv.Close()
	t.Setenv("MODELPLAN_CACHE", t.TempDir())
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	c, err := New(srv.URL, st, "test")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.Sync(context.Background(), true); err != nil {
		t.Fatal(err)
	}
	other, err := New("http://127.0.0.1:1", st, "test")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := other.Sync(context.Background(), false); err == nil {
		t.Fatal("unreachable base synced")
	}
	d, state, err := Load(st)
	if err != nil || d.PublicationID != first || state.Base != c.Base || state.LastError == "" || state.LastAttemptAt.IsZero() {
		t.Fatalf("cache after the failure: %+v %v", state, err)
	}
}

// macrev2-1471-1: a failing source B keeps its own attempt and backoff beside A's verified publication, A's
// schedule is untouched, and B's retry deadline holds on every later look (what a state-change wake does).
func TestFailedSyncFromAnotherBaseKeepsOwnScheduleApart(t *testing.T) {
	f := &fakeServer{objects: map[string][]byte{}, hits: map[string]int{}}
	publish(f, "first", 50, false)
	srv := httptest.NewServer(f)
	defer srv.Close()
	t.Setenv("MODELPLAN_CACHE", t.TempDir())
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	clock := time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)
	a, err := New(srv.URL, st, "test")
	if err != nil {
		t.Fatal(err)
	}
	a.Now = func() time.Time { return clock }
	a.Jitter = func() time.Duration { return 0 }
	if _, err := a.Sync(context.Background(), true); err != nil {
		t.Fatal(err)
	}
	before, _ := st.State()
	clock = clock.Add(time.Minute)
	b, err := New("http://127.0.0.1:1", st, "test")
	if err != nil {
		t.Fatal(err)
	}
	b.Now = func() time.Time { return clock }
	b.Jitter = func() time.Duration { return 0 }
	if _, err := b.Sync(context.Background(), false); err == nil {
		t.Fatal("unreachable base synced")
	}
	after, _ := st.State()
	if !after.LastAttemptAt.Equal(before.LastAttemptAt) || !after.NextCheckAt.Equal(before.NextCheckAt) || after.Failures != before.Failures || after.Base != a.Base {
		t.Fatalf("B's failure changed A's schedule: before %+v after %+v", before, after)
	}
	own := StateFor(after, b.Base)
	if own.Failures != 1 || !own.LastAttemptAt.Equal(clock) || !own.NextCheckAt.After(clock) {
		t.Fatalf("B's own attempt and backoff were not kept: %+v", own)
	}
	if got := StateFor(after, a.Base); !got.NextCheckAt.Equal(before.NextCheckAt) {
		t.Fatalf("A lost its deadline: %+v", got)
	}
	// A second look before B's deadline makes no attempt.
	res, err := b.Sync(context.Background(), false)
	if err != nil || !res.Skipped {
		t.Fatalf("B retried before its backoff: skipped=%v err=%v", res.Skipped, err)
	}
}

func resetsJSON(f *fakeServer) string {
	if f.resets == "" {
		return "[]"
	}
	return f.resets
}

func TestPendingResetShortensCheckInterval(t *testing.T) {
	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	at := func(d time.Duration) string { return now.Add(d).Format(time.RFC3339) }
	cases := []struct {
		name   string
		resets string
		want   time.Duration
	}{
		{"none", `[]`, MinCheckInterval},
		{"announced in the future", `[{"status":"upstream-announced","schedule":{"from":"` + at(time.Hour) + `","through":"` + at(2*time.Hour) + `"}}]`, PendingResetCheckInterval},
		{"announced inside its window", `[{"status":"upstream-announced","schedule":{"from":"` + at(-time.Hour) + `","through":"` + at(time.Hour) + `"}}]`, PendingResetCheckInterval},
		{"single time ahead", `[{"status":"upstream-announced","schedule":{"from":"` + at(20*time.Minute) + `"}}]`, PendingResetCheckInterval},
		{"legacy announced status", `[{"status":"announced","schedule":{"from":"` + at(time.Hour) + `","through":"` + at(2*time.Hour) + `"}}]`, PendingResetCheckInterval},
		{"window ended, awaiting confirmation", `[{"status":"upstream-announced","schedule":{"from":"` + at(-2*time.Hour) + `","through":"` + at(-time.Hour) + `"}}]`, PendingResetCheckInterval},
		// D530 / reset projector: a date-only window covers its whole final day, so the awaiting-confirmation
		// day starts when that day ends (b15 audit F07: polling slowed a day early).
		{"date window, final day ended 12 h ago", `[{"status":"upstream-announced","schedule":{"precision":"date","from":"` + at(-36*time.Hour) + `","through":"` + at(-36*time.Hour) + `"}}]`, PendingResetCheckInterval},
		{"date window, awaiting day over", `[{"status":"upstream-announced","schedule":{"precision":"date","from":"` + at(-80*time.Hour) + `","through":"` + at(-80*time.Hour) + `"}}]`, MinCheckInterval},
		{"window ended a day ago", `[{"status":"upstream-announced","schedule":{"from":"` + at(-26*time.Hour) + `","through":"` + at(-25*time.Hour) + `"}}]`, MinCheckInterval},
		{"undated, recent", `[{"status":"upstream-announced","publishedAt":"` + at(-time.Hour) + `"}]`, PendingResetCheckInterval},
		{"undated, two days old", `[{"status":"upstream-announced","publishedAt":"` + at(-49*time.Hour) + `"}]`, MinCheckInterval},
		{"confirmed by a linked record", `[{"id":"a","status":"upstream-announced","schedule":{"from":"` + at(time.Hour) + `","through":"` + at(2*time.Hour) + `"}},{"status":"upstream-confirmed","confirms":"a"}]`, MinCheckInterval},
		{"confirmed", `[{"status":"upstream-confirmed","schedule":{"from":"` + at(time.Hour) + `","through":"` + at(2*time.Hour) + `"}}]`, MinCheckInterval},
		{"invented upstream status", `[{"status":"upstream","schedule":{"from":"` + at(time.Hour) + `","through":"` + at(2*time.Hour) + `"}}]`, MinCheckInterval},
		{"other status", `[{"status":"done","schedule":{"from":"` + at(time.Hour) + `","through":"` + at(2*time.Hour) + `"}}]`, MinCheckInterval},
		{"malformed", `[{"status":"announced","schedule":"x"},7]`, MinCheckInterval},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := &fakeServer{objects: map[string][]byte{}, hits: map[string]int{}, resets: tc.resets}
			publish(f, "pending", 50, false)
			srv := httptest.NewServer(f)
			defer srv.Close()
			t.Setenv("MODELPLAN_CACHE", t.TempDir())
			st, err := store.Open()
			if err != nil {
				t.Fatal(err)
			}
			c, err := New(srv.URL, st, "test")
			if err != nil {
				t.Fatal(err)
			}
			clock := now
			c.Now = func() time.Time { return clock }
			c.Jitter = func() time.Duration { return 30 * time.Second }
			c.wait = func(context.Context, time.Duration) error { return nil }
			if res, err := c.Sync(context.Background(), false); err != nil || !res.Switched {
				t.Fatalf("first check: %+v %v", res, err)
			}
			state, _ := c.Store.State()
			if !state.NextCheckAt.Equal(now.Add(tc.want + 30*time.Second)) {
				t.Fatalf("next check %v, want +%v+jitter", state.NextCheckAt.Sub(now), tc.want)
			}
			if tc.want == PendingResetCheckInterval {
				// not due before the interval, due at it, and the 304 path keeps the short interval
				clock = state.NextCheckAt.Add(-time.Nanosecond)
				if res, _ := c.Sync(context.Background(), false); !res.Skipped {
					t.Fatalf("early check was not skipped: %+v", res)
				}
				clock = state.NextCheckAt
				if res, err := c.Sync(context.Background(), false); err != nil || !res.NotModified {
					t.Fatalf("due check: %+v %v", res, err)
				}
				state, _ = c.Store.State()
				if !state.NextCheckAt.Equal(clock.Add(PendingResetCheckInterval + 30*time.Second)) {
					t.Fatalf("rescheduled %v", state.NextCheckAt.Sub(clock))
				}
			}
		})
	}
}

func TestPendingResetNeverBelowPointerTTLOrTestCadence(t *testing.T) {
	if PendingResetCheckInterval < 30*time.Second {
		t.Fatal("pending-reset interval is below the 30 s pointer TTL")
	}
	SetTestMinCheckInterval(time.Second)
	defer SetTestMinCheckInterval(0)
	c := &Client{}
	if got := c.checkInterval(store.State{}, time.Now()); got != time.Second {
		t.Fatalf("test cadence override lost: %v", got)
	}
}

func backoffClient(t *testing.T, h http.Handler) (*Client, *int, *time.Time) {
	t.Helper()
	hits := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hits++; h.ServeHTTP(w, r) }))
	t.Cleanup(srv.Close)
	t.Setenv("MODELPLAN_CACHE", t.TempDir())
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	c, err := New(srv.URL, st, "test")
	if err != nil {
		t.Fatal(err)
	}
	clock := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	c.Now = func() time.Time { return clock }
	c.Jitter = func() time.Duration { return 10 * time.Second }
	c.wait = func(context.Context, time.Duration) error { return nil }
	return c, &hits, &clock
}

func TestFailureBackoffDoublesCapsAndResets(t *testing.T) {
	f := &fakeServer{objects: map[string][]byte{}, hits: map[string]int{}}
	publish(f, "backoff", 50, false)
	down := true
	c, hits, clock := backoffClient(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if down {
			http.Error(w, "down", http.StatusInternalServerError)
			return
		}
		f.ServeHTTP(w, r)
	}))
	want := []time.Duration{2 * time.Minute, 4 * time.Minute, 8 * time.Minute, 16 * time.Minute, 30 * time.Minute, 30 * time.Minute, 30 * time.Minute}
	for i, w := range want {
		if _, err := c.Sync(context.Background(), false); err == nil {
			t.Fatalf("failure %d: no error", i+1)
		}
		state, _ := c.Store.State()
		if state.Failures != i+1 || !state.NextCheckAt.Equal(clock.Add(w+10*time.Second)) {
			t.Fatalf("failure %d: failures=%d next=+%v want +%v", i+1, state.Failures, state.NextCheckAt.Sub(*clock), w)
		}
		// callers inside the backoff window send no request at all
		before := *hits
		*clock = clock.Add(w / 2)
		if res, err := c.Sync(context.Background(), false); err != nil || !res.Skipped || *hits != before {
			t.Fatalf("inside backoff: %+v %v hits %d->%d", res, err, before, *hits)
		}
		*clock = state.NextCheckAt
	}
	down = false
	if res, err := c.Sync(context.Background(), false); err != nil || !res.Switched {
		t.Fatalf("recovery: %+v %v", res, err)
	}
	state, _ := c.Store.State()
	if state.Failures != 0 || !state.NextCheckAt.Equal(clock.Add(MinCheckInterval+10*time.Second)) {
		t.Fatalf("success did not reset: %+v", state)
	}
}

func TestRetryAfterIsHonoured(t *testing.T) {
	for _, code := range []int{http.StatusTooManyRequests, http.StatusServiceUnavailable} {
		c, _, clock := backoffClient(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Retry-After", "600")
			w.WriteHeader(code)
		}))
		if _, err := c.Sync(context.Background(), false); err == nil {
			t.Fatal("no error")
		}
		state, _ := c.Store.State()
		if !state.NextCheckAt.Equal(clock.Add(10 * time.Minute)) {
			t.Fatalf("%d: next check +%v, want +10m", code, state.NextCheckAt.Sub(*clock))
		}
	}
	if got := parseRetryAfter("Tue, 01 Dec 2026 12:05:00 GMT", time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)); got != 5*time.Minute {
		t.Fatalf("http-date retry-after: %v", got)
	}
}

func TestForcedRefreshAtMostOncePer30Seconds(t *testing.T) {
	f := &fakeServer{objects: map[string][]byte{}, hits: map[string]int{}}
	publish(f, "force", 50, false)
	c, hits, clock := backoffClient(t, f)
	c.ForceInterval = MinForceInterval
	if res, err := c.Sync(context.Background(), true); err != nil || !res.Switched {
		t.Fatalf("first forced: %+v %v", res, err)
	}
	n := *hits
	*clock = clock.Add(29 * time.Second)
	if res, err := c.Sync(context.Background(), true); err != nil || !res.Skipped || *hits != n {
		t.Fatalf("second forced inside 30 s: %+v %v", res, err)
	}
	*clock = clock.Add(time.Second)
	if res, err := c.Sync(context.Background(), true); err != nil || res.Skipped || *hits == n {
		t.Fatalf("forced after 30 s: %+v %v", res, err)
	}
}

func TestPendingResetNeverShortensFailureBackoff(t *testing.T) {
	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	f := &fakeServer{objects: map[string][]byte{}, hits: map[string]int{}, resets: `[{"status":"announced","schedule":{"from":"` + now.Add(time.Hour).Format(time.RFC3339) + `"}}]`}
	publish(f, "pend-fail", 50, false)
	down := false
	c, _, clock := backoffClient(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if down {
			http.Error(w, "down", http.StatusInternalServerError)
			return
		}
		f.ServeHTTP(w, r)
	}))
	if _, err := c.Sync(context.Background(), false); err != nil {
		t.Fatal(err)
	}
	state, _ := c.Store.State()
	if !state.NextCheckAt.Equal(clock.Add(PendingResetCheckInterval + 10*time.Second)) {
		t.Fatalf("pending interval: +%v", state.NextCheckAt.Sub(*clock))
	}
	down = true
	*clock = state.NextCheckAt
	if _, err := c.Sync(context.Background(), false); err == nil {
		t.Fatal("no error")
	}
	state, _ = c.Store.State()
	// first failure backs off 2 min + jitter, below the 3 min pending interval: the longer wins
	if got := state.NextCheckAt.Sub(*clock); got < PendingResetCheckInterval {
		t.Fatalf("failure backoff %v shorter than the pending interval", got)
	}
	for i := 0; i < 3; i++ { // later failures grow past it
		*clock = state.NextCheckAt
		c.Sync(context.Background(), false)
		state, _ = c.Store.State()
	}
	if got := state.NextCheckAt.Sub(*clock); got < 16*time.Minute {
		t.Fatalf("backoff did not keep growing under a pending reset: %v", got)
	}
}

// AUD-01 (auto-audit 2026-12-05): two healthy sources sharing one cache (the app on A, a hook on B) each keep their
// own verified publication, deadline and ETag. A successful check of one never resets the other's schedule, and an
// unchanged pointer does not take the displayed publication over.
func TestTwoSuccessfulSourcesKeepOwnScheduleAndETag(t *testing.T) {
	fa := &fakeServer{objects: map[string][]byte{}, hits: map[string]int{}}
	fb := &fakeServer{objects: map[string][]byte{}, hits: map[string]int{}}
	idA := publish(fa, "source-a", 50, false)
	idB := publish(fb, "source-b", 60, false)
	sa, sb := httptest.NewServer(fa), httptest.NewServer(fb)
	defer sa.Close()
	defer sb.Close()
	t.Setenv("MODELPLAN_CACHE", t.TempDir())
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	clock := time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)
	client := func(base string) *Client {
		c, err := New(base, st, "test")
		if err != nil {
			t.Fatal(err)
		}
		c.Now = func() time.Time { return clock }
		c.Jitter = func() time.Duration { return 0 }
		c.NoCheckDelay = true
		return c
	}
	a, b := client(sa.URL), client(sb.URL)
	if res, err := a.Sync(context.Background(), false); err != nil || res.PublicationID != idA {
		t.Fatalf("A: %+v %v", res, err)
	}
	clock = clock.Add(time.Minute)
	if res, err := b.Sync(context.Background(), false); err != nil || res.PublicationID != idB {
		t.Fatalf("B: %+v %v", res, err)
	}
	afterB, _ := st.State()
	ownA, ownB := StateFor(afterB, a.Base), StateFor(afterB, b.Base)
	if ownA.PublicationID != idA || ownA.ETag != fa.etag || !ownA.NextCheckAt.Equal(clock.Add(-time.Minute).Add(MinCheckInterval)) {
		t.Fatalf("B's success reset A's state: %+v", ownA)
	}
	if ownB.PublicationID != idB || ownB.ETag != fb.etag || !ownB.NextCheckAt.Equal(clock.Add(MinCheckInterval)) {
		t.Fatalf("B's own state: %+v", ownB)
	}

	// Alternate looks inside both deadlines: neither source is asked again.
	pointerA, pointerB := fa.hits["/publications/current.json"], fb.hits["/publications/current.json"]
	for i := 0; i < 3; i++ {
		clock = clock.Add(time.Minute)
		for _, c := range []*Client{a, b} {
			res, err := c.Sync(context.Background(), false)
			if err != nil || !res.Skipped {
				t.Fatalf("%s checked again inside its own interval: %+v %v", c.Base, res, err)
			}
		}
	}
	if fa.hits["/publications/current.json"] != pointerA || fb.hits["/publications/current.json"] != pointerB {
		t.Fatalf("pointer requests inside the interval: A %d->%d, B %d->%d", pointerA, fa.hits["/publications/current.json"], pointerB, fb.hits["/publications/current.json"])
	}
	before, _ := st.State()

	// Past A's deadline A sends its own ETag (304), keeps B's state and does not take the display over.
	clock = ownA.NextCheckAt.Add(time.Second)
	manifestsA := fa.hits["/publications/releases/"+idA+"/manifest.json"]
	res, err := a.Sync(context.Background(), false)
	if err != nil || !res.NotModified || res.PublicationID != idA {
		t.Fatalf("A after its deadline: %+v %v (want a 304 on A's own ETag)", res, err)
	}
	if fa.hits["/publications/releases/"+idA+"/manifest.json"] != manifestsA {
		t.Fatal("A fetched its manifest again instead of a conditional request")
	}
	after, _ := st.State()
	if got := StateFor(after, b.Base); !reflect.DeepEqual(got, StateFor(before, b.Base)) {
		t.Fatalf("A's check changed B's state:\nbefore %+v\nafter  %+v", StateFor(before, b.Base), got)
	}
	if after.Base != before.Base || after.PublicationID != before.PublicationID {
		t.Fatalf("an unchanged pointer switched the displayed publication: %s/%s -> %s/%s", before.Base, before.PublicationID, after.Base, after.PublicationID)
	}
	if got := StateFor(after, a.Base); !got.CheckedAt.Equal(clock) || !got.NextCheckAt.Equal(clock.Add(MinCheckInterval)) || got.ETag != fa.etag {
		t.Fatalf("A's own check was not recorded: %+v", got)
	}
	if d, _, err := Load(st); err != nil || d.PublicationID != before.PublicationID {
		t.Fatalf("displayed publication no longer loads: %v", err)
	}
}

// macrevb-1515-2: two healthy sources publish the same content ID with different manifest bytes (here a
// different publishedAt). Each source keeps its own verified manifest, so a due check of either is a 304 on its
// own ETag that neither downloads again nor takes the display over, and the displayed manifest stays readable.
func TestSameIDDifferentManifestsStayPerSource(t *testing.T) {
	fa := &fakeServer{objects: map[string][]byte{}, hits: map[string]int{}}
	fb := &fakeServer{objects: map[string][]byte{}, hits: map[string]int{}}
	id := publish(fa, "shared", 50, false)
	if publish(fb, "shared", 50, false) != id {
		t.Fatal("fixtures do not share an ID")
	}
	fb.manifest = bytes.Replace(fb.manifest, []byte("2026-10-11T00:00:00Z"), []byte("2026-10-12T00:00:00Z"), 1)
	fb.pointer = canonical(map[string]any{"schemaVersion": 1, "publicationId": id, "manifestHash": hashOf(fb.manifest)})
	fb.etag = `W/"` + hashOf(fb.pointer) + `"`
	if hashOf(fa.manifest) == hashOf(fb.manifest) {
		t.Fatal("fixtures share a manifest")
	}
	sa, sb := httptest.NewServer(fa), httptest.NewServer(fb)
	defer sa.Close()
	defer sb.Close()
	t.Setenv("MODELPLAN_CACHE", t.TempDir())
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	clock := time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)
	client := func(base string) *Client {
		c, err := New(base, st, "test")
		if err != nil {
			t.Fatal(err)
		}
		c.Now = func() time.Time { return clock }
		c.Jitter = func() time.Duration { return 0 }
		c.NoCheckDelay = true
		return c
	}
	a, b := client(sa.URL), client(sb.URL)
	if _, err := a.Sync(context.Background(), false); err != nil {
		t.Fatal(err)
	}
	clock = clock.Add(time.Minute)
	if res, err := b.Sync(context.Background(), false); err != nil || !res.Switched {
		t.Fatalf("B: %+v %v", res, err)
	}
	displayed := func() store.State {
		t.Helper()
		d, s, err := Load(st)
		if err != nil || d.PublicationID != id {
			t.Fatalf("displayed publication does not load: %v", err)
		}
		if mb, err := os.ReadFile(st.ManifestPath(id)); err != nil || hashOf(mb) != s.ManifestHash {
			t.Fatal("manifest.json does not hold the displayed source's manifest")
		}
		return s
	}
	if s := displayed(); s.Base != b.Base {
		t.Fatalf("B's new publication is not displayed: %s", s.Base)
	}
	manifestPath := "/publications/releases/" + id + "/manifest.json"
	for round := 0; round < 2; round++ {
		for _, c := range []struct {
			cl *Client
			f  *fakeServer
		}{{a, fa}, {b, fb}} {
			clock = StateFor(func() store.State { s, _ := st.State(); return s }(), c.cl.Base).NextCheckAt.Add(time.Second)
			before := c.f.hits[manifestPath]
			res, err := c.cl.Sync(context.Background(), false)
			if err != nil || !res.NotModified || res.Switched {
				t.Fatalf("round %d %s: %+v %v (want a 304 on its own ETag)", round, c.cl.Base, res, err)
			}
			if c.f.hits[manifestPath] != before {
				t.Fatalf("round %d %s fetched its manifest again", round, c.cl.Base)
			}
			if s := displayed(); s.Base != b.Base || s.ManifestHash != hashOf(fb.manifest) {
				t.Fatalf("round %d: an unchanged pointer moved the display to %s", round, s.Base)
			}
		}
	}
	s, _ := st.State()
	if own := StateFor(s, a.Base); own.ManifestHash != hashOf(fa.manifest) || own.ETag != fa.etag {
		t.Fatalf("A lost its own verified copy: %+v", own)
	} else if _, err := loadOwn(st, own, false); err != nil {
		t.Fatalf("A's own copy no longer verifies: %v", err)
	}
}

// macrevb-1515-2 (legacy caches, macrev2 round 3): a cache written before the hash-addressed manifest copies holds
// source A's verified manifest only in manifest.json. Source B then verifies the same publication ID with other
// manifest bytes and takes manifest.json for the display; A's manifest is kept first, so A's next due check is
// still a 304 on its own ETag that neither downloads again nor takes the display over.
func TestLegacyManifestSurvivesSameIDFromAnotherSource(t *testing.T) {
	fa := &fakeServer{objects: map[string][]byte{}, hits: map[string]int{}}
	fb := &fakeServer{objects: map[string][]byte{}, hits: map[string]int{}}
	id := publish(fa, "shared", 50, false)
	publish(fb, "shared", 50, false)
	fb.manifest = bytes.Replace(fb.manifest, []byte("2026-10-11T00:00:00Z"), []byte("2026-10-12T00:00:00Z"), 1)
	fb.pointer = canonical(map[string]any{"schemaVersion": 1, "publicationId": id, "manifestHash": hashOf(fb.manifest)})
	fb.etag = `W/"` + hashOf(fb.pointer) + `"`
	sa, sb := httptest.NewServer(fa), httptest.NewServer(fb)
	defer sa.Close()
	defer sb.Close()
	t.Setenv("MODELPLAN_CACHE", t.TempDir())
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	clock := time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)
	client := func(base string) *Client {
		c, err := New(base, st, "test")
		if err != nil {
			t.Fatal(err)
		}
		c.Now = func() time.Time { return clock }
		c.Jitter = func() time.Duration { return 0 }
		c.NoCheckDelay = true
		return c
	}
	a, b := client(sa.URL), client(sb.URL)
	for _, tc := range []struct {
		name   string
		legacy func(store.State) // how the pre-upgrade cache recorded A
	}{
		{"A displayed", func(store.State) {}},
		{"A kept beside another display", func(s store.State) {
			// A third source C displayed with an unrelated publication, A's state only in Sources.
			s.Sources = map[string]store.State{a.Base: ownOnly(s)}
			s.Base, s.PublicationID, s.ManifestHash, s.ComponentHash, s.ETag = "https://c.example", "", "", "", ""
			if err := st.SaveState(s); err != nil {
				t.Fatal(err)
			}
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := os.RemoveAll(st.Dir); err != nil {
				t.Fatal(err)
			}
			if _, err := store.Open(); err != nil {
				t.Fatal(err)
			}
			clock = clock.Add(time.Hour)
			if _, err := a.Sync(context.Background(), false); err != nil {
				t.Fatal(err)
			}
			// The pre-upgrade layout: no hash-addressed copy, A's manifest only in manifest.json.
			if err := os.Remove(st.ManifestCopyPath(id, hashOf(fa.manifest))); err != nil {
				t.Fatal(err)
			}
			legacy, _ := st.State()
			tc.legacy(legacy)
			clock = clock.Add(time.Minute)
			if res, err := b.Sync(context.Background(), false); err != nil || !res.Switched {
				t.Fatalf("B: %+v %v", res, err)
			}
			s, _ := st.State()
			if s.Base != b.Base {
				t.Fatalf("B's new publication is not displayed: %s", s.Base)
			}
			own := StateFor(s, a.Base)
			if _, err := loadOwn(st, own, false); err != nil {
				t.Fatalf("B's sync cost A its verified manifest: %v", err)
			}
			clock = own.NextCheckAt.Add(time.Second)
			manifestPath := "/publications/releases/" + id + "/manifest.json"
			before := fa.hits[manifestPath]
			res, err := a.Sync(context.Background(), false)
			if err != nil || !res.NotModified || res.Switched {
				t.Fatalf("A's unchanged check: %+v %v (want a 304 on its own ETag)", res, err)
			}
			if fa.hits[manifestPath] != before {
				t.Fatal("A fetched its manifest again")
			}
			d, after, err := Load(st)
			if err != nil || after.Base != b.Base || after.ManifestHash != hashOf(fb.manifest) || d.PublicationID != id {
				t.Fatalf("an unchanged pointer moved the display: %s %v", after.Base, err)
			}
		})
	}
}

func packedClient(ability string) []byte {
	deps := strings.Repeat("a", 64)
	return []byte(`{"schemaVersion":2,"kind":"client","dependencies":{"models":"` + deps + `","registry":"` + deps + `","rules":"` + deps + `","calendar":"` + deps + `"},"evidence":[],"data":{"format":"record-table-v1",` +
		`"shapes":[["units","models","lineups","resets","windows"],["ability","cost","time"],["id","name","developerId","recommended","harnessIds","efforts"],["claude-code","api","codex"],["effort","label","ability","cost","time"]],` +
		`"texts":["websiteAbility"],` +
		`"records":[{"o":[2,"m1","Claude Opus 9","anthropic","medium",{"o":[3,["claude-opus-9"],[],[]]},[{"o":[4,"medium","Med",` + ability + `,2,null]}]]}],` +
		`"data":{"o":[0,{"o":[1,{"s":0},"usdPerReferenceTask","taskTimeCrossModel"]},[{"r":0}],[],[],[]]}}}`)
}

func TestSyncReadsRecordPackedClient(t *testing.T) {
	f := &fakeServer{objects: map[string][]byte{}, hits: map[string]int{}}
	id := publishClient(f, "packed", packedClient("80"), 2, false)
	srv := httptest.NewServer(f)
	defer srv.Close()
	t.Setenv("MODELPLAN_CACHE", t.TempDir())
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	c, err := New(srv.URL, st, "test")
	if err != nil {
		t.Fatal(err)
	}
	c.Now = func() time.Time { return time.Date(2026, 10, 11, 0, 0, 0, 0, time.UTC) }
	if res, err := c.Sync(context.Background(), false); err != nil || !res.Switched {
		t.Fatalf("packed sync: %+v %v", res, err)
	}
	d, s, err := Load(st)
	if err != nil || s.PublicationID != id || *d.Model("m1").Rec().Ability != 80 {
		t.Fatalf("packed load: %+v %v", s, err)
	}
	if m := d.Match("claude-code", "claude-opus-9"); m == nil || m.ID != "m1" {
		t.Fatal("packed harness identifier did not match")
	}

	// The object's schemaVersion must equal its manifest reference, both ways.
	var m manifest
	publishClient(f, "mismatch-1", packedClient("81"), 1, false)
	_ = json.Unmarshal(f.manifest, &m)
	if err := verify(m, f.objects[m.Components["client"].Hash]); err == nil {
		t.Fatal("packed object under a schemaVersion 1 reference accepted")
	}
	plain := bytes.Replace(packedClient("82"), []byte(`"schemaVersion":2`), []byte(`"schemaVersion":1`), 1)
	publishClient(f, "mismatch-2", plain, 2, false)
	_ = json.Unmarshal(f.manifest, &m)
	if err := verify(m, f.objects[m.Components["client"].Hash]); err == nil {
		t.Fatal("schemaVersion 1 object under a schemaVersion 2 reference accepted")
	}
	// A packed object that fails verification keeps the last good publication.
	publishClient(f, "corrupt", packedClient("83"), 2, true)
	if _, err := c.Sync(context.Background(), true); err == nil {
		t.Fatal("corrupt packed object accepted")
	}
	if d, s, _ := Load(st); s.PublicationID != id || *d.Model("m1").Rec().Ability != 80 {
		t.Fatalf("last good not kept: %+v", s)
	}
}

// paddedClient is a valid plain client component of exactly size bytes (the padding is one model name).
func paddedClient(t *testing.T, size int) []byte {
	t.Helper()
	deps := strings.Repeat("a", 64)
	build := func(pad int) []byte {
		return []byte(`{"schemaVersion":1,"kind":"client","dependencies":{"models":"` + deps + `","registry":"` + deps + `","rules":"` + deps + `","calendar":"` + deps + `"},"evidence":[],"data":{"units":{"ability":"websiteAbility","cost":"usdPerReferenceTask","time":"taskTimeCrossModel"},"models":[{"id":"m1","name":"Claude Opus 9` + strings.Repeat("x", pad) + `","developerId":"anthropic","recommended":"medium","harnessIds":{"claude-code":["claude-opus-9"],"api":[],"codex":[]},"efforts":[{"effort":"medium","label":"Med","ability":80,"cost":2,"time":null}]}],"lineups":[],"resets":[],"windows":[]}}`)
	}
	b := build(size - len(build(0)))
	if len(b) != size {
		t.Fatalf("padded client is %d bytes, want %d", len(b), size)
	}
	return b
}

func syncClient(t *testing.T, f *fakeServer) (*Client, *store.Store) {
	t.Helper()
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	t.Setenv("MODELPLAN_CACHE", t.TempDir())
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	c, err := New(srv.URL, st, "test")
	if err != nil {
		t.Fatal(err)
	}
	c.Now = func() time.Time { return time.Date(2026, 10, 11, 0, 0, 0, 0, time.UTC) }
	return c, st
}

func storageEnvelope(t *testing.T, plain []byte, declared uint32) []byte {
	t.Helper()
	var compressed bytes.Buffer
	w := gzip.NewWriter(&compressed)
	_, _ = w.Write(plain)
	_ = w.Close()
	body := append([]byte{'M', 'P', 'G', 'Z', '1', 0, 0, 0, 0, 0}, compressed.Bytes()...)
	binary.BigEndian.PutUint32(body[6:10], declared)
	return body
}

func TestClientComponentRawCapIsOneMegabyte(t *testing.T) {
	if maxClientBytes != 1_000_000 || maxObjectBytes != 250000 {
		t.Fatalf("caps changed: client %d, other objects %d", maxClientBytes, maxObjectBytes)
	}
	for _, size := range []int{250_001, 600_000, maxClientBytes} {
		f := &fakeServer{objects: map[string][]byte{}, hits: map[string]int{}}
		client := paddedClient(t, size)
		id := publishClient(f, "big", client, 1, false)
		c, st := syncClient(t, f)
		if res, err := c.Sync(context.Background(), false); err != nil || !res.Switched {
			t.Fatalf("%d bytes: %+v %v", size, res, err)
		}
		if d, s, err := Load(st); err != nil || s.PublicationID != id || d.Model("m1") == nil {
			t.Fatalf("%d bytes: load %+v %v", size, s, err)
		}
	}
	// Above the cap the manifest reference is refused before any download.
	f := &fakeServer{objects: map[string][]byte{}, hits: map[string]int{}}
	publishClient(f, "too-big", paddedClient(t, maxClientBytes+1), 1, false)
	c, st := syncClient(t, f)
	if _, err := c.Sync(context.Background(), false); err == nil {
		t.Fatalf("over-cap client synced: %v", err)
	}
	if _, _, err := Load(st); err == nil {
		t.Fatal("over-cap client was stored")
	}
	for path, n := range f.hits {
		if strings.HasPrefix(path, "/publications/objects/") && n != 0 {
			t.Fatalf("over-cap object was downloaded: %s", path)
		}
	}
	var m manifest
	_ = json.Unmarshal(f.manifest, &m)
	if err := verify(m, paddedClient(t, maxClientBytes+1)); err == nil || !strings.Contains(err.Error(), "hash or size mismatch") {
		t.Fatalf("verify over-cap client: %v", err)
	}
}

func TestClientComponentStorageGuardsStayInForce(t *testing.T) {
	// A compressed client between the old and new cap is read through its storage envelope.
	f := &fakeServer{objects: map[string][]byte{}, hits: map[string]int{}}
	client := paddedClient(t, 400_000)
	id := publishClient(f, "enveloped", client, 1, false)
	f.objects[hashOf(client)] = storageEnvelope(t, client, uint32(len(client)))
	c, st := syncClient(t, f)
	if res, err := c.Sync(context.Background(), false); err != nil || !res.Switched {
		t.Fatalf("enveloped client: %+v %v", res, err)
	}
	if _, s, err := Load(st); err != nil || s.PublicationID != id {
		t.Fatalf("enveloped load: %+v %v", s, err)
	}
	// An envelope that declares more than the cap is refused, whatever its body holds.
	over := storageEnvelope(t, bytes.Repeat([]byte("x"), 5000), maxClientBytes+1)
	if _, err := decodeStorageLimit(over, maxClientBytes); err == nil {
		t.Fatal("envelope above the client cap accepted")
	}
	f2 := &fakeServer{objects: map[string][]byte{}, hits: map[string]int{}}
	publishClient(f2, "enveloped-over", client, 1, false)
	f2.objects[hashOf(client)] = over
	c2, st2 := syncClient(t, f2)
	if _, err := c2.Sync(context.Background(), false); err == nil {
		t.Fatal("over-cap envelope synced")
	}
	if _, _, err := Load(st2); err == nil {
		t.Fatal("over-cap envelope was stored")
	}
	// A body longer than it declares is refused.
	short := storageEnvelope(t, bytes.Repeat([]byte("x"), 8000), 5000)
	if _, err := decodeStorageLimit(short, maxClientBytes); err == nil {
		t.Fatal("body longer than its declared length accepted")
	}
}

func TestOtherObjectKindsKeepTheSmallerCap(t *testing.T) {
	for _, size := range []int{maxObjectBytes, maxObjectBytes + 1} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Write(bytes.Repeat([]byte("x"), size))
		}))
		t.Setenv("MODELPLAN_CACHE", t.TempDir())
		st, err := store.Open()
		if err != nil {
			t.Fatal(err)
		}
		c, err := New(srv.URL, st, "test")
		if err != nil {
			t.Fatal(err)
		}
		_, _, _, err = c.get(context.Background(), "/publications/releases/x/manifest.json", "")
		srv.Close()
		if (size > maxObjectBytes) != (err != nil) {
			t.Fatalf("manifest-sized response of %d bytes: err=%v", size, err)
		}
	}
}
