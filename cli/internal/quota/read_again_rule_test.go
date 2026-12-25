// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// The rule of #3219 on its own; read_again_journey_test.go drives it for each tool.
func TestReadAgainRule(t *testing.T) {
	last := now
	next, floor := last.Add(30*time.Minute), last.Add(readerFloor)
	hold := last.Add(time.Hour)
	for _, c := range []struct {
		name         string
		next, last   time.Time
		code         string
		returned     time.Time
		signIn       bool
		server       *time.Time
		auto, manual time.Time
	}{
		{"nothing happened", next, last, "network", time.Time{}, false, nil, next, floor},
		{"the network returned", next, last, "network", last.Add(time.Second), false, nil, floor, floor},
		{"after a timeout", next, last, "timeout", last.Add(time.Second), false, nil, floor, floor},
		{"the network returned before the attempt", next, last, "network", last, false, nil, next, floor},
		{"another failure", next, last, "http_5xx", last.Add(time.Second), false, nil, next, floor},
		{"after a good read", next, last, "", last.Add(time.Second), false, nil, next, floor},
		{"a new sign-in", next, last, "login_expired", time.Time{}, true, nil, floor, floor},
		{"a Retry-After outlasts everything", next, last, "network", last.Add(time.Second), true, &hold, hold, hold},
		{"a wait shorter than the floor", last.Add(time.Minute), last, "network", last.Add(time.Second), true, nil, last.Add(time.Minute), last.Add(time.Minute)},
		{"an attempt without a time", next, time.Time{}, "network", last.Add(time.Second), true, nil, next, next},
	} {
		d := Paths{NetworkReturnedAt: c.returned}.readAgain(c.next, c.last, c.code, c.signIn, c.server)
		if !d.auto.Equal(c.auto) || !d.manual.Equal(c.manual) {
			t.Errorf("%s: automatic %v, requested %v after the attempt; want %v, %v", c.name, d.auto.Sub(last), d.manual.Sub(last), c.auto.Sub(last), c.manual.Sub(last))
		}
	}
}

// A key reader without a journey of its own follows the same rule: OpenCode Go with a key pasted in ModelPlan.
func TestReadAgainKeyReader(t *testing.T) {
	isolateHome(t)
	p := schedulePaths(t, consent.ScopeOpenCodeGoAccountUsageAPIKey)
	if err := SetManualKey(p.Cache, "opencodego", fakeGoKey, ""); err != nil {
		t.Fatal(err)
	}
	ctx, err := startReaderAttempt(context.Background(), p.Cache, "opencodego", "", now, now.Add(readerFloor))
	if err != nil {
		t.Fatal(err)
	}
	if err := finishReaderAttempt(ctx, p.Cache, "opencodego", "network", now.Add(nativeRetryAfter)); err != nil {
		t.Fatal(err)
	}
	read := codexbarEntry{Provider: "opencodego", ErrorCode: "network", ManualKeyGeneration: manualKeyGenerations(p.Cache)["opencodego"]}
	want := func(step string, wait time.Duration) {
		t.Helper()
		d, err := legacyRefreshDeadlines(p, "opencodego", read)
		if err != nil || !d.auto.Equal(now.Add(wait)) || !d.manual.Equal(now.Add(readerFloor)) {
			t.Fatalf("%s: automatic %v, requested %v (%v), want %v and the floor", step, d.auto.Sub(now), d.manual.Sub(now), err, wait)
		}
	}
	want("no signal", nativeRetryAfter)
	p.NetworkReturnedAt = now.Add(time.Minute)
	want("the network returned", readerFloor)
	p.NetworkReturnedAt = time.Time{}
	if err := SetManualKey(p.Cache, "opencodego", fakeGoKey+"b", ""); err != nil {
		t.Fatal(err)
	}
	want("a new key", readerFloor)
}
