// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

func TestD726_AntigravityBucketShapes(t *testing.T) {
	sessionReset, weeklyReset := now.Add(time.Hour), now.Add(24*time.Hour)
	response := fmt.Sprintf(`{"groups":[{"displayName":"Gemini","buckets":[
		{"window":"session","remainingFraction":0.25,"resetTime":%d},
		{"window":"weekly","remainingFraction":0.75,"resetTime":%d}
	]},{"displayName":"Claude/GPT","buckets":[
		{"window":"session","disabled":true,"remainingFraction":0.8},
		{"window":"weekly","remaining":{"case":"unrecognised","value":0.8}}
	]}]}`, sessionReset.Unix(), weeklyReset.UnixMilli())
	entry := parseAntigravitySummary([]byte(response), now)
	if entry.Status != "ok" || len(entry.Windows) != 4 {
		t.Fatalf("measured and present unavailable buckets must have distinct rows: %+v", entry.Windows)
	}
	for i, want := range []time.Time{sessionReset, weeklyReset} {
		if got := entry.Windows[i].ResetsAt; got == nil || !got.Equal(want) {
			t.Errorf("reset %d: got %v, want %v", i, got, want)
		}
	}
	for _, w := range entry.Windows[2:] {
		if w.UsedPercent != nil {
			t.Errorf("unknown or disabled bucket reported a percentage: %+v", w)
		}
	}
}

func TestD726_AntigravityOnlyReadsCandidateArguments(t *testing.T) {
	old := antigravityCommand
	t.Cleanup(func() { antigravityCommand = old })
	var calls []string
	uid := os.Getuid()
	antigravityCommand = func(_ context.Context, bin string, args ...string) ([]byte, error) {
		if bin != "/bin/ps" {
			return nil, nil
		}
		calls = append(calls, strings.Join(args, " "))
		if args[0] == "-u" {
			return []byte(fmt.Sprintf("42 %d language_server_linux_x64\n43 %d unrelated\n44 %d language_server_wide\n", uid, uid, uid+1)), nil
		}
		if args[0] == "-p" && args[1] == "42" {
			return []byte(fmt.Sprintf("42 %d language_server_linux_x64 language_server_linux_x64 --app_data_dir antigravity --extension_server_port 15200 --csrf_token synthetic-abcdefgh\n", uid)), nil
		}
		return nil, nil
	}
	fetchAntigravityQuota(context.Background(), nil, now, false)
	if len(calls) < 2 || !strings.HasSuffix(calls[0], "pid=,uid=,comm=") ||
		!slices.Contains(calls[1:], "-p 42 -o pid=,uid=,comm=,args=") {
		t.Fatalf("expected metadata followed by arguments for the candidate only: %v", calls)
	}
	for _, call := range calls[1:] {
		if !strings.HasPrefix(call, "-p 42 ") {
			t.Fatalf("requested arguments from an unrelated process: %v", calls)
		}
	}
}

func TestD726_AntigravityDiscoveryAcceptsAppProcessCandidate(t *testing.T) {
	old := antigravityCommand
	t.Cleanup(func() { antigravityCommand = old })
	uid := os.Getuid()
	var calls []string
	antigravityCommand = func(_ context.Context, bin string, args ...string) ([]byte, error) {
		if bin != "/bin/ps" {
			return nil, nil
		}
		calls = append(calls, strings.Join(args, " "))
		if args[0] == "-u" {
			return []byte(fmt.Sprintf("12 %d Antigravity\n13 %d unrelated\n", uid, uid)), nil
		}
		if args[0] == "-p" && args[1] == "12" {
			return []byte(fmt.Sprintf("12 %d Antigravity /Users/x/Downloads/Antigravity.app/Contents/MacOS/language_server --app_data_dir antigravity --extension_server_port 4242 --csrf_token tok-123\n", uid)), nil
		}
		return nil, nil
	}
	got := discoverAntigravityServers(context.Background())
	if len(got) != 1 || got[0].PID != 12 || got[0].Port != 4242 {
		t.Fatalf("app process candidate did not discover its language server: %+v", got)
	}
	if len(calls) != 2 || calls[1] != "-p 12 -o pid=,uid=,comm=,args=" {
		t.Fatalf("arguments must be requested only for the app-name candidate: %v", calls)
	}
}

