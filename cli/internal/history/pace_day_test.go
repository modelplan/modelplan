// SPDX-License-Identifier: MIT
package history

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

func TestPaceDayReadingsAndResets(t *testing.T) {
	cache := t.TempDir()
	start := time.Date(2026, 11, 3, 8, 0, 0, 0, time.Local)
	reset := start.Add(30 * time.Minute)
	for _, step := range []struct {
		minutes int
		used    float64
		reset   time.Time
	}{
		{0, 20, reset},
		{10, 38, reset},
		{30, 2, reset.Add(5 * time.Hour)},
		{40, 5, reset.Add(5 * time.Hour)},
		{41, 5, reset.Add(5*time.Hour + time.Second)},
	} {
		at := start.Add(time.Duration(step.minutes) * time.Minute)
		if err := Observe(cache, fiveHour("claude-code", "high", step.used, at, step.reset), at); err != nil {
			t.Fatal(err)
		}
	}
	l := mustPace(t, cache)
	if len(l.Days) != 1 || len(l.Cycles) != 2 || l.Cycles[1].Readings != 2 {
		t.Fatalf("daily and cycle counts: %+v", l)
	}
	d := l.Days[0]
	if d.Day != "2026-11-03" || !d.FirstObservedAt.Equal(start) || d.FirstUsed != 20 ||
		!d.LastObservedAt.Equal(start.Add(41*time.Minute)) || d.LastUsed != 5 ||
		!d.ResetsAt.Equal(reset.Add(5*time.Hour+time.Second)) || !d.Drop || !d.Reset || d.LongGap {
		t.Fatalf("day: %+v", d)
	}
}

func TestPaceDayEarlyDropAndSkippedDay(t *testing.T) {
	cache := t.TempDir()
	start := time.Date(2026, 11, 3, 23, 50, 0, 0, time.Local)
	reset := start.Add(6 * 24 * time.Hour)
	for i, at := range []time.Time{start, start.Add(time.Minute), start.AddDate(0, 0, 2)} {
		r := reading("claude-code", "m", "high", "", []float64{60, 10, 20}[i], at, reset)
		if err := Observe(cache, r, at); err != nil {
			t.Fatal(err)
		}
	}
	days := mustPace(t, cache).Days
	if len(days) != 2 || days[0].Day != "2026-11-03" || !days[0].Drop || days[0].Reset || days[0].LongGap ||
		days[1].Day != "2026-11-05" || !days[1].LongGap || days[1].Drop || days[1].Reset {
		t.Fatalf("days: %+v", days)
	}
}

func TestPaceDayLocalMidnight(t *testing.T) {
	cache := t.TempDir()
	start := time.Date(2026, 11, 3, 23, 59, 30, 0, time.Local)
	reset := start.Add(time.Hour)
	for _, at := range []time.Time{start, start.Add(time.Minute), start} {
		if err := Observe(cache, fiveHour("claude-code", "high", 20, at, reset), at); err != nil {
			t.Fatal(err)
		}
	}
	l := mustPace(t, cache)
	if len(l.Cycles) != 1 || l.Cycles[0].Readings != 1 || len(l.Days) != 2 ||
		l.Days[0].Day != "2026-11-03" || l.Days[1].Day != "2026-11-04" ||
		!l.Days[1].FirstObservedAt.Equal(start.Add(time.Minute)) || l.Days[1].LongGap {
		t.Fatalf("midnight: %+v", l)
	}
}

func TestPaceDayLegacyFile(t *testing.T) {
	cache := t.TempDir()
	path := PacePath(cache)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	const legacy = `{"schemaVersion":1,"since":"2026-10-14T10:00:00Z","cycles":[{"source":"claude-code","plan":"pro","kind":"five_hour","windowMinutes":300,"firstObservedAt":"2026-10-14T10:00:00Z","lastObservedAt":"2026-10-14T10:00:00Z","resetsAt":"2026-10-14T15:00:00Z","firstUsed":10,"lastUsed":10,"readings":1}]}`
	if err := os.WriteFile(path, []byte(legacy), 0600); err != nil {
		t.Fatal(err)
	}
	if l := mustPace(t, cache); len(l.Cycles) != 1 || len(l.Days) != 0 {
		t.Fatal(l)
	}
	at := now.Add(time.Minute)
	if err := Observe(cache, fiveHour("claude-code", "high", 20, at, now.Add(5*time.Hour)), at); err != nil {
		t.Fatal(err)
	}
	l := mustPace(t, cache)
	if len(l.Cycles) != 1 || l.Cycles[0].Points != 10 || len(l.Days) != 1 || l.Days[0].FirstUsed != 20 {
		t.Fatal(l)
	}
}

