package quota

import "testing"

// Bucket fields as Token Monitor@ce3af5a0 src/shared/providers/antigravity/cliQuota.js:parseCliUsage reads them from
// `agy usage --json`; a blocked five-hour bucket has the note and no reading or reset.
func TestAgyBlockedFiveHourShowsExhausted(t *testing.T) {
	report := `{"status":"SUCCESS","num_turns":0,"command":{"name":"usage","data":{"groups":[{"name":"Claude and GPT models","buckets":[
 {"id":"3p-5h","window":"5h","disabled":true,"description":"` + antigravityWeeklyBlockNote + `"},
 {"id":"3p-weekly","window":"weekly","remaining_fraction":0,"reset_time":"2099-01-01T00:00:00Z"}]}]}}}`
	e, turn := parseAntigravityAgy([]byte(report), now)
	if turn || e.Status != "ok" {
		t.Fatalf("turn=%v %+v", turn, e)
	}
	if got, want := antigravityKinds(e), "five_hour 100 -,weekly 100 reset"; got != want {
		t.Fatalf("got %q want %q", got, want)
	}
}
