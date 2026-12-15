package quota

import (
	"context"
	"fmt"
	"math/rand"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

// b8-owner-60: two language servers answering with different readings used to take turns by arrival time, so one
// weekly 100% showed as the weekly row, the extra row or nothing between reads. The best-ranked reading wins.
func TestAntigravityRankedServerWinsWhateverAnswersFirst(t *testing.T) {
	isolateHome(t)
	slow, _ := antigravityTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(150 * time.Millisecond)
		_, _ = w.Write([]byte(antigravityFixture))
	})
	fast, _ := antigravityTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(strings.ReplaceAll(antigravityFixture, `"remainingFraction":0.25`, `"remainingFraction":0.5`)))
	})
	old := antigravityCommand
	t.Cleanup(func() { antigravityCommand = old })
	line := func(pid int, s AntigravityServer, app string) string {
		return fmt.Sprintf("%d %d language_server language_server --app_data_dir %s --csrf_token tok-%d --extension_server_port %d\n", pid, os.Getuid(), app, pid, s.Port)
	}
	var first []string
	for i := 0; i < 12; i++ {
		lines := []string{line(300, fast, "antigravity-ide"), line(200, slow, "antigravity")}
		if i%2 == 1 {
			lines[0], lines[1] = lines[1], lines[0]
		}
		raw := []byte(strings.Join(lines, ""))
		antigravityCommand = func(context.Context, string, ...string) ([]byte, error) { return raw, nil }
		e := fetchAntigravity(t.Context(), nil, "", "", now)
		if e.Status != "ok" || len(e.Windows) != 2 {
			t.Fatalf("read %d: %+v", i, e)
		}
		var got []string
		for _, w := range e.Windows {
			got = append(got, fmt.Sprintf("%s %s %.0f", w.Limit, w.Kind, *w.UsedPercent))
		}
		if !strings.Contains(strings.Join(got, ","), "MODEL_CLAUDE weekly") && !strings.Contains(strings.Join(got, ","), "MODEL_CLAUDE unknown 75") {
			t.Fatalf("read %d: the lower-pid server's reading must win: %v", i, got)
		}
		if i == 0 {
			first = got
		} else if strings.Join(got, ",") != strings.Join(first, ",") {
			t.Fatalf("read %d differs: %v vs %v", i, got, first)
		}
	}
}

// The same payload read 100 times, and with its ranked groups in any order, lists the same windows, and the
// account-level Gemini weekly pool is the unlabelled weekly row.
func TestAntigravitySummaryIsDeterministicAndWeeklyIsWeekly(t *testing.T) {
	groups := []string{
		`{"displayName":"Claude and GPT models","buckets":[{"bucketId":"3p-weekly","displayName":"Weekly Limit","remaining":{"remainingFraction":0.64},"resetTime":"2026-10-20T00:39:54Z"},{"bucketId":"3p-5h","displayName":"Five Hour Limit","remaining":{"remainingFraction":0.73},"resetTime":"2026-10-14T12:52:10Z"}]}`,
		`{"displayName":"Gemini Models","buckets":[{"bucketId":"gemini-weekly","displayName":"Weekly Limit","remaining":{"remainingFraction":1},"resetTime":"2026-10-20T00:39:54Z"},{"bucketId":"gemini-5h","displayName":"Five Hour Limit","remainingFraction":0.91,"resetTime":"2026-10-14T12:52:10Z"}]}`,
		`{"displayName":"Gemini 4 Argon","buckets":[{"bucketId":"g4-weekly","displayName":"Weekly Limit","remainingFraction":0.5,"resetTime":"2026-10-20T00:39:54Z"}]}`,
	}
	at := time.Date(2026, 10, 14, 10, 0, 0, 0, time.UTC)
	render := func(order []int) string {
		var parts []string
		for _, i := range order {
			parts = append(parts, groups[i])
		}
		e := parseAntigravitySummary([]byte(`{"response":{"groups":[`+strings.Join(parts, ",")+`]}}`), at)
		var got []string
		for _, w := range e.Windows {
			got = append(got, fmt.Sprintf("%q %s %.0f", w.Limit, w.Kind, *w.UsedPercent))
		}
		return strings.Join(got, ",")
	}
	want := render([]int{0, 1, 2})
	if !strings.HasPrefix(want, `"" five_hour 9,"" weekly 0,`) {
		t.Fatalf("Gemini weekly is the unlabelled weekly row first: %s", want)
	}
	rng := rand.New(rand.NewSource(60))
	for i := 0; i < 100; i++ {
		if got := render(rng.Perm(3)); got != want {
			t.Fatalf("read %d: %s != %s", i, got, want)
		}
	}
}

func TestAntigravityProcessKindFollowsTokenMonitor(t *testing.T) {
	for line, want := range map[string]string{
		"1 u language_server language_server --app_data_dir antigravity-ide --csrf_token x":                   "ide",
		"1 u /Applications/Antigravity IDE.app/Contents/x/language_server --app_data_dir antigravity":         "ide",
		"1 u /Applications/Antigravity.app/Contents/Resources/bin/language_server --app_data_dir antigravity": "app",
	} {
		if got := antigravityProcessKind(line); got != want {
			t.Errorf("%q: %s, want %s", line, got, want)
		}
	}
}

// ghsol-1386-8: a listening-but-hung Antigravity.app server must not use up the refresh budget the IDE server needs.
func TestAntigravityHungAppServerLeavesBudgetForIDE(t *testing.T) {
	isolateHome(t)
	release := make(chan struct{})
	hung, _ := antigravityTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
		case <-release:
		}
	})
	ide, _ := antigravityTestServer(t, func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(antigravityFixture)) })
	t.Cleanup(func() { close(release) })
	raw := []byte(fmt.Sprintf("200 %d language_server language_server --app_data_dir antigravity --csrf_token tok-a --extension_server_port %d\n300 %d language_server language_server --app_data_dir antigravity-ide --csrf_token tok-b --extension_server_port %d\n", os.Getuid(), hung.Port, os.Getuid(), ide.Port))
	old := antigravityCommand
	t.Cleanup(func() { antigravityCommand = old })
	antigravityCommand = func(context.Context, string, ...string) ([]byte, error) { return raw, nil }
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	start := time.Now()
	e := fetchAntigravity(ctx, nil, "", "", now)
	if e.Status != "ok" || len(e.Windows) != 2 || time.Since(start) > 3*time.Second {
		t.Fatalf("%v %+v", time.Since(start), e)
	}
}
