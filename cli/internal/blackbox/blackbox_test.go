// SPDX-License-Identifier: MIT
package blackbox

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Canaries: synthetic secrets, identities and raw text planted in every fixture. None may reach a
// shape, a ring file, a preview or an export.
var canaries = []string{
	"sk-SYNTHETIC0a1b2c3d4e5f", "eyJhbGciOiJIUzI1NiJ9.SYNTHETIC", "person.synthetic@example.invalid",
	"acct_SYNTHETIC_451ce", "user-SYNTHETIC-77", "123456789012", "zhipu-global-max", "GLM Coding Max",
	"SYNTHETIC vendor prose", "d1e2f3a4-b5c6-4d7e-8f90-a1b2c3d4e5f6", "pro-SYNTHETIC-plan",
	"Bearer SYNTHETIC-bearer", "/Users/synthetic/", "1796911200000", "SYNTHETIC-limit-name",
}

func fixedNow(t *testing.T, at time.Time) {
	t.Helper()
	old := now
	now = func() time.Time { return at }
	t.Cleanup(func() { now = old })
}

var t0 = time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)

func zaiBody(limits string) []byte {
	return []byte(`{"code":200,"success":true,"msg":"SYNTHETIC vendor prose Bearer SYNTHETIC-bearer",
	"data":{"limits":` + limits + `,"planName":"GLM Coding Max","plan":"zhipu-global-max","level":"pro-SYNTHETIC-plan",
	"userEmail":"person.synthetic@example.invalid","accountId":"acct_SYNTHETIC_451ce","apiKey":"sk-SYNTHETIC0a1b2c3d4e5f",
	"userId":123456789012,"orgId":"d1e2f3a4-b5c6-4d7e-8f90-a1b2c3d4e5f6","note":"/Users/synthetic/.zcode"}}`)
}

const zaiLimits = `[{"type":"TOKENS_LIMIT","unit":3,"number":5,"percentage":42,"usage":1000,"currentValue":420,"remaining":580,"nextResetTime":1796902200000},
{"type":"TIME_LIMIT","unit":5,"number":1,"percentage":3,"nextResetTime":1798632000000,"usageDetails":[{"modelCode":"SYNTHETIC-limit-name","usage":12}]},
{"type":"eyJhbGciOiJIUzI1NiJ9.SYNTHETIC","unit":6,"number":1,"percentage":10.5}]`

var codexUsage = []byte(`{"plan_type":"pro-SYNTHETIC-plan","email":"person.synthetic@example.invalid","user_id":"user-SYNTHETIC-77",
"account_id":"acct_SYNTHETIC_451ce","rate_limit":{"allowed":true,"limit_reached":false,
"primary_window":{"used_percent":12.5,"limit_window_seconds":18000,"reset_after_seconds":3600,"reset_at":1796907600},
"secondary_window":null},"credits":{"has_credits":false,"unlimited":false,"balance":"0"},
"additional_rate_limits":[{"metered_feature":"SYNTHETIC-limit-name","limit_name":"SYNTHETIC-limit-name","rate_limit":{"primary_window":{"used_percent":0,"reset_at":1796907600}}}]}`)

var codexRPC = []byte(`{"rateLimits":{"limitId":"codex","primary":{"usedPercent":12,"windowDurationMins":300,"resetsAt":1796907600},"planType":"pro-SYNTHETIC-plan"},
"rateLimitsByLimitId":{"codex":{"primary":null},"acct_SYNTHETIC_451ce":{"primary":null},"person.synthetic@example.invalid":{}},
"rateLimitResetCredits":{"availableCount":1,"credits":[{"id":"d1e2f3a4-b5c6-4d7e-8f90-a1b2c3d4e5f6","status":"available","expiresAt":1796911200}]}}`)

func assertClean(t *testing.T, where string, b []byte) {
	t.Helper()
	for _, c := range canaries {
		if strings.Contains(string(b), c) {
			t.Errorf("%s leaked %q:\n%s", where, c, b)
		}
	}
}

