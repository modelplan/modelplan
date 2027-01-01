// SPDX-License-Identifier: MIT
package appserver

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// livePerf is a view over two running sessions of one account, each with one answer of the last minute.
func livePerf(t *testing.T, now time.Time, ref string) speed.PerfView {
	t.Helper()
	sample := func(ago time.Duration, out, ms int) map[string]any {
		return map[string]any{"at": now.Add(-ago), "out": out, "genMs": ms, "eligible": true, "ref": ref}
	}
	session := func(key string, samples ...map[string]any) map[string]any {
		return map[string]any{"key": key, "source": "codex", "model": "m", "subscriptionRef": ref, "lastAt": now.Add(-time.Second), "running": true, "samples": samples}
	}
	raw, err := json.Marshal(map[string]any{"live": []any{session("a", sample(2*time.Second, 300, 1000)), session("b", sample(30*time.Second, 100, 9000))}})
	if err != nil {
		t.Fatal(err)
	}
	var ledger speed.PerfLedger
	if err := json.Unmarshal(raw, &ledger); err != nil {
		t.Fatal(err)
	}
	return speed.PerfView{OK: true, Recording: true, Now: now, Ledger: ledger}
}

// #4254: an account has one speed over its sessions' answers of the last minute, and the time it next changes.
func TestAccountLiveSpeedIsOnePooledValue(t *testing.T) {
	now := time.Date(2026, 12, 31, 12, 0, 0, 0, time.UTC)
	ref, quiet := "0123456789abcdef", "fedcba9876543210"
	projection := rows.Projection{Rows: []rows.Row{{ID: "codex", Accounts: []rows.Account{
		{SubscriptionRef: &ref, ValueState: rows.ValueStateCurrent},
		{SubscriptionRef: &quiet, ValueState: rows.ValueStateCurrent},
	}}}}
	perf := livePerf(t, now, ref)
	attachLiveSpeeds(&projection, perf)
	got := projection.Rows[0].Accounts[0].LiveSpeed
	// 400 tokens over 10 s of generating, never 300 + 11.
	if got == nil || got.State != rows.LiveSpeedMeasured || *got.TokensPerSecond != 40 || got.Short.EN != "40 t/s" || got.UsualTokensPerSecond != nil || !got.MeasuredAt.Equal(now.Add(-2*time.Second)) {
		t.Fatalf("account: %+v", got)
	}
	if projection.Rows[0].Accounts[1].LiveSpeed != nil {
		t.Fatal("an account no session names has no measurement")
	}
	// The older answer leaves the last minute 30 s on.
	if next := nextLiveSpeedDeadline(perf, now); !next.Equal(now.Add(30 * time.Second)) {
		t.Fatalf("next change: %v", next.Sub(now))
	}
	projection.Rows[0].Accounts[0].ValueState, projection.Rows[0].Accounts[0].LiveSpeed = rows.ValueStateRetained, nil
	attachLiveSpeeds(&projection, perf)
	if projection.Rows[0].Accounts[0].LiveSpeed != nil {
		t.Fatal("a retained account got a live speed")
	}
}

type deadlineRecorder struct {
	Backend
	armed time.Time
}

func (r *deadlineRecorder) armAccountTodayDeadline(at time.Time) { r.armed = at }

func TestLiveSpeedDeadlineArmsForItsSubscriber(t *testing.T) {
	today := time.Date(2026, 12, 31, 12, 0, 0, 0, time.UTC)
	view := View{accountTodayDeadline: today, liveSpeedDeadline: today.Add(-time.Minute)}
	for _, c := range []struct {
		capabilities []string
		want         time.Time
	}{
		{nil, time.Time{}},
		{[]string{CapabilityAccountTodayV1}, today},
		{[]string{CapabilityLiveSpeedV1}, view.liveSpeedDeadline},
		{[]string{CapabilityAccountTodayV1, CapabilityLiveSpeedV1}, view.liveSpeedDeadline},
	} {
		backend := &deadlineRecorder{}
		s := &Server{backend: backend, clientCapabilities: map[string]bool{}}
		for _, name := range c.capabilities {
			s.clientCapabilities[name] = true
		}
		s.armAccountTodayDeadline(view)
		if !backend.armed.Equal(c.want) {
			t.Fatalf("%v: armed %v", c.capabilities, backend.armed)
		}
	}
}
