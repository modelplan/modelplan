// SPDX-License-Identifier: MIT
package blackbox

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"mime"
	"regexp"
	"sort"
	"strings"
	"time"
)

// kind says how an allow-listed key's value is written. There is no kind that keeps a free value.
type kind int

const (
	plain kind = iota // the value's type only ("string", "int", "float", "bool", "null"), objects and arrays walked
	enum              // a string from the key's fixed vocabulary is kept as "=VALUE"; any other string is "string"
	stamp             // a reset or expiry time: its offset from capture time in whole minutes
	idMap             // an object keyed by product ids (Codex limit ids): keys of a safe id shape are kept
)

type profile struct {
	keys  map[string]kind
	enums map[string]map[string]bool
}

// profiles: one allow-list per answer we read. A key not listed keeps its value's shape under a
// placeholder name ("?1", "?2" in sorted order), so a new field shows up without its name or value.
// Account, user, email and plan-name keys are deliberately not listed.
var profiles = map[string]profile{
	"antigravity.quota": {keys: map[string]kind{
		"groups": plain, "buckets": plain, "window": plain, "disabled": plain,
		"remainingFraction": plain, "remaining": plain, "resetTime": stamp,
	}},
	"kiro.usage": {keys: map[string]kind{
		"success": plain, "data": plain, "usageBreakdowns": plain, "usageBreakdownList": plain,
		"used": plain, "limit": plain, "currentUsageWithPrecision": plain, "usageLimitWithPrecision": plain, "billingCycleReset": stamp,
	}},
	"copilot.quota": {keys: map[string]kind{
		"quotaSnapshots": plain, "premium_interactions": plain, "chat": plain,
		"completions": plain, "usedRequests": plain, "entitlementRequests": plain,
		"remainingPercentage": plain, "resetDate": stamp, "unlimited": plain,
	}},
	"claude.usage": {
		keys: map[string]kind{
			"five_hour": plain, "seven_day": plain, "limits": plain, "utilization": plain, "resets_at": stamp,
			"cedar_ember": plain, "eligible": plain, "grants": plain, "paused": plain,
			"resets_left": plain, "resets_total": plain, "starts_at": plain, "ends_at": plain,
			"kind": enum, "percent": plain, "extra_usage": plain, "is_enabled": plain, "used_credits": plain, "monthly_limit": plain,
		},
		enums: map[string]map[string]bool{"kind": set("session", "weekly_all", "weekly_scoped")},
	},
	// Z.ai / GLM quota/limit (zai.go; CodexBar zai.js@d4cbf1187 parseLimit, Pulse ZaiUsageService.Reply@637e08d).
	"zai.quota_limit": {
		keys: map[string]kind{
			"code": plain, "success": plain, "msg": plain, "error": plain, "data": plain, "limits": plain,
			"type": enum, "unit": plain, "number": plain, "percentage": plain, "usage": plain,
			"currentValue": plain, "remaining": plain, "nextResetTime": stamp, "usageDetails": plain,
			"modelCode": plain, "planName": plain, "plan": plain, "plan_type": plain, "packageName": plain,
			"level": plain,
		},
		enums: map[string]map[string]bool{"type": set("TOKENS_LIMIT", "TIME_LIMIT", "CREDIT_LIMIT")},
	},
	// Codex wham/usage (codex_oauth.go, codexaccount.go wham*; CodexBar CodexOAuthUsageFetcher@d4cbf1187).
	"codex.usage": {
		keys: map[string]kind{
			"plan_type": plain, "rate_limit": plain, "allowed": plain, "limit_reached": plain,
			"primary_window": plain, "secondary_window": plain, "used_percent": plain,
			"limit_window_seconds": plain, "reset_after_seconds": plain, "reset_at": stamp,
			"credits": plain, "has_credits": plain, "unlimited": plain, "balance": plain,
			"approx_local_messages": plain, "approx_cloud_messages": plain,
			"additional_rate_limits": plain, "metered_feature": plain, "limit_name": plain,
		},
	},
	// Codex wham/rate-limit-reset-credits (codex_oauth.go codexResetCredits).
	"codex.reset_credits": {
		keys:  map[string]kind{"available_count": plain, "credits": plain, "status": enum, "expires_at": stamp},
		enums: map[string]map[string]bool{"status": set("available", "used", "expired", "pending")},
	},
	// Codex app-server account/rateLimits/read result (codexaccount.go rlResponse).
	"codex.rpc_rate_limits": {
		keys: map[string]kind{
			"rateLimits": plain, "rateLimitsByLimitId": idMap, "rateLimitResetCredits": plain,
			"limitId": plain, "limitName": plain, "primary": plain, "secondary": plain, "planType": plain,
			"usedPercent": plain, "windowDurationMins": plain, "resetsAt": stamp, "credits": plain,
			"hasCredits": plain, "has_credits": plain, "unlimited": plain, "balance": plain,
			"availableCount": plain, "status": enum, "expiresAt": stamp,
		},
		enums: map[string]map[string]bool{"status": set("available", "used", "expired", "pending")},
	},
}

