// SPDX-License-Identifier: MIT
package speed

import (
	"os"
	"reflect"
	"testing"
	"time"
)

func noted(s *PerfSession, model, effort string, at time.Time) {
	s.noteRequest(request{cfg: config{model: model, effort: effort}, end: at})
}

// A session keeps each model's newest exactly dated request; a newer request that reported no effort replaces one that did.
func TestSessionKeepsEachModelsNewestRequest(t *testing.T) {
	at := time.Date(2026, 12, 1, 10, 0, 20, 0, time.UTC)
	var s PerfSession
	noted(&s, "a", "low", at)
	noted(&s, "a", "high", at.Add(20*time.Second))
	noted(&s, "a", "max", at.Add(5*time.Second))
	noted(&s, "b", "xhigh", at)
	noted(&s, "b", "", at.Add(time.Hour))
	noted(&s, "c", "low", time.Time{})
	want := []SessionRequest{{Model: "a", Effort: "high", At: at.Add(20 * time.Second), Exact: true}, {Model: "b", At: at.Add(time.Hour), Exact: true}}
	if !reflect.DeepEqual(s.LastRequests, want) {
		t.Fatalf("%+v", s.LastRequests)
	}
	for i := 0; i < 2*maxSessionRequests; i++ {
		noted(&s, string(rune('A'+i)), "low", at.Add(time.Duration(i+2)*time.Hour))
	}
	if len(s.LastRequests) != maxSessionRequests || s.LastRequests[len(s.LastRequests)-1].At.Before(at.Add(time.Duration(maxSessionRequests+2)*time.Hour)) {
		t.Fatalf("the cap keeps the newest: %+v", s.LastRequests)
	}
}

// The record ages out with the days, and an undone request (another tool's, found later) leaves none.
func TestSessionRequestAgesOutAndIsUndone(t *testing.T) {
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	old, recent := now.Add(-PerfKeep-48*time.Hour), now.Add(-time.Hour)
	l := PerfLedger{Sessions: []PerfSession{{Key: "k", Source: "codex", FirstAt: old, LastAt: recent, Days: []SessionDay{{Day: day(recent), Model: "a"}},
		LastRequests: []SessionRequest{{Model: "old", Effort: "low", At: old}, {Model: "a", Effort: "high", At: recent}}}}}
	l.prune(now)
	s := &l.Sessions[0]
	if len(s.LastRequests) != 1 || s.LastRequests[0].Model != "a" {
		t.Fatalf("%+v", s.LastRequests)
	}
	s.dropRequest(request{cfg: config{model: "a"}, end: recent})
	if len(s.LastRequests) != 1 {
		t.Fatal("another request was dropped")
	}
	s.dropRequest(request{cfg: config{model: "a", effort: "high"}, end: recent.Add(20 * time.Second)})
	if len(s.LastRequests) != 0 {
		t.Fatalf("%+v", s.LastRequests)
	}
}

func TestSessionRequestLegacyOverlapAndExactRemoval(t *testing.T) {
	minute := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	s := PerfSession{LastRequests: []SessionRequest{{Model: "a", Effort: "low", At: minute}}}
	at := minute.Add(20 * time.Second)
	noted(&s, "a", "low", at)
	s.dropRequest(request{cfg: config{model: "a", effort: "low"}, end: at.Add(time.Second)})
	if len(s.LastRequests) != 1 || s.LastRequests[0].MinuteOnly() || !s.LastRequests[0].At.Equal(at) {
		t.Fatalf("a different request must only clear potentially matching legacy evidence: %+v", s.LastRequests)
	}
	s.dropRequest(request{cfg: config{model: "a", effort: "low"}, end: at})
	if len(s.LastRequests) != 0 {
		t.Fatalf("the exact request survived undo: %+v", s.LastRequests)
	}
}

// The idle places: auto-review logs take none, and a quiet one is read once, not on every pass.
func TestReviewLogIsReadAgainOnlyWhenItChanged(t *testing.T) {
	path := t.TempDir() + "/rollout.jsonl"
	writeLines(t, path, "{}")
	stat := func() os.FileInfo {
		fi, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		return fi
	}
	var m reviewLogMemo
	first := stat()
	if m.has(path, first) {
		t.Fatal("unread")
	}
	m.add(path, first)
	if !m.has(path, first) {
		t.Fatal("read again")
	}
	writeLines(t, path, "{}")
	if m.has(path, stat()) {
		t.Fatal("a changed log was skipped")
	}
}
