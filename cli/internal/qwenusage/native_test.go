package qwenusage

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"github.com/modelplan/modelplan/cli/internal/publication"
	"github.com/modelplan/modelplan/cli/internal/store"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/testenv"
)

func qwenNativeAccess(t *testing.T) NativeAccess {
	t.Helper()
	testenv.IsolateHome(t)
	return NativeAccess{Allowed: true, ProfileRef: strings.Repeat("a", 64), Key: bytes.Repeat([]byte{7}, 32)}
}
func qwenSummary(id, model string, total int, at time.Time) string {
	return fmt.Sprintf(`{"version":1,"sessionId":%q,"timestamp":%d,"project":"private-project-canary","content":"private-message-canary","tools":{"private-tool-canary":{}},"models":{%q:{"requests":1,"inputTokens":%d,"outputTokens":0,"totalTokens":%d}}}`+"\n", id, at.UnixMilli(), model, total, total)
}
func TestQwenNativeIncrementalLastSummaryWins(t *testing.T) {
	a := qwenNativeAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	path := filepath.Join(root, "usage_record.jsonl")
	first := qwenSummary("private-session-canary", "qwen-model", 10, now)
	put(t, path, []byte(first))
	r := RefreshNative(context.Background(), root, cache, a, now)
	if r.Availability != "ok" || !r.Beta || r.Measurement != "completed-session-usage" || len(r.Rows) != 1 || *r.Rows[0].TotalTokens != 10 || r.BytesRead != int64(len(first)) {
		t.Fatal(r)
	}
	second := qwenSummary("private-session-canary", "qwen-new-model", 15, now)
	f, _ := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0600)
	_, _ = f.WriteString(second)
	f.Close()
	// Cache-only and five-minute gate do not read newly appended source bytes.
	r = ReadNativeCache(cache, a, now.Add(time.Minute))
	if r.Rows[0].Model != "qwen-model" {
		t.Fatal(r)
	}
	r = RefreshNative(context.Background(), root, cache, a, now.Add(time.Minute))
	if r.Rows[0].Model != "qwen-model" {
		t.Fatal(r)
	}
	r = RefreshNative(context.Background(), root, cache, a, now.Add(5*time.Minute))
	if len(r.Rows) != 1 || r.Rows[0].Model != "qwen-new-model" || *r.Rows[0].TotalTokens != 15 || r.BytesRead != int64(len(second)) {
		t.Fatal(r)
	}
	r = RefreshNative(context.Background(), root, cache, a, now.Add(10*time.Minute))
	if r.BytesRead != 0 || !r.ObservedAt.Equal(now) {
		t.Fatal(r)
	}
	b, _ := os.ReadFile(nativeCachePath(cache, a))
	out, _ := json.Marshal(r)
	for _, s := range []string{"private-session-canary", "private-project-canary", "private-message-canary", "private-tool-canary", root} {
		if bytes.Contains(append(b, out...), []byte(s)) {
			t.Fatal("private bytes persisted")
		}
	}
}
func TestQwenNativeTruncationRotationAndStale(t *testing.T) {
	a := qwenNativeAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	path := filepath.Join(root, "usage_record.jsonl")
	first := qwenSummary("one", "qwen-model", 10, now)
	second := qwenSummary("two", "qwen-model", 5, now)
	put(t, path, []byte(first+strings.TrimSuffix(second, "\n")))
	r := RefreshNative(context.Background(), root, cache, a, now)
	if r.Availability != "partial" || len(r.Rows) != 1 || *r.Rows[0].TotalTokens != 10 {
		t.Fatal(r)
	}
	f, _ := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0600)
	_, _ = f.WriteString("\n")
	f.Close()
	r = RefreshNative(context.Background(), root, cache, a, now.Add(10*time.Minute))
	if r.Availability != "ok" || *r.Rows[0].TotalTokens != 15 {
		t.Fatal(r)
	}
	// Replace/rotate the file. Keyed session dedup prevents double counting.
	_ = os.Rename(path, path+".old")
	put(t, path, []byte(first+second))
	r = RefreshNative(context.Background(), root, cache, a, now.Add(15*time.Minute))
	if *r.Rows[0].TotalTokens != 15 {
		t.Fatal(r)
	}
	_ = os.Remove(path)
	r = RefreshNative(context.Background(), root, cache, a, now.Add(20*time.Minute))
	if r.Availability != "not_detected" || r.Freshness != "stale" || *r.Rows[0].TotalTokens != 15 {
		t.Fatal(r)
	}
	r = ReadNativeCache(cache, a, now.AddDate(0, 0, 36))
	if len(r.Rows) != 0 {
		t.Fatal("retention exceeded")
	}
}
func TestQwenNativeAdmissionIsolationAndUnsafeSources(t *testing.T) {
	a := qwenNativeAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	path := filepath.Join(root, "usage_record.jsonl")
	put(t, path, []byte(qwenSummary("one", "qwen-model", 0, now)))
	disabled := a
	disabled.Allowed = false
	if r := RefreshNative(context.Background(), root, cache, disabled, now); r.Availability != "consent_required" {
		t.Fatal(r)
	}
	if _, err := os.Stat(filepath.Join(cache, "observed")); !os.IsNotExist(err) {
		t.Fatal("I/O before consent")
	}
	t.Setenv("MODELPLAN_READERS", "passive")
	r := RefreshNative(context.Background(), root, cache, a, now)
	if r.Availability != "ok" || *r.Rows[0].TotalTokens != 0 {
		t.Fatal(r)
	}
	other := a
	other.ProfileRef = strings.Repeat("b", 64)
	if len(ReadNativeCache(cache, other, now).Rows) != 0 {
		t.Fatal("cross-profile cache")
	}
	t.Setenv("MODELPLAN_READERS", "off")
	if r := RefreshNative(context.Background(), root, cache, a, now.Add(time.Hour)); r.Availability != "off" {
		t.Fatal(r)
	}
	t.Setenv("MODELPLAN_READERS", "")
	link := filepath.Join(t.TempDir(), "linked-root")
	_ = os.Symlink(root, link)
	r = RefreshNative(context.Background(), link, t.TempDir(), a, now)
	if r.Availability != "denied" || len(r.Rows) != 0 {
		t.Fatal(r)
	}
	a.Key = nil
	if r := RefreshNative(context.Background(), root, t.TempDir(), a, now); r.Availability != "privacy_blocked" {
		t.Fatal(r)
	}
}
func TestQwenNativeNoTranscriptFallbackAndBounds(t *testing.T) {
	a := qwenNativeAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	_ = os.MkdirAll(filepath.Join(root, "projects", "synthetic", "chats"), 0700)
	put(t, filepath.Join(root, "projects", "synthetic", "chats", "session.jsonl"), []byte(`{"private-message-canary":"must never be read"}`))
	r := RefreshNative(context.Background(), root, cache, a, now)
	if r.Availability != "not_detected" {
		t.Fatal(r)
	}
	put(t, filepath.Join(root, "usage_record.jsonl"), []byte(strings.Repeat("x", 129<<10)+"\n"))
	r = RefreshNative(context.Background(), root, cache, a, now.Add(10*time.Minute))
	if r.Availability != "not_supported_yet" || len(r.Rows) != 0 {
		t.Fatal(r)
	}
}

