package quota

import (
	"encoding/json"
	"math"
	"strconv"
	"strings"
	"time"
	"unicode"
)

// grokCLIUsageMaxBytes bounds what a "grok usage --json" run may hand back.
const grokCLIUsageMaxBytes = 64 << 10

// parseGrokCLIUsage reads the official Grok CLI's "grok usage --json" output
// ({status, usedPercent, resetsAt, period, plan}; Tokei 915e33b CALCULATION.md, behaviour
// only). The CLI picks its own saved login, so this is the preferred quota source and the
// billing route stays the fallback for older CLIs. It is a pure parser: it runs nothing and
// touches no credentials. Anything but a complete, in-range "ok" reading with a future reset
// and a weekly or monthly period is no reading.
func parseGrokCLIUsage(raw []byte, now time.Time) (*Account, bool) {
	if len(raw) > grokCLIUsageMaxBytes {
		return nil, false
	}
	var r struct {
		Status string          `json:"status"`
		Used   *float64        `json:"usedPercent"`
		Resets json.RawMessage `json:"resetsAt"`
		Period string          `json:"period"`
		Plan   string          `json:"plan"`
	}
	if json.Unmarshal(raw, &r) != nil || r.Status != "ok" || r.Used == nil {
		return nil, false
	}
	used := *r.Used
	if math.IsNaN(used) || used < 0 || used > 100 {
		return nil, false
	}
	reset := grokResetTime(r.Resets)
	if reset == nil || !reset.After(now) {
		return nil, false
	}
	kind, minutes := "", 0
	switch r.Period {
	case "weekly":
		kind, minutes = "weekly", 10080
	case "monthly":
		kind, minutes = "monthly", 43200
	default:
		return nil, false
	}
	plan := "Grok Build"
	if grokPlanName(r.Plan) {
		plan = r.Plan
	}
	return &Account{Source: "native:grok", Via: "native", Plan: plan, ObservedAt: now.UTC(), Windows: []Window{{Kind: kind, Limit: "Included", UsedPercent: &used, ResetsAt: reset, WindowMinutes: minutes, ResetMode: "fixed", ObservedAt: now.UTC()}}}, true
}

// grokResetTime reads resetsAt like Tokei's _provider_epoch: a number or numeric string is epoch
// seconds (epoch milliseconds above 1e11), anything else must be RFC3339. Zero, negative and
// unparseable values are no reset.
func grokResetTime(raw json.RawMessage) *time.Time {
	var v any
	if json.Unmarshal(raw, &v) != nil {
		return nil
	}
	var num float64
	switch x := v.(type) {
	case float64:
		num = x
	case string:
		s := strings.TrimSpace(x)
		f, err := strconv.ParseFloat(s, 64)
		if err != nil {
			return stamp(x)
		}
		num = f
	default:
		return nil
	}
	if math.IsNaN(num) || math.IsInf(num, 0) {
		return nil
	}
	if num > 100_000_000_000 {
		num /= 1000
	}
	if num < 1 || num > 1e12 {
		return nil
	}
	t := time.Unix(int64(num), 0).UTC()
	return &t
}

func grokPlanName(s string) bool {
	if s == "" || len(s) > 80 {
		return false
	}
	for _, c := range s {
		if !unicode.IsPrint(c) {
			return false
		}
	}
	return true
}