func TestD692_ShapeKeepsStructureAndDropsEverySecret(t *testing.T) {
	cases := []struct {
		label string
		body  []byte
		want  []string
	}{
		{"zai.quota_limit", zaiBody(zaiLimits), []string{`"limits":[`, `"=TOKENS_LIMIT"`, `"=TIME_LIMIT"`, `"percentage":"int"`, `"percentage":"float"`, `"offsetMin":-30`, `"$time":"ms"`, `"usageDetails":[{`, `"?1":"string"`, `"type":"string"`}},
		{"zai.quota_limit", zaiBody("[]"), []string{`"limits":[]`}},
		{"zai.quota_limit", zaiBody("null"), []string{`"limits":"null"`}},
		{"codex.usage", codexUsage, []string{`"primary_window":{`, `"secondary_window":"null"`, `"used_percent":"float"`, `"reset_at":{"$time":"s","offsetMin":60}`}},
		{"codex.rpc_rate_limits", codexRPC, []string{`"#codex"`, `"status":"=available"`, `"resetsAt":{"$time":"s","offsetMin":60}`}},
	}
	for _, c := range cases {
		got := Shape(c.label, "application/json; charset=utf-8", c.body, t0)
		assertClean(t, c.label, got)
		for _, w := range c.want {
			if !strings.Contains(string(got), w) {
				t.Errorf("%s: shape lacks %s:\n%s", c.label, w, got)
			}
		}
		if !ValidShape(c.label, got) {
			t.Errorf("%s: own shape is not valid:\n%s", c.label, got)
		}
	}
}

func TestShapeOfNonJSONIsKindAndLengthOnly(t *testing.T) {
	html := []byte("<html>SYNTHETIC vendor prose person.synthetic@example.invalid sk-SYNTHETIC0a1b2c3d4e5f</html>")
	got := Shape("zai.quota_limit", "text/html", html, t0)
	want := fmt.Sprintf(`{"$bytes":%d,"$media":"html","$nonJSON":"text"}`, len(html))
	if string(got) != want {
		t.Fatalf("got %s want %s", got, want)
	}
	if got := Shape("zai.quota_limit", "", nil, t0); string(got) != `{"$empty":true,"$media":"none"}` {
		t.Fatalf("empty body: %s", got)
	}
	// An unknown label never walks JSON.
	if got := Shape("other", "application/json", codexUsage, t0); !strings.Contains(string(got), "$nonJSON") {
		t.Fatalf("unknown label walked the body: %s", got)
	}
}

func TestDisabledRecordsNothing(t *testing.T) {
	cache := t.TempDir()
	ctx, r := Begin(context.Background(), cache, "zai", TriggerAuto)
	if r != nil || From(ctx) != nil {
		t.Fatal("a round started while the black box is off")
	}
	r.Response("zai.quota_limit", 200, "application/json", zaiBody(zaiLimits)) // nil-safe
	r.Result("", false, 2)
	r.Finish()
	if _, err := os.Stat(Dir(cache)); !os.IsNotExist(err) {
		t.Fatalf("black box folder exists while off: %v", err)
	}
}

func readAll(t *testing.T, dir string) []byte {
	t.Helper()
	var all []byte
	_ = filepath.Walk(dir, func(p string, fi os.FileInfo, err error) error {
		if err == nil && fi.Mode().IsRegular() {
			b, _ := os.ReadFile(p)
			all = append(all, b...)
		}
		return nil
	})
	return all
}

func round(t *testing.T, cache, route string, body []byte, code string, empty bool, windows int) Record {
	t.Helper()
	ctx, r := Begin(context.Background(), cache, "zai", TriggerManual)
	if r == nil || From(ctx) != r {
		t.Fatal("no round while on")
	}
	r.Route(route)
	From(ctx).Response("zai.quota_limit", 200, "application/json", body)
	r.Result(code, empty, windows)
	r.Cache("kept_last_good", "no_limits")
	r.Card("stale", 2)
	r.Finish()
	recs := Records(cache, now())
	return recs[len(recs)-1]
}