type qwenCountedSource struct {
	nativeSource
	content *int64
	darwin  bool
}

func (f qwenCountedSource) Read(b []byte) (int, error) {
	n, err := f.nativeSource.Read(b)
	*f.content += int64(n)
	return n, err
}
func (f qwenCountedSource) ReadAt(b []byte, at int64) (int, error) {
	n, err := f.nativeSource.ReadAt(b, at)
	*f.content += int64(n)
	return n, err
}
func (f qwenCountedSource) Stat() (os.FileInfo, error) {
	fi, err := f.nativeSource.Stat()
	if err != nil || !f.darwin {
		return fi, err
	}
	return qwenDarwinInfo{FileInfo: fi}, nil
}

type qwenDarwinInfo struct{ os.FileInfo }

func (fi qwenDarwinInfo) Sys() any {
	return &struct {
		Dev       int32
		Ino       uint64
		Ctimespec struct{ Sec, Nsec int64 }
	}{Dev: -17, Ino: 123, Ctimespec: struct{ Sec, Nsec int64 }{fi.ModTime().Unix(), int64(fi.ModTime().Nanosecond())}}
}
func TestQwenDarwinSignedDeviceAndSyntheticSource(t *testing.T) {
	a := qwenNativeAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	path := filepath.Join(root, "usage_record.jsonl")
	put(t, path, []byte(qwenSummary("session", "qwen-model", 10, now)))
	fi, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	darwin := qwenDarwinInfo{FileInfo: fi}
	ref := nativeFileRef(darwin, a.Key)
	if ref == "" || ref != nativeFileRef(darwin, a.Key) || strings.Contains(ref, "-17") {
		t.Fatal("signed Darwin device rejected or disclosed", ref)
	}
	old := nativeOpenSource
	t.Cleanup(func() { nativeOpenSource = old })
	var content int64
	nativeOpenSource = func(path string) (nativeSource, error) {
		f, err := nativeOpen(path)
		if err != nil {
			return nil, err
		}
		return qwenCountedSource{nativeSource: f, content: &content, darwin: true}, nil
	}
	r := RefreshNative(context.Background(), root, cache, a, now)
	if r.Availability != "ok" || len(r.Rows) != 1 || *r.Rows[0].TotalTokens != 10 {
		t.Fatal(r)
	}
}
func TestQwenUnchangedSourceHasZeroContentIO(t *testing.T) {
	a := qwenNativeAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	path := filepath.Join(root, "usage_record.jsonl")
	first := qwenSummary("one", "qwen-model", 10, now)
	put(t, path, []byte(first))
	old := nativeOpenSource
	t.Cleanup(func() { nativeOpenSource = old })
	var content int64
	nativeOpenSource = func(path string) (nativeSource, error) {
		f, err := nativeOpen(path)
		if err != nil {
			return nil, err
		}
		return qwenCountedSource{nativeSource: f, content: &content}, nil
	}
	RefreshNative(context.Background(), root, cache, a, now)
	content = 0
	r := RefreshNative(context.Background(), root, cache, a, now.Add(5*time.Minute))
	if content != 0 || r.BytesRead != 0 || r.ValidationBytes != 0 {
		t.Fatal("unchanged source content reread", content, r)
	}
	second := qwenSummary("two", "qwen-model", 5, now)
	f, _ := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0600)
	_, _ = f.WriteString(second)
	f.Close()
	content = 0
	r = RefreshNative(context.Background(), root, cache, a, now.Add(10*time.Minute))
	if *r.Rows[0].TotalTokens != 15 || r.BytesRead != int64(len(second)) || r.ValidationBytes == 0 || content != r.BytesRead+r.ValidationBytes {
		t.Fatal("append/validation I/O unaccounted", content, r)
	}
}
func TestQwenSameSizeMiddleRewriteCannotStayCurrent(t *testing.T) {
	a := qwenNativeAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	path := filepath.Join(root, "usage_record.jsonl")
	var lines []string
	for i := 0; i < 30; i++ {
		lines = append(lines, qwenSummary(fmt.Sprintf("session-%02d", i), "qwen-model", 10, now))
	}
	original := strings.Join(lines, "")
	put(t, path, []byte(original))
	r := RefreshNative(context.Background(), root, cache, a, now)
	if *r.Rows[0].TotalTokens != 300 {
		t.Fatal(r)
	}
	info, _ := os.Stat(path)
	lines[15] = qwenSummary("session-15", "qwen-model", 20, now)
	changed := strings.Join(lines, "")
	if len(original) != len(changed) || original[:1024] != changed[:1024] || original[len(original)-1024:] != changed[len(changed)-1024:] {
		t.Fatal("fixture must preserve size and endpoints")
	}
	// Separate filesystem timestamp quanta while preserving mtime below;
	// this exercises the ctime signal independently of size/prefix/tail/mtime.
	time.Sleep(2 * time.Millisecond)
	put(t, path, []byte(changed))
	_ = os.Chtimes(path, info.ModTime(), info.ModTime())
	r = RefreshNative(context.Background(), root, cache, a, now.Add(5*time.Minute))
	if r.Availability != "ok" || len(r.Rows) != 1 || *r.Rows[0].TotalTokens != 310 || r.BytesRead == 0 {
		t.Fatal("middle rewrite served stale totals as current", r)
	}
}

