// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
	"time"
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
