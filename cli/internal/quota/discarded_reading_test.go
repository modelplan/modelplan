package quota

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// refuseClaudePublish makes the Claude grant's fenced publish report that consent changed, as it does
// when a grant raises the consent generation while a default reading made under the old one is in flight.
func refuseClaudePublish(p Paths, refuse *atomic.Bool) {
	g := p.ReaderAccess.Grants["claude"]
	g.Publish = func(write func() error) error {
		if refuse.Load() {
			return consent.ErrChanged
		}
		return write()
	}
	p.ReaderAccess.Grants["claude"] = g
}

func countUsage(paths []string) int {
	n := 0
	for _, path := range paths {
		if path == "/api/oauth/usage" {
			n++
		}
	}
	return n
}

// Invariant: a reading that was thrown away because consent changed leaves no wait behind for the next one.
// The order of the claude-file journey: the default reading starts under generation 0, the grant raises the
// generation, the publish is refused; the next request reads at once.
func TestDiscardedClaudeReadingLeavesNoWait(t *testing.T) {
	p := claudeTestPaths(t)
	status, paths := 200, []string{}
	claudeTestServer(t, &status, &paths)
	var refuse atomic.Bool
	refuse.Store(true)
	refuseClaudePublish(p, &refuse)
	ctx := context.Background()
	if err := refreshManaged(ctx, p, "claude", claudeTestNow); !errors.Is(err, consent.ErrChanged) && (err == nil || !strings.Contains(err.Error(), "consent changed")) {
		t.Fatalf("first reading was not refused: %v", err)
	}
	if got := countUsage(paths); got != 1 {
		t.Fatalf("usage requests after the first reading: %d", got)
	}
	refuse.Store(false)
	if err := refreshManaged(ctx, p, "claude", claudeTestNow); err != nil {
		t.Fatalf("next request: %v", err)
	}
	if got := countUsage(paths); got != 2 {
		t.Fatalf("the next request did not read at once: %d usage requests", got)
	}
	if s, err := loadReaderState(p.Cache, "claude"); err != nil || len(s.Entries) != 1 {
		t.Fatalf("reading not published: %v %+v", err, s)
	}
}

// Limit: one early retry per discarded reading. Consent flipping back and forth must not cause a burst.
func TestDiscardedClaudeReadingRetriesOnce(t *testing.T) {
	p := claudeTestPaths(t)
	status, paths := 200, []string{}
	claudeTestServer(t, &status, &paths)
	var refuse atomic.Bool
	refuse.Store(true)
	refuseClaudePublish(p, &refuse)
	for i := 0; i < 6; i++ {
		_ = refreshManaged(context.Background(), p, "claude", claudeTestNow)
	}
	if got := countUsage(paths); got != 2 {
		t.Fatalf("6 consent changes in a row sent %d usage requests, want 2 (the read and one early retry)", got)
	}
	// After the floor the next discard may give its reservation back again.
	later := claudeTestNow.Add(6 * time.Minute)
	_ = refreshManaged(context.Background(), p, "claude", later)
	_ = refreshManaged(context.Background(), p, "claude", later)
	if got := countUsage(paths); got != 4 {
		t.Fatalf("after the floor: %d usage requests, want 4", got)
	}
}

// Limit: a wait the provider asked for stays, and so does the wait after a real failure.
func TestDiscardedClaudeReadingKeepsProviderWait(t *testing.T) {
	p := claudeTestPaths(t)
	status, paths := 429, []string{}
	claudeTestServer(t, &status, &paths)
	var refuse atomic.Bool
	refuse.Store(true)
	refuseClaudePublish(p, &refuse)
	_ = refreshManaged(context.Background(), p, "claude", claudeTestNow)
	refuse.Store(false)
	_ = refreshManaged(context.Background(), p, "claude", claudeTestNow)
	if got := countUsage(paths); got != 1 {
		t.Fatalf("a 429 reading that was discarded was retried at once: %d usage requests", got)
	}
}

// A key corrected while its reading was in flight drops that reading; the reservation it made goes with it.
func TestDroppedKeyReadingLeavesNoWait(t *testing.T) {
	isolateHome(t)
	var requests atomic.Int32
	arrived, release := make(chan struct{}, 4), make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		arrived <- struct{}{}
		<-release
		w.Write([]byte(zaiOKBody))
	}))
	t.Cleanup(srv.Close)
	useClient(t, srv, "api.z.ai")
	p := nativePaths(t)
	if err := SetManualKey(p.Cache, "zai", fakeZaiKey, "global"); err != nil {
		t.Fatal(err)
	}
	if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: "zai", Backend: BackendNative, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	now := time.Now().Add(time.Hour)
	done := make(chan error, 1)
	go func() { done <- RefreshNative(context.Background(), p, now) }()
	select {
	case <-arrived:
	case <-time.After(10 * time.Second):
		t.Fatal("refresh did not start")
	}
	if err := SetManualKey(p.Cache, "zai", "replacement-key", "global"); err != nil {
		close(release)
		t.Fatal(err)
	}
	close(release)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if err := RefreshNative(context.Background(), p, now); err != nil {
		t.Fatal(err)
	}
	if got := requests.Load(); got != 2 {
		t.Fatalf("the corrected key waited for the dropped reading's reservation: %d requests, want 2", got)
	}
}