func installModelPublication(t *testing.T, cache string) {
	t.Helper()
	installPublication(t, cache, nil)
}

// installPublication stores the fixture release, its client edited first where edit is set.
func installPublication(t *testing.T, cache string, edit func([]byte) []byte) {
	t.Helper()
	t.Setenv("MODELPLAN_CACHE", cache)
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	client, err := os.ReadFile("../publication/testdata/b8-owner-62/client.json")
	if err != nil {
		t.Fatal(err)
	}
	manifest, err := os.ReadFile("../publication/testdata/b8-owner-62/manifest.json")
	if err != nil {
		t.Fatal(err)
	}
	hash := func(b []byte) string { return fmt.Sprintf("%x", sha256.Sum256(b)) }
	id := "6d6f937184321db6707eb88d"
	if edit != nil {
		edited := edit(client)
		if bytes.Equal(edited, client) || len(edited) != len(client) {
			t.Fatal("fixture edit must change the client and keep its size")
		}
		manifest = bytes.ReplaceAll(manifest, []byte(hash(client)), []byte(hash(edited)))
		var core struct {
			SchemaVersion     json.RawMessage `json:"schemaVersion"`
			ComparisonVersion json.RawMessage `json:"comparisonVersion"`
			Methods           json.RawMessage `json:"methods"`
			Components        json.RawMessage `json:"components"`
		}
		if err := json.Unmarshal(manifest, &core); err != nil {
			t.Fatal(err)
		}
		identity, err := json.Marshal(core)
		if err != nil {
			t.Fatal(err)
		}
		next := hash(identity)[:24]
		manifest = bytes.ReplaceAll(manifest, []byte(id), []byte(next))
		client, id = edited, next
	}
	if err := st.PutObject(hash(client), client); err != nil {
		t.Fatal(err)
	}
	if err := st.PutManifest(id, manifest); err != nil {
		t.Fatal(err)
	}
	if err := st.SaveState(store.State{PublicationID: id, ManifestHash: hash(manifest), Component: "client", ComponentHash: hash(client)}); err != nil {
		t.Fatal(err)
	}
}

func TestQwenNativePublicationReplay(t *testing.T) {
	a := qwenNativeAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	const model = "auto:google:0bb591b009df2469"
	put(t, filepath.Join(root, "usage_record.jsonl"), []byte(qwenSummary("one", "qwen-model", 10, now)+qwenSummary("two", model, 15, now)))
	ctx := context.Background()
	if r := RefreshNative(ctx, root, cache, a, now); r.Availability != "partial" || len(r.Rows) != 1 {
		t.Fatal(r)
	}
	installModelPublication(t, cache)
	r := RefreshNative(ctx, root, cache, a, now.Add(time.Hour))
	if r.Availability != "ok" || len(r.Rows) != 2 || r.Rows[0].Model != model || *r.Rows[0].TotalTokens != 15 || *r.Rows[1].TotalTokens != 10 {
		t.Fatal(r)
	}
	if r := RefreshNative(ctx, root, cache, a, now.Add(2*time.Hour)); r.BytesRead != 0 || len(r.Rows) != 2 {
		t.Fatal(r)
	}
}

