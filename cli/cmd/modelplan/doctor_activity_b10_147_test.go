// SPDX-License-Identifier: MIT
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/logindex"
	"github.com/modelplan/modelplan/cli/internal/store"
)

// b10-owner-147: the owner's diagnostics export could not say why a working tool's ring stood still.
// The app-server's activity observer now records each adapted tool's chain in fixed words (whether its
// log is watched, how many recent logs, how many turns in flight are bound to an account or not) and
// `doctor readers` prints it from the cache. The replay: Codex is working on a session no account is
// bound to, ZCode is working with no verified reading of its account (ZCode's sign-in keeps no
// reference, D369), and Claude Code is not allowed.
func TestB10Owner147DoctorReportsTheActivityChain(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_CACHE", t.TempDir())
	t.Setenv("MODELPLAN_HISTORY", "")
	t.Setenv("CODEX_HOME", "")
	home, _ := os.UserHomeDir()
	now := time.Now().UTC()
	if _, err := consent.EnsureStore(consent.Path()); err != nil {
		t.Fatal(err)
	}
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		if err := consent.Set(s, "codex", true, "native:codex", "native", now.Add(-time.Hour)); err != nil {
			return err
		}
		s.RequireConsent = true
		s.Scopes[consent.ScopeCodexLocalHistory] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		s.Scopes[consent.ScopeZaiLocalHistory] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	stamp := func(d time.Duration) string { return now.Add(d).Format(time.RFC3339Nano) }
	rollout := filepath.Join(home, ".codex", "sessions", now.Format("2006/01/02"), "rollout-x.jsonl")
	zlog := filepath.Join(home, ".zcode", "cli", "log", "zcode-"+now.Format("2006-01-02")+".jsonl")
	for path, body := range map[string]string{
		rollout: fmt.Sprintf("{\"timestamp\":%q,\"type\":\"event_msg\",\"payload\":{\"type\":\"task_started\"}}\n{\"timestamp\":%q,\"type\":\"response_item\",\"payload\":{\"type\":\"custom_tool_call\"}}\n", stamp(-20*time.Second), stamp(-10*time.Second)),
		zlog:    fmt.Sprintf("{\"timestamp\":%q,\"event\":\"turn.started\",\"message\":\"m\",\"sessionId\":\"s\",\"turnId\":\"t\"}\n", stamp(-10*time.Second)),
	} {
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	var out, stderr bytes.Buffer
	if code := run([]string{"doctor", "readers", "--json"}, nil, &out, &stderr); code != 0 || strings.Contains(out.String(), "activity") {
		t.Fatal("no observation yet, no activity section", code, stderr.String(), out.String())
	}
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	observe := appActivityClock(st.Dir, time.Now, nil)
	if got := observe(context.Background(), consent.Capture(), logindex.Ticket{}, time.Now()); len(got) != 0 {
		t.Fatalf("an unbound turn reached the rows: %+v", got)
	}
	out.Reset()
	if code := run([]string{"doctor", "readers", "--json"}, nil, &out, &stderr); code != 0 {
		t.Fatal(code, stderr.String())
	}
	var report struct {
		Activity []activityDiagnostic `json:"activity"`
	}
	if err := json.Unmarshal(out.Bytes(), &report); err != nil {
		t.Fatal(err)
	}
	want := []activityDiagnostic{
		{Tool: "claude", Watched: "no_consent"},
		{Tool: "codex", Watched: "yes", Logs: 1, Unbound: 1},
		{Tool: "zai", Watched: "no_account"},
	}
	for i := range report.Activity {
		if !strings.HasSuffix(report.Activity[i].Last, "s") {
			t.Fatalf("no age: %+v", report.Activity[i])
		}
		report.Activity[i].Last = ""
	}
	if fmt.Sprint(report.Activity) != fmt.Sprint(want) {
		t.Fatalf("activity chain:\n got %+v\nwant %+v", report.Activity, want)
	}
	out.Reset()
	if code := run([]string{"doctor", "readers"}, nil, &out, &stderr); code != 0 {
		t.Fatal(code, stderr.String())
	}
	if !strings.Contains(out.String(), "activity codex  watched=yes  logs=1  working=0  unbound=1  last=") || strings.Contains(out.String(), home) {
		t.Fatalf("text output:\n%s", out.String())
	}
}

// Review PRIV-1 (#1605): the activity cache is not trusted. Rows whose words are not the fixed ones or
// whose counts are not whole non-negative numbers are dropped whole; nothing of them reaches the text or
// JSON output, and a file over the size bound is not read.
func TestB10Owner147DoctorActivityRejectsUntrustedRows(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_CACHE", t.TempDir())
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	path := activityDiagnosticsFile(st.Dir)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	at := time.Now().UTC().Add(-3 * time.Second).Format(time.RFC3339)
	valid := `{"tool":"codex","watched":"yes","logs":1,"working":1,"unbound":0}`
	for name, rows := range map[string]string{
		"private words and bad ranges": `{"tool":"syntheticproject","watched":"yes","logs":1,"working":0,"unbound":0},
			{"tool":"zai","watched":"syntheticaccount","logs":0,"working":0,"unbound":0},
			{"tool":"claude","watched":"yes","logs":-2,"working":0,"unbound":0},
			{"tool":"claude","watched":"yes","logs":1,"working":0,"unbound":99999999}`,
		"a count of the wrong type": `{"tool":"claude","watched":"yes","logs":1,"working":"syntheticname","unbound":0}`,
		// Review round 2 PRIV-1: a quoted number is not a count either.
		"a quoted count": `{"tool":"claude","watched":"yes","logs":"7","working":0,"unbound":0}`,
	} {
		body := fmt.Sprintf(`{"at":%q,"tools":[%s,%s]}`, at, valid, rows)
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		var out, stderr bytes.Buffer
		for _, args := range [][]string{{"doctor", "readers", "--json"}, {"doctor", "readers"}} {
			out.Reset()
			if code := run(args, nil, &out, &stderr); code != 0 {
				t.Fatal(code, stderr.String())
			}
			for _, private := range []string{"syntheticproject", "syntheticaccount", "syntheticname", "-2", "99999999", "activity claude", "\"tool\": \"claude\""} {
				if strings.Contains(out.String(), private) {
					t.Fatalf("%s %v: %q reached the output:\n%s", name, args, private, out.String())
				}
			}
			if !strings.Contains(out.String(), "codex") || !strings.Contains(out.String(), "working") {
				t.Fatalf("%s %v: the valid row was dropped:\n%s", name, args, out.String())
			}
		}
	}
	body := fmt.Sprintf(`{"at":%q,"tools":[%s]}`, at, valid)
	// Over the bound: nothing is read.
	if err := os.WriteFile(path, append([]byte(body), bytes.Repeat([]byte(" "), 70<<10)...), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := doctorActivity(st.Dir, time.Now().UTC()); got != nil {
		t.Fatalf("an oversized file was read: %+v", got)
	}
}

// Review follow-up (#1605): with recording off the observer persists "off", so an older "yes" view
// does not stand.
func TestB10Owner147RecordingOffIsPersisted(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_CACHE", t.TempDir())
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	if err := writeActivityDiagnostics(st.Dir, []activityDiagnostic{{Tool: "codex", Watched: "yes", Logs: 1}}, time.Now()); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MODELPLAN_HISTORY", "off")
	observe := appActivityClock(st.Dir, time.Now, nil)
	observe(context.Background(), consent.Capture(), logindex.Ticket{}, time.Now())
	for _, d := range doctorActivity(st.Dir, time.Now().UTC()) {
		if d.Watched != "off" {
			t.Fatalf("recording is off but the report says %+v", d)
		}
	}
}