func TestRoundLinesAndAnomalyShapesAreClean(t *testing.T) {
	fixedNow(t, t0)
	cache := t.TempDir()
	if err := Enable(cache); err != nil {
		t.Fatal(err)
	}
	SetCodes([]string{"schema_changed", "parse_error", "other", "http_429"})
	first := round(t, cache, "saved-login", zaiBody(zaiLimits), "", false, 2)
	if first.Anomaly != "baseline" || first.Responses[0].Shape == nil {
		t.Fatalf("first good read is not a baseline with a shape: %+v", first)
	}
	steady := round(t, cache, "saved-login", zaiBody(zaiLimits), "", false, 2)
	if steady.Anomaly != "" || steady.Responses[0].Shape != nil {
		t.Fatalf("a steady read kept a shape: %+v", steady)
	}
	empty := round(t, cache, "saved-login", zaiBody("[]"), "no_limits", true, 0)
	if empty.Anomaly != "empty" || empty.Responses[0].Shape == nil || empty.Code != "other" {
		t.Fatalf("empty answer: %+v", empty)
	}
	if empty.Cache != "kept_last_good" || empty.CacheWhy != "other" || empty.Card != "stale" || empty.CardWindows != 2 || empty.Trigger != "manual" {
		t.Fatalf("decision fields: %+v", empty)
	}
	changed := round(t, cache, "saved-login", zaiBody(zaiLimits), "", false, 3)
	if changed.Anomaly != "window_change" {
		t.Fatalf("window change not flagged: %+v", changed)
	}
	parse := round(t, cache, "saved-login", []byte("<html>sk-SYNTHETIC0a1b2c3d4e5f</html>"), "schema_changed", false, 0)
	if parse.Anomaly != "parse" || !strings.Contains(string(parse.Responses[0].Shape), "$nonJSON") {
		t.Fatalf("parse failure: %+v", parse)
	}
	assertClean(t, "ring", readAll(t, Dir(cache)))
}

func TestFreeTextNeverReachesALine(t *testing.T) {
	fixedNow(t, t0)
	cache := t.TempDir()
	_ = Enable(cache)
	_, r := Begin(context.Background(), cache, "person.synthetic@example.invalid", "sk-SYNTHETIC0a1b2c3d4e5f")
	r.Route("/Users/synthetic/")
	r.Skip("SYNTHETIC vendor prose")
	r.Result("acct_SYNTHETIC_451ce", false, 1)
	r.Cache("zhipu-global-max", "GLM Coding Max")
	r.Card("user-SYNTHETIC-77", 0)
	r.Response("SYNTHETIC-limit-name", 200, "application/json", codexUsage)
	r.Finish()
	b := readAll(t, Dir(cache))
	assertClean(t, "ring", b)
	recs := Records(cache, t0)
	if len(recs) != 1 || recs[0].Provider != "other" || recs[0].Route != "other" || recs[0].Skip != "other" || recs[0].Trigger != "other" {
		t.Fatalf("vocabulary not enforced: %+v", recs)
	}
}

func TestD692_RingKeepsSevenDays(t *testing.T) {
	cache := t.TempDir()
	_ = Enable(cache)
	for day := 9; day >= 0; day-- {
		fixedNow(t, t0.Add(-time.Duration(day)*24*time.Hour))
		_, r := Begin(context.Background(), cache, "codex", TriggerAuto)
		r.Route("oauth")
		r.Skip("not_due")
		r.Finish()
	}
	fixedNow(t, t0)
	files, _ := Usage(cache)
	if files > 8 {
		t.Fatalf("%d day files kept, want at most 8 (7 days across day boundaries)", files)
	}
	for _, rec := range Records(cache, t0) {
		if t0.Sub(rec.At) > KeepFor {
			t.Fatalf("record older than 7 days: %v", rec.At)
		}
	}
	if n := len(Records(cache, t0)); n != 8 {
		t.Fatalf("records within 7 days: %d, want 8", n)
	}
	if _, err := os.Stat(dayPath(cache, t0.Add(-9*24*time.Hour))); !os.IsNotExist(err) {
		t.Fatal("a day file older than 7 days survived")
	}
}