const qwenPublishedOnly = "auto:google:0bb591b009df2469"

// withdrawModel installs a readable release that no longer lists qwenPublishedOnly.
func withdrawModel(t *testing.T, cache string) {
	t.Helper()
	installPublication(t, cache, func(client []byte) []byte {
		return bytes.ReplaceAll(client, []byte(qwenPublishedOnly), []byte("auto:google:0000000000000000"))
	})
	if ids := publication.CachedModelIDs(cache, "qwen"); len(ids) == 0 || ids[qwenPublishedOnly] {
		t.Fatal("fixture must be a readable release without the model", len(ids))
	}
}

// qwenPadding is more than one 4 MiB pass of records past retention: read, never stored.
func qwenPadding() string {
	old := qwenSummary("padding", "qwen-model", 1, now.AddDate(0, 0, -40))
	return strings.Repeat(strings.Replace(old, "private-message-canary", strings.Repeat("x", 120<<10), 1), 40)
}

// qwenPass is one refresh, far enough apart to pass every attempt floor and backoff.
func qwenPass(root, cache string, a NativeAccess, pass int) NativeReport {
	return RefreshNative(context.Background(), root, cache, a, now.Add(time.Duration(pass)*2*time.Hour))
}

func qwenTotals(r NativeReport) map[string]int64 {
	out := map[string]int64{}
	for _, row := range r.Rows {
		out[row.Model] += *row.TotalTokens
	}
	return out
}

func wantQwen(t *testing.T, step string, r NativeReport, availability string, totals map[string]int64) {
	t.Helper()
	if got := qwenTotals(r); r.Availability != availability || !maps.Equal(got, totals) {
		t.Fatalf("%s: availability %q totals %v, want %q %v", step, r.Availability, got, availability, totals)
	}
}

func TestQwenNativeReplayDropsNowRejectedModel(t *testing.T) {
	a := qwenNativeAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	path := filepath.Join(root, "usage_record.jsonl")
	installModelPublication(t, cache)
	current := qwenSummary("one", "qwen-model", 10, now) + qwenSummary("two", qwenPublishedOnly, 15, now)
	put(t, path, []byte(current+qwenSummary("rotated", "qwen-model", 7, now)))
	wantQwen(t, "published", qwenPass(root, cache, a, 0), "ok", map[string]int64{"qwen-model": 17, qwenPublishedOnly: 15})
	// "rotated" leaves the file; its record is still valid, so it stays counted.
	put(t, path, []byte(current))
	withdrawModel(t, cache)
	wantQwen(t, "withdrawn", qwenPass(root, cache, a, 1), "partial", map[string]int64{"qwen-model": 17})
	wantQwen(t, "unchanged", qwenPass(root, cache, a, 2), "partial", map[string]int64{"qwen-model": 17})
	installModelPublication(t, cache)
	wantQwen(t, "published again", qwenPass(root, cache, a, 3), "ok", map[string]int64{"qwen-model": 17, qwenPublishedOnly: 15})
}

func TestQwenNativeReplayKeepsLastViewUntilLastBatch(t *testing.T) {
	a := qwenNativeAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	put(t, filepath.Join(root, "usage_record.jsonl"), []byte(qwenSummary("s", "qwen-model", 10, now)+qwenPadding()+qwenSummary("s", "qwen-model", 20, now)))
	qwenPass(root, cache, a, 0)
	wantQwen(t, "first read", qwenPass(root, cache, a, 1), "ok", map[string]int64{"qwen-model": 20})
	installModelPublication(t, cache)
	wantQwen(t, "first replay batch", qwenPass(root, cache, a, 2), "partial", map[string]int64{"qwen-model": 20})
	wantQwen(t, "last replay batch", qwenPass(root, cache, a, 3), "ok", map[string]int64{"qwen-model": 20})
}

func TestQwenNativeReplayRejectionInEarlierBatch(t *testing.T) {
	a := qwenNativeAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	put(t, filepath.Join(root, "usage_record.jsonl"), []byte(qwenSummary("one", qwenPublishedOnly, 15, now)+qwenPadding()+qwenSummary("two", "qwen-model", 10, now)))
	installModelPublication(t, cache)
	both := map[string]int64{"qwen-model": 10, qwenPublishedOnly: 15}
	qwenPass(root, cache, a, 0)
	wantQwen(t, "published", qwenPass(root, cache, a, 1), "ok", both)
	withdrawModel(t, cache)
	wantQwen(t, "first replay batch", qwenPass(root, cache, a, 2), "partial", both)
	wantQwen(t, "last replay batch", qwenPass(root, cache, a, 3), "partial", map[string]int64{"qwen-model": 10})
}

