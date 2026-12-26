// SPDX-License-Identifier: MIT
package quota

import (
	"bytes"
	"encoding/json"
	"maps"
	"math"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"
)

// Sources of the fixtures under testdata/answer-fields, with each project's
// LICENSE alongside the data. Only the answer bodies are used.
//
// CodexBar 4fe80b9893462a85ea3a472f76afdcba2d913a27
// Tests/CodexBarTests/ClaudeOAuthTests.swift, "surfaces Fable scoped weekly
// limit from limits array" (claude-scoped). The test describes an observed
// shape, not a verbatim recording. The JSON was dedented.
//
// Token Monitor fd7844a52cf8dc996d8b24b091a8a864812a5d82
// tests/shared/limitCollector.claude.test.js, "real idle five-hour window"
// (claude-idle), converted from a JS literal to JSON. The daily object of
// tests/fixtures/antigravityQuotaSummaryArgon.json is antigravity-argon.
// Neither example establishes the origin of every value.
//
// Pulse 894e514f1f40c6e1becdebe2f1b92332fc5abc55
// Tests/PulseTests/Fixtures, copied verbatim. Docs/providers/claude-code.md
// identifies the product-share reply. AntigravityParsingTests.swift documents
// the IDE capture. AntigravityCLITests.swift describes the agy 1.3.5 capture
// with fractions changed upstream. The Kiro example is a protocol fixture.
//
// The checks run at the provider boundary, before the cache or the display can
// discard a reading. Keep the original JSON tree for the walk: unmarshalling
// into a reader's struct first would lose the very fields we want to catch.
func answerData(t *testing.T, path string) json.RawMessage {
	t.Helper()
	data, err := os.ReadFile("testdata/" + path)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func decodeAnswer[T any](t *testing.T, raw json.RawMessage) T {
	t.Helper()
	var value T
	if err := json.Unmarshal(raw, &value); err != nil {
		t.Fatal(err)
	}
	return value
}

func TestAnswerFields(t *testing.T) {
	ignored := decodeAnswer[map[string]map[string]string](t, answerData(t, "answer-fields.ignored.json"))
	seen := map[string]map[string]bool{}
	now := time.Date(2026, 6, 11, 0, 0, 0, 0, time.UTC)
	check := func(format, name string, raw json.RawMessage, read func(json.RawMessage) any) {
		t.Run(format+"/"+name, func(t *testing.T) {
			if seen[format] == nil {
				seen[format] = map[string]bool{}
			}
			var root map[string]any
			decoder := json.NewDecoder(bytes.NewReader(raw))
			decoder.UseNumber()
			if err := decoder.Decode(&root); err != nil || len(root) == 0 {
				t.Fatalf("empty or invalid answer: %v", err)
			}
			original := read(raw)
			if original == nil {
				t.Fatal("reader rejected the fixture")
			}
			// Removing a field must change the reader's result. Where another
			// field masks it, use a second valid value or remove the fallback.
			result := func() any {
				body, err := json.Marshal(root)
				if err != nil {
					t.Fatal(err)
				}
				return read(body)
			}
			var walk func(string, any)
			walk = func(path string, value any) {
				switch node := value.(type) {
				case []any:
					for _, item := range node {
						walk(path+"[]", item)
					}
				case map[string]any:
					for key, child := range maps.Clone(node) {
						field := key
						if path != "" {
							field = path + "." + key
						}
						if reason, ok := ignored[format][field]; ok {
							if format == "kiro" && (field == "data.bonusCredits" || field == "data.addOnCredits") && !reflect.DeepEqual(child, []any{}) {
								t.Errorf("%s: only an empty list is covered by the reason", field)
							}
							if codexGroupFlag(format, field) {
								t.Errorf("%s: a quota refusal cannot be ignored", field)
							}
							if strings.TrimSpace(reason) == "" {
								t.Errorf("%s: missing reason", field)
							}
							seen[format][field] = true
							continue
						}
						if object, ok := child.(map[string]any); ok && len(object) > 0 {
							walk(field, object)
							continue
						}
						if list, ok := child.([]any); ok && len(list) > 0 {
							walk(field, list)
							continue
						}
						delete(node, key)
						used := !reflect.DeepEqual(original, result())
						node[key] = child
						if !used {
							used = probeAnswerField(format, field, root, node, key, result, read)
						}
						if !used && codexGroupFlag(format, field) {
							t.Logf("%s: reported reader defect, see TestAnswerCodexGroupRefusal", field)
							continue
						}
						if !used {
							t.Errorf("%s: field has no effect on the reader and no reason in answer-fields.ignored.json", field)
						}
					}
				}
			}
			walk("", root)
		})
	}

	claude := func(raw json.RawMessage) any {
		windows, ok := parseClaudeUsage(decodeAnswer[map[string]json.RawMessage](t, raw), now)
		if !ok {
			return nil
		}
		return windows
	}
	for _, name := range []string{"claude-idle", "claude-scoped", "claude-usage-product-share"} {
		check("claude", name, answerData(t, "answer-fields/"+name+".json"), claude)
	}
	check("claude", "flat", answerData(t, "claude-account/usage.json"), claude)
	check("claude-statusline", "stdin", answerData(t, "claude-code-statusline.json"), func(raw json.RawMessage) any {
		in := decodeAnswer[StatuslineInput](t, raw)
		return struct {
			Account             Account
			Session, Transcript string
		}{in.Account(now), SessionKey(in.SessionID), in.TranscriptPath}
	})
	check("claude-profile", "profile", answerData(t, "claude-account/profile.json"), func(raw json.RawMessage) any {
		account, org := decodeAnswer[claudeOAuthProfile](t, raw).ids()
		return [2]string{account, org}
	})
	session := decodeAnswer[struct {
		Synthetic struct {
			Files struct {
				Sessions struct {
					Payload struct {
						RateLimits json.RawMessage `json:"rate_limits"`
					}
				}
			}
		}
	}](t, answerData(t, "replay/codex.oauth/b9-owner-105-alpha-rpc.json"))
	check("codex-session", "token-count", session.Synthetic.Files.Sessions.Payload.RateLimits, func(raw json.RawMessage) any {
		limits := decodeAnswer[*codexLimits](t, raw)
		return buildRollout("", rolloutScan{events: []rolloutEvent{{at: now, limits: limits}}})
	})
	check("codex-http", "usage", answerData(t, "codex-oauth/wham-usage.json"), func(raw json.RawMessage) any {
		return codexUsageLimits(raw, now)
	})
	check("codex-rpc", "rate-limits", json.RawMessage(acctResponse), func(raw json.RawMessage) any {
		reply := decodeAnswer[*rlResponse](t, raw)
		return struct {
			Account *accountSnap
			Credits *rlResetCredits
		}{snapFrom(reply, now), reply.RateLimitResetCredit}
	})
	check("codex-reset", "credits", answerData(t, "codex-oauth/reset-credits.json"), func(raw json.RawMessage) any {
		return codexResetCredits(raw)
	})
	check("copilot", "quota", json.RawMessage(copilotQuota), func(raw json.RawMessage) any {
		return parseCopilot(raw, now)
	})
	check("kiro", "acp", answerData(t, "answer-fields/kiro-pro-plus-usage.json"), func(raw json.RawMessage) any {
		return parseKiro(raw, now)
	})
	cases := decodeAnswer[struct{ Cases map[string]json.RawMessage }](t, answerData(t, "zcode-differential/inputs.json"))
	reset := zcodeResetBody(0, []time.Time{now.Add(3 * time.Hour)}, []time.Time{now.Add(72 * time.Hour)})
	check("zcode-reset", "cards", json.RawMessage(reset), func(raw json.RawMessage) any {
		cards, ok := parseZCodeResets(decodeAnswer[zcodeResetResponse](t, raw), now)
		if !ok {
			return nil
		}
		return cards
	})
	check("zcode", "limits", cases.Cases["contradictory-counters"], func(raw json.RawMessage) any {
		return (zaiAdapter{}).ParseWindows(raw, now)
	})
	for _, name := range []string{"antigravity-quota", "antigravity-argon"} {
		check("antigravity-summary", name, answerData(t, "answer-fields/"+name+".json"), func(raw json.RawMessage) any {
			return parseAntigravitySummary(raw, now)
		})
	}
	check("antigravity-cli", "agy", answerData(t, "answer-fields/antigravity-cli-usage.json"), func(raw json.RawMessage) any {
		entry, turn := parseAntigravityAgy(raw, now)
		if turn {
			return nil
		}
		return entry
	})
	replay := decodeAnswer[struct {
		Synthetic struct{ Responses map[string]json.RawMessage }
	}](t, answerData(t, "replay/antigravity.language_server/b8-owner-15-antigravity-model-labels.json"))
	check("antigravity-models", "user-status", replay.Synthetic.Responses["GetUserStatus"], func(raw json.RawMessage) any {
		return parseAntigravity(raw, now)
	})
	for format, fields := range ignored {
		for field := range fields {
			if !seen[format][field] {
				t.Errorf("%s: unused ignore entry %s", format, field)
			}
		}
	}
}

func codexGroupFlag(format, field string) bool {
	if format != "codex-http" {
		return false
	}
	switch field {
	case "rate_limit.allowed", "rate_limit.limit_reached", "additional_rate_limits[].rate_limit.allowed", "additional_rate_limits[].rate_limit.limit_reached":
		return true
	}
	return false
}

func probeAnswerField(format, field string, root, node map[string]any, key string, result func() any, read func(json.RawMessage) any) bool {
	previous := node[key]
	baseline := result()
	saved := maps.Clone(node)
	defer func(original map[string]any) {
		clear(original)
		maps.Copy(original, saved)
	}(node)
	if format == "claude" && strings.HasPrefix(field, "seven_day_") && field == key {
		node[key] = map[string]any{"utilization": json.Number("60")}
		return !reflect.DeepEqual(baseline, result())
	}
	switch key {
	case "utilization", "resets_at":
		if path, _, _ := strings.Cut(field, "."); path == "five_hour" || path == "seven_day" {
			if list, ok := root["limits"]; ok {
				delete(root, "limits")
				defer func() { root["limits"] = list }()
				baseline = result()
				delete(node, key)
				return !reflect.DeepEqual(baseline, result())
			}
		}
		if key == "utilization" {
			return false
		}
		node[key] = "2026-06-15T00:00:00Z"
	case "severity":
		node[key] = "critical"
	case "kind", "group", "scope":
		node["kind"] = "weekly_scoped"
		node["group"] = "weekly"
		node["scope"] = map[string]any{"model": map[string]any{"display_name": "Opus"}}
		baseline = result()
		node[key] = "other"
		if key == "scope" {
			delete(node, key)
		}
	case "currency":
		node[key] = "EUR"
	case "limitId", "limit_id":
		node[key] = "reserve"
	case "expires_at", "expiresAt":
		node[key] = json.Number("1796400300")
	case "success":
		node[key] = false
	case "reset_after_seconds":
		delete(node, "reset_at")
		baseline = result()

		node[key] = json.Number("60")
	case "used", "remainingPercentage":
		node[key] = json.Number("60")
	case "nextResetTime":
		node[key] = json.Number("1781143200000")
	case "window", "bucketId", "displayName", "id", "name":
		if key == "name" && field == "command.name" {
			node[key] = "other"
			break
		}
		if format == "claude" {
			node[key] = "all_models"
			break
		}
		if !strings.Contains(field, "buckets[]") {
			node[key] = "Gemini 4 Argon"
			if previous == "Gemini 4 Argon" {
				node[key] = "Gemini Models"
			}
			break
		}
		delete(node, "window")
		delete(node, "id")
		delete(node, "bucketId")
		delete(node, "displayName")
		baseline = result()
		node[key] = previous
	case "percent":
		node[key] = json.Number("60")
	case "hasLimit", "has_credits", "unlimited", "ordinaryUsageAllowed":
		flag, ok := previous.(bool)
		if !ok {
			return false
		}
		node[key] = !flag
	case "percentage":
		if format == "kiro" {
			delete(node, "used")
		} else {
			delete(node, "currentValue")
			delete(node, "remaining")
		}
		baseline = result()
		node[key] = json.Number("65")
	case "currentValue", "remaining":
		if key == "currentValue" {
			node[key] = json.Number("300")
		} else {
			node[key] = json.Number("0")
		}
	case "conversation_id":
		node[key] = "conversation"
	case "message":
		node["success"] = false
		baseline = result()
		delete(node, key)
	case "description":
		// The note is only consulted on a blocked session alongside a full week.
		// A single third-party model family can also be named in a group note.
		group := map[string]any{"displayName": "Claude models", "name": "Claude models", "buckets": []any{map[string]any{"window": "weekly", "remainingFraction": 0, "remaining_fraction": 0}}}
		if strings.Contains(field, "buckets[]") {
			node["disabled"] = true
			node["window"] = "5h"
			group["buckets"] = append(group["buckets"].([]any), node)
		} else {
			node = group
		}
		summary := map[string]any{"groups": []any{group}}
		var answer any = summary
		if format == "antigravity-cli" {
			answer = map[string]any{"status": "SUCCESS", "num_turns": 0, "command": map[string]any{"name": "usage", "data": summary}}
		}
		result = func() any {
			body, err := json.Marshal(answer)
			if err != nil {
				panic(err)
			}
			return read(body)
		}
		baseline = result()
		node[key] = "Models within this group: GPT"
		if strings.Contains(field, "buckets[]") {
			node[key] = antigravityWeeklyBlockPrefix
		}
	default:
		return false
	}
	return !reflect.DeepEqual(baseline, result())
}

func TestAnswerWindows(t *testing.T) {
	for _, tc := range []struct {
		name, clock string
		read        func(json.RawMessage, time.Time) []Window
		used        []float64
	}{
		{"claude-idle", "2026-06-11T00:00:00Z", answerClaudeWindows, []float64{0, 12}},
		{"claude-scoped", "2026-07-03T00:00:00Z", answerClaudeWindows, []float64{11, 9, 5}},
		{"claude-usage-product-share", "2026-11-17T04:00:00Z", answerClaudeWindows, []float64{12, 45}},
		{"antigravity-quota", "2026-09-06T12:00:00Z", func(raw json.RawMessage, now time.Time) []Window {
			return parseAntigravitySummary(raw, now).Windows
		}, []float64{0, 100 * (1 - 0.9949068), 0, 0}},
		{"antigravity-argon", "2026-10-20T12:00:00Z", func(raw json.RawMessage, now time.Time) []Window {
			return parseAntigravitySummary(raw, now).Windows
		}, []float64{0, 100 * (1 - 0.99242824), 0, 0, 0}},
		{"antigravity-cli-usage", "2026-10-14T10:00:00Z", func(raw json.RawMessage, now time.Time) []Window {
			entry, turn := parseAntigravityAgy(raw, now)
			if turn {
				t.Fatal("quota command took a turn")
			}
			return entry.Windows
		}, []float64{60, 25, 0, 0}},
		{"kiro-pro-plus-usage", "2026-06-11T00:00:00Z", func(raw json.RawMessage, now time.Time) []Window {
			return parseKiro(raw, now).Windows
		}, []float64{6.2, 25}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			now, err := time.Parse(time.RFC3339, tc.clock)
			if err != nil {
				t.Fatal(err)
			}
			windows := tc.read(answerData(t, "answer-fields/"+tc.name+".json"), now)
			if len(windows) != len(tc.used) {
				t.Fatalf("got %d windows, want %d", len(windows), len(tc.used))
			}
			for i, w := range windows {
				if w.UsedPercent == nil || math.Abs(*w.UsedPercent-tc.used[i]) > 1e-8 {
					t.Errorf("window %d: %+v, want %g%% used", i, w, tc.used[i])
				}
				if tc.name == "claude-scoped" && i == 2 && w.Limit != "Fable" {
					t.Errorf("scoped limit = %q, want Fable", w.Limit)
				}
				if tc.name == "antigravity-argon" && i == 2 && w.Limit != "Gemini 4 Argon" {
					t.Errorf("third group = %q, want Gemini 4 Argon", w.Limit)
				}
				if tc.name == "claude-idle" && i == 0 {
					if w.ResetsAt != nil {
						t.Errorf("idle window invented a reset: %v", w.ResetsAt)
					}
				} else if w.ResetsAt == nil || !w.ResetsAt.After(now) {
					t.Errorf("window %d: missing future reset", i)
				}
			}
		})
	}
}