func TestPaceDayAccountWithdrawalAndErasure(t *testing.T) {
	paths, snapshot := historySnapshotReader(t)
	const saved = consent.ScopeCodexAccountUsageSavedLogin
	reset := now.Add(4 * time.Hour)
	window := func(used float64, at time.Time) quota.Window {
		return fiveHour("codex", "high", used, at, reset).Accounts[0].Windows[0]
	}
	snapshot("account-a", "app-server", consent.ScopeCodexRuntimeUsage, quota.ProvenanceCodexRuntime, window(10, now))
	snapshot("account-b", "app-server", consent.ScopeCodexRuntimeUsage, quota.ProvenanceCodexRuntime, window(80, now.Add(time.Minute)))
	snapshot("account-a", "oauth", saved, quota.ProvenanceSavedLogin, window(10, now.Add(90*time.Second)))
	days := mustPace(t, paths.Cache).Days
	if len(days) != 2 || days[0].SubscriptionRef != "account-a" || days[0].LastUsed != 10 ||
		days[1].SubscriptionRef != "account-b" || days[1].FirstUsed != 80 || days[1].Drop {
		t.Fatalf("mixed accounts: %+v", days)
	}
	withdrawSavedLogin(t)
	if days := mustPace(t, paths.Cache).Days; len(days) != 1 || days[0].SubscriptionRef != "account-b" {
		t.Fatalf("after withdrawal: %+v", days)
	}
	if err := quota.EraseScope(paths, saved, true); err != nil {
		t.Fatal(err)
	}
	if l, ok := loadPace(paths.Cache); !ok || len(l.Days) != 1 || l.Days[0].SubscriptionRef != "account-b" {
		t.Fatalf("on disk after scoped Forget: %+v", l)
	}
	if err := quota.ForgetTool(paths, "codex"); err != nil {
		t.Fatal(err)
	}
	if l, ok := loadPace(paths.Cache); !ok || len(l.Days) != 0 {
		t.Fatalf("on disk after tool removal: %+v", l)
	}
}

func TestPaceDayRetentionAndSize(t *testing.T) {
	start := time.Date(2026, 8, 1, 12, 0, 0, 0, time.Local)
	var l PaceLedger
	for i := 0; i < 85; i++ {
		at := start.AddDate(0, 0, i)
		for _, ref := range []string{"0123456789abcdef", "1123456789abcdef", "2123456789abcdef", "3123456789abcdef", "4123456789abcdef"} {
			for _, r := range []quota.Report{
				fiveHour("claude-code", "high", 12.5, at, at.Add(5*time.Hour)),
				reading("claude-code", "m", "high", "", 12.5, at, at.Add(7*24*time.Hour)),
			} {
				a := &r.Accounts[0]
				a.Plan = "pro"
				a.Subscription = &quota.Binding{Ref: ref, Status: "verified"}
				l.add(a, a.Windows[0])
			}
		}
		l.prune(at)
	}
	if len(l.Days) != 840 || l.Days[0].Day != "2026-08-02" {
		t.Fatalf("retained %d days, starting %s", len(l.Days), l.Days[0].Day)
	}
	b, err := json.Marshal(l.Days)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("840 daily entries take %d bytes", len(b))
	if len(b) > 2<<20 {
		t.Fatal("daily budget too small for five subscriptions")
	}
}

func TestPaceDayFileLimit(t *testing.T) {
	l := PaceLedger{SchemaVersion: 1, Since: now, Cycles: []PaceCycle{{Source: "codex"}}}
	for i := 0; i < 84; i++ {
		l.Days = append(l.Days, PaceDay{Day: now.AddDate(0, 0, i).Format(time.DateOnly), Limit: strings.Repeat("x", 40<<10)})
	}
	b, err := l.marshal()
	if err != nil || len(b)+1 > paceMaxFile {
		t.Fatalf("size %d, error %v", len(b), err)
	}
	var kept PaceLedger
	if err := json.Unmarshal(b, &kept); err != nil {
		t.Fatal(err)
	}
	if len(kept.Cycles) != 1 || len(kept.Days) == 0 || len(kept.Days) >= 84 || kept.Days[len(kept.Days)-1].Day != l.Days[83].Day {
		t.Fatalf("kept %d cycles and %d days", len(kept.Cycles), len(kept.Days))
	}
}