func TestQwenNativeRejectionSurvivesBatchesAndAppends(t *testing.T) {
	a := qwenNativeAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	path := filepath.Join(root, "usage_record.jsonl")
	put(t, path, []byte(qwenSummary("one", qwenPublishedOnly, 15, now)+qwenPadding()+qwenSummary("two", "qwen-model", 10, now)))
	qwenPass(root, cache, a, 0)
	wantQwen(t, "last batch", qwenPass(root, cache, a, 1), "partial", map[string]int64{"qwen-model": 10})
	wantQwen(t, "unchanged", qwenPass(root, cache, a, 2), "partial", map[string]int64{"qwen-model": 10})
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = f.WriteString(qwenSummary("three", "qwen-model", 5, now))
	f.Close()
	r := qwenPass(root, cache, a, 3)
	wantQwen(t, "append", r, "partial", map[string]int64{"qwen-model": 15})
	// An old rejection is not a failure of this read: no backoff.
	if want := now.Add(6*time.Hour + 5*time.Minute); !r.NextAttemptAt.Equal(want) {
		t.Fatal("clean append backed off", r.NextAttemptAt, want)
	}
	installModelPublication(t, cache)
	qwenPass(root, cache, a, 4)
	wantQwen(t, "published", qwenPass(root, cache, a, 5), "ok", map[string]int64{"qwen-model": 15, qwenPublishedOnly: 15})
}

func TestQwenNativeRejectedModelDroppedWithoutSource(t *testing.T) {
	a := qwenNativeAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	path := filepath.Join(root, "usage_record.jsonl")
	body := []byte(qwenSummary("one", "qwen-model", 10, now) + qwenSummary("two", qwenPublishedOnly, 15, now))
	put(t, path, body)
	installModelPublication(t, cache)
	qwenPass(root, cache, a, 0)
	withdrawModel(t, cache)
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	wantQwen(t, "source gone", qwenPass(root, cache, a, 1), "not_detected", map[string]int64{"qwen-model": 10})
	put(t, path, body)
	installModelPublication(t, cache)
	wantQwen(t, "source back", qwenPass(root, cache, a, 2), "ok", map[string]int64{"qwen-model": 10, qwenPublishedOnly: 15})
}

// A record longer than a whole pass can never be read past: the replay ends there.
func TestQwenNativeReplayEndsAtOversizedRecord(t *testing.T) {
	a := qwenNativeAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	put(t, filepath.Join(root, "usage_record.jsonl"), []byte(qwenSummary("one", "qwen-model", 10, now)+qwenSummary("two", qwenPublishedOnly, 15, now)+strings.Repeat("x", 5<<20)+"\n"))
	qwenPass(root, cache, a, 0)
	installModelPublication(t, cache)
	both := map[string]int64{"qwen-model": 10, qwenPublishedOnly: 15}
	qwenPass(root, cache, a, 1)
	wantQwen(t, "replayed", qwenPass(root, cache, a, 2), "not_supported_yet", both)
	if r := qwenPass(root, cache, a, 3); r.BytesRead != 0 {
		t.Fatal("blocked record reread", r.BytesRead)
	}
}

// Both views of a full history are stored during a replay, and the swap keeps the session cap.
func TestQwenNativeReplayOfFullHistory(t *testing.T) {
	a := qwenNativeAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	path := filepath.Join(root, "usage_record.jsonl")
	model := "qwen-model-" + strings.Repeat("x", 80)
	var b strings.Builder
	for i := 0; i < 20000; i++ {
		b.WriteString(qwenSummary(fmt.Sprintf("session-%05d", i), model, 1, now))
	}
	put(t, path, []byte(b.String()))
	full := map[string]int64{model: 20000}
	qwenPass(root, cache, a, 0)
	wantQwen(t, "first read", qwenPass(root, cache, a, 1), "ok", full)
	installModelPublication(t, cache)
	wantQwen(t, "first replay batch", qwenPass(root, cache, a, 2), "partial", full)
	wantQwen(t, "last replay batch", qwenPass(root, cache, a, 3), "ok", full)
	// Rotation leaves one new session; with the retained ones it would pass the cap.
	put(t, path, []byte(qwenSummary("new-session", model, 1, now)))
	withdrawModel(t, cache)
	wantQwen(t, "cap", qwenPass(root, cache, a, 4), "not_supported_yet", full)
}

func TestQwenNativeSourceLostMidReplay(t *testing.T) {
	a := qwenNativeAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	path := filepath.Join(root, "usage_record.jsonl")
	put(t, path, []byte(qwenSummary("one", qwenPublishedOnly, 15, now)+qwenPadding()+qwenSummary("two", "qwen-model", 10, now)))
	installModelPublication(t, cache)
	qwenPass(root, cache, a, 0)
	qwenPass(root, cache, a, 1)
	withdrawModel(t, cache)
	qwenPass(root, cache, a, 2)
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	wantQwen(t, "source gone", qwenPass(root, cache, a, 3), "not_detected", map[string]int64{"qwen-model": 10})
}