const (
	maxDepth = 8
	maxItems = 10
	maxKeys  = 64
)

// limitIDs: the Codex limit ids kept as keys under rateLimitsByLimitId, an exact list (D692-1). Any
// other key there, an alias or an account name, is a placeholder like every unknown key.
var limitIDs = set("codex")
var hexID = regexp.MustCompile(`^[0-9a-f]{8}$`)

// Shape reduces one answer to its structure. It never returns a value from body other than a word of a
// fixed vocabulary, an allow-listed key name, a type name, a count or a time offset in minutes.
func Shape(label, contentType string, body []byte, at time.Time) json.RawMessage {
	return responseShape(label, contentType, body, at, nil)
}

func responseShape(label, contentType string, body []byte, at time.Time, signals *healthSignals) json.RawMessage {
	media := "other"
	if mt, _, err := mime.ParseMediaType(contentType); err == nil {
		switch {
		case mt == "application/json" || strings.HasSuffix(mt, "+json"):
			media = "json"
		case mt == "text/html":
			media = "html"
		case strings.HasPrefix(mt, "text/"):
			media = "text"
		}
	} else if contentType == "" {
		media = "none"
	}
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		return mustJSON(map[string]any{"$empty": true, "$media": media})
	}
	p, ok := profiles[label]
	var v any
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.UseNumber()
	if !ok || dec.Decode(&v) != nil || dec.More() {
		k := "binary"
		if isText(trimmed) {
			k = "text"
		}
		return mustJSON(map[string]any{"$nonJSON": k, "$media": media, "$bytes": min(len(body), 999999)})
	}
	out := p.walk(v, "", 0, at, signals)
	b := mustJSON(out)
	if !ShapeSafe(b) {
		return json.RawMessage(`{"$withheld":"guard"}`)
	}
	return b
}

func isText(b []byte) bool {
	if len(b) > 512 {
		b = b[:512]
	}
	for _, c := range b {
		if c < 0x09 || c == 0x7f {
			return false
		}
	}
	return true
}

