package quota

import (
	"strconv"
	"strings"
	"testing"
	"time"
)

// Tokei 915e33b CALCULATION.md "Grok quota" (behaviour only): the official CLI's
// "grok usage --json" reports {status, usedPercent, resetsAt, period, plan}. Anything that is
// not a complete, in-range, future-reset "ok" reading is no reading, so the caller falls back to
// the billing route or the local log.
func TestParseGrokCLIUsage(t *testing.T) {
	future := grokNow.Add(48 * time.Hour).Format(time.RFC3339)
	past := grokNow.Add(-time.Hour).Format(time.RFC3339)
	for _, tc := range []struct {
		name, body string
		ok         bool
		kind       string
		minutes    int
		pct        float64
		plan       string
	}{
		{"weekly", `{"status":"ok","usedPercent":42.5,"resetsAt":"` + future + `","period":"weekly","plan":"SuperGrok"}`, true, "weekly", 10080, 42.5, "SuperGrok"},
		{"monthly", `{"status":"ok","usedPercent":0,"resetsAt":"` + future + `","period":"monthly"}`, true, "monthly", 43200, 0, "Grok Build"},
		{"error status", `{"status":"error","usedPercent":10,"resetsAt":"` + future + `","period":"weekly"}`, false, "", 0, 0, ""},
		{"percent above 100", `{"status":"ok","usedPercent":101,"resetsAt":"` + future + `","period":"weekly"}`, false, "", 0, 0, ""},
		{"negative percent", `{"status":"ok","usedPercent":-1,"resetsAt":"` + future + `","period":"weekly"}`, false, "", 0, 0, ""},
		{"missing percent is not zero", `{"status":"ok","resetsAt":"` + future + `","period":"weekly"}`, false, "", 0, 0, ""},
		{"reset already passed", `{"status":"ok","usedPercent":5,"resetsAt":"` + past + `","period":"weekly"}`, false, "", 0, 0, ""},
		{"unknown period", `{"status":"ok","usedPercent":5,"resetsAt":"` + future + `","period":"daily"}`, false, "", 0, 0, ""},
		{"not json", `usage: 42%`, false, "", 0, 0, ""},
		{"oversized plan name keeps the reading without it", `{"status":"ok","usedPercent":5,"resetsAt":"` + future + `","period":"weekly","plan":"` + strings.Repeat("x", 81) + `"}`, true, "weekly", 10080, 5, "Grok Build"},
	} {
		a, ok := parseGrokCLIUsage([]byte(tc.body), grokNow)
		if ok != tc.ok {
			t.Errorf("%s: ok = %v, want %v", tc.name, ok, tc.ok)
			continue
		}
		if !ok {
			continue
		}
		if len(a.Windows) != 1 || a.Windows[0].Kind != tc.kind || a.Windows[0].WindowMinutes != tc.minutes || a.Windows[0].UsedPercent == nil || *a.Windows[0].UsedPercent != tc.pct || a.Windows[0].ResetsAt == nil || a.Windows[0].ResetMode != "fixed" {
			t.Errorf("%s: windows = %+v", tc.name, a.Windows)
		}
		if a.Plan != tc.plan {
			t.Errorf("%s: plan = %q, want %q", tc.name, a.Plan, tc.plan)
		}
	}
	if _, ok := parseGrokCLIUsage(append([]byte(`{"status":"ok","pad":"`), make([]byte, 70<<10)...), grokNow); ok {
		t.Error("an oversized body must be refused")
	}
}

// Review 1582-3: Tokei's reset reader takes RFC3339, epoch seconds or epoch milliseconds (number
// or numeric string); the result must be the same future instant, and past or junk stays no reading.
func TestParseGrokCLIUsageResetForms(t *testing.T) {
	at := grokNow.Add(48 * time.Hour).UTC().Truncate(time.Second)
	sec, ms := at.Unix(), at.UnixMilli()
	for _, tc := range []struct {
		name, reset string
		ok          bool
	}{
		{"rfc3339", `"` + at.Format(time.RFC3339) + `"`, true},
		{"epoch seconds", strconv.FormatInt(sec, 10), true},
		{"epoch milliseconds", strconv.FormatInt(ms, 10), true},
		{"quoted epoch seconds", `"` + strconv.FormatInt(sec, 10) + `"`, true},
		{"quoted epoch milliseconds", `"` + strconv.FormatInt(ms, 10) + `"`, true},
		{"past epoch seconds", strconv.FormatInt(grokNow.Add(-time.Hour).Unix(), 10), false},
		{"past epoch milliseconds", strconv.FormatInt(grokNow.Add(-time.Hour).UnixMilli(), 10), false},
		{"zero", `0`, false},
		{"negative", `-5`, false},
		{"words", `"soon"`, false},
		{"bool", `true`, false},
		{"null", `null`, false},
		{"empty", `""`, false},
	} {
		a, ok := parseGrokCLIUsage([]byte(`{"status":"ok","usedPercent":5,"resetsAt":`+tc.reset+`,"period":"weekly"}`), grokNow)
		if ok != tc.ok {
			t.Errorf("%s: ok = %v, want %v", tc.name, ok, tc.ok)
			continue
		}
		if ok && (a.Windows[0].ResetsAt == nil || !a.Windows[0].ResetsAt.Equal(at)) {
			t.Errorf("%s: reset = %v, want %v", tc.name, a.Windows[0].ResetsAt, at)
		}
	}
}