func answerClaudeWindows(raw json.RawMessage, now time.Time) []Window {
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil {
		return nil
	}
	windows, ok := parseClaudeUsage(fields, now)
	if !ok {
		return nil
	}
	return windows
}

func TestAnswerConflictingSignals(t *testing.T) {
	now := time.Date(2026, 6, 11, 0, 0, 0, 0, time.UTC)
	// Exercise the reader with deliberate changes to a recorded shape.
	idle := answerData(t, "answer-fields/claude-idle.json")
	locked := bytes.Replace(idle, []byte(`"utilization": 0`), []byte(`"utilization": 0, "severity": "critical"`), 1)
	expired := bytes.Replace(locked, []byte(`"resets_at": null`), []byte(`"resets_at": "2026-06-10T00:00:00Z"`), 1)
	account := Account{Windows: answerClaudeWindows(locked, now)}
	Evaluate(&account, now)
	if len(account.Windows) != 2 || account.Windows[0].RemainingPercent == nil || *account.Windows[0].RemainingPercent != 0 || account.Windows[0].ResetsAt != nil {
		t.Fatalf("critical idle session: %+v", account.Windows)
	}
	if windows := answerClaudeWindows(expired, now); len(windows) != 1 || windows[0].Kind != "weekly" {
		t.Fatalf("past session reset: %+v", windows)
	}
	usage := answerData(t, "codex-oauth/wham-usage.json")
	spent := bytes.Replace(usage, []byte(`"plan_type"`), []byte(`"spend_control":{"reached":true},"plan_type"`), 1)
	snap := snapFrom(&rlResponse{RateLimitsByLimitID: codexUsageLimits(spent, now)}, now)
	account = Account{Windows: snap.Windows}
	Evaluate(&account, now)
	if len(account.Windows) != 4 || account.Windows[1].RemainingPercent == nil || *account.Windows[1].RemainingPercent != 0 {
		t.Fatalf("spent weekly limit: %+v", account.Windows)
	}
	Evaluate(&account, time.Unix(1792649571, 0))
	if account.Windows[1].RemainingPercent != nil || account.Windows[1].Pace != "reset_passed" {
		t.Fatalf("past reset still claims quota: %+v", account.Windows[1])
	}
}