// qwenMidReplay writes the source and stops the replay that publishing starts after its first batch.
func qwenMidReplay(t *testing.T, body string) (string, string, NativeAccess) {
	t.Helper()
	a := qwenNativeAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	put(t, filepath.Join(root, "usage_record.jsonl"), []byte(body))
	qwenPass(root, cache, a, 0)
	qwenPass(root, cache, a, 1)
	installModelPublication(t, cache)
	if r := qwenPass(root, cache, a, 2); r.BytesRead >= int64(len(body)) {
		t.Fatal("fixture read in one batch", r.BytesRead)
	}
	return root, cache, a
}

// A rotated, truncated or replaced source restarts the replay. What it had recovered is in no
// earlier view, and may be in no later file.
func TestQwenNativeSourceChangesMidReplay(t *testing.T) {
	recovered := qwenSummary("recovered", qwenPublishedOnly, 15, now)
	added := qwenSummary("added", "qwen-model", 5, now)
	body := recovered + qwenPadding() + qwenSummary("kept", "qwen-model", 10, now)
	rotate := func(t *testing.T, path, next string) {
		if err := os.Rename(path, path+".old"); err != nil {
			t.Fatal(err)
		}
		put(t, path, []byte(next))
	}
	for _, c := range []struct {
		name         string
		change       func(t *testing.T, path string)
		availability string
		plain        int64
	}{
		{"rotated", func(t *testing.T, path string) { rotate(t, path, added) }, "ok", 15},
		{"rotated with the same session", func(t *testing.T, path string) { rotate(t, path, recovered+added) }, "ok", 15},
		{"truncated", func(t *testing.T, path string) {
			if err := os.Truncate(path, 0); err != nil {
				t.Fatal(err)
			}
		}, "ok", 10},
		{"replaced in place", func(t *testing.T, path string) { put(t, path, []byte(added)) }, "ok", 15},
		{"removed", func(t *testing.T, path string) {
			if err := os.Remove(path); err != nil {
				t.Fatal(err)
			}
		}, "not_detected", 10},
	} {
		t.Run(c.name, func(t *testing.T) {
			root, cache, a := qwenMidReplay(t, body)
			c.change(t, filepath.Join(root, "usage_record.jsonl"))
			want := map[string]int64{"qwen-model": c.plain, qwenPublishedOnly: 15}
			wantQwen(t, "changed", qwenPass(root, cache, a, 3), c.availability, want)
			wantQwen(t, "next", qwenPass(root, cache, a, 4), c.availability, want)
		})
	}
	t.Run("rotated to a source of several batches, twice", func(t *testing.T) {
		root, cache, a := qwenMidReplay(t, body)
		path := filepath.Join(root, "usage_record.jsonl")
		rotate(t, path, qwenPadding()+added)
		both := map[string]int64{"qwen-model": 10, qwenPublishedOnly: 15}
		wantQwen(t, "first rotation", qwenPass(root, cache, a, 3), "partial", both)
		rotate(t, path, qwenSummary("last", "qwen-model", 2, now))
		wantQwen(t, "second rotation", qwenPass(root, cache, a, 4), "ok", map[string]int64{"qwen-model": 12, qwenPublishedOnly: 15})
	})
}

// A session in both the last view and the abandoned replay counts once, at its latest snapshot.
func TestQwenNativeMidReplayRotationKeepsTheLatestSnapshot(t *testing.T) {
	for _, c := range []struct {
		name, body string
		want       map[string]int64
	}{
		{"the last view is later", qwenSummary("s", "qwen-model", 10, now) + qwenPadding() + qwenSummary("s", "qwen-model", 20, now),
			map[string]int64{"qwen-model": 25}},
		{"the replay is later", qwenSummary("s", "qwen-model", 10, now) + qwenSummary("s", qwenPublishedOnly, 20, now) + qwenPadding(),
			map[string]int64{"qwen-model": 5, qwenPublishedOnly: 20}},
		{"a later time wins over a larger total", qwenSummary("s", "qwen-model", 30, now.Add(-time.Hour)) + qwenSummary("s", qwenPublishedOnly, 20, now) + qwenPadding(),
			map[string]int64{"qwen-model": 5, qwenPublishedOnly: 20}},
	} {
		t.Run(c.name, func(t *testing.T) {
			root, cache, a := qwenMidReplay(t, c.body)
			path := filepath.Join(root, "usage_record.jsonl")
			if err := os.Rename(path, path+".old"); err != nil {
				t.Fatal(err)
			}
			put(t, path, []byte(qwenSummary("added", "qwen-model", 5, now)))
			wantQwen(t, "rotated", qwenPass(root, cache, a, 3), "ok", c.want)
		})
	}
}

// Keeping a recovered session must not push the stored set past the cap, which would discard it all.
func TestQwenNativeMidReplayRotationAtTheSessionCap(t *testing.T) {
	var b strings.Builder
	b.WriteString(qwenSummary("recovered", qwenPublishedOnly, 15, now))
	for i := 0; i < 20000; i++ {
		b.WriteString(qwenSummary(fmt.Sprintf("session-%05d", i), "qwen-model", 1, now))
	}
	root, cache, a := qwenMidReplay(t, b.String())
	path := filepath.Join(root, "usage_record.jsonl")
	if err := os.Rename(path, path+".old"); err != nil {
		t.Fatal(err)
	}
	put(t, path, []byte(qwenPadding()))
	full := map[string]int64{"qwen-model": 20000}
	wantQwen(t, "first rotation", qwenPass(root, cache, a, 3), "partial", full)
	// The padding staged no sessions. A second rotation cannot recover the session that did not fit.
	if err := os.Rename(path, path+".second"); err != nil {
		t.Fatal(err)
	}
	put(t, path, []byte(qwenSummary("session-00000", "qwen-model", 1, now)))
	wantQwen(t, "second rotation", qwenPass(root, cache, a, 4), "partial", full)
	wantQwen(t, "unchanged", qwenPass(root, cache, a, 5), "partial", full)
}

