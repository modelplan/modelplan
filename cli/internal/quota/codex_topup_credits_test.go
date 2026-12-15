package quota

import (
	"encoding/json"
	"testing"
)

// Fixtures follow Token Monitor@e154726c tests/shared/limitCollector.codex.test.js (top-up credit balances):
// a positive balance counts as credits even without the has-credits flag, an unflagged zero and a malformed
// balance are omitted, and the main codex bucket's wallet wins over another bucket's.
func TestCodexTopUpCreditsBalanceRules(t *testing.T) {
	cases := []struct {
		name      string
		has       bool
		unlimited bool
		balance   string
		want      float64
		wantNil   bool
	}{
		{"flagged balance", true, false, `"88"`, 88, false},
		{"flagged zero is shown", true, false, `"0"`, 0, false},
		{"unflagged zero is omitted", false, false, `"0"`, 0, true},
		{"positive balance without the flag is shown", false, false, `"12.5"`, 12.5, false},
		{"numeric positive balance without the flag", false, false, `7`, 7, false},
		{"unlimited", false, true, `null`, 0, false},
		{"exponent is not a balance", true, false, `"1e3"`, 0, true},
		{"negative is not a balance", true, false, `"-4"`, 0, true},
		{"hex is not a balance", true, false, `"0x10"`, 0, true},
		{"missing balance", true, false, `null`, 0, true},
	}
	for _, c := range cases {
		got := creditsFrom(c.has, c.unlimited, json.RawMessage(c.balance), acctNow)
		if c.wantNil {
			if got != nil {
				t.Fatalf("%s: got %+v", c.name, got)
			}
			continue
		}
		if got == nil || got.Unlimited != c.unlimited || (!c.unlimited && (got.Balance == nil || *got.Balance != c.want)) {
			t.Fatalf("%s: got %+v", c.name, got)
		}
	}
}

func TestCodexTopUpCreditsPreferTheMainBucket(t *testing.T) {
	var r rlResponse
	body := `{"rateLimitsByLimitId":{
 "codex":{"limitId":"codex","primary":{"usedPercent":4,"windowDurationMins":300},"credits":{"hasCredits":true,"balance":"88"}},
 "aaa-spark":{"limitId":"aaa-spark","limitName":"Spark","primary":{"usedPercent":20,"windowDurationMins":300},"credits":{"hasCredits":true,"balance":"5"}}}}`
	if err := json.Unmarshal([]byte(body), &r); err != nil {
		t.Fatal(err)
	}
	s := snapFrom(&r, acctNow)
	if s.Usage == nil || s.Usage.Balance == nil || *s.Usage.Balance != 88 {
		t.Fatalf("usage %+v", s.Usage)
	}
	// The snake_case flag some payloads use is read too.
	var r2 rlResponse
	if err := json.Unmarshal([]byte(`{"rateLimits":{"primary":{"usedPercent":4,"windowDurationMins":300},"credits":{"has_credits":true,"balance":"3"}}}`), &r2); err != nil {
		t.Fatal(err)
	}
	if s := snapFrom(&r2, acctNow); s.Usage == nil || s.Usage.Balance == nil || *s.Usage.Balance != 3 {
		t.Fatalf("snake case %+v", s.Usage)
	}
}