func TestD692_RingStaysUnderFiveMegabytes(t *testing.T) {
	cache := t.TempDir()
	_ = Enable(cache)
	// Wide answers: each line carries four shapes of a 40-entry limits array.
	var limits []string
	for i := 0; i < 40; i++ {
		limits = append(limits, `{"type":"TOKENS_LIMIT","unit":3,"number":5,"percentage":1,"usageDetails":[{"modelCode":"x","usage":1},{"modelCode":"y","usage":2}]}`)
	}
	body := zaiBody("[" + strings.Join(limits, ",") + "]")
	lines := 0
	for day := 3; day >= 0; day-- {
		for i := 0; i < 1200; i++ {
			fixedNow(t, t0.Add(-time.Duration(day)*24*time.Hour).Add(time.Duration(i)*time.Second))
			_, r := Begin(context.Background(), cache, "zai", TriggerAuto)
			r.Route("pasted-key")
			for k := 0; k < 4; k++ {
				r.Response("zai.quota_limit", 200, "application/json", body)
			}
			r.Result("schema_changed", false, 0)
			r.Finish()
			lines++
		}
	}
	_, size := Usage(cache)
	if size > MaxBytes {
		t.Fatalf("ring is %d bytes, over %d", size, MaxBytes)
	}
	if size < MaxBytes/2 {
		t.Fatalf("ring is only %d bytes after %d lines: the test did not reach the limit", size, lines)
	}
	recs := Records(cache, now())
	if len(recs) == 0 || !recs[len(recs)-1].At.Equal(now().UTC().Truncate(time.Second)) {
		t.Fatal("the newest line was not kept")
	}
}

func TestD692_PreviewIsWhatIsExported(t *testing.T) {
	fixedNow(t, t0)
	cache := t.TempDir()
	_ = Enable(cache)
	round(t, cache, "saved-login", zaiBody("[]"), "no_limits", true, 0)
	id, shown, err := Preview(cache, t0)
	if err != nil {
		t.Fatal(err)
	}
	assertClean(t, "preview", shown)
	// A line written after the preview is not exported with it.
	round(t, cache, "saved-login", zaiBody(zaiLimits), "", false, 2)
	got, err := Previewed(cache, id, t0.Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	var a, b Export
	_ = json.Unmarshal(shown, &a)
	_ = json.Unmarshal(got, &b)
	if len(a.Records) != 1 || len(b.Records) != 1 || a.Records[0].ID != b.Records[0].ID {
		t.Fatalf("export differs from preview: %d vs %d records", len(a.Records), len(b.Records))
	}
	if _, err := Previewed(cache, id, t0.Add(PreviewKeep+time.Minute)); err == nil {
		t.Fatal("an expired preview was exported")
	}
	if _, err := Previewed(cache, "../../x", t0); err == nil {
		t.Fatal("a path was accepted as a preview id")
	}
	// A hand-edited preview cannot carry text out: the shape is withheld, the words become "other".
	var e Export
	_ = json.Unmarshal(shown, &e)
	e.Records[0].Route = "person.synthetic@example.invalid"
	e.Records[0].Responses[0].Shape = json.RawMessage(`{"limits":[{"type":"SYNTHETIC vendor prose"}]}`)
	tampered, _ := json.Marshal(e)
	_ = os.WriteFile(previewPath(cache, id), tampered, 0o600)
	out, err := Previewed(cache, id, t0)
	if err != nil {
		t.Fatal(err)
	}
	assertClean(t, "tampered export", out)
	if !strings.Contains(string(out), `"$withheld"`) {
		t.Fatalf("tampered shape was not withheld: %s", out)
	}
}

func TestDisableDeletesEverything(t *testing.T) {
	fixedNow(t, t0)
	cache := t.TempDir()
	_ = Enable(cache)
	round(t, cache, "saved-login", zaiBody(zaiLimits), "", false, 2)
	if _, _, err := Preview(cache, t0); err != nil {
		t.Fatal(err)
	}
	if err := Disable(cache); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(Dir(cache)); !os.IsNotExist(err) {
		t.Fatal("black box folder survived Disable")
	}
	// A round still running when the switch goes off writes nothing.
	_ = Enable(cache)
	_, r := Begin(context.Background(), cache, "zai", TriggerAuto)
	_ = Disable(cache)
	r.Finish()
	if _, err := os.Stat(Dir(cache)); !os.IsNotExist(err) {
		t.Fatal("a round finished after Disable recreated the folder")
	}
}