func TestD726_AntigravityDiscoveryLogsUnmatchedMetadataSafely(t *testing.T) {
	old := antigravityCommand
	t.Cleanup(func() { antigravityCommand = old })
	uid := os.Getuid()
	var calls []string
	antigravityCommand = func(_ context.Context, bin string, args ...string) ([]byte, error) {
		if bin != "/bin/ps" {
			return nil, nil
		}
		calls = append(calls, strings.Join(args, " "))
		if args[0] == "-u" {
			return []byte(fmt.Sprintf("12 %d Antigravity\n13 %d Antigravity_Helper\n14 %d unrelated\n", uid, uid, uid)), nil
		}
		if args[0] == "-p" && args[1] == "12" {
			return []byte(fmt.Sprintf("12 %d Antigravity /Applications/Antigravity.app/language_server --app_data_dir antigravity --extension_server_port 4242 --csrf_token SECRET_TOKEN\n", uid)), nil
		}
		return nil, nil
	}
	t.Setenv("MODELPLAN_DEBUG", "1")
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	oldErr := os.Stderr
	os.Stderr = w
	got := discoverAntigravityServers(context.Background())
	_ = w.Close()
	os.Stderr = oldErr
	debug, err := io.ReadAll(r)
	_ = r.Close()
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].PID != 12 || len(calls) != 2 || calls[1] != "-p 12 -o pid=,uid=,comm=,args=" {
		t.Fatalf("unmatched process arguments were read or valid candidate lost: servers=%+v calls=%v", got, calls)
	}
	if !strings.Contains(string(debug), "pid=13") || strings.Contains(string(debug), "Antigravity_Helper") || strings.Contains(string(debug), "SECRET_TOKEN") {
		t.Fatalf("unmatched metadata diagnostic was missing or disclosed process details: %q", debug)
	}
}

func TestD726_AntigravityResetRejectsInvalidBoundaries(t *testing.T) {
	wantSeconds := time.Unix(1_700_000_000, 0).UTC()
	wantMillis := time.UnixMilli(1_700_000_000_000).UTC()
	for _, tc := range []struct {
		name string
		raw  string
		want *time.Time
	}{
		{name: "seconds", raw: `1700000000`, want: &wantSeconds},
		{name: "milliseconds", raw: `1700000000000`, want: &wantMillis},
		{name: "zero", raw: `0`},
		{name: "negative", raw: `-1`},
		{name: "beyond max", raw: `8640000000000001`},
		{name: "numeric string", raw: `"1700000000000"`},
		{name: "null", raw: `null`},
		{name: "object", raw: `{}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := antigravityReset(json.RawMessage(tc.raw))
			if (got == nil) != (tc.want == nil) || got != nil && !got.Equal(*tc.want) {
				t.Fatalf("antigravityReset(%s) = %v, want %v", tc.raw, got, tc.want)
			}
		})
	}
}

func TestD726_AntigravityDisabledWindowReachesRowsWithoutMeter(t *testing.T) {
	at := now.UTC()
	reset := at.Add(time.Hour)
	remaining := 75.0
	account := Account{Source: "native:antigravity", Plan: "pro", Via: "native", ObservedAt: at,
		Windows: []Window{
			{Kind: "five_hour", WindowMinutes: 300, ResetMode: "fixed", ResetsAt: &reset, ObservedAt: at, antigravityDisabled: true},
			{Kind: "weekly", WindowMinutes: 7 * 24 * 60, ResetMode: "fixed", ResetsAt: &reset, ObservedAt: at, RemainingPercent: &remaining},
		}}
	in := rows.Input{Now: at, ConsentGeneration: 1, Consents: []rows.ConsentRecord{{ToolID: "antigravity", Generation: 1, State: rows.ConsentAllowed}}}
	AppendReportRows(&in, Report{Accounts: []Account{account}}, false)
	out := rows.Build(in)
	for _, row := range out.Rows {
		if row.ID == "antigravity" {
			if len(row.Accounts) != 1 || len(row.Accounts[0].Windows) != 2 {
				t.Fatalf("unknown bucket must stay visible without a meter: %+v", row.Accounts)
			}
			seenUnknown := false
			for _, window := range row.Accounts[0].Windows {
				if window.Role == rows.RoleSession && window.RemainingPercent == nil {
					seenUnknown = true
				}
			}
			if !seenUnknown {
				t.Fatalf("disabled bucket row was dropped or got a meter: %+v", row.Accounts[0].Windows)
			}
			return
		}
	}
	t.Fatalf("Antigravity account row disappeared: %+v", out.Rows)
}

func TestD726_AntigravityDisabledBucketDoesNotKeepItsOldValue(t *testing.T) {
	isolateHome(t)
	h := newHubFixture(t, true)
	h.summary = antigravitySummaryFixture
	cache := t.TempDir()
	if got := collectAntigravity(context.Background(), nil, cache, now); got.Status != "ok" || len(got.Windows) != 4 {
		t.Fatal(got)
	}
	h.summary = `{"groups":[{"displayName":"Gemini","buckets":[{"window":"session","disabled":true},{"window":"weekly"}]}]}`
	at := now.Add(10 * time.Minute)
	result := collectAntigravity(context.Background(), nil, cache, at)
	if result.Status != "ok" || len(result.Windows) != 4 {
		t.Fatal(result)
	}
	for _, w := range result.Windows {
		if w.Limit == "" && w.Kind == "five_hour" {
			if w.UsedPercent != nil || !w.ObservedAt.Equal(at) {
				t.Fatalf("disabled bucket retained an old measured value: %+v", w)
			}
			continue
		}
		if w.UsedPercent == nil || !w.ObservedAt.Equal(now) {
			t.Errorf("missing or unknown bucket lost its old observation: %+v", w)
		}
	}
}