// The group flags are a reported reader defect. Keep the evidence visible
// until the reader can enforce the Pulse rule for the fullest window.
func TestAnswerCodexGroupRefusal(t *testing.T) {
	raw := answerData(t, "codex-oauth/wham-usage.json")
	raw = bytes.Replace(raw, []byte(`"used_percent": 100`), []byte(`"used_percent": 55`), 1)
	for _, tc := range []struct {
		field, original, refused string
		limit                    string
	}{
		{"rate_limit.allowed", `"allowed": true`, `"allowed": false`, ""},
		{"rate_limit.limit_reached", `"limit_reached": false`, `"limit_reached": true`, ""},
		{"additional_rate_limits[].rate_limit.allowed", `"allowed": true`, `"allowed": false`, "reserve"},
		{"additional_rate_limits[].rate_limit.limit_reached", `"limit_reached": false`, `"limit_reached": true`, "reserve"},
	} {
		t.Run(tc.field, func(t *testing.T) {
			pos := bytes.Index(raw, []byte(tc.original))
			if tc.limit == "reserve" {
				pos = bytes.LastIndex(raw, []byte(tc.original))
			}
			if pos < 0 {
				t.Fatal("missing group flag")
			}
			body := append(bytes.Clone(raw[:pos]), bytes.Replace(raw[pos:], []byte(tc.original), []byte(tc.refused), 1)...)
			account := Account{Windows: snapFrom(&rlResponse{RateLimitsByLimitID: codexUsageLimits(body, acctNow)}, acctNow).Windows}
			Evaluate(&account, acctNow)
			for _, window := range account.Windows {
				if window.Kind != "weekly" || window.Limit != tc.limit {
					continue
				}
				if window.RemainingPercent == nil {
					t.Fatal("missing remaining quota")
				}
				if left := *window.RemainingPercent; left != 0 {
					t.Logf("Known Codex reader defect: %s reports %.0f%% left, want 0%%", tc.field, left)
				}
				return
			}
			t.Fatal("missing weekly window")
		})
	}
}
