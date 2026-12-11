package quota

import (
	"context"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
)

// Fixture shaped like Pulse@7e24822 Tests/PulseTests/AntigravityParsingTests.swift planName cases and
// Fixtures/antigravity-quota.json: Antigravity IDE runs two language servers, only one answers.
func TestAntigravityTriesEveryCandidateAndSkipsARefusal(t *testing.T) {
	isolateHome(t)
	var refused, answered atomic.Int32
	refusal := make(chan struct{})
	first, _ := antigravityTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		refused.Add(1)
		http.Error(w, "unauthenticated", 401)
		close(refusal)
	})
	second, _ := antigravityTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		// Let the refusal reach its handler before the first successful reply
		// cancels any other in-flight candidate.
		select {
		case <-refusal:
		case <-r.Context().Done():
			return
		}
		answered.Add(1)
		_, _ = w.Write([]byte(antigravityFixture))
	})
	second.PID = 102
	got := fetchAntigravityCandidates(context.Background(), nil, []AntigravityServer{first, second}, now, false)
	if got.Status != "ok" || len(got.Windows) != 2 || refused.Load() != 1 || answered.Load() != 1 {
		t.Fatalf("%+v refused=%d answered=%d", got, refused.Load(), answered.Load())
	}
}

// Review macrevc-1499-1: a legacy candidate whose established peer is not owned by its pid gets no request.
func TestAntigravityLegacyCandidateWithUnownedPeerGetsNoToken(t *testing.T) {
	isolateHome(t)
	var unowned, owned atomic.Int32
	a, _ := antigravityTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		unowned.Add(1)
		_, _ = w.Write([]byte(antigravityFixture))
	})
	b, _ := antigravityTestServer(t, func(w http.ResponseWriter, r *http.Request) { owned.Add(1); _, _ = w.Write([]byte(antigravityFixture)) })
	b.PID = 102
	antigravitySocketOwner = func(_ context.Context, s AntigravityServer, _ int) bool { return s.PID == 102 }
	got := fetchAntigravityCandidates(context.Background(), nil, []AntigravityServer{a, b}, now, false)
	if got.Status != "ok" || unowned.Load() != 0 || owned.Load() != 1 {
		t.Fatalf("%+v unowned=%d owned=%d", got, unowned.Load(), owned.Load())
	}
}

func TestAntigravityRefusedByEveryCandidateStaysExpired(t *testing.T) {
	isolateHome(t)
	a, _ := antigravityTestServer(t, func(w http.ResponseWriter, r *http.Request) { http.Error(w, "no", 401) })
	b, _ := antigravityTestServer(t, func(w http.ResponseWriter, r *http.Request) { http.Error(w, "no", 403) })
	got := fetchAntigravityCandidates(context.Background(), nil, []AntigravityServer{a, b}, now, false)
	if got.Status != "error" || got.ErrorCode != "unauthorized" && !strings.Contains(got.ErrorCode, "40") {
		t.Fatalf("%+v", got)
	}
}

func TestAntigravityPlanNamePrefersTheGoogleAITier(t *testing.T) {
	for in, want := range map[string]string{
		`{"userStatus":{"planStatus":{"planInfo":{"teamsTier":"TEAMS_TIER_PRO","planName":"Pro"}},"userTier":{"id":"g1-ultra-lite-tier","name":"Google AI Ultra"}}}`: "Ultra",
		`{"userStatus":{"planStatus":{"planInfo":{"planName":"Pro"}},"userTier":{"id":"","name":""}}}`:                                                               "Pro",
		`{"userStatus":{"planStatus":{"planInfo":{"planName":"Pro"}}}}`:                                                                                              "Pro",
		`{"userStatus":{"userTier":{"name":"Antigravity Starter"}}}`:                                                                                                 "Antigravity Starter",
		`{"userStatus":{}}`: "",
		"not json":          "",
	} {
		if got := antigravityPlan([]byte(in)); got != want {
			t.Errorf("%s: got %q want %q", in, got, want)
		}
	}
}

func TestAntigravityReadingCarriesThePlanName(t *testing.T) {
	isolateHome(t)
	s, _ := antigravityTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(strings.Replace(antigravityFixture, `"userStatus":{`, `"userStatus":{"userTier":{"name":"Google AI Ultra"},`, 1)))
	})
	got := fetchAntigravity(WithAntigravityServer(context.Background(), s), nil, "", "", now)
	if got.Status != "ok" || got.Plan != "Ultra" {
		t.Fatalf("%+v", got)
	}
}
