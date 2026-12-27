package quota

import "testing"

// Bucket fields as Token Monitor@9c63e554 src/shared/providers/antigravity/cliQuota.js:parseCliUsage reads them from
// `agy usage --json`; a blocked five-hour bucket has the note and no reading or reset.
func TestAgyBlockedFiveHourShowsExhausted(t *testing.T) {
	report := `{"status":"SUCCESS","num_turns":0,"command":{"name":"usage","data":{"groups":[{"name":"Claude and GPT models","buckets":[
 {"id":"3p-5h","window":"5h","disabled":true,"description":"` + antigravityWeeklyBlockNote + `"},
 {"id":"3p-weekly","window":"weekly","remaining_fraction":0,"reset_time":"2099-01-01T00:00:00Z"}]}]}}}`
	e, turn := parseAntigravityAgy([]byte(report), now)
	if turn || e.Status != "ok" {
		t.Fatalf("turn=%v %+v", turn, e)
	}
	if got, want := antigravityKinds(e), "five_hour 100 reset,weekly 100 reset"; got != want {
		t.Fatalf("got %q want %q", got, want)
	}
}

// agyWeeklyExhausted is a report with a fully used weekly bucket beside the given five-hour fields.
func agyWeeklyExhausted(fiveHour string) []byte {
	return []byte(`{"status":"SUCCESS","num_turns":0,"command":{"name":"usage","data":{"groups":[{"name":"Claude and GPT models","buckets":[
 {"id":"3p-5h","window":"5h",` + fiveHour + `},
 {"id":"3p-weekly","window":"weekly","remaining_fraction":0,"reset_time":"2099-01-01T00:00:00Z"}]}]}}}`)
}

// An empty reset_time is no reset, like an omitted or null one. A real reset stays on the blocked row, which still
// shows zero left (it was unknown until #2861; Token Monitor@55ea864e no longer asks for the reset to be absent).
func TestAgyBlockedFiveHourAbsentResetForms(t *testing.T) {
	blocked := `"disabled":true,"description":"` + antigravityWeeklyBlockNote + `"`
	for _, c := range []struct{ name, reset, want string }{
		{"omitted", "", "five_hour 100 reset,weekly 100 reset"},
		{"null", `,"reset_time":null`, "five_hour 100 reset,weekly 100 reset"},
		{"empty", `,"reset_time":""`, "five_hour 100 reset,weekly 100 reset"},
		{"own reset", `,"reset_time":"2099-01-01T00:00:00Z"`, "five_hour 100 reset,weekly 100 reset"},
	} {
		e, _ := parseAntigravityAgy(agyWeeklyExhausted(blocked+c.reset), now)
		if got := antigravityKinds(e); e.Status != "ok" || got != c.want {
			t.Fatalf("%s: status %q, got %q want %q", c.name, e.Status, got, c.want)
		}
	}
}

// A note that is not text is ignored: both readings stay and no block is inferred.
func TestAgyNonTextDescriptionKeepsReadings(t *testing.T) {
	for _, note := range []string{`{"text":"x"}`, `["x"]`, `7`, `true`} {
		e, _ := parseAntigravityAgy(agyWeeklyExhausted(`"remaining_fraction":0.5,"description":`+note), now)
		if got, want := antigravityKinds(e), "five_hour 50 -,weekly 100 reset"; e.Status != "ok" || got != want {
			t.Fatalf("%s: status %q, got %q want %q", note, e.Status, got, want)
		}
		// disabled with no reading: the row stays unknown, not zero left
		e, _ = parseAntigravityAgy(agyWeeklyExhausted(`"disabled":true,"description":`+note), now)
		if got, want := antigravityKinds(e), "five_hour ? -,weekly 100 reset"; e.Status != "ok" || got != want {
			t.Fatalf("disabled %s: status %q, got %q want %q", note, e.Status, got, want)
		}
	}
}