func (p profile) walk(v any, key string, depth int, at time.Time, signals *healthSignals) any {
	if depth > maxDepth {
		return "$deep"
	}
	k := p.keys[key]
	switch x := v.(type) {
	case nil:
		return "null"
	case bool:
		return "bool"
	case json.Number:
		if k == stamp {
			return offset(x, at)
		}
		if _, err := x.Int64(); err == nil {
			return "int"
		}
		return "float"
	case string:
		if x == "" {
			return "string:empty"
		}
		if k == enum && p.enums[key][x] {
			return "=" + x
		}
		if k == stamp {
			if t, err := time.Parse(time.RFC3339Nano, x); err == nil {
				return minutes(t, at, "iso")
			}
		}
		return "string"
	case []any:
		if len(x) == 0 {
			return []any{}
		}
		items := []any{}
		for i, item := range x {
			if i == maxItems {
				items = append(items, fmt.Sprintf("$more:%d", len(x)-maxItems))
				break
			}
			// Array items inherit the array's key, so "limits": [ {...} ] walks each entry the same way.
			items = append(items, p.walk(item, key, depth+1, at, signals))
		}
		return items
	case map[string]any:
		names := make([]string, 0, len(x))
		for name := range x {
			names = append(names, name)
		}
		sort.Strings(names)
		out := map[string]any{}
		unknown, alias := 0, 1
		for i, name := range names {
			if i == maxKeys {
				out["$moreKeys"] = len(names) - maxKeys
				break
			}
			child := x[name]
			switch {
			case k == idMap && limitIDs[name]:
				out["#"+name] = p.walk(child, "", depth+1, at, signals)
			case k == idMap:
				// D692-1: no other key name under the limit-id map survives, not even one that is also a
				// field name ("credits", "primary"): positional placeholders #2, #3, ... in sorted order.
				alias++
				out[fmt.Sprintf("#%d", alias)] = p.walk(child, "", depth+1, at, signals)
			case hasKey(p, name):
				if signals != nil {
					signals.observe(name, child)
				}
				out[name] = p.walk(child, name, depth+1, at, signals)
			default:
				unknown++
				out[fmt.Sprintf("?%d", unknown)] = p.walk(child, "", depth+1, at, signals)
			}
		}
		return out
	}
	return "other"
}

func hasKey(p profile, name string) bool { _, ok := p.keys[name]; return ok }

// offset turns an epoch timestamp into whole minutes from capture time, guessing seconds or
// milliseconds by size. Far-off or impossible values become a bucket word, never the number.
func offset(n json.Number, at time.Time) any {
	f, err := n.Float64()
	if err != nil || math.IsNaN(f) || math.IsInf(f, 0) || f <= 0 {
		return map[string]any{"$time": "invalid"}
	}
	unit := "s"
	t := time.Unix(int64(f), 0)
	if f > 1e11 {
		unit = "ms"
		t = time.UnixMilli(int64(f))
	}
	return minutes(t, at, unit)
}

func minutes(t, at time.Time, unit string) any {
	d := t.Sub(at)
	if d > 400*24*time.Hour || d < -400*24*time.Hour {
		return map[string]any{"$time": unit, "offsetMin": "far"}
	}
	return map[string]any{"$time": unit, "offsetMin": int64(math.Round(d.Minutes()))}
}

func mustJSON(v any) json.RawMessage {
	b, err := json.Marshal(v)
	if err != nil {
		return json.RawMessage(`{"$withheld":"encode"}`)
	}
	return b
}

// guard: patterns that must never appear in a written shape. Shapes are built only from fixed words and
// allow-listed names, so this is a second line: a match withholds the whole shape.
var guard = []*regexp.Regexp{
	regexp.MustCompile(`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`),                   // email
	regexp.MustCompile(`(?i)https?://`),                                                    // url
	regexp.MustCompile(`(?i)(/users/|/home/|/var/|/tmp/|~/|[a-z]:\\\\)`),                   // path
	regexp.MustCompile(`eyJ[A-Za-z0-9_-]{6,}`),                                             // jwt
	regexp.MustCompile(`(?i)\b(sk|pk|ghp|gho|ghs|xox[a-z]|AKIA|AIza)[-_A-Za-z0-9]{6,}`),    // vendor keys
	regexp.MustCompile(`(?i)bearer\s`),                                                     // bearer
	regexp.MustCompile(`[A-Za-z0-9+/_=-]{25,}`),                                            // long opaque run
	regexp.MustCompile(`[0-9]{7,}`),                                                        // id-like digits
	regexp.MustCompile(`(?i)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`), // uuid
}

// ShapeSafe reports whether a shape passes the guard.
func ShapeSafe(b []byte) bool {
	for _, re := range guard {
		if re.Match(b) {
			return false
		}
	}
	return true
}
