// SPDX-License-Identifier: MIT
package main

import (
	"encoding/json"
	"strings"
	"testing"
)

// refusedCalendarFixture is a publication whose rules and calendar are the given record tables' data.
func refusedCalendarFixture(t *testing.T, calendar, records string, extraBytes int) publicationFixture {
	t.Helper()
	placeholder := strings.Repeat("a", 64)
	component := func(kind string, dependencies map[string]string, records, data string) []byte {
		table := `{"format":"record-table-v1","shapes":[],"texts":["` + strings.Repeat("x", 1<<20) + `"],"records":` + records + `,"data":` + data + `}`
		return publicationJSON(t, map[string]any{"schemaVersion": 2, "kind": kind, "dependencies": dependencies, "data": json.RawMessage(table)})
	}
	rules := component("rules", map[string]string{"plans": placeholder}, `[]`, `[]`)
	body := component("calendar", map[string]string{"plans": placeholder, "rules": publicationHash(rules)}, records, calendar)
	return newPublicationFixture(t, func(doc map[string]json.RawMessage) {
		doc["dependencies"] = publicationJSON(t, map[string]string{"models": placeholder, "registry": placeholder, "rules": publicationHash(rules), "calendar": publicationHash(body)})
	}, publicationSupplement{name: "rules", body: rules}, publicationSupplement{name: "calendar", body: body, extraBytes: extraBytes})
}

func TestWindowsSaysWhyTheCalendarWasRefused(t *testing.T) {
	overExpanded := "[" + strings.TrimSuffix(strings.Repeat(`{"s":0},`, 40), ",") + "]"
	for _, tc := range []struct {
		name, reason, en, zh string
		fixture              func(*testing.T) publicationFixture
	}{
		{"expands past the limit", "too_large_expanded", "expands to more than this version reads", "展开后超过本版本的读取上限",
			func(t *testing.T) publicationFixture { return refusedCalendarFixture(t, overExpanded, `[]`, 0) }},
		{"file past the limit", "too_large", "its file is larger than this version reads", "文件超过本版本的读取上限",
			func(t *testing.T) publicationFixture { return refusedCalendarFixture(t, `[]`, `[]`, 8<<20) }},
		{"other bytes than published", "mismatch", "the file does not match the publication", "文件与发布清单不一致",
			func(t *testing.T) publicationFixture { return refusedCalendarFixture(t, `[]`, `[]`, 1) }},
		{"malformed table", "unreadable", "cannot read its contents", "本版本无法读取其内容",
			func(t *testing.T) publicationFixture { return refusedCalendarFixture(t, `{"r":0}`, `[{"r":0}]`, 0) }},
		{"not calendar data", "unreadable", "cannot read its contents", "本版本无法读取其内容",
			func(t *testing.T) publicationFixture { return refusedCalendarFixture(t, `[]`, `[]`, 0) }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			isolateHome(t)
			t.Setenv("MODELPLAN_CACHE", t.TempDir())
			f := tc.fixture(t)
			srv, _ := publicationServer(t, &f)
			t.Setenv("MODELPLAN_BASE", srv.URL)
			if code, _, stderr := commandRun("sync", "--force"); code != 0 {
				t.Fatal("a refused calendar failed the sync:", stderr)
			}
			for _, lang := range []struct{ code, want string }{{"en", tc.en}, {"zh", tc.zh}} {
				code, out, stderr := commandRun("windows", "--lang", lang.code)
				if code != 0 || !strings.Contains(out, lang.want) {
					t.Fatalf("%s: exit=%d out=%s err=%s", lang.code, code, out, stderr)
				}
				code, out, _ = commandRun("windows", "--json", "--lang", lang.code)
				var view struct {
					CalendarRefusal struct{ Reason, Message string } `json:"calendarRefusal"`
				}
				if err := json.Unmarshal([]byte(out), &view); code != 0 || err != nil {
					t.Fatal(code, err, out)
				}
				if view.CalendarRefusal.Reason != tc.reason || !strings.Contains(view.CalendarRefusal.Message, lang.want) {
					t.Fatalf("%s: %+v", lang.code, view.CalendarRefusal)
				}
			}
		})
	}
}

func TestWindowsSaysNothingWithoutARefusal(t *testing.T) {
	isolateHome(t)
	t.Setenv("MODELPLAN_CACHE", t.TempDir())
	// First a refused calendar, then a publication that carries none: the earlier reason does not follow it.
	f := refusedCalendarFixture(t, `[]`, `[]`, 8<<20)
	srv, _ := publicationServer(t, &f)
	t.Setenv("MODELPLAN_BASE", srv.URL)
	if code, _, stderr := commandRun("sync", "--force"); code != 0 {
		t.Fatal(stderr)
	}
	if _, out, _ := commandRun("windows", "--lang", "en"); !strings.Contains(out, "calendar was refused") {
		t.Fatal(out)
	}
	f = windowsFixture(t)
	next, _ := publicationServer(t, &f)
	t.Setenv("MODELPLAN_BASE", next.URL)
	if code, _, stderr := commandRun("sync", "--force"); code != 0 {
		t.Fatal(stderr)
	}
	for _, args := range [][]string{{"windows", "--lang", "en"}, {"windows", "--json"}} {
		code, out, _ := commandRun(args...)
		if code != 0 || !strings.Contains(out, "test") || strings.Contains(out, "refused") || strings.Contains(out, "calendarRefusal") {
			t.Fatalf("args=%v exit=%d out=%s", args, code, out)
		}
	}
}