// Every session has its own total, so the sum shows which ones a full history kept.
func TestQwenNativeReplayAtCapacityRefusesOnlyNewSessions(t *testing.T) {
	a := qwenNativeAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	path := filepath.Join(root, "usage_record.jsonl")
	var b strings.Builder
	want := int64(0)
	for i := 1; i <= 20000; i++ {
		at := now
		if i == 1 {
			at = now.AddDate(0, 0, -35).Add(9 * time.Hour) // leaves retention before pass 5
		}
		b.WriteString(qwenSummary(fmt.Sprintf("session-%05d", i), "qwen-model", i, at))
		want += int64(i)
	}
	put(t, path, []byte(b.String()))
	qwenPass(root, cache, a, 0)
	wantQwen(t, "first read", qwenPass(root, cache, a, 1), "ok", map[string]int64{"qwen-model": want})
	// The source rotates and the release changes: a replay that meets one new session, and a
	// later snapshot of a stored one after it.
	if err := os.Rename(path, path+".old"); err != nil {
		t.Fatal(err)
	}
	put(t, path, []byte(qwenSummary("session-00002", "qwen-model", 3, now)+qwenSummary("new", "qwen-model", 1000000, now)+qwenSummary("session-00003", "qwen-model", 5, now)))
	installModelPublication(t, cache)
	want++ // session-00002 went from 2 to 3
	full := map[string]int64{"qwen-model": want}
	wantQwen(t, "replay at capacity", qwenPass(root, cache, a, 2), "not_supported_yet", full)
	r := qwenPass(root, cache, a, 3)
	wantQwen(t, "still full", r, "not_supported_yet", full)
	if r.BytesRead != 0 {
		t.Fatal("unchanged full source reread", r.BytesRead)
	}
	// session-00001 expires: the refused session and what follows it are read.
	wantQwen(t, "room", qwenPass(root, cache, a, 5), "ok", map[string]int64{"qwen-model": want - 1 + 1000000 + 2})
}

// A replay that stops at a refused session has not met what follows it in the source.
func TestQwenNativeReplayAtCapacityKeepsLaterSnapshots(t *testing.T) {
	var b strings.Builder
	want := int64(500)
	b.WriteString(qwenSummary("updated", "qwen-model", 100, now.Add(-time.Hour)))
	b.WriteString(qwenSummary("refused", qwenPublishedOnly, 15, now))
	for i := 1; i < 20000; i++ {
		b.WriteString(qwenSummary(fmt.Sprintf("session-%05d", i), "qwen-model", i, now))
		want += int64(i)
	}
	b.WriteString(qwenSummary("updated", "qwen-model", 500, now))
	root, cache, a := qwenMidReplay(t, b.String())
	wantQwen(t, "replay", qwenPass(root, cache, a, 3), "not_supported_yet", map[string]int64{"qwen-model": want})
}

// qwenUnreadable is the ways a cached publication fails to load.
var qwenUnreadable = []struct {
	name string
	file func(st *store.Store, s store.State) string
	body []byte
}{
	{"state missing", func(st *store.Store, s store.State) string { return st.StatePath() }, nil},
	{"state truncated", func(st *store.Store, s store.State) string { return st.StatePath() }, []byte("{")},
	{"manifest missing", func(st *store.Store, s store.State) string { return st.ManifestPath(s.PublicationID) }, nil},
	{"client truncated", func(st *store.Store, s store.State) string { return st.ObjectPath(s.ComponentHash) }, []byte("{")},
}

func breakPublication(t *testing.T, cache string, i int) (repair func()) {
	t.Helper()
	st := &store.Store{Dir: cache}
	state, err := st.State()
	if err != nil {
		t.Fatal(err)
	}
	path := qwenUnreadable[i].file(st, state)
	good, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if qwenUnreadable[i].body != nil {
		put(t, path, qwenUnreadable[i].body)
	}
	if ids := publication.CachedModelIDs(cache, "qwen"); ids != nil {
		t.Fatal("fixture publication still readable")
	}
	return func() { put(t, path, good) }
}

func TestQwenNativeUnreadablePublicationRemovesNothing(t *testing.T) {
	for i, c := range qwenUnreadable {
		t.Run(c.name, func(t *testing.T) {
			a := qwenNativeAccess(t)
			root, cache := t.TempDir(), t.TempDir()
			path := filepath.Join(root, "usage_record.jsonl")
			installModelPublication(t, cache)
			put(t, path, []byte(qwenSummary("one", "qwen-model", 10, now)+qwenSummary("two", qwenPublishedOnly, 15, now)))
			wantQwen(t, "published", qwenPass(root, cache, a, 0), "ok", map[string]int64{"qwen-model": 10, qwenPublishedOnly: 15})
			// Both records rotate away: the stored summaries are all that is left of them.
			if err := os.Rename(path, path+".old"); err != nil {
				t.Fatal(err)
			}
			repair := breakPublication(t, cache, i)
			if got := qwenTotals(qwenPass(root, cache, a, 1)); got[qwenPublishedOnly] != 15 || got["qwen-model"] != 10 {
				t.Fatal("no source and no publication removed history", got)
			}
			put(t, path, []byte(qwenSummary("three", "qwen-model", 5, now)))
			if got := qwenTotals(qwenPass(root, cache, a, 2)); got[qwenPublishedOnly] != 15 || got["qwen-model"] != 15 {
				t.Fatal("unreadable publication removed history or stopped the read", got)
			}
			repair()
			wantQwen(t, "readable again", qwenPass(root, cache, a, 3), "ok", map[string]int64{"qwen-model": 15, qwenPublishedOnly: 15})
		})
	}
}

// What was kept or skipped without a publication is decided once one can be read.
func TestQwenNativeReadableAgainDecidesUnvalidatedRecords(t *testing.T) {
	rotated := qwenSummary("rotated", qwenPublishedOnly, 7, now)
	setup := func(t *testing.T, first, second string, kept int64) (string, string, NativeAccess, func()) {
		a := qwenNativeAccess(t)
		root, cache := t.TempDir(), t.TempDir()
		path := filepath.Join(root, "usage_record.jsonl")
		installModelPublication(t, cache)
		put(t, path, []byte(first+rotated))
		qwenPass(root, cache, a, 0)
		repair := breakPublication(t, cache, 0)
		put(t, path, []byte(first+second))
		if got := qwenTotals(qwenPass(root, cache, a, 1)); got[qwenPublishedOnly] != kept || got["qwen-model"] != 10 {
			t.Fatal("unreadable publication", got)
		}
		return root, cache, a, repair
	}
	plain, only := qwenSummary("one", "qwen-model", 10, now), qwenSummary("two", qwenPublishedOnly, 15, now)
	t.Run("a published ID met meanwhile is counted", func(t *testing.T) {
		root, cache, a, repair := setup(t, plain, only, 7+15)
		repair()
		wantQwen(t, "readable again", qwenPass(root, cache, a, 2), "ok", map[string]int64{"qwen-model": 10, qwenPublishedOnly: 22})
	})
	t.Run("a withdrawn ID kept meanwhile is dropped", func(t *testing.T) {
		root, cache, a, _ := setup(t, only, plain, 7+15)
		withdrawModel(t, cache)
		wantQwen(t, "withdrawn", qwenPass(root, cache, a, 2), "partial", map[string]int64{"qwen-model": 10})
	})
}

// A stored view above half of the old shared limit still leaves the replay room to save each batch.
func TestQwenNativeLargeReplayAdvancesEveryBatch(t *testing.T) {
	a := qwenNativeAccess(t)
	root, cache := t.TempDir(), t.TempDir()
	var b strings.Builder
	want := map[string]int64{}
	for i := 0; i < 1000; i++ {
		models := []string{}
		for m := 0; m < 60; m++ {
			id := fmt.Sprintf("qwen-model-%02d-%s", m, strings.Repeat("x", 60))
			models = append(models, fmt.Sprintf(`%q:{"requests":1,"inputTokens":%d,"outputTokens":0,"totalTokens":%d}`, id, i+m, i+m))
			want[id] += int64(i + m)
		}
		fmt.Fprintf(&b, `{"version":1,"sessionId":"session-%04d","timestamp":%d,"models":{%s}}`+"\n", i, now.UnixMilli(), strings.Join(models, ","))
	}
	put(t, filepath.Join(root, "usage_record.jsonl"), []byte(b.String()))
	batches := (b.Len() + 4<<20 - 1) / (4 << 20)
	if batches < 3 {
		t.Fatal("fixture needs three batches", b.Len())
	}
	pass := 0
	for ; pass < batches; pass++ {
		qwenPass(root, cache, a, pass)
	}
	wantQwen(t, "first read", ReadNativeCache(cache, a, now.Add(time.Duration(pass)*2*time.Hour)), "ok", want)
	if fi, err := os.Stat(nativeCachePath(cache, a)); err != nil || fi.Size() <= 8<<20 {
		t.Fatal("fixture cache must be above 8 MiB", fi, err)
	}
	installModelPublication(t, cache)
	offset := int64(0)
	for i := 1; i < batches; i++ {
		wantQwen(t, "replay batch", qwenPass(root, cache, a, pass), "partial", want)
		pass++
		s := nativeLoad(cache, a)
		if s.Offset <= offset || !s.Replaying {
			t.Fatal("replay batch was not saved", i, s.Offset, offset, s.Replaying)
		}
		offset = s.Offset
	}
	wantQwen(t, "last replay batch", qwenPass(root, cache, a, pass), "ok", want)
}
